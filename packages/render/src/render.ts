// SPDX-License-Identifier: MIT
/**
 * The renderer: a Mica Markdown document as an HTML string.
 *
 * It walks the syntax tree of the one configured parser (`markdownParser`)
 * and writes every tag itself. Document text is escaped before it is placed
 * anywhere, and nothing an author wrote is trusted as markup:
 *
 * - an `href` is an `http` or `https` address, a same-document `#section`
 *   (when asked for), the host's checked answer for a link, or the inert `#`;
 * - a `src` is the host's checked answer for an image, or there is no image;
 * - a `class` or `style` is a fixed word or a number this module computed,
 *   and an ordered list's `start` is a number read from its first marker;
 * - no `id` is written at all;
 * - raw HTML is escaped as text, or, when asked for, read through the closed
 *   allowlist of `html-allowlist.ts`.
 *
 * Math, diagrams and recipes are marked, not drawn: each is a fixed
 * placeholder holding its source as escaped text, for a later step.
 */
import type { SyntaxNode } from "@lezer/common";
import type { LinkRef, LinkResolution } from "@micadocs/core";
import { stagedMarkers, stripMarkers } from "./anchors.js";
import { escapeHtml } from "./html.js";
import {
  BLOCK_TAGS,
  CONTENT_DROPPED_TAGS,
  MAX_LENGTH_POINTS,
  VOID_TAGS,
  forcedBreakAfter,
  forcedBreakBefore,
  lengthPoints,
  mayBeDetailsBlock,
  openTag,
  probeTag,
  readDetailsBlock,
  readElement,
  sanitizeFragment,
  tagToken,
  type DetailsBlock,
} from "./html-allowlist.js";
import {
  LINK_TITLES,
  SAFE_FRAGMENT_HREF_RE,
  SAFE_HREF_RE,
  bareDestination,
  isHostIdLink,
  isSafeHostUrl,
  isSafeImageSrc,
  linksByStart,
  safeFragment,
  wikiLinkLabel,
  type DocHref,
  type ImageLookup,
  type LinkLookup,
} from "./links.js";
import { ALERT_ICONS, ALERT_LABELS, alertMarkerOf, type AlertMarker } from "./markdown/alerts.js";
import { DIAGRAM_LANGUAGES, diagramLanguageOf, fenceInfoOf, type DiagramLanguage } from "./markdown/fences.js";
import { footnoteInventory, footnoteLabelOf } from "./markdown/footnotes.js";
import { isMathFence, rawMathSourceOf } from "./markdown/math.js";
import { markdownParser } from "./markdown/parser.js";
import { RECIPE_FENCE_INFO } from "./recipes/parse.js";
import { columnWidthUnits, delimiterRowCellSpans, parseColumnSpec, tableCellSpans } from "./table-cells.js";
import { cellTaskState } from "./task-toggle.js";

/** A page break in Markdown: a top-level paragraph that is exactly this. */
export const PAGE_BREAK_TOKEN = "\\pagebreak";
const PAGE_BREAK_CLASS = "md-page-break";

/** Options for `renderMarkdown`. Every one is off unless set. */
export interface RenderOptions {
  /**
   * Write `data-md-line` and `data-md-line-end` (1-based, inclusive) on every
   * block element, naming the source lines it came from; `data-md-row` on a
   * table row and `data-md-cell` on its cells; and `data-md-task` on a task
   * checkbox. All are integers computed from offsets, never document text.
   * For a view that maps what is on screen back to the source. Leave it off
   * for output that leaves the app, such as a copy or a print.
   */
  lineAttribute?: boolean;
  /**
   * What becomes of the format's comment and suggestion markers before the
   * source is parsed. `"strip"`, the default, removes every marker and keeps
   * all the text. `"placeholder"` swaps each paired marker for an inert run
   * of text (see `anchors.ts`) that a view turns into elements after the
   * HTML is in the page. Each run carries the result's `anchorKey`, which
   * no text in the document can hold, so a view that searches with
   * `anchorPlaceholderPattern(anchorKey)` finds the renderer's placeholders
   * and nothing an author typed. Either way the line count is unchanged.
   */
  markers?: "strip" | "placeholder";
  /**
   * Where an image loads from. Without it every image is drawn as its alt
   * text: an image is fetched as soon as it is drawn, with no click, so a
   * source named by a document is never loaded on the document's say-so.
   */
  images?: ImageLookup;
  /** Give every `http` or `https` link `target="_blank" rel="noopener noreferrer"`. */
  externalLinks?: boolean;
  /** Put each column's stated alignment on its cells as `class="align-left"`, `align-center` or `align-right`. */
  tableAlign?: boolean;
  /**
   * Size a table's columns from its delimiter row when it states widths (see
   * `table-cells.ts`): `class="md-col-widths"` and a `<colgroup>` of
   * percentages.
   */
  tableWidths?: boolean;
  /** Wrap each table in `<div class="md-table-scroll">`, which then carries the table's source lines. */
  tableScroll?: boolean;
  /**
   * Keep a same-document section link (`[see](#install)`) as a real
   * `href="#install"` with `class="section-link-reading"`, instead of the
   * inert `#`. For a view of a whole document, where the fragment names a
   * section of the page being shown. `sectionLine` finds the section.
   */
  fragmentLinks?: boolean;
  /**
   * Read raw HTML through the allowlist (`html-allowlist.ts`) and draw page
   * breaks. `br div span p u sup sub hr` with a `style` of a few closed
   * properties take effect; every other tag is dropped, its text kept, and
   * `script` and `style` go with their contents. `<details>` with a
   * `<summary>` is a collapsible section. A top-level `\pagebreak` paragraph,
   * or an empty element whose style forces a break, is one
   * `<div class="md-page-break">`. Without this option, or without a DOM, raw
   * HTML is escaped as text.
   */
  allowHtml?: boolean;
  /**
   * Mark a fence whose info string names a diagram language with a fixed
   * `data-diagram` attribute so a later step can draw it: `true` for every
   * language in `DIAGRAM_LANGUAGES`, or the list to mark.
   */
  diagrams?: boolean | readonly DiagramLanguage[];
  /**
   * Mark a `mica-recipe` fence with a fixed `data-recipe`: `true` writes
   * `"1"`, for a view that draws the recipe card; `"plain"` writes
   * `"plain"`, for one that keeps the block as code but still wants to find
   * it, for example to leave it out of a print.
   */
  recipes?: boolean | "plain";
  /**
   * Mark math (`$...$`, `$$` blocks, `math` fences) as fixed placeholders,
   * `.md-math[data-math]`, for `hydrateMathIn` to draw. Without it math is
   * shown as its source.
   */
  math?: boolean;
  /**
   * The host's answers for relative path links (`[x](../a/b.md)`) and wiki
   * links (`[[Name]]`). A resolved one is drawn as a document link whose
   * address is the host's (`docHref`); a broken or ambiguous one as
   * `<span class="link-unresolved">` with a fixed title. A link with no
   * answer is drawn as `linksPending` says. Without this option a wiki link
   * reads as written, brackets included, and a path link keeps its text and
   * gets the inert `#`: a relative path is never written into an `href`.
   */
  links?: LinkLookup;
  /**
   * The address that opens a resolved document. Checked before it is
   * written. Without it, or when the check fails, a resolved link carries
   * the inert `#` and the host follows `data-doc-id` in a click handler
   * (`docLinkTarget`).
   */
  docHref?: DocHref;
  /**
   * Whether the host is still finding answers, for a path or wiki link that
   * has none. Absent: such a link is drawn as it is without `links`. True:
   * it is `<a href="#" class="link-pending">` with a fixed title and its key
   * in an escaped `data-link-key`. False: the answers are final, and it is
   * `<span class="link-unresolved">`.
   */
  linksPending?: boolean;
  /** With `linksPending: false`: the answers are incomplete, so a missing link says it could not be checked. */
  linksIncomplete?: boolean;
  /** With `linksPending: false`: the keys the host was never asked about. Only these say they could not be checked. */
  linksUnasked?: ReadonlySet<string>;
}

