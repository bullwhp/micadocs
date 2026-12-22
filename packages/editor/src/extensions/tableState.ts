// SPDX-License-Identifier: MIT
/**
 * The state behind tables that are edited as tables: what every table in the
 * document looks like, which one cell is being edited, and which tables are
 * shown as raw pipe text. Everything here is a function of an editor state,
 * so it can be tested without a view. The widget that draws a table and the
 * small editor inside a cell are built on top of this.
 *
 * One state field, `tableStateField`, holds three things:
 *
 * - `tables`: a model of every table, with its line range and, for each
 *   cell, its span (between the pipes) and its inner range (the text inside
 *   the padding). Only a table a change touched is read again; any other is
 *   shifted. Each model has an `id` that survives edits, so whatever is drawn
 *   for one table is never handed to another.
 * - `active`: the one cell being edited, if any, as positions mapped through
 *   every change. The cell's text is always `doc.slice(from, to)`: the
 *   document is the only copy.
 * - `asMarkdown`: the start positions of tables switched to raw text by
 *   hand. A table leaves the list once the cursor leaves it.
 *
 * A cell becomes active when a selection lands inside a cell of a drawn
 * table, unless that selection is the cell editor's own mirror (a
 * transaction annotated `tableCellSync`). That one rule serves every way
 * in: a click, Tab, an arrow key from the line above, an inserted table, a
 * search match, a jump to a section.
 */
import { Annotation, EditorSelection, Facet, MapMode, StateEffect, StateField } from "@codemirror/state";
import type { ChangeDesc, EditorState, SelectionRange, Text, Transaction } from "@codemirror/state";
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import type { SyntaxNode, Tree } from "@lezer/common";
import { markers, type MarkerScan } from "@micadocs/core";
import { columnWidthUnits, delimiterRowCellSpans, firstStrayLine, parseColumnSpec, tableCellSpans } from "@micadocs/render";

export type ColumnAlign = "left" | "center" | "right" | null;

export interface CellModel {
  /** The first character after the left pipe, or the row's start when the row has no leading pipe. */
  spanFrom: number;
  /** The right pipe's position, or the row's end. */
  spanTo: number;
  /** Where the cell's text starts, padding left out. Equal to `innerTo` in a blank cell. */
  innerFrom: number;
  innerTo: number;
}

export interface TableModel {
  /** The same across edits: it says "this is still that table" to whatever draws it. */
  id: number;
  /** The table node's own range. */
  from: number;
  to: number;
  /** The range of whole lines a block widget replaces. */
  lineFrom: number;
  lineTo: number;
  /** The header row, then the data rows. The delimiter row is never among them. */
  rows: CellModel[][];
  /** Each column's alignment, from the delimiter row. */
  aligns: ColumnAlign[];
  /** How many columns the header has. Data rows are drawn padded or cut to it. */
  columns: number;
  /** The column weights the delimiter row states, or null when the columns size themselves. */
  widthUnits: number[] | null;
  /**
   * The index in `rows` of the first row that is really text running on from
   * the table: a line written straight under it with no blank line between,
   * which the parser makes a row. Null when there is none. That row and
   * every row after it are drawn apart, with a way to separate them.
   */
  strayRow: number | null;
  /** Why the table is shown as raw pipe text, or null when it is drawn as a table. */
  raw: RawReason | null;
  /** The whole table is inside a selection (select-all, say), and is drawn tinted. */
  selected: boolean;
}

/**
 * Why a table is not drawn as a table: the preference is off; it was
 * switched to raw text by hand; a selection covers part of it; a marker pair
 * crosses its cells; or it sits inside a list item or a quote.
 */
export type RawReason = "preference" | "markdown" | "selection" | "markers" | "nested";

export interface ActiveCell {
  /** A new number each time a cell is opened, kept while that cell stays open. One cell editor is kept per key. */
  key: number;
  tableId: number;
  /**
   * The cell's pipes. They are mapped through each change, where a deleted
   * pipe means the cell is gone, and then read again from the table as it
   * parses now, so they always name the pipes as they are.
   */
  spanFrom: number;
  spanTo: number;
  /**
   * The range of text the cell editor shows. Both ends take in text typed at
   * them, so typing at either end stays inside. The range is also what says
   * which cell this is: the one whose span holds all of it.
   */
  from: number;
  to: number;
}

