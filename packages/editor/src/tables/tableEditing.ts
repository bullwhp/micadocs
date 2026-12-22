// SPDX-License-Identifier: MIT
/**
 * A table's edits as text changes: moving between cells with Tab, Return
 * that writes `<br>`, a typed `|` that is escaped, and inserting, deleting,
 * moving, aligning and sizing rows and columns.
 *
 * Every `compute…` function reads an editor state and returns a transaction
 * spec, or null when there is nothing to do, so each can be tested against
 * a bare state.
 *
 * They have two callers. A table drawn as a table is edited through the
 * editor of one cell, which runs `computeTableTab` and the menu's actions on
 * the document's own state and flattens `|` and Return itself. A table shown
 * as raw pipe text (the preference is off, it was switched to raw text by
 * hand, or it is nested) is edited in the main editor, where the key
 * bindings and the input handler at the end of this file apply.
 *
 * A table can sit inside a block quote or a list item, or be indented. Each
 * of its lines then starts with a prefix that is not the table's: `> `, the
 * indentation of the list item, or both. A row's node starts after that
 * prefix, so an edit inside a row never touches it. An edit that writes a
 * new line gives it the prefix of the line beside it, and one that takes
 * the table away keeps a list marker that stands before the table's first
 * line, so the lines around the table stay in the container they were in.
 */
import { syntaxTree } from "@codemirror/language";
import { EditorSelection, Prec } from "@codemirror/state";
import type { ChangeSpec, EditorState, Extension, SelectionRange } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";
import {
  columnWidthUnits,
  delimiterRowCellSpans,
  encodeColumnWidths,
  formatColumnSpec,
  parseColumnSpec,
  tableCellSpans,
  type CellSpan,
  type ColumnAlignment,
  type ColumnSpec,
} from "@micadocs/render";
import { insideRenderedTable } from "../extensions/tableState.js";

/** Where a position is in a table: its table node, the table's rows, and the cell's row, column and span. */
export interface TableCellLocation {
  table: SyntaxNode;
  /** The header row, then the data rows. The delimiter row is never among them. */
  rows: SyntaxNode[];
  rowIndex: number;
  colIndex: number;
  cellFrom: number;
  cellTo: number;
}

/** What a table edit is: the changes, and a selection when the edit moves the cursor. */
export interface TableEdit {
  changes: ChangeSpec;
  selection?: SelectionRange;
}

function docSlice(state: EditorState): (from: number, to: number) => string {
  return (from, to) => state.doc.sliceString(from, to);
}

function tableAt(state: EditorState, pos: number): SyntaxNode | null {
  let node: SyntaxNode | null = syntaxTree(state).resolveInner(pos, -1);
  while (node && node.name !== "Table") {
    node = node.parent;
  }
  return node;
}

function tableRows(table: SyntaxNode): SyntaxNode[] {
  const header = table.getChild("TableHeader");
  return header ? [header, ...table.getChildren("TableRow")] : table.getChildren("TableRow");
}

/**
 * The table cell that holds `pos`, or null. Null on the delimiter row, and
 * for a position outside every cell's span, such as white space after a
 * row's last pipe. In a raw table both are left to ordinary text editing.
 */
export function locateCell(state: EditorState, pos: number): TableCellLocation | null {
  const table = tableAt(state, pos);
  if (!table) {
    return null;
  }
  const rows = tableRows(table);
  for (const [r, row] of rows.entries()) {
    if (pos < row.from || pos > row.to) {
      continue;
    }
    const spans = tableCellSpans(docSlice(state), row);
    for (const [c, span] of spans.entries()) {
      if (pos >= span.from && pos <= span.to) {
        return { table, rows, rowIndex: r, colIndex: c, cellFrom: span.from, cellTo: span.to };
      }
    }
  }
  return null;
}