/** What a render made. */
export interface RenderResult {
  /** The HTML fragment. */
  html: string;
  /** How many math placeholders were written. */
  math: number;
  /** The diagram languages that were marked, each once, in order of appearance. */
  diagrams: DiagramLanguage[];
  /** How many recipe fences were marked. */
  recipes: number;
  /** Every image destination as written (angle brackets removed), each once, in order of appearance. */
  images: string[];
  /**
   * The key of this render's marker placeholders, under
   * `markers: "placeholder"`, and null otherwise. It is random, new for
   * every render, and good for this `html` alone.
   */
  anchorKey: string | null;
}

const HEADING_LEVELS: Record<string, number> = {
  ATXHeading1: 1,
  ATXHeading2: 2,
  ATXHeading3: 3,
  ATXHeading4: 4,
  ATXHeading5: 5,
  ATXHeading6: 6,
  SetextHeading1: 1,
  SetextHeading2: 2,
};

// Syntax with no visible content of its own. A `URL` is here only as the
// target half of a link or an image: a bare one is the visible text itself
// and is handled before this set is read.
const SILENT_NODES = new Set(["URL", "CodeInfo", "LinkTitle"]);

// The parser reads `~x~` and `^x^` as subscript and superscript so that it
// agrees with an editor's, but neither is drawn: the format's base syntax has
// no such thing. Their marks are therefore text, and `H~2~O` reads as written.
const WRITTEN_MARKS = new Set(["SubscriptMark", "SuperscriptMark"]);

// These marks are followed by one separating space that belongs to no child
// node (`# Title`, `- item`, `> quoted`). It goes with the mark.
const MARKS_EAT_ONE_TRAILING_SPACE = new Set(["HeaderMark", "ListMark", "QuoteMark"]);

const INLINE_CONTAINERS = new Set(["Emphasis", "StrongEmphasis", "Strikethrough", "Link"]);

// One complete HTML comment: `<!--` up to the first `-->`, plus the two empty
// forms `<!-->` and `<!--->`. A comment is a note to whoever edits the
// source, so it is drawn as nothing. Inside code it is code, and the parser
// gives it no comment node there.
const HTML_COMMENT_RE = /<!--(?:-?>|[\s\S]*?-->)/g;
const CLOSED_COMMENT_START_RE = /^<!--(?:-?>|[\s\S]*?-->)/;

// HTML collapses ASCII white space only: a no-break space is content.
const HTML_SPACE_RE = /[ \t\n\r\f]+/g;
const EDGE_HTML_SPACE_RE = /^[ \t\n\r\f]+|[ \t\n\r\f]+$/g;
const INLINE_STYLE_PROPERTIES = ["font-weight", "text-decoration"];
const ALIGN: Record<string, string> = { left: "left", start: "left", right: "right", end: "right", center: "center", justify: "justify" };

type HtmlBlock =
  | { kind: "p"; inline: string; align: string; before: number | null; after: number | null }
  | { kind: "rule" }
  | { kind: "break" }
  | { kind: "spacer"; height: number }
  | { kind: "keep"; blocks: HtmlBlock[] };

/** A column's alignment as the Markdown states it: the closed set a `class` may carry. */
type ColumnAlign = "left" | "center" | "right" | null;

interface DetailsSection {
  block: DetailsBlock;
  /** The block that closes the section: the opener itself for a whole section. */
  closer: SyntaxNode;
}

const PAGE_BREAK_RE_SOURCE = `<div class="${PAGE_BREAK_CLASS}"(?: data-md-line="\\d+" data-md-line-end="\\d+")?></div>`;

/**
 * No page break first, last, or straight after another. This runs on the
 * renderer's own marker, which document text can never spell: every `<` of
 * a document is escaped, and that class is written only for a page break.
 */
function tidyPageBreaks(html: string): string {
  const run = new RegExp(`(?:${PAGE_BREAK_RE_SOURCE}\\s*){2,}`, "g");
  const first = new RegExp(PAGE_BREAK_RE_SOURCE);
  return html
    .replace(run, (match) => first.exec(match)![0])
    .replace(new RegExp(`^(\\s*)(?:${PAGE_BREAK_RE_SOURCE}\\s*)+`), "$1")
    .replace(new RegExp(`(?:\\s*${PAGE_BREAK_RE_SOURCE})+(\\s*)$`), "$1");
}

function inlineStyle(style: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const prop of INLINE_STYLE_PROPERTIES) {
    const value = style[prop];
    if (value) out[prop] = value;
  }
  return out;
}

/** An allowed element met in running text: `u`, `sup` and `sub` as themselves, anything else as a `span`. */
function inlineNodeHtml(node: Node): string {
  if (node.nodeType === 3) return escapeHtml(node.textContent ?? "");
  const read = readElement(node);
  if (!read) return escapeHtml(node.textContent ?? "");
  const [tag, style] = read;
  if (VOID_TAGS.has(tag)) return "<br>";
  const emit = tag === "u" || tag === "sup" || tag === "sub" ? tag : "span";
  return `${openTag(emit, inlineStyle(style))}${Array.from(node.childNodes).map(inlineNodeHtml).join("")}</${emit}>`;
}

function hasContent(nodes: Node[]): boolean {
  return nodes.some((node) => {
    if (node.nodeType === 3) return (node.textContent ?? "").replace(HTML_SPACE_RE, "") !== "";
    const read = readElement(node);
    return read !== null && (read[0] === "br" || hasContent(Array.from(node.childNodes)));
  });
}

/** The blocks of a sanitized fragment: runs of inline content become paragraphs, block elements their own blocks. */
function fragmentBlocks(nodes: Node[], align: string): HtmlBlock[] {
  const out: HtmlBlock[] = [];
  let run: Node[] = [];
  const flush = (): void => {
    if (hasContent(run)) {
      // ASCII white space only: trimming a no-break space would lose a spacer the author meant.
      const inline = run.map(inlineNodeHtml).join("").replace(EDGE_HTML_SPACE_RE, "");
      out.push({ kind: "p", inline, align, before: null, after: null });
    }
    run = [];
  };
  for (const node of nodes) {
    const read = readElement(node);
    if (read && BLOCK_TAGS.has(read[0])) {
      flush();
      out.push(...elementBlocks(node, read[1], align));
    } else if (read && read[0] === "hr") {
      flush();
      out.push({ kind: "rule" });
    } else {
      run.push(node);
    }
  }
  flush();
  return out;
}

/** A `div` or `p`: its content's blocks with its own alignment, space, breaks and keep-together. */
function elementBlocks(node: Node, style: Record<string, string>, align: string): HtmlBlock[] {
  const ownAlign = ALIGN[style["text-align"] ?? ""] ?? align;
  let inner = fragmentBlocks(Array.from(node.childNodes), ownAlign);
  const inline = inlineStyle(style);
  if (Object.keys(inline).length) {
    inner = inner.map((block) => (block.kind === "p" ? { ...block, inline: `${openTag("span", inline)}${block.inline}</span>` } : block));
  }
  const top = lengthPoints(style["margin-top"] ?? "") ?? 0;
  const bottom = lengthPoints(style["margin-bottom"] ?? "") ?? 0;
  let blocks: HtmlBlock[];
  if (!inner.length) {
    const height = lengthPoints(style.height ?? "") ?? 0;
    const total = top + height + bottom;
    blocks = total ? [{ kind: "spacer", height: Math.min(total, MAX_LENGTH_POINTS) }] : [];
  } else {
    blocks = inner;
    if (top) blocks = withSpace(blocks, "before", top);
    if (bottom) blocks = withSpace(blocks, "after", bottom);
    if (style["break-inside"] === "avoid" || style["break-inside"] === "avoid-page") {
      blocks = [{ kind: "keep", blocks }];
    }
  }
  if (forcedBreakBefore(style)) blocks = [{ kind: "break" }, ...blocks];
  if (forcedBreakAfter(style)) blocks = [...blocks, { kind: "break" }];
  return blocks;
}

