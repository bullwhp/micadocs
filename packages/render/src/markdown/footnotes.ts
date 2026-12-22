// SPDX-License-Identifier: MIT
/**
 * Footnotes for the Markdown parser: a reference `[^label]`, and a
 * definition `[^label]: text` at the start of a line. A definition's later
 * lines belong to it when they are indented four spaces, as a list item's
 * do, and it takes lazy paragraph continuation.
 *
 * A label is one or more characters with no white space and no `]`, matched
 * exactly, letter case included. The tree only says where references and
 * definitions are. Whether a reference is defined, and its number, is for
 * the renderer to work out, since an inline parser cannot see the rest of
 * the document.
 *
 * A label is never an id, a class or an attribute anywhere. The renderer
 * numbers footnotes itself and writes only those integers.
 */
import type { SyntaxNode } from "@lezer/common";
import type { BlockContext, InlineContext, Line, MarkdownConfig } from "@lezer/markdown";

const BRACKET_OPEN = 91; // [
const CARET = 94; // ^
const BRACKET_CLOSE = 93; // ]
const COLON = 58; // :

function isLabelChar(code: number): boolean {
  // No white space (space, tab, line feed, carriage return, form feed, vertical tab) and no `]`.
  return code !== BRACKET_CLOSE && code !== 32 && code !== 9 && code !== 10 && code !== 13 && code !== 12 && code !== 11 && code !== -1;
}

/** For `[^label]` at `pos`: the index just past its `]`, or -1. */
function referenceEnd(charAt: (i: number) => number, pos: number): number {
  if (charAt(pos) !== BRACKET_OPEN || charAt(pos + 1) !== CARET) return -1;
  let i = pos + 2;
  while (isLabelChar(charAt(i))) i++;
  return i > pos + 2 && charAt(i) === BRACKET_CLOSE ? i + 1 : -1;
}

/** For a definition's `[^label]:` at the start of `line`: the offset just past the colon, or -1. */
function definitionMarkEnd(line: Line): number {
  if (line.next !== BRACKET_OPEN || line.indent - line.baseIndent >= 4) return -1;
  const end = referenceEnd((i) => (i < line.text.length ? line.text.charCodeAt(i) : -1), line.pos);
  return end > 0 && line.text.charCodeAt(end) === COLON ? end + 1 : -1;
}

/** Inline `[^label]` as `FootnoteReference(FootnoteMark, FootnoteLabel, FootnoteMark)`. */
export const FootnoteReferences: MarkdownConfig = {
  defineNodes: ["FootnoteReference", "FootnoteMark", "FootnoteLabel"],
  parseInline: [
    {
      name: "FootnoteReference",
      parse(cx: InlineContext, next: number, pos: number): number {
        if (next !== BRACKET_OPEN) return -1;
        const end = referenceEnd((i) => cx.char(i), pos);
        if (end < 0) return -1;
        return cx.addElement(
          cx.elt("FootnoteReference", pos, end, [
            cx.elt("FootnoteMark", pos, pos + 2),
            cx.elt("FootnoteLabel", pos + 2, end - 1),
            cx.elt("FootnoteMark", end - 1, end),
          ]),
        );
      },
      before: "Link",
    },
  ],
};

/** Block `[^label]: ...` as `FootnoteDefinition(FootnoteDefinitionMark(FootnoteMark, FootnoteLabel, FootnoteMark), ...blocks)`. */
export const FootnoteDefinitions: MarkdownConfig = {
  defineNodes: [
    {
      name: "FootnoteDefinition",
      block: true,
      // A later line belongs to the definition when it is indented four
      // columns past its base. A blank line keeps it open. A list item's rule.
      composite(_cx: BlockContext, line: Line, value: number): boolean {
        if (line.indent < line.baseIndent + value && line.next > -1) return false;
        line.moveBaseColumn(line.baseIndent + value);
        return true;
      },
    },
    "FootnoteDefinitionMark",
    "FootnoteMark",
    "FootnoteLabel",
  ],
  parseBlock: [
    {
      name: "FootnoteDefinition",
      parse(cx: BlockContext, line: Line): boolean | null {
        const markEnd = definitionMarkEnd(line);
        if (markEnd < 0) return false;
        const start = cx.lineStart + line.pos;
        cx.startComposite("FootnoteDefinition", line.pos, 4);
        cx.addElement(
          cx.elt("FootnoteDefinitionMark", start, cx.lineStart + markEnd, [
            cx.elt("FootnoteMark", start, start + 2),
            cx.elt("FootnoteLabel", start + 2, cx.lineStart + markEnd - 2),
            cx.elt("FootnoteMark", cx.lineStart + markEnd - 2, cx.lineStart + markEnd),
          ]),
        );
        let content = markEnd;
        while (content < line.text.length && (line.text.charCodeAt(content) === 32 || line.text.charCodeAt(content) === 9)) {
          content++;
        }
        line.moveBase(content);
        return null;
      },
      // A definition may interrupt a paragraph.
      endLeaf(_cx: BlockContext, line: Line): boolean {
        return definitionMarkEnd(line) > 0;
      },
      before: "LinkReference",
    },
  ],
};

/** Both halves. */
export const Footnotes: MarkdownConfig[] = [FootnoteReferences, FootnoteDefinitions];

/** A reference's or a definition's label, as written. */
export function footnoteLabelOf(doc: string, node: SyntaxNode): string {
  const label = node.getChild("FootnoteLabel") ?? node.getChild("FootnoteDefinitionMark")?.getChild("FootnoteLabel");
  return label ? doc.slice(label.from, label.to) : "";
}

/** What a document's footnotes come to: the numbering every renderer uses. */
export interface FootnoteInventory {
  /** The first definition of each label. */
  definitions: Map<string, SyntaxNode>;
  /** Defined, referenced labels in numbering order, by first reference. A label's number is its index plus one. */
  order: string[];
  /** Referenced labels with no definition, in order of appearance, each once. */
  undefinedLabels: string[];
  /** Defined labels never referenced, in order of definition. */
  unused: string[];
}

/** Walk a parsed document once. Labels are keys of a `Map`, never of an object, so `__proto__` is only a label. */
export function footnoteInventory(doc: string, top: SyntaxNode): FootnoteInventory {
  const definitions = new Map<string, SyntaxNode>();
  const references: string[] = [];
  const cursor = top.cursor();
  do {
    if (cursor.name === "FootnoteDefinition") {
      const label = footnoteLabelOf(doc, cursor.node);
      if (label && !definitions.has(label)) definitions.set(label, cursor.node);
    } else if (cursor.name === "FootnoteReference") {
      references.push(footnoteLabelOf(doc, cursor.node));
    }
  } while (cursor.next());
  const order: string[] = [];
  const undefinedLabels: string[] = [];
  for (const label of references) {
    const list = definitions.has(label) ? order : undefinedLabels;
    if (!list.includes(label)) list.push(label);
  }
  const unused = [...definitions.keys()].filter((label) => !order.includes(label));
  return { definitions, order, undefinedLabels, unused };
}