export interface TablesValue {
  tables: readonly TableModel[];
  active: ActiveCell | null;
  asMarkdown: readonly number[];
}

/** Marks a transaction that mirrors the cell editor into the document. It never opens a cell and never closes one. */
export const tableCellSync = Annotation.define<boolean>();

/** Open the cell at a position (anywhere inside a cell's span), or close the cell editor with null. */
export const setActiveCell = StateEffect.define<number | null>();

/** Switch the table that starts at this position between raw text and a drawn table. */
export const toggleTableMarkdown = StateEffect.define<number>();

/**
 * Whether tables are drawn as tables at all. The last value given wins, and
 * with none given the answer is true. Set to false, every table is raw pipe
 * text.
 */
export const printedTablesFacet = Facet.define<boolean, boolean>({
  combine: (values) => (values.length ? values[values.length - 1]! : true),
});

/**
 * Whether the person may change the document's tables. An editor can be
 * writable for someone whose changes will not be kept; for them a table is
 * drawn but never opens a cell editor. The last value given wins, and with
 * none given the answer is true.
 */
export const tableEditableFacet = Facet.define<boolean, boolean>({
  combine: (values) => (values.length ? values[values.length - 1]! : true),
});

/** Whether no cell may be opened: the editor is read-only, or tables are not editable. */
export function tablesReadOnly(state: EditorState): boolean {
  return state.readOnly || !state.facet(tableEditableFacet);
}

let nextTableId = 1;
let nextActivationKey = 1;

function sliceOf(state: EditorState): (from: number, to: number) => string {
  return (from, to) => state.doc.sliceString(from, to);
}

/**
 * A cell's inner range: its span without the white space around the text.
 * A blank cell's range is empty and sits one space in, or at the span's
 * start for `||`.
 *
 * @param text - The span's own text.
 */
export function cellInner(text: string, spanFrom: number, spanTo: number): { innerFrom: number; innerTo: number } {
  const lead = text.length - text.trimStart().length;
  const trail = text.length - text.trimEnd().length;
  if (lead === text.length) {
    const at = spanFrom + Math.min(1, text.length);
    return { innerFrom: at, innerTo: at };
  }
  return { innerFrom: spanFrom + lead, innerTo: spanTo - trail };
}

function rowCells(state: EditorState, row: SyntaxNode): CellModel[] {
  return tableCellSpans(sliceOf(state), row).map((span) => {
    const { innerFrom, innerTo } = cellInner(state.doc.sliceString(span.from, span.to), span.from, span.to);
    return { spanFrom: span.from, spanTo: span.to, innerFrom, innerTo };
  });
}

function columnAligns(state: EditorState, table: SyntaxNode): ColumnAlign[] {
  const delimiter = table.getChild("TableDelimiter");
  if (!delimiter) {
    return [];
  }
  return delimiterRowCellSpans(sliceOf(state), delimiter).map(({ from, to }) => {
    const spec = state.doc.sliceString(from, to).trim();
    const leading = spec.startsWith(":");
    const trailing = spec.endsWith(":");
    if (leading && trailing) {
      return "center";
    }
    if (trailing) {
      return "right";
    }
    return leading ? "left" : null;
  });
}

/**
 * Every table in the tree, each with whether it is nested. A table directly
 * under the document can be drawn; one inside a list item or a quote has a
 * prefix on each of its lines that a widget cannot own, so it stays raw.
 */
function findTables(tree: Tree): { node: SyntaxNode; nested: boolean }[] {
  const out: { node: SyntaxNode; nested: boolean }[] = [];
  tree.iterate({
    enter(ref) {
      if (ref.name === "Table") {
        out.push({ node: ref.node, nested: ref.node.parent?.name !== "Document" });
        return false;
      }
      // Only these blocks can hold a table. Inline content is never entered.
      return ref.name === "Document" || ref.name === "Blockquote" || ref.name === "BulletList" || ref.name === "OrderedList" || ref.name === "ListItem";
    },
  });
  return out;
}

type BareModel = Omit<TableModel, "raw" | "selected">;

function rowNodesOf(node: SyntaxNode): SyntaxNode[] {
  const header = node.getChild("TableHeader");
  return header ? [header, ...node.getChildren("TableRow")] : node.getChildren("TableRow");
}