function withSpace(blocks: HtmlBlock[], side: "before" | "after", points: number): HtmlBlock[] {
  const out = [...blocks];
  const index = side === "before" ? 0 : out.length - 1;
  const target = out[index]!;
  if (target.kind === "p") out[index] = { ...target, [side]: points };
  else if (side === "before") out.unshift({ kind: "spacer", height: points });
  else out.push({ kind: "spacer", height: points });
  return out;
}

const pt = (n: number): string => `${Math.round(n * 10) / 10}pt`;

/**
 * HTML blocks as markup. Every `style` written here is a closed alignment
 * word or a number computed from a validated length, and every text run was
 * escaped by `inlineNodeHtml`.
 */
function htmlBlocksHtml(blocks: HtmlBlock[], attr: string, top: boolean): string {
  return blocks
    .map((block) => {
      switch (block.kind) {
        case "p": {
          const css = [
            block.align ? `text-align: ${block.align}` : "",
            block.before !== null ? `margin-top: ${pt(block.before)}` : "",
            block.after !== null ? `margin-bottom: ${pt(block.after)}` : "",
          ]
            .filter(Boolean)
            .join("; ");
          return `<p${attr}${css ? ` style="${css}"` : ""}>${block.inline}</p>`;
        }
        case "rule":
          return `<hr class="md-html-hr"${attr}>`;
        case "break":
          return top ? `<div class="${PAGE_BREAK_CLASS}"${attr}></div>` : "";
        case "spacer":
          return `<div class="md-html-spacer"${attr} style="height: ${pt(block.height)}"></div>`;
        case "keep":
          return `<div class="md-html-keep"${attr} style="break-inside: avoid">${htmlBlocksHtml(block.blocks, "", false)}</div>`;
      }
    })
    .join("");
}

/** 1-based line number holding `offset`, by binary search over the line starts. */
function lineAt(starts: number[], offset: number): number {
  let low = 0;
  let high = starts.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (starts[mid]! <= offset) low = mid;
    else high = mid - 1;
  }
  return low + 1;
}

function lineStarts(source: string): number[] {
  const starts = [0];
  for (let index = source.indexOf("\n"); index !== -1; index = source.indexOf("\n", index + 1)) {
    starts.push(index + 1);
  }
  return starts;
}

/** One render. Every setting lives on the instance, so nothing carries over to the next render. */
class Render {
  private readonly lineIndex: number[] | null;
  private suppressLines = false;
  private readonly externalLinks: boolean;
  private readonly tableAlign: boolean;
  private readonly tableWidths: boolean;
  private readonly tableScroll: boolean;
  private readonly fragmentLinks: boolean;
  private readonly diagrams: ReadonlySet<DiagramLanguage>;
  private readonly recipeMark: "1" | "plain" | null;
  private readonly mathMarked: boolean;
  private readonly htmlAllowed: boolean;
  private readonly images: ImageLookup | null;
  private readonly linkLookup: LinkLookup | null;
  private readonly docHref: DocHref | null;
  private readonly missingLinks: "off" | "pending" | "unresolved" | "unchecked";
  private readonly unaskedLinks: ReadonlySet<string> | null;
  private linkIndex: Map<number, LinkRef> | null = null;

  // Raw inline tags opened in the container being rendered, and the name of
  // an inline `script` or `style` whose contents are being dropped.
  private openInline: Array<{ name: string; emit: string }> = [];
  private droppingInline = "";

  // Footnotes: each defined label's number (by first reference), its
  // definition, and how many references to it have been written. Keyed in a
  // Map, never an object. The label itself is written nowhere.
  private readonly footnoteNumbers = new Map<string, number>();
  private footnoteDefinitions = new Map<string, SyntaxNode>();
  private readonly footnoteRefsWritten = new Map<number, number>();

  readonly result: Omit<RenderResult, "html" | "anchorKey"> = { math: 0, diagrams: [], recipes: 0, images: [] };

  constructor(
    private readonly doc: string,
    options: RenderOptions,
  ) {
    this.lineIndex = options.lineAttribute ? lineStarts(doc) : null;
    this.externalLinks = options.externalLinks === true;
    this.tableAlign = options.tableAlign === true;
    this.tableWidths = options.tableWidths === true;
    this.tableScroll = options.tableScroll === true;
    this.fragmentLinks = options.fragmentLinks === true;
    const diagrams: readonly DiagramLanguage[] =
      options.diagrams === true ? DIAGRAM_LANGUAGES : typeof options.diagrams === "object" ? options.diagrams : [];
    this.diagrams = new Set(diagrams.filter((lang) => (DIAGRAM_LANGUAGES as readonly string[]).includes(lang)));
    this.recipeMark = options.recipes === true ? "1" : options.recipes === "plain" ? "plain" : null;
    this.mathMarked = options.math === true;
    this.htmlAllowed = options.allowHtml === true && sanitizeFragment("") !== null;
    this.images = options.images ?? null;
    const lookup = options.links;
    this.linkLookup = typeof lookup === "function" ? lookup : lookup && lookup.size > 0 ? lookup : null;
    this.docHref = options.docHref ?? null;
    this.missingLinks =
      options.linksPending === undefined ? "off" : options.linksPending ? "pending" : options.linksIncomplete ? "unchecked" : "unresolved";
    this.unaskedLinks = options.linksUnasked && options.linksUnasked.size > 0 ? options.linksUnasked : null;
  }

  render(top: SyntaxNode): string {
    this.collectFootnotes(top);
    const html = this.children(top) + this.footnotesSection();
    return this.htmlAllowed ? tidyPageBreaks(html) : html;
  }

  private raw(node: SyntaxNode): string {
    return this.doc.slice(node.from, node.to);
  }

  private readonly slice = (from: number, to: number): string => this.doc.slice(from, to);

  // ── Source lines ───────────────────────────────────────────────────────────

  /**
   * ` data-md-line="S" data-md-line-end="E"` for a block element, or nothing
   * when attribution is off. Both ends are written so a view can place a
   * position inside a tall block without guessing where the block ends.
   * `to - 1` because a block's end offset can sit on the line break that
   * ends it, which is already the next line.
   */
  private lineAttr(node: SyntaxNode): string {
    const lines = this.lines;
    if (!lines) return "";
    const start = lineAt(lines, node.from);
    const end = lineAt(lines, Math.max(node.from, node.to - 1));
    return ` data-md-line="${start}" data-md-line-end="${end}"`;
  }

  /** The line starts while attribution is on and not held back, else null. */
  private get lines(): number[] | null {
    return this.suppressLines ? null : this.lineIndex;
  }

  private taskAttr(offset: number): string {
    const lines = this.lines;
    return lines ? ` data-md-task="${lineAt(lines, offset)}"` : "";
  }

  // ── Children ───────────────────────────────────────────────────────────────