/** `rows[index]`, for an index a location has already shown to be in range. A miss is a fault here, not "no table". */
function rowAt(rows: SyntaxNode[], index: number): SyntaxNode {
  const row = rows[index];
  if (!row) {
    throw new Error(`Table row ${index} is out of range (${rows.length} rows)`);
  }
  return row;
}

/**
 * Each rule here makes one change or selection from the main selection
 * range. With more than one cursor it steps aside, so the other cursors'
 * edits are not dropped.
 */
function isMultiCursor(state: EditorState): boolean {
  return state.selection.ranges.length > 1;
}

/**
 * What stands before `node` on its line: the `>` of each block quote the
 * table is in, the indentation of a list item, and any indentation of the
 * row itself. Empty for a table at the left edge.
 */
function linePrefix(state: EditorState, node: SyntaxNode): string {
  return state.doc.sliceString(state.doc.lineAt(node.from).from, node.from);
}

/** A blank data row with `columns` cells, in the shape a newly inserted table has. */
function blankRowText(columns: number): string {
  return `| ${Array(columns).fill("").join(" | ")} |`;
}

/**
 * A new blank row above or below the location's row. Nothing can go above a
 * table's header, so that is refused. Below the header is how a table gets
 * its first data row, and below the last row is how Tab in the last cell
 * grows the table (see `computeTableTab`).
 */
export function computeInsertRow(state: EditorState, loc: TableCellLocation, position: "above" | "below"): TableEdit | null {
  const { table, rows, rowIndex } = loc;
  if (rowIndex === 0 && position === "above") {
    return null;
  }
  const header = rowAt(rows, 0);
  const row = rowAt(rows, rowIndex);
  const columns = tableCellSpans(docSlice(state), header).length;
  const newRow = blankRowText(columns);
  // "Below the header" means below the delimiter row. A table's delimiter
  // row must come straight after its header: a row written between the two
  // would stop the lines from being a table at all.
  const delimiter = table.getChildren("TableDelimiter")[0];
  const anchorNode = rowIndex === 0 ? (delimiter ?? header) : row;
  const anchorLine = state.doc.lineAt(position === "above" ? row.from : Math.max(anchorNode.from, anchorNode.to - 1));
  // The new line starts as the line beside it does. That line is never the
  // table's first, which is the one line a list marker can stand before: a
  // header with no delimiter row is no table, so the last case is only for
  // form, and there the marker is written as the spaces of its width.
  const prefix = anchorNode === header ? linePrefix(state, header).replace(/[^>\s]/g, " ") : linePrefix(state, anchorNode);
  const insertAt = position === "above" ? anchorLine.from : anchorLine.to;
  const insert = position === "above" ? `${prefix}${newRow}\n` : `\n${prefix}${newRow}`;
  const firstCellFrom = insertAt + (position === "above" ? 0 : 1) + prefix.length + "| ".length;
  return {
    changes: { from: insertAt, insert },
    selection: EditorSelection.cursor(firstCellFrom),
  };
}

function lineRangeFor(state: EditorState, node: SyntaxNode): { from: number; to: number } {
  const from = state.doc.lineAt(node.from).from;
  const to = Math.min(state.doc.length, state.doc.lineAt(Math.max(node.from, node.to - 1)).to + 1);
  return { from, to };
}

/** A line with nothing on it but quote marks and white space. */
const BLANK_LINE_RE = /^[>\s]*$/;

/**
 * Delete the whole table. Also what deleting the last data row or the last
 * column comes to, since either would leave nothing worth keeping.
 *
 * The table's lines go whole, with whatever stands before each row. The one
 * exception is a list marker before the table's first line (`- | a | b |`):
 * it is the list item's, and whatever else the item holds hangs on it, so
 * it stays and the table is taken from after it, up to the end of the
 * table's last line. The line break after that stays too, so that what
 * follows is not joined onto the marker's line, where the next item would
 * become a list inside this one.
 *
 * Blank lines between the table and something more in the same item go with
 * the table. An item whose marker stands alone and is followed by a blank
 * line is an empty item, and what came after would no longer be in it.
 */
