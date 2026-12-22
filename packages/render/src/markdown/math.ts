// SPDX-License-Identifier: MIT
/**
 * Math for the Markdown parser: `$...$` inline, `$$...$$` display blocks and
 * the `math` fence. This module only says where math is. Nothing here draws.
 *
 * The dollar-sign rules:
 *
 * - Inline `$...$` is math only when the opening `$` has a character that is
 *   not white space right after it, the closing `$` has one right before it
 *   and no digit right after it, and the content stays inside one paragraph.
 *   These rules leave "$5 and $10" and "$20,000" alone. A `$` touching
 *   another `$` is never an inline delimiter, and `\$` is always a literal
 *   dollar.
 * - While looking for the closing `$`, the scan stops at a backtick, at raw
 *   HTML (a tag, a comment that is not one of the format's markers, a
 *   processing instruction, a declaration, CDATA), at an autolink and at a
 *   link destination's `](`. Math never swallows code, markup or a URL. The
 *   format's own `<!--mica:...-->` markers are skipped over.
 * - Display `$$` is a block: a paragraph whose first line starts with `$$`
 *   (not `$$$`) and some line of which ends with `$$` (not `\$$`). It closes
 *   at that line. A blank line, the end of its container or any other block
 *   starting first leaves it a paragraph of plain text. A line that is
 *   exactly `$$`, or a whole one-line `$$...$$`, interrupts a paragraph.
 * - A `math` fence, with backticks or tildes, is always display math.
 */
import type { SyntaxNode, Tree } from "@lezer/common";
import type { BlockContext, InlineContext, LeafBlock, LeafBlockParser, Line, MarkdownConfig } from "@lezer/markdown";
import { fencedCodeContent, sourceReader, type SourceText } from "./fences.js";

const DOLLAR = 36;
const BACKSLASH = 92;
const BACKTICK = 96;
const LT = 60;
const RBRACKET = 93;
const LPAREN = 40;

function isSpace(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 13 || code === 12 || code === 11;
}

function isDigit(code: number): boolean {
  return code >= 48 && code <= 57;
}

// Raw HTML and autolinks as CommonMark defines them, anchored at a `<`.
const ATTRIBUTE = String.raw`\s+[A-Za-z_:][A-Za-z0-9_.:-]*(?:\s*=\s*(?:[^"'=<>\x60\s]+|'[^']*'|"[^"]*"))?`;
const RAW_HTML_RE = new RegExp(
  "^(?:" +
    String.raw`<[A-Za-z][A-Za-z0-9-]*(?:${ATTRIBUTE})*\s*\/?>` +
    String.raw`|<\/[A-Za-z][A-Za-z0-9-]*\s*>` +
    String.raw`|<!--(?:-?>|[\s\S]*?-->)` +
    String.raw`|<\?[\s\S]*?\?>` +
    String.raw`|<![A-Za-z][^>]*>` +
    String.raw`|<!\[CDATA\[[\s\S]*?\]\]>` +
    String.raw`|<[A-Za-z][A-Za-z0-9+.-]{1,31}:[^\s<>]*>` +
    String.raw`|<[A-Za-z0-9.!#$%&'*+/=?^_\x60{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*>` +
    ")",
);

/** One of the format's comment or suggestion markers, anchored. */
const MARKER_AT_RE = /^<!--\/?mica:(?:c|s\+|s-|s):[A-Za-z0-9_-]{6,32}-->/;

/**
 * Inline math opening at `text[start]`, which is a `$`: the index just past
 * its closing `$`, or -1. `text` is the inline content the `$` sits in (a
 * paragraph, heading or table cell) and `start` an index into it.
 */