function buildModel(state: EditorState, node: SyntaxNode, id: number): BareModel {
  const rowNodes = rowNodesOf(node);
  const rows = rowNodes.map((row) => rowCells(state, row));
  const lineFrom = state.doc.lineAt(node.from).from;
  const lineTo = state.doc.lineAt(Math.max(node.from, node.to - 1)).to;
  const stray = firstStrayLine(rowNodes.slice(1).map((row) => state.doc.sliceString(row.from, row.to)));
  const delimiter = node.getChild("TableDelimiter");
  const widthUnits = delimiter
    ? columnWidthUnits(
        delimiterRowCellSpans(sliceOf(state), delimiter).map((span) => parseColumnSpec(state.doc.sliceString(span.from, span.to))),
        rows.map((row) => row.map((cell) => state.doc.sliceString(cell.spanFrom, cell.spanTo))),
      )
    : null;
  return {
    id,
    from: node.from,
    to: node.to,
    lineFrom,
    lineTo,
    rows,
    aligns: columnAligns(state, node),
    columns: rows[0]?.length ?? 0,
    widthUnits,
    strayRow: stray < 0 ? null : stray + 1,
  };
}

/** A table's line range and cell spans: what placing a marker needs to know to stay out of the table's structure. */
export interface TableCellLayout {
  lineFrom: number;
  lineTo: number;
  /** The header row, then the data rows. The delimiter row is never among them. */
  rows: CellModel[][];
}

/**
 * Every table in `state`, nested ones included, from a parse that reaches
 * `upTo`.
 *
 * This does not read `tableStateField`. The field reads whatever has been
 * parsed so far, and in a long document whose editor is not on screen the
 * parse can stop short of the table in question.
 */
export function tablesForAnchoring(state: EditorState, upTo: number = state.doc.length): TableCellLayout[] {
  const tree = ensureSyntaxTree(state, Math.min(upTo, state.doc.length), 200) ?? syntaxTree(state);
  return findTables(tree).map(({ node }) => ({
    lineFrom: state.doc.lineAt(node.from).from,
    lineTo: state.doc.lineAt(Math.max(node.from, node.to - 1)).to,
    rows: rowNodesOf(node).map((row) => rowCells(state, row)),
  }));
}

/** The cell in column `index` of the row on 1-based source line `line`, when that line is a row of one of `tables`. */
export function readingCell(tables: readonly TableCellLayout[], doc: Text, cell: { line: number; index: number }): CellModel | null {
  if (cell.line < 1 || cell.line > doc.lines) {
    return null;
  }
  const line = doc.line(cell.line);
  for (const table of tables) {
    const row = table.rows.find((cells) => cells[0] !== undefined && cells[0].spanFrom >= line.from && cells[0].spanFrom <= line.to);
    if (row) {
      return row[cell.index] ?? null;
    }
  }
  return null;
}

function shiftModel(model: TableModel, changes: ChangeDesc): TableModel {
  const map = (pos: number, assoc: -1 | 1) => changes.mapPos(pos, assoc);
  if (map(model.lineFrom, 1) === model.lineFrom && map(model.lineTo, -1) === model.lineTo) {
    // Every change is after the table, or touches it, in which case the model is built again anyway.
    return model;
  }
  return {
    ...model,
    from: map(model.from, 1),
    to: map(model.to, -1),
    lineFrom: map(model.lineFrom, 1),
    lineTo: map(model.lineTo, -1),
    rows: model.rows.map((row) =>
      row.map((cell) => ({
        spanFrom: map(cell.spanFrom, 1),
        spanTo: map(cell.spanTo, -1),
        innerFrom: map(cell.innerFrom, 1),
        innerTo: map(cell.innerTo, -1),
      })),
    ),
  };
}

// One scan of a document's markers serves every table in it, and every
// selection change until the text changes. Keyed by the document's text
// object, which is replaced on each change, so an entry goes away with it.
const markerScans = new WeakMap<Text, MarkerScan>();

function markersOf(doc: Text): MarkerScan {
  let scan = markerScans.get(doc);
  if (!scan) {
    scan = markers.scan(doc.toString());
    markerScans.set(doc, scan);
  }
  return scan;
}

/**
 * Whether the table holds a marker a cell editor cannot own: a pair of
 * comment or suggestion markers that reaches into the table without sitting
 * wholly inside one cell, or a marker with no partner. Markers are the
 * format's, read by `@micadocs/core` over the whole document, so a pair that
 * opens above the table and closes inside it counts.
 */