export function computeDeleteTable(state: EditorState, loc: TableCellLocation): TableEdit {
  const { table } = loc;
  if (!/[^>\s]/.test(linePrefix(state, table))) {
    const { from, to } = lineRangeFor(state, table);
    return { changes: { from, to }, selection: EditorSelection.cursor(from) };
  }
  const { doc } = state;
  const first = doc.lineAt(table.from);
  const last = doc.lineAt(Math.max(table.from, table.to - 1));
  // The widest list item that starts on the table's first line: the one the marker belongs to.
  let item: SyntaxNode | null = null;
  for (let node = table.parent; node && node.from >= first.from; node = node.parent) {
    if (node.name === "ListItem") item = node;
  }
  let next = last.number + 1;
  while (next <= doc.lines && BLANK_LINE_RE.test(doc.line(next).text)) next++;
  const inItem = item !== null && next <= doc.lines && doc.line(next).from < item.to;
  const to = inItem ? doc.line(next).from - 1 : last.to;
  return { changes: { from: table.from, to }, selection: EditorSelection.cursor(table.from) };
}

/**
 * The range to delete for one row: the line and the line break after it.
 * The document's last line has no break after it, so there the break before
 * it goes instead, or the row above would be left with a blank line under
 * it that it never had.
 *
 * Deleting a whole table needs no such care. Only the table's own lines go,
 * and whatever separated it from the text before is simply where the
 * document now ends.
 */
function rowDeleteRange(state: EditorState, row: SyntaxNode): { from: number; to: number } {
  const startLine = state.doc.lineAt(row.from);
  const endLine = state.doc.lineAt(Math.max(row.from, row.to - 1));
  if (endLine.to === state.doc.length && startLine.from > 0) {
    return { from: startLine.from - 1, to: endLine.to };
  }
  return { from: startLine.from, to: Math.min(state.doc.length, endLine.to + 1) };
}

/**
 * Delete the location's row. The header cannot be deleted by itself, only
 * with the whole table. Deleting the last data row deletes the table, so
 * that no header is left with nothing under it.
 */
export function computeDeleteRow(state: EditorState, loc: TableCellLocation): TableEdit | null {
  const { rows, rowIndex } = loc;
  if (rowIndex === 0) {
    return null;
  }
  if (rows.length === 2) {
    return computeDeleteTable(state, loc);
  }
  const { from, to } = rowDeleteRange(state, rowAt(rows, rowIndex));
  return { changes: { from, to }, selection: EditorSelection.cursor(from) };
}

/**
 * The range to delete for one column of one row: from the pipe before the
 * cell (or the row's start, for the first column) to the end of the cell's
 * text. The pipe after it is never taken, so each row's change sits at the
 * same place relative to its cells, whatever order the rows are handled in.
 * It serves the delimiter row too: a pipe is always one character, so the
 * one before a span is at `span.from - 1`.
 */
function cellDeleteRange(rowFrom: number, span: CellSpan, colIndex: number): { from: number; to: number } {
  return { from: colIndex === 0 ? rowFrom : span.from - 1, to: span.to };
}

/**
 * Delete the location's column from every row. Deleting the only column
 * deletes the table.
 */