export function scanInlineMath(text: string, start: number): number {
  if (text.charCodeAt(start) !== DOLLAR || (start > 0 && text.charCodeAt(start - 1) === DOLLAR)) return -1;
  const first = text.charCodeAt(start + 1);
  if (Number.isNaN(first) || isSpace(first) || first === DOLLAR) return -1;
  let i = start + 1;
  while (i < text.length) {
    const code = text.charCodeAt(i);
    if (code === BACKSLASH) {
      i += 2;
      continue;
    }
    if (code === BACKTICK) return -1;
    if (code === LT) {
      const rest = text.slice(i);
      const marker = MARKER_AT_RE.exec(rest);
      if (marker) {
        i += marker[0].length;
        continue;
      }
      if (RAW_HTML_RE.test(rest)) return -1;
    }
    if (code === RBRACKET && text.charCodeAt(i + 1) === LPAREN) return -1;
    if (code === DOLLAR) {
      const before = text.charCodeAt(i - 1);
      const after = text.charCodeAt(i + 1);
      if (!isSpace(before) && before !== DOLLAR && !isDigit(after) && after !== DOLLAR) return i + 1;
    }
    i++;
  }
  return -1;
}

/** A paragraph's first line opens a display block: it starts with `$$`, not `$$$`. */
export function opensMathBlock(lineText: string): boolean {
  return lineText.startsWith("$$") && lineText.charCodeAt(2) !== DOLLAR;
}

/**
 * The line ends a display block: trailing white space aside, it ends with an
 * unescaped `$$`. A backslash escapes the character after it, so the `$$` is
 * escaped only by an odd run of backslashes: `\$$` is a literal dollar, and
 * `\\$$` is a line break followed by the closing `$$`. On the opening line
 * the closing `$$` must come after the opening one, with something other
 * than white space between them.
 */
export function closesMathBlock(lineText: string, isOpeningLine: boolean): boolean {
  const text = lineText.replace(/\s+$/, "");
  if (!text.endsWith("$$")) return false;
  let backslashes = 0;
  for (let i = text.length - 3; i >= 0 && text.charCodeAt(i) === BACKSLASH; i--) backslashes++;
  if (backslashes % 2 === 1) return false;
  if (isOpeningLine) return text.length > 4 && text.slice(2, -2).trim() !== "";
  return true;
}

/** A line that may cut a paragraph short to start a display block: exactly `$$`, or a whole one-line block. */
export function interruptsParagraph(lineText: string): boolean {
  const text = lineText.trim();
  return text === "$$" || (opensMathBlock(text) && closesMathBlock(text, true));
}

/** A fence's info string makes it a math fence. */
export function isMathFenceInfo(info: string): boolean {
  return info.trim() === "math";
}

/** The source a typesetter is given: each line trimmed, then the whole. */
export function normalizeMathTex(source: string): string {
  return source
    .split("\n")
    .map((line) => line.trim())
    .join("\n")
    .trim();
}

/** Inline `$...$` as `InlineMath(InlineMathMark, InlineMathMark)`. */
export const InlineMath: MarkdownConfig = {
  defineNodes: ["InlineMath", "InlineMathMark"],
  parseInline: [
    {
      name: "InlineMath",
      parse(cx: InlineContext, next: number, pos: number): number {
        if (next !== DOLLAR) return -1;
        const relative = scanInlineMath(cx.text, pos - cx.offset);
        if (relative < 0) return -1;
        const end = cx.offset + relative;
        return cx.addElement(
          cx.elt("InlineMath", pos, end, [cx.elt("InlineMathMark", pos, pos + 1), cx.elt("InlineMathMark", end - 1, end)]),
        );
      },
      before: "Emphasis",
    },
  ],
};

/** Follows one paragraph that opened with `$$` until it closes or turns out to be text. */
class MathBlockParser implements LeafBlockParser {
  /** The document position just past the closing `$$`, once seen. */
  closedAt = -1;

  constructor(leaf: LeafBlock) {
    if (closesMathBlock(leaf.content, true)) {
      this.closedAt = leaf.start + leaf.content.replace(/\s+$/, "").length;
    }
  }

  get open(): boolean {
    return this.closedAt < 0;
  }

