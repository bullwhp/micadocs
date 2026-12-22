// SPDX-License-Identifier: MIT
/**
 * A line's opening syntax (the format's placement rule 11): where a
 * comment's markers may not go.
 *
 * A marker before or inside a line's opening syntax (indentation, `>`, a
 * list marker, a task box, a heading's `#` run) unmakes the block in any
 * other renderer: `<!--mica:c:T-->## Plan` is an HTML block, not a heading.
 * A marker may not sit in a heading's closing sequence either, nor in a
 * setext underline, a thematic break or a fence line. So a comment's start
 * moves forward to the line's content, its end moves back to the end of the
 * content of the line before, and a point moves to the start of the content
 * (`outOfOpeningSyntax`). A suggestion keeps the syntax that its old and new
 * text share outside its markers (`shareOpeningSyntax`); one that changes
 * the syntax is written as given.
 *
 * Lines are read from the text alone, one at a time, except those another
 * rule owns: a table's rows, a fence's content and display math. The caller
 * names those in `OtherLines`.
 */

export interface OtherLines {
  /** Line ranges, from the first line's start to the last line's end, that another rule owns: table rows, display math. */
  spans: readonly { from: number; to: number }[];
  /** Fenced blocks: where the opening line starts and where the closing line starts (null when unclosed). */
  fences: readonly { open: number; close: number | null }[];
}

export interface LineSyntax {
  start: number;
  /** The end of the line, its line break left out. */
  end: number;
  /** The content's first character: the end of the opening syntax, or `start` when there is none. */
  contentStart: number;
  /** The content's end: trailing white space left out, and a heading's closing sequence too. */
  contentEnd: number;
  /** A setext underline, a thematic break or a fence line: never wrapped in part. */
  whole: boolean;
  /** A table row, a fence's content or display math: left to the rules for tables, code and math. */
  other: boolean;
  /** For a heading with a closing sequence: where its content ends, before the white space ahead of the sequence. */
  closingAt?: number;
}