function hasCrossingMarkers(state: EditorState, model: BareModel): boolean {
  if (!markers.hasMarkerShape(state.doc.sliceString(model.from, model.to))) {
    return false;
  }
  const scan = markersOf(state.doc);
  if (scan.orphans.some((orphan) => orphan.start < model.to && orphan.end > model.from)) {
    return true;
  }
  const cells = model.rows.flat();
  return scan.segments.some(
    (segment) => segment.start < model.to && segment.end > model.from && !cells.some((cell) => segment.start >= cell.spanFrom && segment.end <= cell.spanTo),
  );
}

/** The cell whose span holds `pos`, both ends included, with its row and column. */
export function cellAtPos(model: Pick<TableModel, "rows">, pos: number): { row: number; col: number; cell: CellModel } | null {
  for (let r = 0; r < model.rows.length; r++) {
    const row = model.rows[r]!;
    for (let c = 0; c < row.length; c++) {
      const cell = row[c]!;
      if (pos >= cell.spanFrom && pos <= cell.spanTo) {
        return { row: r, col: c, cell };
      }
    }
  }
  return null;
}

/**
 * A position inside a cell of `model` for a cursor at `pos`: `pos` itself
 * when it is in a cell, and otherwise the nearest end of the nearest cell's
 * text, as for a cursor on a row's last pipe, at a line's end or on the
 * delimiter row. Null for a table with no cells.
 */
export function cellPosNear(model: Pick<TableModel, "rows">, pos: number): number | null {
  if (cellAtPos(model, pos)) {
    return pos;
  }
  let best: number | null = null;
  let bestDistance = Infinity;
  for (const row of model.rows) {
    for (const cell of row) {
      const before = pos < cell.spanFrom;
      const distance = before ? cell.spanFrom - pos : pos - cell.spanTo;
      if (distance < bestDistance) {
        bestDistance = distance;
        best = before ? cell.innerFrom : cell.innerTo;
      }
    }
  }
  return best;
}

/**
 * Whether a cursor at `pos` is in the text of `table`.
 *
 * Every position from the table's first line to the end of its last is,
 * but for the very last one, which depends on how the last row is written.
 * After a closing pipe, a cursor at the end of the line is after the
 * table. With no closing pipe the last cell's text runs to the end of the
 * line, so a cursor there is in that cell, at the end of its text, and
 * what is typed there is typed in the cell.
 */
function holdsCursor(table: Pick<TableModel, "lineFrom" | "lineTo" | "rows">, pos: number): boolean {
  if (pos < table.lineFrom || pos > table.lineTo) {
    return false;
  }
  if (pos < table.lineTo) {
    return true;
  }
  const lastRow = table.rows[table.rows.length - 1];
  const lastCell = lastRow?.[lastRow.length - 1];
  return !!lastCell && lastCell.spanTo >= table.lineTo;
}

/**
 * The drawn table that holds `pos`. The table's own end is in it only when
 * the last row has no closing pipe (see `holdsCursor`); after a closing
 * pipe, a cursor there is after the table.
 */
export function widgetTableAt(value: TablesValue, pos: number): TableModel | null {
  return value.tables.find((table) => table.raw === null && holdsCursor(table, pos)) ?? null;
}

/**
 * Where the active cell is in its table now, or null when it can no longer
 * be found, in which case the cell editor closes.
 *
 * The cell is the one whose span holds the whole mapped text range. It is
 * not "the cell whose span still equals the mapped span": a blank `| |`
 * cell's text range sits on its right pipe, and that of `||` or an unpadded
 * `|x|` on a pipe at either end, so the first character typed there is
 * inserted at the very edge of the span. Mapping a span from one side cannot
 * follow that insertion, and the cell would seem to vanish under the first
 * keystroke. The text range is mapped to take in insertions at both ends,
 * so it holds every character typed in the cell.
 */
export function activeCellLocation(value: TablesValue): { table: TableModel; row: number; col: number; cell: CellModel } | null {
  const active = value.active;
  if (!active) {
    return null;
  }
  const table = value.tables.find((model) => model.id === active.tableId && model.raw === null);
  if (!table) {
    return null;
  }
  const hit = cellAtPos(table, active.from);
  if (!hit || active.to > hit.cell.spanTo) {
    return null;
  }
  return { table, ...hit };
}

