// SPDX-License-Identifier: MIT
/**
 * Ticking or unticking a task checkbox from a rendered view: a list item's
 * box, or a box at the start of a table cell.
 *
 * A rendered box carries the 1-based source line of its marker
 * (`data-md-task`) and shows the state the reader saw. A host hands both,
 * and the line's source text, to these functions, which answer with the one
 * character to change in the live document. The document may have changed
 * between the render and the click, so the line is read again here and the
 * change is refused (null) unless it is still the same task in the state the
 * reader saw. A refusal changes nothing: the host draws the page again.
 */

/** The part of a document these functions read. An editor's text object fits as it is. */
export interface TextLines {
  /** The number of lines. */
  readonly lines: number;
  /** Line `n`, 1-based: where it starts and ends, and its text without the line break. */
  line(n: number): { from: number; to: number; text: string };
  /** The text between two offsets. */
  sliceString(from: number, to: number): string;
}

/**
 * A task item's line: optional block quote markers, a bullet or ordered
 * marker, then `[ ]`, `[x]` or `[X]` followed by white space or the line's
 * end. Group 1 is everything up to and including the `[`.
 */
const TASK_LINE_RE = /^((?:\s*>)*\s*(?:[-*+]|\d{1,9}[.)])\s+\[)([ xX])\](?=\s|$)/;

/** One replaced character of the document. */
export interface TaskToggleChange {
  from: number;
  to: number;
  insert: string;
}

/**
 * The change that flips the checkbox on `line` (1-based), or null when the
 * reader's view is stale: the live line is not exactly `lineText` (the source
 * line the page was rendered from), is no longer a task item, or is no longer
 * in the state `wasChecked`.
 *
 * `lineText` ties a click to the item that was clicked, not to a position.
 * An insert or delete above it between render and click moves a different
 * item onto `line`, and a number plus a checked state alone would flip that
 * one.
 */
export function taskToggleChange(doc: TextLines, line: number, wasChecked: boolean, lineText: string): TaskToggleChange | null {
  if (!Number.isInteger(line) || line < 1 || line > doc.lines) return null;
  const { from, text } = doc.line(line);
  if (text !== lineText) return null;
  const match = TASK_LINE_RE.exec(text);
  if (!match) return null;
  const checked = match[2] !== " ";
  if (checked !== wasChecked) return null;
  const at = from + match[1]!.length;
  return { from: at, to: at + 1, insert: checked ? " " : "x" };
}

/**
 * A table-cell checkbox: a cell whose text, padding trimmed, starts with
 * `[ ]`, `[x]` or `[X]` followed by a space, a tab or the cell's end. Group 1
 * is the state character. `[x](url)`, `[x][ref]`, `[x]glued`, `\[ ]` and a
 * box later in the cell stay as written. The renderer and the toggle below
 * share this one rule.
 */
export const CELL_TASK_RE = /^\[([ xX])\](?=[ \t]|$)/;

/** The cell's box state, or null when the trimmed cell text does not start with a box. */
export function cellTaskState(cellText: string): boolean | null {
  const match = CELL_TASK_RE.exec(cellText);
  return match ? match[1] !== " " : null;
}

/**
 * The change that flips the box at the start of a table cell, or null when
 * the reader's view is stale, under the same refusals as `taskToggleChange`.
 * `line` (1-based, the row's source line) must still read exactly `lineText`.
 * `cell`, the cell's inner range in the live document, must lie on that line,
 * and its text must still start with a box in the state `wasChecked`. Only
 * the character between the brackets changes.
 */
export function cellTaskToggleChange(
  doc: TextLines,
  cell: { innerFrom: number; innerTo: number } | null,
  line: number,
  wasChecked: boolean,
  lineText: string,
): TaskToggleChange | null {
  if (!cell || !Number.isInteger(line) || line < 1 || line > doc.lines) return null;
  const { from, to, text } = doc.line(line);
  if (text !== lineText || cell.innerFrom < from || cell.innerTo > to || cell.innerFrom > cell.innerTo) return null;
  const checked = cellTaskState(doc.sliceString(cell.innerFrom, cell.innerTo));
  if (checked === null || checked !== wasChecked) return null;
  const at = cell.innerFrom + 1;
  return { from: at, to: at + 1, insert: checked ? " " : "x" };
}