  /**
   * `node`'s children between `from` and `to`, with every gap no child covers
   * filled by the escaped source. Most inline content (the word between two
   * `**` marks) has no node of its own: it is a gap between marks.
   */
  private children(node: SyntaxNode, from = node.from, to = node.to): string {
    if (!this.htmlAllowed) return this.childrenRun(node, from, to);
    // Raw inline tags opened in this container close with it, so the output
    // is always well formed. A dropped `script`'s contents run on through
    // emphasis and links, but never past a block.
    const savedOpen = this.openInline;
    const savedDropping = this.droppingInline;
    const block = !INLINE_CONTAINERS.has(node.name);
    this.openInline = [];
    if (block) this.droppingInline = "";
    try {
      const html = this.childrenRun(node, from, to);
      return (
        html +
        this.openInline
          .map((open) => `</${open.emit}>`)
          .reverse()
          .join("")
      );
    } finally {
      this.openInline = savedOpen;
      if (block) this.droppingInline = savedDropping;
    }
  }

  private childrenRun(node: SyntaxNode, from: number, to: number): string {
    const doc = this.doc;
    let out = "";
    let cursor = from;
    let child = node.firstChild;
    while (child && child.to <= from) child = child.nextSibling;
    while (child && child.from < to) {
      const wiki = !this.droppingInline && child.from - 1 >= cursor && child.to < to ? this.wikiLinkHtml(child) : null;
      if (wiki !== null) {
        // `[[Name]]`: the outer brackets are plain text around a shortcut link, so the link takes them with it.
        out += escapeHtml(doc.slice(cursor, child.from - 1)) + wiki;
        cursor = child.to + 1;
        child = child.nextSibling;
        continue;
      }
      if (child.from > cursor && !this.droppingInline) {
        out += escapeHtml(doc.slice(cursor, child.from));
      }
      const section = !this.droppingInline && this.htmlAllowed && child.name === "HTMLBlock" ? this.detailsSectionAt(child) : null;
      if (section) {
        // A collapsible section: the opener's block, the Markdown between it and its closer, and the closer.
        out += this.detailsHtml(node, child, section);
        cursor = section.closer.to;
        child = section.closer.nextSibling;
        continue;
      }
      if (this.droppingInline) {
        const probed = child.name === "HTMLTag" ? probeTag(this.raw(child)) : null;
        if (probed?.kind === "close" && probed.tag === this.droppingInline) this.droppingInline = "";
      } else {
        out += this.node(child);
      }
      cursor = child.to;
      if (MARKS_EAT_ONE_TRAILING_SPACE.has(child.name) && doc[cursor] === " ") cursor += 1;
      child = child.nextSibling;
    }
    if (cursor < to && !this.droppingInline) {
      out += escapeHtml(doc.slice(cursor, to));
    }
    return out;
  }

  // ── Collapsible sections ───────────────────────────────────────────────────
  // `<details>` and `<summary>`, under `allowHtml` only. An HTML block that
  // opens a section (`<details>` plus at most one `<summary>...</summary>`)
  // pairs with a later sibling block that is exactly `</details>`, and the
  // Markdown between them is the body. The opener and the summary's content
  // go through the allowlist. The only thing read off the tag is whether
  // `open` is present; the fixed class and that bare attribute are written
  // here. An opener with no closer, or a stray closer, is an ordinary block
  // under the allowlist: its tags dropped, its text kept.

  private detailsBlockOf(node: SyntaxNode): DetailsBlock | null {
    const raw = this.raw(node).replace(HTML_COMMENT_RE, "");
    return !raw.includes("<!--") && mayBeDetailsBlock(raw) ? readDetailsBlock(raw) : null;
  }

  private detailsSectionAt(opener: SyntaxNode): DetailsSection | null {
    const block = this.detailsBlockOf(opener);
    if (!block || block.kind === "close") return null;
    if (block.kind === "whole") return { block, closer: opener };
    let depth = 0;
    for (let sibling = opener.nextSibling; sibling; sibling = sibling.nextSibling) {
      if (sibling.name !== "HTMLBlock") continue;
      const part = this.detailsBlockOf(sibling);
      if (part?.kind === "open") {
        depth += 1;
      } else if (part?.kind === "close") {
        if (depth === 0) return { block, closer: sibling };
        depth -= 1;
      }
    }
    return null;
  }

  private detailsHtml(parent: SyntaxNode, opener: SyntaxNode, section: DetailsSection): string {
    const { block, closer } = section;
    // No summary, or one that shows nothing once sanitized, gets the fixed label.
    const written =
      block.summary === null || !hasContent(block.summary) ? "" : block.summary.map(inlineNodeHtml).join("").replace(EDGE_HTML_SPACE_RE, "");
    const summary = written || "Details";
    const leading = htmlBlocksHtml(fragmentBlocks(block.body, ""), "", false);
    const body = closer === opener ? "" : this.children(parent, opener.to, closer.from);
    return `<details class="md-details"${block.open ? " open" : ""}${this.lineAttr(opener)}><summary>${summary}</summary>${leading}${body}</details>`;
  }

  // ── Callouts ───────────────────────────────────────────────────────────────

  /**
   * A callout: the quote with a title line built from the closed set (the
   * label, a fixed class and a fixed icon path), then its content without
   * the marker line. Nothing from the document reaches the class, the label
   * or the icon.
   */
  private alertHtml(node: SyntaxNode, marker: AlertMarker): string {
    const { type, paragraph } = marker;
    const icon = `<svg class="md-alert-icon" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false"><path fill="currentColor" d="${ALERT_ICONS[type]}"/></svg>`;
    const title = `<p class="md-alert-title">${icon}${ALERT_LABELS[type]}</p>`;
    // The rest of the marker's paragraph: a line that continues it.
    const rest = marker.to < paragraph.to ? this.children(paragraph, marker.to + 1, paragraph.to).replace(/^\s+/, "") : "";
    const restHtml = rest ? `<p${this.lineAttr(paragraph)}>${rest}</p>` : "";
    return `<blockquote class="md-alert md-alert-${type}"${this.lineAttr(node)}>${title}${restHtml}${this.children(node, paragraph.to)}</blockquote>`;
  }

  // ── Footnotes ──────────────────────────────────────────────────────────────
  // Numbered by first reference. A reference is a superscript number, a
  // definition is drawn nowhere in place, and the defined, referenced ones
  // are listed at the end with links back. Every attribute is one of this
  // render's integers (`data-fn`, `data-fn-ref`, `data-fn-def`,
  // `data-fn-back`) and there is no `id`, so a view follows them by position.
  // A reference with no definition stays its literal text, and a definition
  // nobody references is not shown.

  private collectFootnotes(top: SyntaxNode): void {
    const inventory = footnoteInventory(this.doc, top);
    this.footnoteDefinitions = inventory.definitions;
    inventory.order.forEach((label, index) => this.footnoteNumbers.set(label, index + 1));
  }

  /** Whether a link holds a reference to a defined footnote, which unmakes the link: links do not nest. */
  private containsDefinedFootnote(link: SyntaxNode): boolean {
    if (!this.footnoteNumbers.size) return false;
    const cursor = link.cursor();
    while (cursor.next() && cursor.from < link.to) {
      if (cursor.name === "FootnoteReference" && this.footnoteNumbers.has(footnoteLabelOf(this.doc, cursor.node))) return true;
    }
    return false;
  }

  private footnoteReferenceHtml(node: SyntaxNode): string {
    const number = this.footnoteNumbers.get(footnoteLabelOf(this.doc, node));
    if (!number) return escapeHtml(this.raw(node));
    const nth = (this.footnoteRefsWritten.get(number) ?? 0) + 1;
    this.footnoteRefsWritten.set(number, nth);
    return `<sup class="md-fn-ref"><a href="#" data-fn="${number}" data-fn-ref="${nth}" aria-label="Footnote ${number}">${number}</a></sup>`;
  }