/**
 * Told when the active cell had to be opened again after a change made
 * through its own editor. That should never happen (see `recoverOwnCell`),
 * so an application may want to hear of it. Only the row and column are
 * given, never the cell's text. Nothing listens by default.
 */
export const cellRecoveryReport: { listener: ((where: { row: number; col: number }) => void) | null } = {
  listener: null,
};

/**
 * The cell editor's own change left the active cell unfound. Its changes
 * stay inside the cell, so this is a fault in the mapping, and closing the
 * editor would send the next keystrokes to the main editor at the table's
 * edge. The same row and column are opened again under the same key, so
 * the same cell editor keeps its focus.
 */
function recoverOwnCell(
  tables: readonly TableModel[],
  prior: { tableId: number; key: number; row: number; col: number },
  mapped: ActiveCell | null,
): ActiveCell | null {
  const table = tables.find((model) => model.id === prior.tableId && model.raw === null);
  const cell = table?.rows[prior.row]?.[prior.col];
  if (!table || !cell) {
    return null;
  }
  const clamp = (pos: number) => Math.max(cell.spanFrom, Math.min(cell.spanTo, pos));
  const from = mapped ? clamp(mapped.from) : cell.innerFrom;
  const to = mapped ? Math.max(from, clamp(mapped.to)) : cell.innerTo;
  cellRecoveryReport.listener?.({ row: prior.row, col: prior.col });
  return { key: prior.key, tableId: table.id, spanFrom: cell.spanFrom, spanTo: cell.spanTo, from, to };
}

/** A newly opened cell. Its editor shows the cell's inner text. */
function activate(table: TableModel, pos: number): ActiveCell | null {
  // A position before the first cell, such as the header's leading pipe
  // where a cursor moving down into the table lands, means the first cell.
  const first = table.rows[0]?.[0];
  const hit = cellAtPos(table, pos) ?? (first && pos <= first.spanFrom ? cellAtPos(table, first.spanFrom) : null);
  if (!hit) {
    return null;
  }
  return {
    key: nextActivationKey++,
    tableId: table.id,
    spanFrom: hit.cell.spanFrom,
    spanTo: hit.cell.spanTo,
    from: hit.cell.innerFrom,
    to: hit.cell.innerTo,
  };
}

function mapActive(active: ActiveCell, changes: ChangeDesc): ActiveCell | null {
  // A left pipe that was deleted, or a right one, means the cell itself is
  // gone: its row or column was deleted, or the whole table.
  const spanFrom = changes.mapPos(active.spanFrom, 1, MapMode.TrackBefore);
  const spanTo = changes.mapPos(active.spanTo, -1, MapMode.TrackAfter);
  if (spanFrom === null || spanTo === null) {
    return null;
  }
  return {
    key: active.key,
    tableId: active.tableId,
    spanFrom,
    spanTo,
    from: changes.mapPos(active.from, -1),
    to: changes.mapPos(active.to, 1),
  };
}

/** Whether a selection range covers only part of `[from, to)`, which is what sends a table back to raw text. */
function partlyCovers(range: SelectionRange, from: number, to: number): boolean {
  if (range.empty) {
    return false;
  }
  const startsInside = range.from > from && range.from < to;
  const endsInside = range.to > from && range.to < to;
  const contains = range.from <= from && range.to >= to;
  return !contains && (startsInside || endsInside);
}

function rawReason(state: EditorState, model: BareModel, nested: boolean, asMarkdown: readonly number[]): RawReason | null {
  if (!state.facet(printedTablesFacet)) {
    return "preference";
  }
  if (nested) {
    return "nested";
  }
  if (asMarkdown.includes(model.from)) {
    return "markdown";
  }
  const ranges = state.selection.ranges;
  if (ranges.length > 1 && ranges.some((range) => range.to >= model.lineFrom && range.from <= model.lineTo)) {
    return "selection";
  }
  const main = state.selection.main;
  if (partlyCovers(main, model.lineFrom, model.lineTo)) {
    // A selection inside one cell is the cell editor's own mirror, Tab's
    // selection of a whole cell or a search match, and the table stays
    // drawn. Any other partial selection, such as a drag from a paragraph
    // into the table or a range over two cells, makes it raw.
    const start = cellAtPos(model, main.from);
    const end = cellAtPos(model, main.to);
    if (!start || !end || start.cell !== end.cell) {
      return "selection";
    }
  }
  if (hasCrossingMarkers(state, model)) {
    return "markers";
  }
  return null;
}