const CONTAINER = /^(?:>|(?:[-*+]|\d{1,9}[.)])(?=[ \t]|$))[ \t]*/;
// A box ends a line's syntax with or without text after it: a marker before an empty `[ ]` unmakes the task.
const TASK_BOX = /^\[[ xX]\](?:[ \t]+|$)/;
const ATX_OPENER = /^#{1,6}(?:[ \t]+|$)/;
const THEMATIC_BREAK = /^[ \t]*(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/;
const SETEXT_UNDERLINE = /^[ \t]*(?:=+|-+)[ \t]*$/;
const CLOSING_SEQUENCE = /[ \t]+#+[ \t]*$/;
const ONLY_CLOSING = /^#+[ \t]*$/;
const QUOTE_PREFIX = /^(?:[ \t]*>[ \t]?)*/;

/** One line's opening syntax, read from the line alone: its length, whether it ends with a `#` run, and whether a thematic break follows it. */
export function openingSyntax(line: string): { length: number; heading: boolean; thematic: boolean } {
  let index = /^[ \t]*/.exec(line)![0].length;
  let afterList = false;
  for (;;) {
    const rest = line.slice(index);
    if (THEMATIC_BREAK.test(rest)) {
      return { length: index, heading: false, thematic: true };
    }
    const container = CONTAINER.exec(rest);
    if (!container) {
      break;
    }
    afterList = rest[0] !== ">";
    index += container[0].length;
  }
  const rest = line.slice(index);
  if (afterList) {
    const box = TASK_BOX.exec(rest);
    if (box) {
      return { length: index + box[0].length, heading: false, thematic: false };
    }
  }
  const heading = ATX_OPENER.exec(rest);
  if (heading) {
    return { length: index + heading[0].length, heading: true, thematic: false };
  }
  return { length: index, heading: false, thematic: false };
}

/** Every line of `text` as rule 11 reads it. */
export function lineSyntax(text: string, owned: OtherLines = { spans: [], fences: [] }): LineSyntax[] {
  const boundaries = new Set<number>();
  const contents: { from: number; to: number }[] = [];
  for (const fence of owned.fences) {
    boundaries.add(fence.open);
    if (fence.close !== null) {
      boundaries.add(fence.close);
    }
    contents.push({ from: fence.open + 1, to: fence.close === null ? text.length : fence.close - 1 });
  }
  const out: LineSyntax[] = [];
  let paragraphBefore = false;
  let start = 0;
  for (const line of text.split("\n")) {
    const end = start + line.length;
    const trimmedEnd = start + line.replace(/\s+$/, "").length;
    const base = { start, end, contentStart: start, contentEnd: trimmedEnd, whole: false, other: false };
    const afterParagraph = paragraphBefore;
    paragraphBefore = false;
    const inside = (span: { from: number; to: number }) => span.from <= start && start <= span.to;
    if (!boundaries.has(start) && (owned.spans.some(inside) || contents.some(inside))) {
      out.push({ ...base, other: true });
    } else if (boundaries.has(start)) {
      out.push({ ...base, whole: true });
    } else {
      const open = openingSyntax(line);
      const quoted = QUOTE_PREFIX.exec(line)![0].length;
      if (open.thematic || (afterParagraph && SETEXT_UNDERLINE.test(line.slice(quoted)))) {
        out.push({ ...base, whole: true });
      } else {
        const contentStart = start + open.length;
        let contentEnd = Math.max(contentStart, trimmedEnd);
        let closingAt: number | undefined;
        if (open.heading) {
          const content = text.slice(contentStart, end);
          if (ONLY_CLOSING.test(content)) {
            closingAt = contentStart;
          } else {
            const closing = CLOSING_SEQUENCE.exec(content);
            if (closing) {
              closingAt = contentStart + closing.index;
            }
          }
          if (closingAt !== undefined) {
            contentEnd = closingAt;
          }
        }
        paragraphBefore = !open.heading && contentEnd > contentStart;
        out.push({ ...base, contentStart, contentEnd, ...(closingAt !== undefined ? { closingAt } : {}) });
      }
    }
    start = end + 1;
  }
  return out;
}

function lineIndexAt(lines: readonly LineSyntax[], pos: number): number {
  let lo = 0;
  let hi = lines.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (lines[mid]!.start <= pos) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return lo;
}

const hasContent = (line: LineSyntax) => !line.whole && line.contentEnd > line.contentStart;
const onOpeningSyntax = (line: LineSyntax, pos: number) => !line.other && !line.whole && line.contentStart > line.start && pos < line.contentStart;
const onClosingSequence = (line: LineSyntax, pos: number) => !line.other && line.closingAt !== undefined && pos > line.closingAt;

function contentEndBefore(lines: readonly LineSyntax[], index: number): number | null {
  for (let i = index - 1; i >= 0; i--) {
    if (hasContent(lines[i]!)) {
      return lines[i]!.contentEnd;
    }
  }
  return null;
}

function contentStartAfter(lines: readonly LineSyntax[], index: number): number | null {
  for (let i = index + 1; i < lines.length; i++) {
    if (hasContent(lines[i]!)) {
      return lines[i]!.contentStart;
    }
  }
  return null;
}

/**
 * `[from, to)` with neither end before or inside a line's opening syntax
 * (rule 11 for a comment). A start there moves forward to the line's
 * content, an end moves back to the end of the content of the line before,
 * and a point moves to the start of the content. A heading's closing
 * sequence, a setext underline, a thematic break and a fence line are never
 * wrapped in part. A range left with its end before its start becomes a
 * point at its original start.
 */
export function outOfOpeningSyntax(lines: readonly LineSyntax[], from: number, to: number): { from: number; to: number } {
  if (!lines.length) {
    return { from, to };
  }
  const movePoint = (pos: number): number => {
    const index = lineIndexAt(lines, pos);
    const line = lines[index]!;
    if (line.whole && !line.other) {
      return contentEndBefore(lines, index) ?? contentStartAfter(lines, index) ?? pos;
    }
    if (onClosingSequence(line, pos)) {
      return line.closingAt!;
    }
    return onOpeningSyntax(line, pos) ? line.contentStart : pos;
  };
  const moveStart = (pos: number): number | null => {
    const index = lineIndexAt(lines, pos);
    const line = lines[index]!;
    if ((line.whole && !line.other) || onClosingSequence(line, pos)) {
      return contentStartAfter(lines, index);
    }
    if (onOpeningSyntax(line, pos)) {
      return hasContent(line) ? line.contentStart : contentStartAfter(lines, index);
    }
    return pos;
  };
  const moveEnd = (pos: number): number | null => {
    const index = lineIndexAt(lines, pos);
    const line = lines[index]!;
    if (line.whole && !line.other) {
      return contentEndBefore(lines, index);
    }
    if (onClosingSequence(line, pos)) {
      return line.closingAt!;
    }
    return onOpeningSyntax(line, pos) ? contentEndBefore(lines, index) : pos;
  };
  if (from === to) {
    const point = movePoint(from);
    return { from: point, to: point };
  }
  const start = moveStart(from);
  const end = moveEnd(to);
  if (start === null || end === null || end < start) {
    const point = movePoint(from);
    return { from: point, to: point };
  }
  return { from: start, to: end };
}

/**
 * Rule 11 for a suggestion that replaces `[from, to)` with `insert`. Where
 * the old and the new text open with the same syntax, that syntax stays
 * outside the markers and only the content is suggested. The same holds at
 * the end, for the line break and opening syntax of the line the range ends
 * in, and for a heading's closing sequence. Any other edit comes back as
 * given.
 */
export function shareOpeningSyntax(
  text: string,
  lines: readonly LineSyntax[],
  from: number,
  to: number,
  insert: string,
): { from: number; to: number; insert: string } {
  if (!lines.length) {
    return { from, to, insert };
  }
  let start = from;
  let end = to;
  let replacement = insert;
  const ai = lineIndexAt(lines, start);
  const a = lines[ai]!;
  if (onOpeningSyntax(a, start)) {
    // A line that is syntax alone (an empty item or heading) keeps its own syntax out when the edit stays on it.
    const target = hasContent(a) || end <= a.end ? a.contentStart : contentStartAfter(lines, ai);
    if (target !== null && end >= target && replacement.startsWith(text.slice(start, target))) {
      replacement = replacement.slice(target - start);
      start = target;
    }
  }
  const bi = lineIndexAt(lines, end);
  const b = lines[bi]!;
  if (end > start) {
    // An end right after a line's opening syntax counts too: the text before it is still only syntax.
    const atSyntax = onOpeningSyntax(b, end) || (end === b.contentStart && onOpeningSyntax(b, b.start));
    const target = atSyntax ? contentEndBefore(lines, bi) : onClosingSequence(b, end) ? b.closingAt! : null;
    // The line break alone, when the line before has content: its trailing white space may be missing from the new text.
    const lineBreak = atSyntax && bi > 0 && hasContent(lines[bi - 1]!) ? b.start - 1 : null;
    for (const cut of [target, lineBreak]) {
      if (cut === null || cut < start) {
        continue;
      }
      const tail = text.slice(cut, end);
      if (tail !== "" && replacement.length >= tail.length && replacement.endsWith(tail)) {
        replacement = replacement.slice(0, replacement.length - tail.length);
        end = cut;
        break;
      }
    }
  }
  return { from: start, to: end, insert: replacement };
}