  /** The list of footnotes at the end of a render, or nothing. */
  private footnotesSection(): string {
    if (!this.footnoteNumbers.size) return "";
    // The list sits at the end, away from its source lines, so its blocks carry no source line.
    const saved = this.suppressLines;
    this.suppressLines = true;
    try {
      const items = [...this.footnoteNumbers]
        .map(([label, number]) => {
          const definition = this.footnoteDefinitions.get(label)!;
          const content = this.children(definition).trim();
          const refs = this.footnoteRefsWritten.get(number) ?? 0;
          const backs = Array.from({ length: refs }, (_, index) => {
            const nth = index + 1;
            const suffix = nth > 1 ? `<sup>${nth}</sup>` : "";
            return ` <a href="#" class="md-fn-back" data-fn-back="${number}" data-fn-ref="${nth}" aria-label="Back to reference ${number}${nth > 1 ? `-${nth}` : ""}">↩${suffix}</a>`;
          }).join("");
          const body = content.endsWith("</p>") ? `${content.slice(0, -4)}${backs}</p>` : `${content}${backs ? `<p>${backs.trim()}</p>` : ""}`;
          return `<li data-fn-def="${number}">${body}</li>`;
        })
        .join("");
      return `<div class="md-footnotes" role="doc-endnotes"><p class="md-footnotes-title">Footnotes</p><ol>${items}</ol></div>`;
    } finally {
      this.suppressLines = saved;
    }
  }

  // ── Page breaks and raw HTML ───────────────────────────────────────────────

  /**
   * One page break, however the document spelled it. A fixed class and the
   * source-line integers, no document text. Only at the top level: nested,
   * it draws nothing.
   */
  private pageBreakHtml(node: SyntaxNode): string {
    return node.parent?.name === "Document" ? `<div class="${PAGE_BREAK_CLASS}"${this.lineAttr(node)}></div>` : "";
  }

  /** A raw HTML block under `allowHtml`, or null to fall back to the escaped source (an unclosed comment). */
  private htmlBlockHtml(node: SyntaxNode): string | null {
    const shown = this.raw(node).replace(HTML_COMMENT_RE, "");
    if (shown.includes("<!--")) return null;
    const dom = sanitizeFragment(shown);
    if (!dom) return null;
    return htmlBlocksHtml(fragmentBlocks(Array.from(dom.childNodes), ""), this.lineAttr(node), node.parent?.name === "Document");
  }

  /** One raw inline tag under `allowHtml`: an allowed one as its canonical tag, anything else as nothing. */
  private inlineTagHtml(node: SyntaxNode): string | null {
    const raw = this.raw(node);
    const probed = probeTag(raw);
    if (probed?.kind === "open" && CONTENT_DROPPED_TAGS.has(probed.tag)) {
      this.droppingInline = probed.tag;
      return "";
    }
    if (probed?.kind === "open" && !sanitizeFragment("")) return null;
    const tag = tagToken(raw);
    if (!tag) return "";
    if (tag.form === "void") return "<br>";
    if (tag.form === "open") {
      const emit = tag.tag === "u" || tag.tag === "sup" || tag.tag === "sub" ? tag.tag : "span";
      this.openInline.push({ name: tag.tag, emit });
      return openTag(emit, inlineStyle(tag.style));
    }
    for (let depth = this.openInline.length - 1; depth >= 0; depth--) {
      if (this.openInline[depth]!.name === tag.tag) {
        const closed = this.openInline.splice(depth);
        return closed
          .map((open) => `</${open.emit}>`)
          .reverse()
          .join("");
      }
    }
    return "";
  }

  /**
   * A comment at the start of a line, which may span several. The block ends
   * at the end of the line holding the closing `-->`, so `<!-- note --> more`
   * carries ` more` with it: that tail stays, escaped, as its own paragraph.
   *
   * An unclosed `<!--` stays visible, as escaped text. Read strictly it
   * would hide everything to the end of the document, and one missing `-->`
   * blanking the rest of a page reads as lost work, not as a slip the author
   * can see and fix.
   */
  private commentBlockHtml(node: SyntaxNode): string {
    const raw = this.raw(node);
    if (!CLOSED_COMMENT_START_RE.test(raw)) return escapeHtml(raw);
    const tail = raw.replace(HTML_COMMENT_RE, "").trim();
    return tail ? `<p${this.lineAttr(node)}>${escapeHtml(tail)}</p>` : "";
  }

  // ── Lists ──────────────────────────────────────────────────────────────────

  /**
   * ` start="N"` for an ordered list whose first item is not numbered 1, so
   * a list written from 3 is read from 3. The value is an integer parsed
   * from the digits of the first marker, never the marker's text.
   */
  private listStartAttr(list: SyntaxNode): string {
    const mark = list.getChild("ListItem")?.getChild("ListMark");
    const digits = mark ? /^\d{1,9}/.exec(this.raw(mark)) : null;
    const start = digits ? Number.parseInt(digits[0], 10) : 1;
    return start === 1 ? "" : ` start="${start}"`;
  }

  // ── Task boxes ─────────────────────────────────────────────────────────────

  /**
   * A task item's checkbox. Always `disabled` as written. With
   * `lineAttribute` it also carries `data-md-task`, the source line of its
   * marker: an integer from offsets. A view that lets a reader tick boxes
   * enables it and hands the line to `taskToggleChange`.
   */
  private taskMarkerHtml(node: SyntaxNode): string {
    const checked = /x/i.test(this.raw(node));
    return `<input type="checkbox" disabled${this.taskAttr(node.from)}${checked ? " checked" : ""}>`;
  }

  // ── Math, code, diagrams, recipes ──────────────────────────────────────────

  /** A math node's text as written: delimiters included, quote marks blanked. */
  private mathSourceAsWritten(node: SyntaxNode): string {
    const inner = rawMathSourceOf(this.doc, node);
    if (node.name === "FencedCode") return inner;
    const marks = node.getChildren(node.name === "InlineMath" ? "InlineMathMark" : "MathBlockMark");
    const first = marks[0];
    const last = marks[marks.length - 1];
    const open = first ? this.raw(first) : "";
    const close = marks.length > 1 && last ? this.raw(last) : "";
    return open + inner + close;
  }

  /**
   * Math. Under the `math` option it is a placeholder: a fixed element whose
   * `data-math` is one of a closed set (`inline`, `display`, `fence`) and
   * whose content is the source as escaped text. Drawing it is a later,
   * separate step, and until then, or if that fails, a reader sees the
   * source. Without the option math is its literal source, never Markdown,
   * so `_` and `*` inside it stay characters.
   */
  private mathHtml(node: SyntaxNode): string {
    const text = escapeHtml(this.mathSourceAsWritten(node));
    const block = node.name !== "InlineMath";
    if (!this.mathMarked) {
      if (node.name === "FencedCode") return this.fencedCodeHtml(node);
      return block ? `<p${this.lineAttr(node)}>${text}</p>` : text;
    }
    this.result.math += 1;
    if (!block) return `<span class="md-math" data-math="inline">${text}</span>`;
    const kind = node.name === "FencedCode" ? "fence" : "display";
    return `<div class="md-math md-math-block" data-math="${kind}"${this.lineAttr(node)}>${text}</div>`;
  }

  private fencedCodeHtml(node: SyntaxNode): string {
    const inner = this.children(node).replace(/^\n/, "").replace(/\n$/, "");
    return `<pre${this.lineAttr(node)}${this.diagramAttr(node)}${this.recipeAttr(node)}><code>${inner}</code></pre>`;
  }

