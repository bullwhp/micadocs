// SPDX-License-Identifier: MIT
/**
 * Two corrections to what the Mermaid library draws, applied around each
 * render. Neither changes the document: the journey wrap edits only the copy
 * of the source handed to the library, and the dash repair edits the
 * library's raw markup before the sanitizer sees it. The sanitizer still
 * decides what survives.
 *
 * 1. Journey labels. The library draws a journey's task and section labels
 *    as HTML inside a `<foreignObject>`, with a one-line SVG `<text>` beside
 *    it as a fallback. The sanitizer removes HTML inside SVG, which would
 *    leave only the fallback: one line, running over its box into the next.
 *    So the SVG text is asked for instead (`textPlacement: "tspan"`), and
 *    each label is broken into lines that fit its box, measured in the
 *    drawing font. The library's tspan path already splits a label on `<br>`,
 *    as text and never as markup, so the breaks are written as `<br>`.
 *
 * 2. Dotted edges that cross another edge. The library draws a dotted or
 *    dashed flowchart edge as one long inline `stroke-dasharray`. Its pass
 *    that adds a small arc where one edge crosses another then recomputes
 *    that array with the formula for a SOLID edge (`0 start length end`), so
 *    every dotted edge that crosses another comes out solid. Remove this
 *    repair once the library keeps the pattern itself.
 */
import { parseInertHtml } from "./trusted.js";

/** Measures the drawn width of a label, in CSS pixels. */
export type TextMeasurer = (text: string) => number;

/** A journey's box size: the library's defaults, and how far wrapping may grow them. */
export const JOURNEY_BOX = {
  width: 150,
  maxWidth: 240,
  widthStep: 15,
  height: 50,
  maxHeight: 66,
  /** Room left and right of a label inside its box. */
  padding: 8,
  /** The label's font size, which is also the line pitch of its tspans. */
  fontSize: 14,
  /** Lines a label may take before the boxes widen instead. */
  maxLines: 3,
} as const;

/**
 * A document's own journey sizes, from a directive or front matter, as the
 * library's parser reports them. The library applies these over the
 * configuration it is given, so labels have to be wrapped for them; the box
 * grows only along a dimension the document left alone.
 */
export interface AuthorJourneyConfig {
  width?: unknown;
  height?: unknown;
  diagramMarginX?: unknown;
}

/** The rewritten source and the box size it was wrapped for. */
export interface WrappedJourney {
  source: string;
  width: number;
  height: number;
}

const BREAK_RE = /<br\s*\/?>/i;

/**
 * A measurer backed by a canvas, for `font` (a CSS font shorthand). Where
 * there is no canvas it estimates from the character count, which still
 * wraps, only less tightly.
 */
export function canvasTextMeasurer(font: string): TextMeasurer {
  let context: CanvasRenderingContext2D | null;
  try {
    context = typeof document === "undefined" ? null : document.createElement("canvas").getContext("2d");
  } catch {
    context = null;
  }
  if (!context) return (text) => text.length * 7.2;
  context.font = font;
  const measured = context;
  return (text) => measured.measureText(text).width;
}

/** Break `text` at spaces, greedily, into lines no wider than `width`. A word too long for a line keeps a line to itself. */
export function wrapLabel(text: string, width: number, measure: TextMeasurer): string[] {
  const lines: string[] = [];
  for (const segment of text.split(BREAK_RE)) {
    let line = "";
    for (const word of segment.trim().split(/\s+/).filter(Boolean)) {
      const candidate = line ? `${line} ${word}` : word;
      if (line && measure(candidate) > width) {
        lines.push(line);
        line = word;
      } else {
        line = candidate;
      }
    }
    lines.push(line);
  }
  return lines;
}

/** A label in a journey's source: where it sits on its line, and how many task boxes it spans. */
interface JourneyLabel {
  line: number;
  start: number;
  end: number;
  text: string;
  /** 1 for a task. A section spans its tasks and the gaps between them. */
  span: number;
}