export function computeDeleteColumn(state: EditorState, loc: TableCellLocation): TableEdit {
  const { table, rows, colIndex } = loc;
  const headerSpans = tableCellSpans(docSlice(state), rowAt(rows, 0));
  if (headerSpans.length <= 1) {
    return computeDeleteTable(state, loc);
  }
  const changes: { from: number; to: number; insert?: string }[] = [];
  for (const row of rows) {
    const span = tableCellSpans(docSlice(state), row)[colIndex];
    if (span) {
      changes.push(cellDeleteRange(row.from, span, colIndex));
    }
  }
  const alignment = table.getChildren("TableDelimiter")[0];
  if (alignment) {
    const span = delimiterRowCellSpans(docSlice(state), alignment)[colIndex];
    if (span) {
      changes.push(cellDeleteRange(alignment.from, span, colIndex));
    }
    // A table that states widths goes on stating them. Dropping one cell
    // could leave the rest with equal dashes, or too narrow a row to count,
    // and the table would fall back to sizing itself. So the columns that
    // remain keep their shares and are written again.
    const units = statedWidths(state, table);
    if (units && units.length > 2) {
      const cells = delimiterCells(state, table);
      const keep = cells.filter((_, i) => i !== colIndex);
      const encoded = encodeColumnWidths(
        units.filter((_, i) => i !== colIndex),
        keep.map((cell) => cell.spec.align),
      );
      keep.forEach((cell, i) => {
        const insert = formatColumnSpec(cell.spec.align, encoded[i]!);
        if (state.doc.sliceString(cell.specFrom, cell.specTo) !== insert) {
          changes.push({ from: cell.specFrom, to: cell.specTo, insert });
        }
      });
    }
  }
  return { changes };
}

/**
 * A new blank column to the left or right of the location's column, in
 * every row: the header, the delimiter row and each data row, as one
 * change. A row too short to reach the new column gets it at its end.
 */
export function computeInsertColumn(state: EditorState, loc: TableCellLocation, side: "left" | "right"): TableEdit {
  const { table, rows, colIndex } = loc;
  const targetCol = side === "left" ? colIndex : colIndex + 1;
  const changes: { from: number; insert: string }[] = [];
  for (const row of rows) {
    const spans = tableCellSpans(docSlice(state), row);
    changes.push(targetCol >= spans.length ? { from: row.to, insert: " |" } : { from: spans[targetCol]!.from, insert: " |" });
  }
  const alignment = table.getChildren("TableDelimiter")[0];
  if (alignment) {
    const spans = delimiterRowCellSpans(docSlice(state), alignment);
    // In a table that states widths the new column gets the average one. A
    // bare `---` there would be a sliver. A table that states none gets
    // `---` and goes on stating none.
    const units = statedWidths(state, table);
    const spec = units ? formatColumnSpec(null, Math.round(units.reduce((sum, n) => sum + n, 0) / units.length)) : "---";
    const insert = ` ${spec} |`;
    changes.push(targetCol >= spans.length ? { from: alignment.to, insert } : { from: spans[targetCol]!.from, insert });
  }
  return { changes };
}

// ── Widths, alignment and order ──────────────────────────────────────────────

interface DelimiterCell extends CellSpan {
  spec: ColumnSpec;
  /** Where the spec itself starts and ends inside the span, padding left out. */
  specFrom: number;
  specTo: number;
}

function delimiterCells(state: EditorState, table: SyntaxNode): DelimiterCell[] {
  const delimiter = table.getChildren("TableDelimiter")[0];
  if (!delimiter) {
    return [];
  }
  return delimiterRowCellSpans(docSlice(state), delimiter).map((span) => {
    const text = state.doc.sliceString(span.from, span.to);
    const lead = text.length - text.trimStart().length;
    const trail = text.length - text.trimEnd().length;
    return { ...span, spec: parseColumnSpec(text), specFrom: span.from + lead, specTo: span.to - trail };
  });
}

/** The column widths the table's delimiter row states, in the renderer's units, or null when it states none. */
export function statedWidths(state: EditorState, table: SyntaxNode): number[] | null {
  return columnWidthUnits(
    delimiterCells(state, table).map((cell) => cell.spec),
    tableRows(table).map((row) => tableCellSpans(docSlice(state), row).map((span) => state.doc.sliceString(span.from, span.to))),
  );
}

/** Each column's alignment, from the delimiter row. */
export function columnAlignments(state: EditorState, table: SyntaxNode): ColumnAlignment[] {
  return delimiterCells(state, table).map((cell) => cell.spec.align);
}