  nextLine(cx: BlockContext, line: Line, leaf: LeafBlock): boolean {
    if (!this.open) {
      // Closed on an earlier line: the block ends there and this line starts whatever comes next.
      return this.finish(cx, leaf);
    }
    if (!closesMathBlock(line.text.slice(line.pos), false)) return false;
    const end = cx.lineStart + line.text.replace(/\s+$/, "").length;
    const markers = line.markers.slice();
    cx.nextLine();
    cx.addLeafElement(
      leaf,
      cx.elt("MathBlock", leaf.start, end, [
        cx.elt("MathBlockMark", leaf.start, leaf.start + 2),
        ...markers,
        cx.elt("MathBlockMark", end - 2, end),
      ]),
    );
    return true;
  }

  finish(cx: BlockContext, leaf: LeafBlock): boolean {
    if (this.open) return false;
    cx.addLeafElement(
      leaf,
      cx.elt("MathBlock", leaf.start, this.closedAt, [
        cx.elt("MathBlockMark", leaf.start, leaf.start + 2),
        cx.elt("MathBlockMark", this.closedAt - 2, this.closedAt),
      ]),
    );
    return true;
  }
}

/** Block `$$ ... $$` as `MathBlock(MathBlockMark, ..., MathBlockMark)`. */
export const MathBlock: MarkdownConfig = {
  defineNodes: [{ name: "MathBlock", block: true }, "MathBlockMark"],
  parseBlock: [
    {
      name: "MathBlock",
      leaf(_cx: BlockContext, leaf: LeafBlock): LeafBlockParser | null {
        return opensMathBlock(leaf.content) ? new MathBlockParser(leaf) : null;
      },
      endLeaf(_cx: BlockContext, line: Line, leaf: LeafBlock): boolean {
        // An open block's own closing line must reach its `nextLine`.
        if (leaf.parsers.some((parser) => parser instanceof MathBlockParser && parser.open)) return false;
        return interruptsParagraph(line.text.slice(line.pos));
      },
      before: "SetextHeading",
    },
  ],
};

/** Both halves. */
export const MathExtension: MarkdownConfig[] = [InlineMath, MathBlock];

/** `node` is a `math` fence. */
export function isMathFence(doc: SourceText, node: SyntaxNode): boolean {
  if (node.name !== "FencedCode") return false;
  const info = node.getChild("CodeInfo");
  return info !== null && isMathFenceInfo(sourceReader(doc)(info.from, info.to));
}

/** `node` is math: an `InlineMath`, a `MathBlock` or a `math` fence. */
export function isMathNode(doc: SourceText, node: SyntaxNode): boolean {
  return node.name === "InlineMath" || node.name === "MathBlock" || isMathFence(doc, node);
}

/** The raw source between a math node's delimiters, with container marks blanked. Not yet normalized. */
export function rawMathSourceOf(doc: SourceText, node: SyntaxNode): string {
  if (node.name === "FencedCode") return fencedCodeContent(doc, node);
  const slice = sourceReader(doc);
  const marks = node.name === "InlineMath" ? node.getChildren("InlineMathMark") : node.getChildren("MathBlockMark");
  const from = marks[0]?.to ?? node.from;
  const to = marks[marks.length - 1]?.from ?? node.to;
  let text = slice(from, to);
  // Blank the quote marks a block, or a paragraph's soft break, carries.
  for (const quote of node.getChildren("QuoteMark")) {
    if (quote.from >= from && quote.to <= to) {
      const at = quote.from - from;
      text = text.slice(0, at) + " ".repeat(quote.to - quote.from) + text.slice(at + quote.to - quote.from);
    }
  }
  return text;
}

/** One math span in a document. */
export interface MathSpan {
  kind: "inline" | "display";
  /** Normalized source. */
  tex: string;
  /** Document offsets of the whole construct, delimiters included. */
  from: number;
  to: number;
}

/** Every math span in a parsed document, in document order. */
export function mathSpansOf(doc: string, tree: Tree): MathSpan[] {
  const spans: MathSpan[] = [];
  tree.iterate({
    enter(ref) {
      if (!isMathNode(doc, ref.node)) return undefined;
      spans.push({
        kind: ref.name === "InlineMath" ? "inline" : "display",
        tex: normalizeMathTex(rawMathSourceOf(doc, ref.node)),
        from: ref.from,
        to: ref.to,
      });
      return false;
    },
  });
  return spans;
}
