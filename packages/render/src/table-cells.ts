// SPDX-License-Identifier: MIT
/**
 * Where a table row's cells are, and the column widths a delimiter row
 * states. Pure functions over a syntax node and a way to read the source, so
 * a renderer (a string) and an editor (its own document type) share them.
 */
import type { SyntaxNode } from "@lezer/common";

/** A half-open range of document offsets. */
export interface CellSpan {
  from: number;
  to: number;
}

/** Reads the source between two document offsets. */
export type SliceText = (from: number, to: number) => string;

/**
 * One span per column of a header or data row, empty cells included.
 *
 * The parser writes no `TableCell` node for an empty cell, only the pipes
 * around it, so a row built from its cell nodes would lose every blank cell
 * and shift the rest left. The pipes (`TableDelimiter` children) are the
 * boundaries instead.
 *
 * A leading pipe is outside the row node, so it never makes a first cell out
 * of nothing. A trailing pipe is optional and the row node runs on through
 * any space after it, so what follows the last pipe counts as a cell only
 * when it holds something other than white space.
 */
export function tableCellSpans(sliceText: SliceText, node: SyntaxNode): CellSpan[] {
  const delimiters = node.getChildren("TableDelimiter");
  const spans: CellSpan[] = [];
  let cursor = node.from;
  for (const delimiter of delimiters) {
    if (delimiter.from > cursor || cursor > node.from) {
      spans.push({ from: cursor, to: delimiter.from });
    }
    cursor = delimiter.to;
  }
  if (cursor < node.to && sliceText(cursor, node.to).trim()) {
    spans.push({ from: cursor, to: node.to });
  }
  return spans;
}

/**
 * One span per column of the delimiter row (`| --- | :---: |`).
 *
 * The parser gives that whole line as a single node, so the row is split on
 * its own `|` characters. That is safe here because the row can hold only
 * `-`, `:`, `|` and white space: nothing in it can escape a pipe.
 */
export function delimiterRowCellSpans(sliceText: SliceText, node: SyntaxNode): CellSpan[] {
  const text = sliceText(node.from, node.to);
  const pipes: number[] = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "|") pipes.push(node.from + i);
  }
  const boundaries = [node.from, ...pipes, node.to];
  const spans: CellSpan[] = [];
  for (let i = 0; i < boundaries.length - 1; i++) {
    const start = boundaries[i];
    const to = boundaries[i + 1];
    if (start === undefined || to === undefined) continue;
    const from = i === 0 ? start : start + 1;
    if (from < to) spans.push({ from, to });
  }
  return spans;
}

/**
 * Column widths are written in the delimiter row: a column's weight is the
 * length of its spec (dashes, plus one per colon) and its width is that
 * weight's share of the total.
 *
 * Widths apply only to a wide table, one whose source is wider than a
 * 72-column line: the delimiter row's total, or the widest row's text, plus
 * the pipes. A narrow table keeps its natural, content-sized layout, so a
 * hand-written `| --- | ----------- |` is not read as a width.
 *
 * Two more rules leave ordinary tables alone. A row whose dash counts are all
 * equal states no widths (colons are alignment). And neither does a table
 * whose source is lined up, every cell exactly as long as the delimiter cell
 * above it, as a formatter writes one.
 *
 * `encodeColumnWidths` writes weights that total about 72 and are never all
 * equal, so widths written by a resize always apply.
 */
export const WIDTH_UNITS_PER_TEXT_WIDTH = 72;
export const MIN_COLUMN_UNITS = 3;
export const MAX_COLUMN_UNITS = 80;

/** A column's alignment as its delimiter cell states it, or null for none. */
export type ColumnAlignment = "left" | "center" | "right" | null;

export interface ColumnSpec {
  align: ColumnAlignment;
  /** Dashes plus colons. */
  units: number;
  dashes: number;
  /** The raw cell's length, padding included, for the lined-up test. */
  raw: number;
}