interface PriorModel {
  /** Already shifted into the new document. */
  model: TableModel;
  /** Whether the transaction's changes touched this table. If so its cell positions cannot be trusted. */
  touched: boolean;
}

/**
 * Work out every table model again. A model from before, already shifted
 * through the transaction, lends its id to the table now in its place, and
 * lends the whole model when no change touched it.
 */
function computeTables(state: EditorState, previous: readonly PriorModel[], asMarkdown: readonly number[]): TableModel[] {
  const found = findTables(syntaxTree(state));
  // One id for each table: when a blank line splits a table in two, the halves must not share one.
  const used = new Set<number>();
  return found.map(({ node, nested }) => {
    const reusable = previous.find((prior) => !prior.touched && prior.model.from === node.from && prior.model.to === node.to);
    const overlapping = reusable ?? previous.find((prior) => prior.model.from < node.to && prior.model.to > node.from && !used.has(prior.model.id));
    let id = overlapping?.model.id ?? nextTableId++;
    if (used.has(id)) {
      id = nextTableId++;
    }
    used.add(id);
    const base = reusable && reusable.model.id === id ? reusable.model : buildModel(state, node, id);
    const raw = rawReason(state, base, nested, asMarkdown);
    const main = state.selection.main;
    const selected = raw === null && !main.empty && main.from <= base.lineFrom && main.to >= base.lineTo;
    return { ...base, raw, selected };
  });
}

/**
 * What a selection set in the document does to the active cell: a cell to
 * open, null to close, or undefined to leave things as they are.
 */
function selectionActivation(value: TablesValue, state: EditorState): ActiveCell | null | undefined {
  if (tablesReadOnly(state)) {
    return null;
  }
  const main = state.selection.main;
  if (state.selection.ranges.length > 1) {
    return null;
  }
  const table = widgetTableAt(value, main.head);
  if (!table) {
    return null;
  }
  // Already inside the active cell: keep its range. It may hold spaces just
  // typed at either end, and trimming again would swallow them.
  const active = value.active;
  if (active && active.tableId === table.id && main.from >= active.from && main.to <= active.to) {
    return undefined;
  }
  const anchorCell = cellAtPos(table, main.anchor);
  const headCell = cellAtPos(table, main.head);
  if (!main.empty && (!anchorCell || !headCell || anchorCell.cell !== headCell.cell)) {
    return null;
  }
  return activate(table, main.head);
}

