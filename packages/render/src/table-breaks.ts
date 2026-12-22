// SPDX-License-Identifier: MIT
/**
 * A blank line after a table that an edit runs text into.
 *
 * A table keeps going until a blank line or a line that starts another block.
 * So a paragraph written directly under a table, or a second table with no
 * blank line between, becomes rows of the first one, and a `---` under it
 * turns its last row into a heading underline.
 *
 * `separateTables` adds the missing blank line, but only at a break the
 * edit's own text (`[lo, hi]`) creates: the line that would continue the
 * table is one the edit wrote (it starts inside the range, or at its start
 * where no line stood before), or the edit wrote the table itself (its header
 * is in the range) and the edit's text ends right at the break.
 *
 * A break the text already had is never touched. When the two lines across
 * it already stood together before the change (`old`), they are the
 * person's own: moved or echoed back, not written. So a person's own tables,
 * and a line they already had under one, are never reformatted.
 *
 * Pure text, and aware of fenced code. `@micadocs/core`'s
 * `render.mendTableBreaks` answers the same question from the format's block
 * scanner; this module works on the lines alone and also offers
 * `firstStrayLine` for an editor.
 */

const FENCE_RE = /^ {0,3}(`{3,}|~{3,})/;
const DELIMITER_CELL_RE = /^\s*:?-+:?\s*$/;
const BLOCK_START_RES = [
  /^ {0,3}#{1,6}(\s|$)/, // a heading
  /^ {0,3}>/, // a block quote
  /^ {0,3}([-+*]|\d{1,9}[.)])(\s|$)/, // a list item
  /^ {0,3}(`{3,}|~{3,})/, // a fence
  /^ {0,3}<(!--|\?|![A-Za-z]|!\[CDATA\[|\/?(script|pre|style|textarea)\b)/i,
  /^ {0,3}<\/?(address|article|aside|blockquote|body|center|details|dialog|dd|div|dl|dt|fieldset|figcaption|figure|footer|form|h[1-6]|header|hr|html|li|main|menu|nav|ol|p|section|summary|table|tbody|td|tfoot|th|thead|tr|ul)(\s|\/?>|$)/i,
  /^ {0,3}(\*\s*){3,}$/, // a thematic break
  /^ {0,3}(_\s*){3,}$/,
];
const UNDERLINE_RE = /^ {0,3}(=+|-{2,}|(-\s+){2,}-)\s*$/;

function hasPipe(line: string): boolean {
  return /(^|[^\\])\|/.test(line);
}

function cells(line: string): string[] {
  let body = line.trim();
  if (body.startsWith("|")) body = body.slice(1);
  if (body.endsWith("|") && !body.endsWith("\\|")) body = body.slice(0, -1);
  return body.split(/(?<!\\)\|/);
}

function indent(line: string): number {
  return line.length - line.replace(/^ +/, "").length;
}

function isBlockStart(line: string): boolean {
  return BLOCK_START_RES.some((pattern) => pattern.test(line));
}

function isDelimiter(line: string): boolean {
  return hasPipe(line) && indent(line) <= 3 && cells(line).every((cell) => DELIMITER_CELL_RE.test(cell));
}

function startsTable(header: string | undefined, delimiter: string | undefined): boolean {
  if (header === undefined || delimiter === undefined) return false;
  if (!hasPipe(header) || indent(header) > 3 || isBlockStart(header)) return false;
  return isDelimiter(delimiter) && cells(header).length === cells(delimiter).length;
}

const strip = (line: string | undefined): string | undefined => line?.replace(/\r$/, "");

/**
 * `text` with a line break inserted at each break the edit's text creates
 * (see the module comment).
 *
 * - `keptLineAtLo`: a non-blank line already started at `lo` before the
 *   change (the edit rewrote it), so a break there is the person's.
 * - `old`: the text the change replaced, as whole lines (`replacedLines`). A
 *   break whose two lines already stood together in it is the person's too.
 *
 * Nothing is inserted outside `[lo, hi]`, so `separateReplacement` can cut
 * the replacement back out.
 */
export function separateTables(text: string, lo = 0, hi: number = text.length, keptLineAtLo = false, old = ""): string {
  const lines = text.split("\n");
  const starts: number[] = [];
  let at = 0;
  for (const line of lines) {
    starts.push(at);
    at += line.length + 1;
  }
  const inserts: number[] = [];
  let fence: string | null = null;
  let index = 0;
  while (index < lines.length) {
    const line = strip(lines[index])!;
    if (fence !== null) {
      if (new RegExp(`^ {0,3}\\${fence[0]}{${fence.length},}\\s*$`).test(line)) fence = null;
      index++;
      continue;
    }
    const opened = FENCE_RE.exec(line);
    if (opened) {
      fence = opened[1]!;
      index++;
      continue;
    }
    if (!startsTable(line, strip(lines[index + 1]))) {
      index++;
      continue;
    }
    let row = index + 2;
    while (row < lines.length) {
      const body = strip(lines[row])!;
      if (body.trim() === "" || isBlockStart(body)) break;
      if (UNDERLINE_RE.test(body) || !hasPipe(body) || startsTable(body, strip(lines[row + 1]))) {
        const boundary = starts[row]!;
        const written = (lo < boundary && boundary <= hi) || (boundary === lo && !keptLineAtLo);
        const hadIt = old !== "" && `\n${old}\n`.includes(`\n${strip(lines[row - 1])}\n${body}\n`);
        if (!hadIt && (written || (boundary === hi + 1 && starts[index]! >= lo))) {
          inserts.push(boundary <= hi ? boundary : boundary - 1);
        }
        break;
      }
      row++;
    }
    index = row;
  }
  let out = text;
  for (const position of inserts.sort((a, b) => b - a)) {
    out = `${out.slice(0, position)}\n${out.slice(position)}`;
  }
  return out;
}

/**
 * The index of the first of a table's body lines (its rows after the
 * delimiter, as source text) that nobody meant as a row: a line with no pipe,
 * a `---` or `===` underline, or another table's header. Everything from it
 * on is text that runs on from the table. -1 when every line is a row.
 */
export function firstStrayLine(lines: string[]): number {
  for (let i = 0; i < lines.length; i++) {
    const line = strip(lines[i])!;
    if (UNDERLINE_RE.test(line) || !hasPipe(line) || startsTable(line, strip(lines[i + 1]))) return i;
  }
  return -1;
}

/** `old.slice(start, end)` widened to whole lines: what a change replaced, for `separateTables`'s `old`. */
export function replacedLines(old: string, start: number, end: number): string {
  const first = old.lastIndexOf("\n", start - 1) + 1;
  const last = old.indexOf("\n", end);
  return old.slice(first, last < 0 ? old.length : last);
}

/** Whether a non-blank line starts at `at` in `old`, the text before the change. */
export function startsAKeptLine(old: string, at: number): boolean {
  if (at > 0 && old[at - 1] !== "\n") return false;
  const end = old.indexOf("\n", at);
  return old.slice(at, end < 0 ? old.length : end).trim() !== "";
}

/** `replacement`, which is to stand for `text.slice(start, end)`, with the blank lines `separateTables` adds around it. */
export function separateReplacement(text: string, start: number, end: number, replacement: string): string {
  const after = text.slice(0, start) + replacement + text.slice(end);
  const mended = separateTables(after, start, start + replacement.length, startsAKeptLine(text, start), replacedLines(text, start, end));
  if (mended === after) return replacement;
  return mended.slice(start, mended.length - (text.length - end));
}