  /**
   * A fixed ` data-recipe` on a fence whose info string is exactly
   * `mica-recipe`, when the render asked for it. A literal, never the
   * document's text. The code stays the escaped text it always was.
   */
  private recipeAttr(node: SyntaxNode): string {
    if (!this.recipeMark || node.name !== "FencedCode") return "";
    if (fenceInfoOf(this.doc, node).trim() !== RECIPE_FENCE_INFO) return "";
    this.result.recipes += 1;
    return ` data-recipe="${this.recipeMark}"`;
  }

  /**
   * ` data-diagram="mermaid"` on a fence whose info string names a diagram
   * language, when the render asked for it. The value is one of a closed set,
   * never the document's text. The fence's source stays escaped text, so the
   * attribute is only a marker for a later step that draws.
   */
  private diagramAttr(node: SyntaxNode): string {
    if (!this.diagrams.size || node.name !== "FencedCode") return "";
    const lang = diagramLanguageOf(fenceInfoOf(this.doc, node));
    if (!lang || !this.diagrams.has(lang)) return "";
    if (!this.result.diagrams.includes(lang)) this.result.diagrams.push(lang);
    return ` data-diagram="${lang}"`;
  }

  // ── Links and images ───────────────────────────────────────────────────────

  private externalLinkAttrs(): string {
    return this.externalLinks ? ' target="_blank" rel="noopener noreferrer"' : "";
  }

  /**
   * A bare link: an unbracketed `https://example.com`, `www.example.com` or
   * `name@example.com`, or the angle-bracket form, whose brackets are not
   * shown.
   *
   * Only `http` and `https` become an anchor. Anything else is escaped plain
   * text, exactly the characters the author typed. Guessing a scheme
   * (`mailto:` for an address, `https://` for a `www.` host) would invent a
   * destination the document never stated.
   */
  private bareUrlHtml(node: SyntaxNode): string {
    const raw = this.raw(node);
    // One escape serves both places: it cannot leave the attribute, and it cannot add markup to the text.
    const escaped = escapeHtml(raw);
    return SAFE_HREF_RE.test(raw) ? `<a href="${escaped}"${this.externalLinkAttrs()}>${escaped}</a>` : escaped;
  }

  /**
   * `![alt](src)`: an `<img>` when the host answers with an address that
   * passes `isSafeImageSrc`, its alt text otherwise.
   *
   * `referrerpolicy="no-referrer"` is set on every image: the page's own
   * address may name the document, and whoever serves the image has no
   * business learning it.
   */
  private imageHtml(node: SyntaxNode): string {
    const marks = node.getChildren("LinkMark");
    const urlNode = node.getChild("URL");
    // The alt text is the literal source between `![` and `]`, taken raw because an attribute holds text, not markup.
    const alt = marks.length >= 2 ? this.doc.slice(marks[0]!.to, marks[1]!.from) : "";
    const src = urlNode ? bareDestination(this.raw(urlNode)) : "";
    if (!src) return escapeHtml(alt);
    if (!this.result.images.includes(src)) this.result.images.push(src);
    const lookup = this.images;
    const answer = lookup === null ? null : typeof lookup === "function" ? lookup(src) : lookup.get(src);
    if (!isSafeImageSrc(answer)) return escapeHtml(alt);
    // Both values are escaped before they are placed, and the address has passed the check above.
    return `<img src="${escapeHtml(answer)}" alt="${escapeHtml(alt)}" referrerpolicy="no-referrer" loading="lazy" class="markdown-image">`;
  }

  /** Whether this render draws path and wiki links from the host's answers at all. */
  private get tracksLinks(): boolean {
    return this.linkLookup !== null || this.missingLinks !== "off";
  }

  /** The link `@micadocs/core` finds over exactly `[from, to)`, or undefined. */
  private linkOver(from: number, to: number): LinkRef | undefined {
    this.linkIndex ??= linksByStart(this.doc);
    const link = this.linkIndex.get(from);
    return link && link.end === to ? link : undefined;
  }

  private answerFor(link: LinkRef): LinkResolution | undefined {
    const lookup = this.linkLookup;
    if (lookup === null || link.key === null) return undefined;
    return (typeof lookup === "function" ? lookup(link) : lookup.get(link.key)) ?? undefined;
  }

  /**
   * A link the host answered for. Resolved: an anchor whose address is the
   * host's, checked (`docHref`, `isSafeHostUrl`), or the inert `#`, with the
   * document's id and checked fragment as data for a click handler. Broken,
   * ambiguous or outside the folder: a span with a fixed title, never an
   * anchor. Anything else: not a link, just its label. `labelHtml` is already
   * escaped.
   */
  private resolvedLinkHtml(answer: LinkResolution, labelHtml: string): string {
    const status = answer.status;
    if ((status === "resolved" || status === "section_unknown") && typeof answer.docId === "string" && answer.docId !== "") {
      const unknown = status === "section_unknown";
      const fragment = unknown ? null : safeFragment(answer.fragment);
      const built = this.docHref ? this.docHref(answer.docId, fragment) : null;
      const href = isSafeHostUrl(built) ? built : "#";
      const id = escapeHtml(answer.docId);
      if (unknown) {
        // The target has no such section: a link to the document itself, with a fixed title.
        return `<a href="${escapeHtml(href)}" class="doc-chip-reading section-unknown" title="${escapeHtml(LINK_TITLES.sectionUnknown)}" data-doc-id="${id}">${labelHtml}</a>`;
      }
      const fragmentAttr = fragment === null ? "" : ` data-doc-fragment="${escapeHtml(fragment)}"`;
      return `<a href="${escapeHtml(href)}" class="doc-chip-reading" data-doc-id="${id}"${fragmentAttr}>${labelHtml}</a>`;
    }
    if (status === "broken" || status === "ambiguous" || status === "outside") {
      return `<span class="link-unresolved" title="${escapeHtml(LINK_TITLES[status])}">${labelHtml}</span>`;
    }
    return labelHtml;
  }

  /**
   * A path or wiki link the host has no answer for, when the render tracks
   * answers: pending, an anchor that goes nowhere until the host learns its
   * target; or, once the answers are final, a span with a fixed title. Null
   * when the render tracks nothing: a wiki link then reads as written and a
   * path link is the inert anchor every address outside `http` and `https` is.
   *
   * `key` is author text. It reaches only `data-link-key`, escaped. The
   * `href` is the literal `#`, never built from the key.
   */
  private missingLinkHtml(key: string, labelHtml: string): string | null {
    switch (this.missingLinks) {
      case "pending":
        return `<a href="#" class="link-pending" aria-disabled="true" aria-busy="true" data-link-key="${escapeHtml(key)}" title="${escapeHtml(LINK_TITLES.pending)}">${labelHtml}</a>`;
      case "unresolved": {
        // A key the host was never asked about says so; every other one was looked for and not found.
        const title = this.unaskedLinks?.has(key) ? LINK_TITLES.unchecked : LINK_TITLES.broken;
        return `<span class="link-unresolved" title="${escapeHtml(title)}">${labelHtml}</span>`;
      }
      case "unchecked":
        return `<span class="link-unresolved" title="${escapeHtml(LINK_TITLES.unchecked)}">${labelHtml}</span>`;
      default:
        return null;
    }
  }