export const tableStateField = StateField.define<TablesValue>({
  create(state) {
    return { tables: computeTables(state, [], []), active: null, asMarkdown: [] };
  },
  update(value, tr: Transaction) {
    let { active, asMarkdown } = value;
    // Where the active cell was before this change, for `recoverOwnCell`.
    const priorLocation = tr.docChanged && tr.annotation(tableCellSync) && active ? activeCellLocation(value) : null;
    const priorKey = active?.key;
    let previous: PriorModel[] = value.tables.map((model) => ({ model, touched: false }));
    if (tr.docChanged) {
      active = active && mapActive(active, tr.changes);
      asMarkdown = asMarkdown.map((pos) => tr.changes.mapPos(pos, 1));
      previous = value.tables.map((model) => ({
        model: shiftModel(model, tr.changes),
        touched: tr.changes.touchesRange(model.lineFrom, model.lineTo) !== false,
      }));
    }
    for (const effect of tr.effects) {
      if (effect.is(toggleTableMarkdown)) {
        asMarkdown = asMarkdown.includes(effect.value) ? asMarkdown.filter((pos) => pos !== effect.value) : [...asMarkdown, effect.value];
      }
    }
    const state = tr.state;
    if (asMarkdown.length) {
      // A table stays raw only until the cursor leaves it.
      const head = state.selection.main.head;
      asMarkdown = asMarkdown.filter((pos) => {
        const prior = previous.find((entry) => entry.model.from === pos);
        return !prior || (head >= prior.model.lineFrom && head <= prior.model.lineTo);
      });
    }
    const needsRebuild =
      tr.docChanged ||
      tr.selection !== undefined ||
      tr.effects.length > 0 ||
      asMarkdown !== value.asMarkdown ||
      syntaxTree(tr.startState) !== syntaxTree(state) ||
      tr.startState.facet(printedTablesFacet) !== state.facet(printedTablesFacet) ||
      tablesReadOnly(tr.startState) !== tablesReadOnly(state);
    if (!needsRebuild) {
      return value;
    }
    const tables = computeTables(state, previous, asMarkdown);
    let next: TablesValue = { tables, active, asMarkdown };

    let explicit: ActiveCell | null | undefined;
    for (const effect of tr.effects) {
      if (effect.is(setActiveCell)) {
        const pos = effect.value;
        const table = pos === null ? null : widgetTableAt(next, pos);
        explicit = table && pos !== null ? activate(table, pos) : null;
      }
    }
    if (explicit !== undefined) {
      active = explicit;
    } else if (tr.selection !== undefined && !tr.annotation(tableCellSync)) {
      const moved = selectionActivation(next, state);
      if (moved !== undefined) {
        active = moved;
      }
    }
    if (tablesReadOnly(state)) {
      active = null;
    }
    next = { tables, active, asMarkdown };
    const location = active ? activeCellLocation(next) : null;
    if (active && location) {
      if (location.cell.spanFrom !== active.spanFrom || location.cell.spanTo !== active.spanTo) {
        // Take the pipes as they are now, so that the next change's check
        // for a deleted cell tests the real pipes and not a character typed
        // beside one.
        next = { tables, active: { ...active, spanFrom: location.cell.spanFrom, spanTo: location.cell.spanTo }, asMarkdown };
      }
    } else if (priorLocation && priorKey !== undefined && explicit === undefined && !tablesReadOnly(state)) {
      const recovered = recoverOwnCell(tables, { tableId: priorLocation.table.id, key: priorKey, row: priorLocation.row, col: priorLocation.col }, active);
      next = { tables, active: recovered, asMarkdown };
    } else if (active) {
      next = { tables, active: null, asMarkdown };
    }
    return next;
  },
});

/** The active cell's text range in `state`, or null. */
export function activeCellRange(state: EditorState): { from: number; to: number } | null {
  const value = state.field(tableStateField, false);
  if (!value?.active || !activeCellLocation(value)) {
    return null;
  }
  return { from: value.active.from, to: value.active.to };
}

/**
 * Whether `[from, to]` is inside a drawn table without covering all of it.
 * The main editor must not edit there: that text is hidden behind the
 * table, and is changed only through a cell editor. A selection over the
 * whole table, as select-all makes, is an ordinary selection.
 */
export function insideRenderedTable(state: EditorState, from: number, to: number = from): boolean {
  const value = state.field(tableStateField, false);
  return !!value?.tables.some((table) => {
    if (table.raw !== null) {
      return false;
    }
    if (from === to) {
      // A cursor at the table's start would type into its header row. One
      // at its end is after the table when the last row has a closing
      // pipe, and in the last cell when it has none.
      return holdsCursor(table, from);
    }
    // A range must overlap the table's text. One that only ends where the
    // table starts (the line above with its line break) or starts where it
    // ends is outside. And a range over the whole table is not "inside" it.
    return from < table.lineTo && to > table.lineFrom && !(from <= table.lineFrom && to >= table.lineTo);
  });
}

/** Whether the table that starts at `from` is drawn as a table. The live preview leaves such a table alone. */
export function isWidgetTable(state: EditorState, from: number): boolean {
  const value = state.field(tableStateField, false);
  return !!value?.tables.some((table) => table.from === from && table.raw === null);
}

/**
 * A selection for the cell at a row and column of `table`: all of its text,
 * as Tab selects it, or a cursor at the text's start or end. Null when the
 * table has no such cell.
 */
export function selectCell(table: TableModel, row: number, col: number, mode: "all" | "start" | "end" = "all"): SelectionRange | null {
  const cell = table.rows[row]?.[col];
  if (!cell) {
    return null;
  }
  if (mode === "start") {
    return EditorSelection.cursor(cell.innerFrom);
  }
  if (mode === "end") {
    return EditorSelection.cursor(cell.innerTo);
  }
  return EditorSelection.range(cell.innerFrom, cell.innerTo);
}