// The token shapes of the journey grammar: a section title and a task name
// are runs without `#`, `:`, `;` or a line break, and `#` starts a comment.
const SECTION_RE = /^(\s*section\s)([^#:;]+)$/i;
const TASK_RE = /^(\s*)([^#:;]+?)(\s*:[^#;]+)$/;
const KEYWORD_RE = /^\s*(?:journey\b|title\s|acctitle\s*:|accdescr\b)/i;

// The library's own directive pattern, so that a directive here is exactly
// what the library removes: it may span lines, and its closing `}%%` is
// optional, so an unclosed one loses only its first words and not the rest
// of the diagram.
const DIRECTIVE_RE = /%{2}\{\s*(?:(\w+)\s*:|(\w+))\s*(?:(\w+)|((?:(?!\}%{2}).|\r?\n)*))?\s*(?:\}%{2})?/g;

/**
 * Which lines hold no diagram text, as the library reads them: YAML front
 * matter first; then, in what follows it, every line a directive touches (a
 * directive's continuation lines can look like tasks) and `%%` comments.
 */
function configLines(lines: string[]): boolean[] {
  const skip = lines.map(() => false);
  let body = 0;
  while (body < lines.length && !lines[body]!.trim()) body++;
  if (lines[body]?.trim() === "---") {
    const close = lines.findIndex((line, i) => i > body && line.trim() === "---");
    const end = close === -1 ? lines.length - 1 : close;
    for (let i = body; i <= end; i++) skip[i] = true;
    body = end + 1;
  } else {
    body = 0;
  }
  // Where each line starts in the text after the front matter.
  const text = lines.slice(body).join("\n");
  const starts: number[] = [];
  let offset = 0;
  for (const line of lines.slice(body)) {
    starts.push(offset);
    offset += line.length + 1;
  }
  const lineAt = (position: number) => {
    let index = 0;
    while (index + 1 < starts.length && starts[index + 1]! <= position) index++;
    return index;
  };
  for (const match of text.matchAll(DIRECTIVE_RE)) {
    const first = lineAt(match.index);
    // White space the match swallowed at its end may reach into the next line without touching its text.
    const last = lineAt(match.index + Math.max(0, match[0].trimEnd().length - 1));
    for (let i = first; i <= last; i++) skip[body + i] = true;
  }
  for (let i = body; i < lines.length; i++) {
    if (/^\s*%%(?!\{)/.test(lines[i]!)) skip[i] = true;
  }
  return skip;
}

/** The labels of a journey diagram's source, or null when `source` is not a journey. */
function journeyLabels(lines: string[]): JourneyLabel[] | null {
  const skip = configLines(lines);
  // The diagram's type is on the first line that is neither blank nor configuration.
  let index = 0;
  while (index < lines.length && (skip[index] || !lines[index]!.trim())) index++;
  if (!/^\s*journey\b/i.test(lines[index] ?? "")) return null;
  const labels: JourneyLabel[] = [];
  let section: JourneyLabel | null = null;
  let inDescription = false;
  for (let i = index + 1; i < lines.length; i++) {
    const line = lines[i]!;
    if (inDescription) {
      inDescription = !line.includes("}");
      continue;
    }
    if (/^\s*accdescr\s*\{/i.test(line)) {
      inDescription = !line.includes("}");
      continue;
    }
    if (skip[i] || !line.trim() || KEYWORD_RE.test(line)) continue;
    const sectionMatch = SECTION_RE.exec(line);
    if (sectionMatch) {
      const start = sectionMatch[1]!.length;
      section = { line: i, start, end: line.length, text: sectionMatch[2]!, span: 0 };
      labels.push(section);
      continue;
    }
    const taskMatch = TASK_RE.exec(line);
    if (taskMatch && taskMatch[2]!.trim()) {
      const start = taskMatch[1]!.length;
      labels.push({ line: i, start, end: start + taskMatch[2]!.length, text: taskMatch[2]!, span: 1 });
      if (section) section.span++;
    }
  }
  return labels;
}

/** The width a label has to fit, for task boxes `width` wide with `gap` between them. */
function labelWidth(label: JourneyLabel, width: number, gap: number): number {
  const span = Math.max(1, label.span);
  // A section is as wide as its tasks and the gaps between them.
  return width * span + gap * (span - 1) - 2 * JOURNEY_BOX.padding;
}

/** A finite number from a document's configuration that is above `min` (or equal to it, when `inclusive`), or null. */
function size(value: unknown, min = 0, inclusive = false): number | null {
  const number = typeof value === "string" && value.trim() ? Number(value) : value;
  if (typeof number !== "number" || !Number.isFinite(number)) return null;
  return number > min || (inclusive && number === min) ? number : null;
}

/**
 * `source` with every journey task and section label broken into lines that
 * fit its box, and the box size that fits the longest label; null when
 * `source` is not a journey. Boxes widen, up to `maxWidth`, before a label
 * takes more than `maxLines` lines, and then grow taller, up to `maxHeight`.
 * A dimension the document sets itself (`author`) is used as given.
 */
export function wrapJourneyLabels(source: string, measure: TextMeasurer, author: AuthorJourneyConfig = {}): WrappedJourney | null {
  const lines = source.split("\n");
  const labels = journeyLabels(lines);
  if (!labels?.length) return null;
  const authorWidth = size(author.width);
  const authorHeight = size(author.height);
  const gap = size(author.diagramMarginX, 0, true) ?? 50;
  let width: number = authorWidth ?? JOURNEY_BOX.width;
  const wrapAll = () => labels.map((label) => wrapLabel(label.text, labelWidth(label, width, gap), measure));
  let wrapped = wrapAll();
  let most = Math.max(...wrapped.map((parts) => parts.length));
  while (authorWidth === null && most > JOURNEY_BOX.maxLines && width < JOURNEY_BOX.maxWidth) {
    width = Math.min(JOURNEY_BOX.maxWidth, width + JOURNEY_BOX.widthStep);
    wrapped = wrapAll();
    most = Math.max(...wrapped.map((parts) => parts.length));
  }
  // Rewrite from right to left, so that earlier offsets on a line stay valid.
  const order = labels.map((label, i) => ({ label, parts: wrapped[i]! })).sort((a, b) => b.label.start - a.label.start);
  for (const { label, parts } of order) {
    const line = lines[label.line]!;
    const trailing = /\s*$/.exec(label.text)![0];
    lines[label.line] = line.slice(0, label.start) + parts.join("<br>") + trailing + line.slice(label.end);
  }
  const height =
    authorHeight ?? Math.min(JOURNEY_BOX.maxHeight, Math.max(JOURNEY_BOX.height, most * (JOURNEY_BOX.fontSize + 2) + 12));
  return { source: lines.join("\n"), width, height };
}

const SOLID_FORMULA_RE = /stroke-dasharray\s*:\s*0\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*(?=;|$)/i;

/**
 * The library's raw SVG markup with the dotted pattern put back on every
 * dotted or dashed edge that its edge-crossing pass flattened. The pattern is
 * the library's own: 0, the start offset, pairs of 2 on and 2 off along the
 * line, then the end offset. Markup without such an edge comes back
 * unchanged and unparsed.
 */
export function restoreHoppedEdgeDashes(markup: string): string {
  if (!/edge-pattern-(?:dotted|dashed)/.test(markup) || typeof DOMParser === "undefined") return markup;
  // Parsed as HTML, as the library wrote it and as the sanitizer will read
  // it, in a document of its own: it is never applied to the page. On a
  // page with Trusted Types the string goes in through the package's policy.
  const doc = parseInertHtml(markup);
  const svg = doc.body.firstElementChild;
  if (!svg || svg.localName !== "svg") return markup;
  let changed = false;
  for (const path of Array.from(svg.querySelectorAll("path"))) {
    const classes = (path.getAttribute("class") ?? "").split(/\s+/);
    if (!classes.includes("edge-pattern-dotted") && !classes.includes("edge-pattern-dashed")) continue;
    const style = path.getAttribute("style") ?? "";
    const match = SOLID_FORMULA_RE.exec(style);
    if (!match) continue;
    const [, start, length, end] = match;
    const pairs = Math.max(0, Math.floor(Number(length) / 4));
    const pattern = ["0", start, ...Array<string>(pairs).fill("2 2"), end].join(" ");
    path.setAttribute("style", style.replace(SOLID_FORMULA_RE, `stroke-dasharray: ${pattern}`));
    changed = true;
  }
  return changed ? svg.outerHTML : markup;
}