  /**
   * `[[Name]]` or `[[Name#Heading|alias]]` drawn from the host's answer, or
   * null, and the link reads as written with its brackets: when the node is
   * not a wiki link, or it has no answer and the render tracks none.
   *
   * The parser reads `[[Name]]` as a shortcut link over `[Name]` with the
   * outer brackets left as text, so the wiki link `@micadocs/core` finds
   * starts one character before the node and ends one after.
   */
  private wikiLinkHtml(node: SyntaxNode): string | null {
    if (!this.tracksLinks || node.name !== "Link") return null;
    if (node.getChildren("LinkMark").length !== 2 || node.getChild("URL") || node.getChild("LinkLabel")) return null;
    const link = this.linkOver(node.from - 1, node.to + 1);
    if (!link || link.kind !== "wiki" || link.key === null) return null;
    const labelHtml = escapeHtml(wikiLinkLabel(link.raw));
    const answer = this.answerFor(link);
    return answer === undefined ? this.missingLinkHtml(link.key, labelHtml) : this.resolvedLinkHtml(answer, labelHtml);
  }

  private linkHtml(node: SyntaxNode): string {
    const doc = this.doc;
    const marks = node.getChildren("LinkMark");
    const urlNode = node.getChild("URL");
    const [openMark, closeMark] = marks;
    if (!openMark || !closeMark) {
      // Partial link syntax: shown literally, not guessed at.
      return escapeHtml(this.raw(node));
    }
    const label = this.children(node, openMark.to, closeMark.from);
    // The destination without the angle brackets it may be written in. It passes the same checks below either way.
    const href = urlNode ? bareDestination(this.raw(urlNode)) : "";
    if (!href && marks.length === 2) {
      // A reference-style `[text]` or `[text][ref]`: reference definitions are not resolved, so it reads as written.
      const reference = node.getChild("LinkLabel");
      return `[${label}]${reference ? escapeHtml(this.raw(reference)) : ""}`;
    }
    if (!href) return label;
    if (this.containsDefinedFootnote(node)) {
      // A defined `[^1]` counts as a link and links do not nest, so
      // `[text[^1]](url)` is no link: its brackets read as written, the
      // footnote is drawn and the address is a bare link.
      const tail = urlNode
        ? `${escapeHtml(doc.slice(closeMark.from, urlNode.from))}${this.bareUrlHtml(urlNode)}${escapeHtml(doc.slice(urlNode.to, node.to))}`
        : escapeHtml(doc.slice(closeMark.from, node.to));
      return `[${label}${tail}`;
    }
    if (isHostIdLink(href)) {
      // A link by a host's own document id can be followed only by that host: drawn as text, with no address.
      return `<span class="link-unresolved" title="${escapeHtml(LINK_TITLES.needsHost)}">${label}</span>`;
    }
    if (this.fragmentLinks && SAFE_FRAGMENT_HREF_RE.test(href)) {
      // Same document: never a new tab, which would open a second copy of it.
      return `<a href="${escapeHtml(href)}" class="section-link-reading">${label}</a>`;
    }
    const link = this.tracksLinks ? this.linkOver(node.from, node.to) : undefined;
    if (link && link.kind === "path" && link.key !== null) {
      // A relative path: drawn from the host's answer alone, or as a link still waiting for one.
      const answer = this.answerFor(link);
      if (answer !== undefined) return this.resolvedLinkHtml(answer, label);
      const missing = this.missingLinkHtml(link.key, label);
      if (missing !== null) return missing;
    }
    const safeHref = SAFE_HREF_RE.test(href) ? href : "#";
    return `<a href="${escapeHtml(safeHref)}"${safeHref === "#" ? "" : this.externalLinkAttrs()}>${label}</a>`;
  }

  /**
   * A link reference definition, `[ref]: https://example.com "Title"`.
   * Reference links are not resolved: `[text][ref]` reads as written, so its
   * definition does too, as a paragraph, and a reader can still see where
   * the reference points. Every character is kept and escaped. The
   * destination is drawn as any bare address is: an anchor only when it is
   * `http` or `https`.
   */
  private linkReferenceHtml(node: SyntaxNode): string {
    const doc = this.doc;
    let out = "";
    let cursor = node.from;
    for (let child = node.firstChild; child; child = child.nextSibling) {
      // The quote mark of a continuation line belongs to the quote, not to the definition.
      if (child.name !== "URL" && child.name !== "QuoteMark") continue;
      out += escapeHtml(doc.slice(cursor, child.from));
      if (child.name === "URL") out += this.bareUrlHtml(child);
      cursor = child.to;
    }
    out += escapeHtml(doc.slice(cursor, node.to));
    return `<p${this.lineAttr(node)}>${out}</p>`;
  }

  // ── Tables ─────────────────────────────────────────────────────────────────

  /** A row's cells, rendered. The boundaries come from `tableCellSpans`, so an empty cell is an empty string. */
  private tableRowCells(node: SyntaxNode): string[] {
    return tableCellSpans(this.slice, node).map(({ from, to }) => this.cellTaskHtml(node, from, to) ?? this.children(node, from, to).trim());
  }

  /**
   * A table cell that starts with a box (`CELL_TASK_RE`): the same disabled
   * checkbox a list item gets, with `data-md-task` (the row's source line)
   * only under `lineAttribute`, then the rest of the cell as it would have
   * been. A view takes the column from the enclosing cell's `data-md-cell`.
   * Null, and the cell is rendered as usual, when it has no box or when a
   * node of the cell's inline content straddles the box's end: the bracket
   * is then part of something else.
   */
  private cellTaskHtml(row: SyntaxNode, from: number, to: number): string | null {
    const span = this.doc.slice(from, to);
    const start = from + (span.length - span.trimStart().length);
    const checked = cellTaskState(this.doc.slice(start, to));
    if (checked === null) return null;
    const boxEnd = start + 3;
    let content: SyntaxNode | null = row.firstChild;
    while (content && !(content.name === "TableCell" && content.from <= start && content.to >= boxEnd)) {
      content = content.nextSibling;
    }
    if (!content) return null;
    for (let child = content.firstChild; child; child = child.nextSibling) {
      if (child.from < boxEnd && child.to > boxEnd) return null;
    }
    const rest = this.children(content, boxEnd, content.to).trim();
    return `<input type="checkbox" disabled${this.taskAttr(row.from)}${checked ? " checked" : ""}>${rest ? ` ${rest}` : ""}`;
  }

  /**
   * Each column's alignment from the delimiter row's colons: both ends is
   * center, the end only is right, the start only is left, neither is
   * unstated. One of three literals or null, chosen by matching `-`, `:` and
   * white space, so no document text reaches the `class` built from it.
   */
  private tableColumnAligns(table: SyntaxNode): ColumnAlign[] {
    const delimiterRow = table.getChild("TableDelimiter");
    if (!delimiterRow) return [];
    return delimiterRowCellSpans(this.slice, delimiterRow).map(({ from, to }) => {
      const spec = this.doc.slice(from, to).trim();
      const leading = spec.startsWith(":");
      const trailing = spec.endsWith(":");
      if (leading && trailing) return "center";
      if (trailing) return "right";
      return leading ? "left" : null;
    });
  }

  private tableRowHtml(node: SyntaxNode, cellTag: "th" | "td", columns: number, aligns: ColumnAlign[]): string {
    const cells = this.tableRowCells(node);
    while (cells.length < columns) cells.push("");
    // A row's source line and each cell's column, as integers, so a view can tell which cell a selection is in.
    const lines = this.lines;
    const rowAttr = lines ? ` data-md-row="${lineAt(lines, node.from)}"` : "";
    const body = cells
      .map((cell, index) => {
        const align = aligns[index];
        const cellAttr = lines ? ` data-md-cell="${index}"` : "";
        return `<${cellTag}${align ? ` class="align-${align}"` : ""}${cellAttr}>${cell}</${cellTag}>`;
      })
      .join("");
    return `<tr${rowAttr}>${body}</tr>`;
  }