/**
 * Write column widths in proportion to `weights`: any positive numbers,
 * such as the pixel widths a drag ended on. Only the delimiter row is
 * rewritten, through the renderer's `encodeColumnWidths`, which chooses spec
 * lengths that a reader of the format will take as widths. Each column's
 * alignment colons and each cell's padding are kept. Null when nothing
 * would change.
 */
export function computeSetColumnWidths(state: EditorState, table: SyntaxNode, weights: readonly number[]): TableEdit | null {
  const cells = delimiterCells(state, table);
  if (cells.length === 0 || weights.length !== cells.length) {
    return null;
  }
  return delimiterRewrite(
    state,
    cells,
    encodeColumnWidths(
      weights,
      cells.map((cell) => cell.spec.align),
    ),
  );
}

function delimiterRewrite(state: EditorState, cells: DelimiterCell[], units: readonly number[]): TableEdit | null {
  const changes: { from: number; to: number; insert: string }[] = [];
  cells.forEach((cell, i) => {
    const insert = formatColumnSpec(cell.spec.align, units[i]!);
    if (state.doc.sliceString(cell.specFrom, cell.specTo) !== insert) {
      changes.push({ from: cell.specFrom, to: cell.specTo, insert });
    }
  });
  return changes.length ? { changes } : null;
}

/**
 * Set one column's alignment by rewriting its delimiter cell alone (`:---`,
 * `:---:`, `---:` or `---`). Null when nothing would change.
 *
 * In a table that states no widths the cell keeps its count of dashes, so
 * the table still states none. In a table that states widths the cell keeps
 * its length instead, dashes and colons together, because the length is the
 * column's weight. Keeping the dashes there would change the row's total by
 * the colons, and a total that sits just past the point where widths count
 * could fall under it and lose every width.
 */
export function computeSetColumnAlign(state: EditorState, loc: TableCellLocation, align: ColumnAlignment): TableEdit | null {
  const cells = delimiterCells(state, loc.table);
  const cell = cells[loc.colIndex];
  if (!cell || cell.spec.align === align) {
    return null;
  }
  const colons = align === "center" ? 2 : align ? 1 : 0;
  const sized = statedWidths(state, loc.table) !== null;
  let units = sized ? Math.max(cell.spec.units, 3 + colons) : cell.spec.dashes + colons;
  if (sized) {
    // Equal dashes in every column would read as "no widths", so never end on them.
    const others = cells.filter((_, i) => i !== loc.colIndex).map((other) => other.spec.dashes);
    if (others.every((dashes) => dashes === units - colons)) {
      units += 1;
    }
  }
  return { changes: { from: cell.specFrom, to: cell.specTo, insert: formatColumnSpec(align, units) } };
}

/** Put the cell at `from` at `to` within one row, rewriting only the cells and the pipes between them. */
function moveCellsChange(state: EditorState, spans: CellSpan[], from: number, to: number): { from: number; to: number; insert: string } | null {
  if (from >= spans.length || from === to) {
    return null;
  }
  const target = Math.min(to, spans.length - 1);
  if (target === from) {
    return null;
  }
  const texts = spans.map((span) => state.doc.sliceString(span.from, span.to));
  const [moved] = texts.splice(from, 1);
  texts.splice(target, 0, moved!);
  return { from: spans[0]!.from, to: spans[spans.length - 1]!.to, insert: texts.join("|") };
}

/**
 * Move column `from` to position `to` in every row as one change: the
 * header, each data row, and the delimiter row, so the column's alignment
 * and width go with it. A row too short to have the column is left alone,
 * and one too short to reach `to` takes the column at its end. Cell text is
 * moved as written, escapes and padding included. Null when nothing moves.
 */