/** Read one delimiter cell (`:---:`, padding allowed) as its alignment and length. */
export function parseColumnSpec(text: string): ColumnSpec {
  const spec = text.trim();
  const leading = spec.startsWith(":");
  const trailing = spec.length > 1 && spec.endsWith(":");
  const align: ColumnAlignment = leading && trailing ? "center" : trailing ? "right" : leading ? "left" : null;
  const dashes = (spec.match(/-/g) ?? []).length;
  return { align, units: dashes + (leading ? 1 : 0) + (trailing ? 1 : 0), dashes, raw: text.length };
}

/**
 * The column weights a delimiter row states, or null when it states none
 * (see the rules above). `rowCellTexts` is each header and data row's raw
 * cell text, padding included.
 */
export function columnWidthUnits(specs: readonly ColumnSpec[], rowCellTexts: readonly (readonly string[])[] = []): number[] | null {
  const n = specs.length;
  if (n < 2) return null;
  const firstDashes = specs[0]!.dashes;
  if (specs.every((spec) => spec.dashes === firstDashes)) return null;
  const linedUp =
    rowCellTexts.length > 0 &&
    rowCellTexts.every((row) => row.length === n && row.every((text, i) => text.length === specs[i]!.raw));
  if (linedUp) return null;
  // The widest line: the delimiter row's total, or a row's first n cells trimmed, plus the n + 1 pipes.
  const total = specs.reduce((sum, spec) => sum + spec.units, 0);
  const widestRow = rowCellTexts.reduce(
    (max, row) => Math.max(max, row.slice(0, n).reduce((sum, text) => sum + text.trim().length, 0)),
    0,
  );
  if (Math.max(total, widestRow) + n + 1 <= WIDTH_UNITS_PER_TEXT_WIDTH) return null;
  return specs.map((spec) => spec.units);
}

function colonsFor(align: ColumnAlignment): number {
  return align === "center" ? 2 : align ? 1 : 0;
}

/**
 * Spec lengths for a resize. `weights` are any positive numbers, such as
 * column widths in pixels. The result totals 72 less the pipes, so the row
 * counts as wide and its widths apply. Each column keeps at least three
 * dashes plus its colons and stays under `MAX_COLUMN_UNITS`. Dash counts are
 * never all equal, since that would read as no widths: on a tie the widest
 * column gets one more.
 */
export function encodeColumnWidths(weights: readonly number[], aligns: readonly ColumnAlignment[]): number[] {
  const n = weights.length;
  const target = WIDTH_UNITS_PER_TEXT_WIDTH - n;
  const sumW = weights.reduce((sum, w) => sum + Math.max(w, 0), 0) || n;
  const units = weights.map((w, i) => {
    const min = MIN_COLUMN_UNITS + colonsFor(aligns[i] ?? null);
    return Math.max(min, Math.min(MAX_COLUMN_UNITS, Math.round((Math.max(w, 0) / sumW) * target)));
  });
  const widest = (): number =>
    units.reduce(
      (best, u, i) => (u > units[best]! && u < MAX_COLUMN_UNITS ? i : best),
      units.findIndex((u) => u < MAX_COLUMN_UNITS),
    );
  // Rounding can land just under the wide-table line: top up the widest column.
  while (units.reduce((sum, u) => sum + u, 0) + n + 1 <= WIDTH_UNITS_PER_TEXT_WIDTH && widest() >= 0) {
    units[widest()]! += 1;
  }
  const dashes = units.map((u, i) => u - colonsFor(aligns[i] ?? null));
  if (dashes.every((d) => d === dashes[0])) {
    const i = Math.max(0, widest());
    units[i] = units[i]! + 1;
  }
  return units;
}

/** A delimiter cell for `align` that is `units` long, with never fewer than three dashes. */
export function formatColumnSpec(align: ColumnAlignment, units: number): string {
  const colons = colonsFor(align);
  const dashes = Math.max(3, Math.round(units) - colons);
  const body = "-".repeat(dashes);
  return align === "center" ? `:${body}:` : align === "left" ? `:${body}` : align === "right" ? `${body}:` : body;
}