  private tableHtml(node: SyntaxNode): string {
    const header = node.getChild("TableHeader");
    const rows = node.getChildren("TableRow");
    // A short row is padded out to the header's column count; with no header,
    // to the widest row. A row with more cells keeps them: content is never
    // dropped.
    const columns = header ? this.tableRowCells(header).length : rows.reduce((max, row) => Math.max(max, this.tableRowCells(row).length), 0);
    const aligns = this.tableAlign ? this.tableColumnAligns(node) : [];
    const head = header ? `<thead>${this.tableRowHtml(header, "th", columns, aligns)}</thead>` : "";
    const body = rows.length ? `<tbody>${rows.map((row) => this.tableRowHtml(row, "td", columns, aligns)).join("")}</tbody>` : "";
    const sizing = this.tableWidths ? this.tableWidthsHtml(node) : { attr: "", colgroup: "" };
    if (this.tableScroll) {
      // The wrapper is the block and carries the source lines; the table scrolls inside it.
      return `<div class="md-table-scroll"${this.lineAttr(node)}><table${sizing.attr}>${sizing.colgroup}${head}${body}</table></div>`;
    }
    return `<table${this.lineAttr(node)}${sizing.attr}>${sizing.colgroup}${head}${body}</table>`;
  }

  /**
   * The column widths a delimiter row states, as `class="md-col-widths"` and
   * one `<col>` width per column in percent of the table. Nothing for a row
   * that states none. The only things written into these `style` attributes
   * are numbers computed here from counts of `-` and `:`.
   */
  private tableWidthsHtml(table: SyntaxNode): { attr: string; colgroup: string } {
    const delimiter = table.getChild("TableDelimiter");
    const slice = this.slice;
    const header = table.getChild("TableHeader");
    const rows = header ? [header, ...table.getChildren("TableRow")] : table.getChildren("TableRow");
    const units = delimiter
      ? columnWidthUnits(
          delimiterRowCellSpans(slice, delimiter).map((span) => parseColumnSpec(slice(span.from, span.to))),
          rows.map((row) => tableCellSpans(slice, row).map((span) => slice(span.from, span.to))),
        )
      : null;
    if (!units) return { attr: "", colgroup: "" };
    const total = units.reduce((sum, n) => sum + n, 0);
    const pct = (n: number): string => String(Math.round(n * 1000) / 1000);
    return {
      attr: ' class="md-col-widths"',
      colgroup: `<colgroup>${units.map((n) => `<col style="width:${pct((n / total) * 100)}%">`).join("")}</colgroup>`,
    };
  }

  // ── One node ───────────────────────────────────────────────────────────────

  private node(node: SyntaxNode): string {
    const doc = this.doc;
    const headingLevel = HEADING_LEVELS[node.name];
    if (headingLevel) {
      return `<h${headingLevel}${this.lineAttr(node)}>${this.children(node)}</h${headingLevel}>`;
    }
    if (node.name === "URL" && node.parent?.name !== "Link" && node.parent?.name !== "Image") {
      return this.bareUrlHtml(node);
    }
    if (node.name === "Autolink") {
      const url = node.getChild("URL");
      return url ? this.bareUrlHtml(url) : escapeHtml(this.raw(node));
    }
    if (WRITTEN_MARKS.has(node.name)) return escapeHtml(this.raw(node));
    if (node.name.endsWith("Mark") || SILENT_NODES.has(node.name)) return "";
    if (node.name === "TaskMarker") return this.taskMarkerHtml(node);
    // An inline comment node is always a closed comment: drawn as nothing.
    if (node.name === "Comment") return "";
    if (node.name === "CommentBlock") return this.commentBlockHtml(node);
    if (node.name.startsWith("HTML") && this.htmlAllowed) {
      const html = node.name === "HTMLBlock" ? this.htmlBlockHtml(node) : node.name === "HTMLTag" ? this.inlineTagHtml(node) : null;
      if (html !== null) return html;
    }
    if (node.name.startsWith("HTML")) {
      // Only `<u>`, `</u>` and the forms of `<br>` pass through as they are.
      // None has room for an attribute. Any other raw HTML is escaped like
      // ordinary text, not trusted as markup. A comment inside a raw HTML
      // block is still a comment and is dropped before the escape.
      const raw = this.raw(node);
      if (/^(<\/?u>|<br\s*\/?>)$/i.test(raw)) return raw;
      return escapeHtml(node.name === "HTMLBlock" ? raw.replace(HTML_COMMENT_RE, "") : raw);
    }
    if (node.name === "Escape") {
      // A backslash escape is just the escaped character.
      return escapeHtml(this.raw(node).slice(1));
    }

    switch (node.name) {
      case "Paragraph":
        if (this.htmlAllowed && this.raw(node).trim() === PAGE_BREAK_TOKEN) return this.pageBreakHtml(node);
        return `<p${this.lineAttr(node)}>${this.children(node)}</p>`;
      case "StrongEmphasis":
        return `<strong>${this.children(node)}</strong>`;
      case "Emphasis":
        return `<em>${this.children(node)}</em>`;
      case "Strikethrough":
        return `<s>${this.children(node)}</s>`;
      case "InlineCode":
        return `<code>${this.children(node)}</code>`;
      case "InlineMath":
      case "MathBlock":
        return this.mathHtml(node);
      case "FencedCode":
        return isMathFence(doc, node) ? this.mathHtml(node) : this.fencedCodeHtml(node);
      case "CodeBlock":
        return this.fencedCodeHtml(node);
      case "Blockquote": {
        const marker = alertMarkerOf(node, this.slice);
        return marker ? this.alertHtml(node, marker) : `<blockquote${this.lineAttr(node)}>${this.children(node)}</blockquote>`;
      }
      case "FootnoteReference":
        return this.footnoteReferenceHtml(node);
      case "FootnoteDefinition":
        // Listed at the end, or not at all when nothing refers to it.
        return "";
      case "BulletList":
        return `<ul${this.lineAttr(node)}>${this.children(node)}</ul>`;
      case "OrderedList":
        return `<ol${this.listStartAttr(node)}${this.lineAttr(node)}>${this.children(node)}</ol>`;
      case "ListItem":
        return `<li${this.lineAttr(node)}>${this.children(node)}</li>`;
      case "Link":
        return this.linkHtml(node);
      case "LinkReference":
        return this.linkReferenceHtml(node);
      case "Image":
        return this.imageHtml(node);
      case "Table":
        return this.tableHtml(node);
      case "HorizontalRule":
        return `<hr${this.lineAttr(node)}>`;
      case "HardBreak":
        return "<br>";
      default:
        // A container this renderer has no case for, or a leaf such as a
        // plain text run: its children, or its source escaped.
        return node.firstChild ? this.children(node) : escapeHtml(this.raw(node));
    }
  }
}

/**
 * Render a Mica Markdown document. The result's `html` is a fragment safe to
 * place in a page as it is; the other fields say what was marked for a later
 * step, and which images the document names.
 */
export function renderMarkdown(source: string, options: RenderOptions = {}): RenderResult {
  const staged = options.markers === "placeholder" ? stagedMarkers(source) : null;
  const text = staged ? staged.text : stripMarkers(source);
  const tree = markdownParser().parse(text);
  const run = new Render(text, options);
  const html = run.render(tree.topNode);
  return { html: staged ? staged.settle(html) : html, ...run.result, anchorKey: staged ? staged.key : null };
}

/**
 * `renderMarkdown`'s HTML alone. Not for `markers: "placeholder"`: the
 * placeholders can be found only with the key `renderMarkdown` returns.
 */
export function renderMarkdownToHtml(source: string, options: RenderOptions = {}): string {
  return renderMarkdown(source, options).html;
}