export function computeMoveColumn(state: EditorState, table: SyntaxNode, from: number, to: number): TableEdit | null {
  if (from === to || from < 0 || to < 0) {
    return null;
  }
  const changes: { from: number; to: number; insert: string }[] = [];
  for (const row of tableRows(table)) {
    const change = moveCellsChange(state, tableCellSpans(docSlice(state), row), from, to);
    if (change) {
      changes.push(change);
    }
  }
  const delimiter = table.getChildren("TableDelimiter")[0];
  if (delimiter) {
    const change = moveCellsChange(state, delimiterRowCellSpans(docSlice(state), delimiter), from, to);
    if (change) {
      changes.push(change);
    }
  }
  return changes.length ? { changes: changes.sort((a, b) => a.from - b.from) } : null;
}

/**
 * Move data row `from` to position `to`. Rows are numbered as in
 * `TableCellLocation.rows`: 0 is the header, which never moves and which
 * nothing moves above. Whole lines are put in the new order by one change
 * over the data rows, and nothing else in the document is touched. Null
 * when nothing moves.
 */
export function computeMoveRow(state: EditorState, table: SyntaxNode, from: number, to: number): TableEdit | null {
  const rows = tableRows(table);
  const hasHeader = !!table.getChild("TableHeader");
  const first = hasHeader ? 1 : 0;
  if (from === to || from < first || to < first || from >= rows.length || to >= rows.length) {
    return null;
  }
  const dataRows = rows.slice(first);
  const lines = dataRows.map((row) => {
    const line = state.doc.lineAt(row.from);
    return state.doc.sliceString(line.from, line.to);
  });
  const [moved] = lines.splice(from - first, 1);
  lines.splice(to - first, 0, moved!);
  const start = state.doc.lineAt(dataRows[0]!.from).from;
  const end = state.doc.lineAt(dataRows[dataRows.length - 1]!.from).to;
  return { changes: { from: start, to: end, insert: lines.join("\n") } };
}

/**
 * Tab and Shift-Tab move to the next and the previous cell and select all
 * of it, as a spreadsheet does, so the next keystroke replaces it. Tab in
 * the last cell of the last row adds a blank row and moves there. Shift-Tab
 * in the header's first cell does nothing here and is left to whatever else
 * handles the key: a key for moving does not add a column.
 */
export function computeTableTab(state: EditorState, forward: boolean): TableEdit | null {
  if (isMultiCursor(state)) {
    return null;
  }
  const loc = locateCell(state, state.selection.main.head);
  if (!loc) {
    return null;
  }
  const { rows, rowIndex, colIndex } = loc;
  const rowSpans = tableCellSpans(docSlice(state), rowAt(rows, rowIndex));
  const isLastCol = colIndex === rowSpans.length - 1;
  const isLastRow = rowIndex === rows.length - 1;

  if (forward && isLastRow && isLastCol) {
    return computeInsertRow(state, loc, "below");
  }

  let targetRow = rowIndex;
  let targetCol = colIndex + (forward ? 1 : -1);
  if (targetCol < 0) {
    if (rowIndex === 0) {
      return null;
    }
    targetRow = rowIndex - 1;
    targetCol = tableCellSpans(docSlice(state), rowAt(rows, targetRow)).length - 1;
  } else if (forward && targetCol >= rowSpans.length) {
    targetRow = rowIndex + 1;
    targetCol = 0;
  }
  const target = tableCellSpans(docSlice(state), rowAt(rows, targetRow))[targetCol];
  if (!target) {
    return null;
  }
  return { changes: [], selection: EditorSelection.range(target.from, target.to) };
}

/**
 * Whether `[from, to]` is inside one cell: true for a cursor in a cell, and
 * for a range whose two ends are in the same cell of the same table.
 *
 * The range case is an everyday one. Tab selects the whole of the cell it
 * moves to, so Return or a typed `|` right after Tab arrives with a range.
 * If only a cursor counted, Return would break the row and `|` would add a
 * column.
 *
 * The tables are compared as well as the row and column, since those are
 * numbered within each table: a range from one table into another could
 * otherwise match on the same pair of numbers. A range over two cells is
 * left to ordinary handling, as no one cell's rules apply to all of it.
 */
function withinOneCell(state: EditorState, from: number, to: number): boolean {
  const start = locateCell(state, from);
  const end = from === to ? start : locateCell(state, to);
  return !!start && !!end && start.table.from === end.table.from && start.rowIndex === end.rowIndex && start.colIndex === end.colIndex;
}

/**
 * Return in a cell writes `<br>` in place of the selection. A table row is
 * one line, so a line break there cannot be a new line of Markdown. `<br>`
 * is the one form written; a renderer reads `<br/>` and `<br />` as well.
 * On the delimiter row, or outside every cell of a raw table, Return is
 * left alone: a plain line break is what someone editing pipe text expects
 * there.
 */
export function computeTableReturn(state: EditorState): TableEdit | null {
  if (isMultiCursor(state)) {
    return null;
  }
  const range = state.selection.main;
  if (!withinOneCell(state, range.from, range.to)) {
    return null;
  }
  return {
    changes: { from: range.from, to: range.to, insert: "<br>" },
    selection: EditorSelection.cursor(range.from + "<br>".length),
  };
}

/**
 * A `|` typed in a cell is written `\|`, so it does not add a column. A
 * `|` inside inline code in a cell is escaped the same way: the table
 * parser splits a row on every pipe that is not escaped, whatever backticks
 * are around it.
 */
export function computeTablePipeEscape(state: EditorState, from: number, to: number, text: string): TableEdit | null {
  if (text !== "|" || isMultiCursor(state) || !withinOneCell(state, from, to)) {
    return null;
  }
  return {
    changes: { from, to, insert: "\\|" },
    selection: EditorSelection.cursor(from + 2),
  };
}

/**
 * Whether the main editor's table keys step aside: the selection is in a
 * table drawn as a table, which a cell's editor edits, or the document is
 * read-only. Tab in a table's last cell adds a row, so in a read-only
 * document even the keys that usually only move do nothing.
 */
function stepsAside(view: EditorView): boolean {
  const { from, to } = view.state.selection.main;
  return view.state.readOnly || insideRenderedTable(view.state, from, to);
}

/**
 * The main editor's keys and input rule for a table shown as raw pipe text.
 * A table drawn as a table is edited only through a cell's editor, so each
 * rule steps aside there. In a read-only document every rule steps aside.
 *
 * It has the highest precedence because the Markdown language binds Return
 * at high precedence, and an application's basic key bindings may bind Tab
 * to indentation. An application that installs completion with bindings at
 * the highest precedence puts it ahead of this extension, so that an open
 * completion list gets its keys first.
 */
export const tableEditingExtension: Extension = Prec.highest([
  EditorView.inputHandler.of((view, from, to, text) => {
    if (view.state.readOnly || insideRenderedTable(view.state, from, to)) {
      return false;
    }
    const spec = computeTablePipeEscape(view.state, from, to, text);
    if (!spec) {
      return false;
    }
    view.dispatch({ ...spec, userEvent: "input.type", scrollIntoView: true });
    return true;
  }),
  keymap.of([
    {
      key: "Enter",
      run(view: EditorView) {
        if (stepsAside(view)) {
          return false;
        }
        const spec = computeTableReturn(view.state);
        if (!spec) {
          return false;
        }
        view.dispatch({ ...spec, userEvent: "input", scrollIntoView: true });
        return true;
      },
    },
    {
      key: "Tab",
      run(view: EditorView) {
        if (stepsAside(view)) {
          return false;
        }
        const spec = computeTableTab(view.state, true);
        if (!spec) {
          return false;
        }
        view.dispatch({ ...spec, scrollIntoView: true });
        return true;
      },
    },
    {
      key: "Shift-Tab",
      run(view: EditorView) {
        if (stepsAside(view)) {
          return false;
        }
        const spec = computeTableTab(view.state, false);
        if (!spec) {
          return false;
        }
        view.dispatch({ ...spec, scrollIntoView: true });
        return true;
      },
    },
  ]),
]);
