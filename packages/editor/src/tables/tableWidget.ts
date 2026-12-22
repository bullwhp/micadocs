// SPDX-License-Identifier: MIT
/**
 * A table drawn as a real `<table>`: a block widget over all of the
 * table's lines. The widgets come from a state field, because an editor
 * takes block decorations only from a set it is given directly.
 *
 * - A cell that is not being edited holds HTML from the renderer, one cell
 *   at a time, parsed as a table of one cell so that its text stays inline.
 *   Links and math look as they do in a rendered view. A cell's own text
 *   never reaches `innerHTML`; only the renderer's output does.
 * - The one active cell (see the table state) holds a nested editor. The
 *   widget's element, and with it that editor, its focus and any input
 *   method composition, lasts through every update: the element is kept
 *   for the same table, known by its id, and when the table changes shape
 *   its rows are laid out again around the active one, never through it.
 * - The document never changes shape here. A cell edit changes that cell's
 *   own text and nothing else. A table is never padded or written out
 *   again: an edit changes only the text it is about.
 *
 * Keys, inside a cell:
 *
 *     Tab, Shift-Tab      the next or previous cell, its text selected;
 *                         Tab in the last cell adds a row
 *     ArrowUp, ArrowDown  on the cell's first or last drawn line: the cell
 *                         above or below, then out of the table at its edge
 *     ArrowLeft, Right    at the cell's start or end: the previous or next
 *                         cell, then out of the table
 *     Escape              out of the table, to the line after it
 *     Mod-a               the cell, and again for the whole document
 *     Mod-z, Mod-y        undo and redo of the document
 *     Return, `|`         `<br>` and `\|`, so a row stays one line
 *     Shift-F10, Menu     the table menu, which a context click also opens
 *
 * From the main editor: ArrowDown on the line above a table enters its
 * first cell, and ArrowUp on the line below enters its last row.
 * ArrowRight or Delete at the end of the line above enter the first cell,
 * and ArrowLeft or Backspace at the start of the line below enter the last
 * cell, so Backspace never eats the table.
 */
import { getSearchQuery, searchPanelOpen } from "@codemirror/search";
import { Compartment, EditorSelection, Prec, StateField } from "@codemirror/state";
import type { EditorState, Extension, StateEffect } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, WidgetType, keymap, runScopeHandlers } from "@codemirror/view";
import type { DecorationSet, ViewUpdate } from "@codemirror/view";
import { cellTaskState, docLinkTarget, drawMathIn, prepareMathIn } from "@micadocs/render";
import { livePreviewRefresh } from "../extensions/decorations.js";
import {
  activeCellLocation,
  activeCellRange,
  cellPosNear,
  insideRenderedTable,
  selectCell,
  setActiveCell,
  tableCellSync,
  tableStateField,
  tablesReadOnly,
  toggleTableMarkdown,
  widgetTableAt,
} from "../extensions/tableState.js";
import type { CellModel, TableModel, TablesValue } from "../extensions/tableState.js";
import { isMacPlatform } from "../helpers/clickGesture.js";
import { openSafeUrl } from "../helpers/safeNavigation.js";
import { activeAnchorField, commentOwnershipFacet, commentsVisibilityFacet, setActiveAnchor } from "../review/commentAnchorDecorations.js";
import { restoreCellAnchors } from "./cellAnchors.js";
import { cellNodes, forgetCells } from "./cellMarkup.js";
import { tableHostOf, type TableHost } from "./host.js";
import { CellEditor, drawsMath, flattenCellText, showCellMenu } from "./tableCellEditor.js";
import type { CellExit } from "./tableCellEditor.js";
import { TableChrome } from "./tableChrome.js";
import { buildTableMenuDom, tableMenuTooltipView } from "./tableContextMenu.js";
import { computeTableTab, locateCell } from "./tableEditing.js";

// ── Cells that are drawn ─────────────────────────────────────────────────────

/** How a cell that is not being edited is drawn. */
interface CellDrawing {
  host: TableHost;
  /** Whether math is typeset. See `drawsMath`. */
  math: boolean;
  readOnly: boolean;
}

/** A drawn cell's checkbox: a box at the start of the cell's text. */
const CELL_TASK_SELECTOR = "input.cm-table-cell-task";

function fillStaticCell(el: HTMLElement, drawing: CellDrawing, text: string): void {
  const { readOnly } = drawing;
  // The renderer's own output, which escapes everything it was given, already parsed (`cellMarkup.ts`).
  const drawn = cellNodes(drawing.host, drawing.math, text);
  el.replaceChildren(...drawn.nodes);
  // The renderer draws a cell's box disabled. A table that can be edited
  // enables it, since a disabled control swallows the pointer, and ticks it
  // from its own mousedown handler.
  for (const box of el.querySelectorAll<HTMLInputElement>(':scope > input[type="checkbox"]')) {
    box.classList.add("cm-live-task-checkbox", "cm-table-cell-task");
    box.disabled = readOnly;
  }
  // Math first: preparing it lifts markers out of each expression, so the
  // next step can wrap an expression whole.
  if (drawing.math) {
    void drawMathIn(prepareMathIn(el, document, drawn.anchorKey));
  }
  restoreCellAnchors(el, drawn.anchorKey);
}

// ── Snapshots and the widget ─────────────────────────────────────────────────

interface Snapshot {
  texts: string[][];
  aligns: TableModel["aligns"];
  columns: number;
  widthUnits: number[] | null;
  strayRow: number | null;
}

const snapshots = new WeakMap<CellModel[][], Snapshot>();
/**
 * The last snapshot of each table, by its id. An edit elsewhere that only
 * moved a table leaves its texts as they were, so it gets the same
 * snapshot again, and with it the same widget.
 */
const lastSnapshotById = new Map<number, Snapshot>();

function sameSnapshot(a: Snapshot, b: Snapshot): boolean {
  return (
    a.columns === b.columns &&
    a.strayRow === b.strayRow &&
    String(a.widthUnits) === String(b.widthUnits) &&
    a.texts.length === b.texts.length &&
    a.aligns.length === b.aligns.length &&
    a.aligns.every((align, i) => align === b.aligns[i]) &&
    a.texts.every((row, r) => {
      const other = b.texts[r]!;
      return row.length === other.length && row.every((text, c) => text === other[c]);
    })
  );
}

/** The table's cell texts. Kept for each model, and shared between models whose texts are the same. */
function snapshotFor(state: EditorState, table: TableModel): Snapshot {
  let snapshot = snapshots.get(table.rows);
  if (!snapshot) {
    snapshot = {
      texts: table.rows.map((row) => row.map((cell) => state.doc.sliceString(cell.innerFrom, cell.innerTo))),
      aligns: table.aligns,
      columns: table.columns,
      widthUnits: table.widthUnits,
      strayRow: table.strayRow,
    };
    const previous = lastSnapshotById.get(table.id);
    if (previous && sameSnapshot(previous, snapshot)) {
      snapshot = previous;
    }
    lastSnapshotById.set(table.id, snapshot);
    snapshots.set(table.rows, snapshot);
  }
  return snapshot;
}

const controllers = new WeakMap<HTMLElement, TableController>();
/** The height last measured for each table, by its id. See `TableWidget.estimatedHeight`. */
const measuredHeights = new Map<number, number>();

/** The height recorded for the table with this id, if any. For tests. */
export function measuredTableHeight(id: number): number | undefined {
  return measuredHeights.get(id);
}
const viewControllers = new WeakMap<EditorView, Set<TableController>>();

class TableWidget extends WidgetType {
  constructor(
    readonly id: number,
    readonly snapshot: Snapshot,
  ) {
    super();
  }

  override eq(other: TableWidget): boolean {
    return other.id === this.id && other.snapshot === this.snapshot;
  }

  toDOM(view: EditorView): HTMLElement {
    const controller = new TableController(view, this.id);
    controller.render(this.snapshot);
    return controller.dom;
  }

  /** Keep the element for the same table. Its controller reads the state again after every update. */
  override updateDOM(dom: HTMLElement): boolean {
    const controller = controllers.get(dom);
    return !!controller && controller.id === this.id;
  }

  override destroy(dom: HTMLElement): void {
    controllers.get(dom)?.destroy();
  }

  /**
   * The height the editor last measured for this table, when there is one.
   *
   * Every keystroke in a cell gives the table a new widget, and the editor
   * sizes a changed block widget from this estimate until it next
   * measures. A rough guess from the number of rows can be far too small
   * for a table of wrapping cells. The document then shrinks for a frame,
   * the scroller is held at its new end, and after the next measure the
   * page stays there, with the cursor out of sight. Answering the measured
   * height makes the swap change nothing.
   */
  override get estimatedHeight(): number {
    return measuredHeights.get(this.id) ?? this.snapshot.texts.length * 37 + 18;
  }

  override ignoreEvent(): boolean {
    return true;
  }

  override coordsAt(dom: HTMLElement, pos: number, side: number) {
    return controllers.get(dom)?.coordsAt(pos, side) ?? null;
  }
}

/** One widget for each snapshot, so a table that did not change hands the editor the very same widget. */
const widgets = new WeakMap<Snapshot, TableWidget>();

function buildDecorations(state: EditorState): DecorationSet {
  const value = state.field(tableStateField);
  const ranges = [];
  for (const table of value.tables) {
    if (table.raw !== null) {
      continue;
    }
    const snapshot = snapshotFor(state, table);
    let widget = widgets.get(snapshot);
    if (!widget || widget.id !== table.id) {
      widget = new TableWidget(table.id, snapshot);
      widgets.set(snapshot, widget);
    }
    ranges.push(Decoration.replace({ block: true, widget }).range(table.lineFrom, table.lineTo));
  }
  return Decoration.set(ranges);
}

/** The block widgets, one for each table that is drawn. Needs `tableStateField`. */
export const tableDecorationsField = StateField.define<DecorationSet>({
  create: buildDecorations,
  update(decorations, tr) {
    if (tr.startState.field(tableStateField) === tr.state.field(tableStateField)) {
      return decorations.map(tr.changes);
    }
    return buildDecorations(tr.state);
  },
  provide: (field) => EditorView.decorations.from(field),
});

// ── The controller: one for each drawn table ─────────────────────────────────

function placeInOrder(parent: HTMLElement, desired: HTMLElement[], pinned: HTMLElement | null): void {
  for (const child of Array.from(parent.children)) {
    if (!desired.includes(child as HTMLElement)) {
      child.remove();
    }
  }
  const pinnedIndex = pinned ? desired.indexOf(pinned) : -1;
  if (pinnedIndex < 0 || !pinned || pinned.parentElement !== parent) {
    // Nothing has the focus here, so the order is made by plain insertions.
    desired.forEach((node, index) => {
      if (parent.children[index] !== node) {
        parent.insertBefore(node, parent.children[index] ?? null);
      }
    });
    return;
  }
  // Everything else moves around the pinned node, which stays where it is:
  // moving an element that has the focus takes the focus away and ends a
  // composition.
  for (let i = 0; i < pinnedIndex; i++) {
    parent.insertBefore(desired[i]!, pinned);
  }
  for (let i = pinnedIndex + 1; i < desired.length; i++) {
    parent.appendChild(desired[i]!);
  }
}

class TableController {
  readonly dom: HTMLElement;
  private readonly scroller: HTMLElement;
  private readonly table: HTMLTableElement;
  private readonly thead: HTMLTableSectionElement;
  private readonly tbody: HTMLTableSectionElement;
  private rowEls: HTMLTableRowElement[] = [];
  private cellEls: HTMLTableCellElement[][] = [];
  /** What each drawn cell shows now. Null for the active cell, which its editor owns, and for a cell to draw again. */
  private shown: (string | null)[][] = [];
  private snapshot: Snapshot | null = null;
  private editor: CellEditor | null = null;
  private editorKey = 0;
  private editorCell: { row: number; col: number } | null = null;
  /** The elements of the cell being edited. They are never made again and never moved. */
  private pinnedRow: HTMLTableRowElement | null = null;
  private pinnedCell: HTMLTableCellElement | null = null;
  private readonly mirrored = new Compartment();
  private mirroredValues = "";
  private resizeObserver: ResizeObserver | null = null;
  private readonly chrome: TableChrome;
  /** The width of the text column in pixels. A table that states widths fills it. */
  private textWidthPx = 0;
  /** Column widths in pixels while a border is being dragged. */
  private previewPx: number[] | null = null;
  private colgroup: HTMLTableColElement | null = null;
  /** The note under a table that runs on into the text below it. */
  private strayHint: HTMLElement | null = null;
  private destroyed = false;
  /** Whether the drawn cells' checkboxes were last enabled or disabled. */
  private boxesReadOnly: boolean | null = null;

  constructor(
    readonly view: EditorView,
    readonly id: number,
  ) {
    this.dom = document.createElement("div");
    this.dom.className = "cm-table-widget";
    this.scroller = document.createElement("div");
    this.scroller.className = "cm-table-scroll";
    this.table = document.createElement("table");
    this.table.className = "cm-table";
    this.thead = document.createElement("thead");
    this.tbody = document.createElement("tbody");
    this.table.append(this.thead, this.tbody);
    this.scroller.appendChild(this.table);
    this.dom.appendChild(this.scroller);

    // The handles, the bars that add, the table's menu button, resizing and dragging.
    this.chrome = new TableChrome({
      view,
      dom: this.dom,
      scroller: this.scroller,
      table: this.table,
      model: () => this.model(),
      cellEl: (row, col) => this.cellEls[row]?.[col] ?? null,
      readOnly: () => tablesReadOnly(this.view.state),
      editAsMarkdown: () => this.editAsMarkdown(),
      textWidth: () => this.textWidthPx,
      previewWidths: (widths) => {
        this.previewPx = widths;
        this.applyWidths();
      },
      activeCell: () => (this.editor ? this.editorCell : null),
    });

    this.dom.addEventListener("mousedown", (event) => this.onMouseDown(event));
    this.dom.addEventListener("click", (event) => this.onClick(event));
    this.dom.addEventListener("contextmenu", (event) => this.onContextMenu(event));
    this.scroller.addEventListener("scroll", () => this.measureInset(), { passive: true });

    controllers.set(this.dom, this);
    let set = viewControllers.get(view);
    if (!set) {
      set = new Set();
      viewControllers.set(view, set);
    }
    set.add(this);

    if (typeof ResizeObserver !== "undefined") {
      this.resizeObserver = new ResizeObserver(() => {
        if (!this.destroyed) {
          this.view.requestMeasure();
          this.measureInset();
          // The bar that adds a column and the strip at the edge take the
          // pointer while invisible, so they must follow the table's size
          // even with no pointer over it.
          this.chrome.layoutChanged();
        }
      });
      this.resizeObserver.observe(this.table);
    }
    this.measureInset();
  }

  /** This table's model in the state, if it is still drawn as a table. */
  private model(state: EditorState = this.view.state): TableModel | null {
    return state.field(tableStateField).tables.find((table) => table.id === this.id && table.raw === null) ?? null;
  }

  // ── Drawing ──

  /** Have every drawn cell drawn again at the next sync: the host's answers about links changed. */
  redraw(): void {
    this.shown = this.shown.map((row) => row.map(() => null));
    this.snapshot = null;
  }

  render(snapshot: Snapshot): void {
    if (snapshot === this.snapshot) {
      return;
    }
    this.snapshot = snapshot;
    const state = this.view.state;
    const drawing: CellDrawing = { host: tableHostOf(state), math: drawsMath(state), readOnly: tablesReadOnly(state) };
    // The cell being edited and its row are pinned: used again in place,
    // never made again and never moved. `sync` has already set
    // `editorCell` to where they belong now. Every other element is used
    // again by its index and filled again when its text differs.
    const pinnedRow = this.pinnedRow;
    const pinnedCell = this.pinnedCell;
    const activeRow = pinnedCell ? (this.editorCell?.row ?? -1) : -1;
    const activeCol = pinnedCell ? (this.editorCell?.col ?? -1) : -1;
    const rowEls: HTMLTableRowElement[] = [];
    const cellEls: HTMLTableCellElement[][] = [];
    const shown: (string | null)[][] = [];
    snapshot.texts.forEach((texts, r) => {
      const prior = this.rowEls[r];
      const tr = r === activeRow && pinnedRow ? pinnedRow : prior && prior !== pinnedRow ? prior : document.createElement("tr");
      const oldCells = this.cellEls[r] ?? [];
      const oldShown = this.shown[r] ?? [];
      const tag = r === 0 ? "th" : "td";
      // A data row shorter than the header is padded out to its width. A
      // row with more cells keeps the extra ones, as a rendered view does:
      // document text is never hidden.
      const width = r === 0 ? texts.length : Math.max(texts.length, snapshot.columns);
      const cells: HTMLTableCellElement[] = [];
      const rowShown: (string | null)[] = [];
      for (let c = 0; c < width; c++) {
        let cell: HTMLTableCellElement;
        if (r === activeRow && c === activeCol && pinnedCell) {
          cell = pinnedCell;
          rowShown.push(null);
        } else {
          const priorCell = oldCells[c];
          const reuse = priorCell && priorCell !== pinnedCell && priorCell.tagName.toLowerCase() === tag;
          cell = reuse ? priorCell : document.createElement(tag);
          const before = reuse ? oldShown[c] : undefined;
          const text = texts[c];
          if (text === undefined) {
            cell.replaceChildren();
            cell.classList.add("cm-table-cell-missing");
            rowShown.push(null);
          } else {
            cell.classList.remove("cm-table-cell-missing");
            if (before !== text) {
              fillStaticCell(cell, drawing, text);
            }
            rowShown.push(text);
          }
        }
        cell.dataset.row = String(r);
        cell.dataset.col = String(c);
        const align = snapshot.aligns[c];
        cell.classList.toggle("cm-table-align-center", align === "center");
        cell.classList.toggle("cm-table-align-right", align === "right");
        cells.push(cell);
      }
      placeInOrder(tr, cells, r === activeRow ? pinnedCell : null);
      rowEls.push(tr);
      cellEls.push(cells);
      shown.push(rowShown);
    });
    placeInOrder(this.thead, rowEls.slice(0, 1), activeRow === 0 ? pinnedRow : null);
    placeInOrder(this.tbody, rowEls.slice(1), activeRow > 0 ? pinnedRow : null);
    this.rowEls = rowEls;
    this.cellEls = cellEls;
    this.shown = shown;
    this.applyWidths();
    this.renderStray(snapshot.strayRow);
  }

  /**
   * Text written straight under a table, with no blank line between, is a
   * row of the table to the parser, and so is everything after it up to a
   * blank line, the header of a following table included. Those rows are
   * shaded, and a note under the table says why and offers to put a blank
   * line before the first of them: one edit, on the person's own click and
   * never without it. The note is fixed text.
   */
  private renderStray(strayRow: number | null): void {
    this.rowEls.forEach((row, r) => row.classList.toggle("cm-table-row-stray", strayRow !== null && r >= strayRow));
    if (strayRow === null) {
      this.strayHint?.remove();
      this.strayHint = null;
      return;
    }
    if (!this.strayHint) {
      const hint = document.createElement("div");
      hint.className = "cm-table-stray-hint";
      const text = document.createElement("span");
      text.textContent = "The shaded rows are text written directly under this table. Without a blank line between them, it becomes part of the table.";
      const button = document.createElement("button");
      button.type = "button";
      button.className = "cm-table-stray-separate";
      button.textContent = "Move out of the table";
      button.addEventListener("mousedown", (event) => event.preventDefault());
      button.addEventListener("click", () => this.separateStray());
      hint.append(text, button);
      this.strayHint = hint;
      this.dom.insertBefore(hint, this.scroller.nextSibling);
    }
    const button = this.strayHint.querySelector<HTMLButtonElement>(".cm-table-stray-separate");
    if (button) {
      button.hidden = tablesReadOnly(this.view.state);
    }
  }

  /** "Move out of the table": a blank line before the first stray row, with the cursor at the start of that text. */
  private separateStray(): void {
    const table = this.model();
    const first = table && table.strayRow !== null ? table.rows[table.strayRow]?.[0] : undefined;
    if (!first || tablesReadOnly(this.view.state)) {
      return;
    }
    const line = this.view.state.doc.lineAt(first.spanFrom);
    this.view.dispatch({
      changes: { from: line.from, insert: "\n" },
      selection: { anchor: line.from + 1 },
      scrollIntoView: true,
      userEvent: "input",
    });
    this.view.focus();
  }

  /**
   * Apply the widths the delimiter row states, or the ones a drag is
   * showing: a table of fixed layout as wide as the text column, with one
   * `<col>` for each column. A table that states none keeps the layout its
   * content gives it. Only numbers worked out here reach a style.
   */
  private applyWidths(): void {
    // Each column's share of the total, of the text column.
    const units = this.snapshot?.widthUnits ?? null;
    const total = units ? units.reduce((sum, n) => sum + n, 0) : 0;
    const px = this.previewPx ?? (units && total > 0 && this.textWidthPx > 0 ? units.map((n) => (n / total) * this.textWidthPx) : null);
    if (!px) {
      this.colgroup?.remove();
      this.colgroup = null;
      this.table.classList.remove("cm-table-sized");
      this.table.style.width = "";
      return;
    }
    if (!this.colgroup) {
      this.colgroup = document.createElement("colgroup");
      this.table.insertBefore(this.colgroup, this.table.firstChild);
    }
    const colgroup = this.colgroup;
    while (colgroup.children.length > px.length) {
      colgroup.lastElementChild?.remove();
    }
    while (colgroup.children.length < px.length) {
      colgroup.appendChild(document.createElement("col"));
    }
    px.forEach((width, i) => {
      (colgroup.children[i] as HTMLElement).style.width = `${Math.round(width)}px`;
    });
    this.table.classList.add("cm-table-sized");
    this.table.style.width = `${Math.round(px.reduce((sum, w) => sum + w, 0))}px`;
  }

  // ── Reading the state again, after every update of the document's editor ──

  sync(update: ViewUpdate | null): void {
    if (this.destroyed) {
      return;
    }
    const state = this.view.state;
    // The person's own typing in the cell is what closed it. That is never
    // a way out of the cell: the table state should have kept it open.
    const lostToOwnEdit = !!update?.transactions.some((tr) => tr.docChanged && tr.annotation(tableCellSync));
    const table = this.model(state);
    if (!table) {
      this.closeEditor(lostToOwnEdit);
      return;
    }
    const value = state.field(tableStateField);
    const location = activeCellLocation(value);
    const mine = location && location.table.id === this.id ? location : null;
    const active = mine ? value.active : null;

    if (this.editor && (!mine || !active || active.key !== this.editorKey)) {
      // The cell closed, or another one took over. Done before laying out,
      // so the old cell is never pinned into the new layout.
      this.closeEditor(lostToOwnEdit && !value.active);
    } else if (this.editor && mine) {
      // The same cell, perhaps moved by a row inserted above it. It keeps
      // its editor, and `render` is told where the pinned cell now belongs.
      this.retarget(mine.row, mine.col);
    }
    this.render(snapshotFor(state, table));
    if (mine && active) {
      this.ensureEditor(mine.row, mine.col, active.key, active.from, active.to);
    }
    this.syncMirroredFacets(state);
    if (this.editor && active) {
      const main = state.selection.main;
      const inside = main.from >= active.from && main.to <= active.to;
      const done = this.editor.reconcile(state.doc.sliceString(active.from, active.to), inside ? { anchor: main.anchor - active.from, head: main.head - active.from } : null);
      if (!done) {
        this.editor.onPendingFlush = () => this.sync(null);
      }
      if (update && update.docChanged && !update.transactions.some((tr) => tr.annotation(tableCellSync))) {
        this.view.requestMeasure();
      }
    }
    this.dom.classList.toggle("cm-table-selected", table.selected);
    const readOnly = tablesReadOnly(state);
    this.dom.classList.toggle("cm-table-readonly", readOnly);
    if (readOnly !== this.boxesReadOnly) {
      this.boxesReadOnly = readOnly;
      for (const box of this.table.querySelectorAll<HTMLInputElement>(CELL_TASK_SELECTOR)) {
        box.disabled = readOnly;
      }
      const separate = this.strayHint?.querySelector<HTMLButtonElement>(".cm-table-stray-separate");
      if (separate) {
        separate.hidden = readOnly;
      }
    }
    this.paintMatches(state, table);
    this.chrome.sync(!!update?.docChanged);
  }

  /** The active cell moved, because a row or column was inserted before it: the same elements at a new row and column. */
  private retarget(row: number, col: number): void {
    const current = this.editorCell;
    if (!current || (current.row === row && current.col === col)) {
      return;
    }
    this.editorCell = { row, col };
    // Lay out again even if the texts happen to be the same.
    this.snapshot = null;
  }

  private ensureEditor(row: number, col: number, key: number, from: number, to: number): void {
    if (this.editor && this.editorKey === key && this.editorCell?.row === row && this.editorCell.col === col) {
      return;
    }
    this.closeEditor();
    const cell = this.cellEls[row]?.[col];
    if (!cell) {
      return;
    }
    const state = this.view.state;
    const text = state.doc.sliceString(from, to);
    const main = state.selection.main;
    const clip = (pos: number) => Math.max(0, Math.min(text.length, pos - from));
    const selection = { anchor: clip(main.anchor), head: clip(main.head) };
    // Whether to take the focus is decided before the editor is mounted.
    // The document's editor having it, or this widget, or nothing at all,
    // means the person is here. A search field or another part of the page
    // having it means they are not.
    //
    // "Nothing at all" is asked of the page. "This widget" is asked of the
    // editor's own root: inside a shadow root the page names the root's
    // host as what has the focus, whichever element inside it does.
    const owner = this.view.dom.ownerDocument;
    const onPage = owner.activeElement;
    const inRoot = this.view.root.activeElement;
    const wantsFocus = this.view.hasFocus || !onPage || onPage === owner.body || (!!inRoot && this.dom.contains(inRoot));
    cell.replaceChildren();
    cell.classList.add("cm-table-cell-active");
    const shownRow = this.shown[row];
    if (shownRow) {
      shownRow[col] = null;
    }
    this.editorKey = key;
    this.editorCell = { row, col };
    this.pinnedCell = cell;
    this.pinnedRow = cell.parentElement as HTMLTableRowElement | null;
    this.editor = new CellEditor(
      cell,
      this.view,
      text,
      selection,
      {
        range: () => activeCellRange(this.view.state),
        exit: (direction) => this.exit(direction),
        openMenu: (pos) => this.openMenu(pos),
      },
      this.mirrored.of(this.mirroredExtensions(state)),
    );
    this.mirroredValues = this.mirroredKey(state);
    this.scrollCellIntoView(cell);
    if (wantsFocus) {
      // After the update in progress has finished: the focus never moves in the middle of one.
      const editor = this.editor;
      queueMicrotask(() => {
        if (this.editor === editor) {
          editor.focus();
        }
      });
    }
  }

  /**
   * Destroy the cell's editor.
   *
   * @param lostUnderTyping - The cell went away because of the person's own
   *   edit in it, not because they left it. See the end of this method.
   */
  private closeEditor(lostUnderTyping = false): void {
    const editor = this.editor;
    if (!editor) {
      return;
    }
    const hadFocus = editor.view.hasFocus;
    this.editor = null;
    const at = this.editorCell;
    const pinned = this.pinnedCell;
    this.editorCell = null;
    this.editorKey = 0;
    this.pinnedCell = null;
    this.pinnedRow = null;
    editor.destroy();
    const cell = pinned ?? (at ? this.cellEls[at.row]?.[at.col] : undefined);
    if (cell) {
      cell.classList.remove("cm-table-cell-active");
      // Whatever it shows now, the next `render` must fill it again.
      cell.replaceChildren();
      const shownRow = this.shown[Number(cell.dataset.row)];
      if (shownRow) {
        shownRow[Number(cell.dataset.col)] = null;
      }
      this.snapshot = null;
      const live = this.model();
      if (live) {
        this.render(snapshotFor(this.view.state, live));
      }
    }
    // The focus was in the cell, and nothing else has taken it.
    //
    // When the person left the cell, the main editor takes the focus, so
    // that typing goes on there: Escape and the keys that leave move the
    // cursor and the focus themselves, a click elsewhere takes the focus,
    // and a change from outside the cell may have deleted the row.
    //
    // When the cell went away under the person's own typing, the main
    // editor must not get the keys. Its cursor is still in the table, where
    // an editor cannot draw one, so the browser's caret is parked on the
    // line beside the widget and the next key would land there, on a line
    // the table then runs on into. The cell under the cursor is opened
    // instead.
    if (hadFocus && !this.destroyed) {
      queueMicrotask(() => {
        const owner = this.view.dom.ownerDocument;
        const now = owner.activeElement;
        if (this.destroyed || (now && now !== owner.body)) {
          return;
        }
        const state = this.view.state;
        if (state.field(tableStateField).active && focusActiveCell(this.view)) {
          return;
        }
        const main = state.selection.main;
        if (lostUnderTyping && insideRenderedTable(state, main.from, main.to)) {
          openCellNear(this.view, main.head);
          focusActiveCell(this.view);
          return;
        }
        this.view.focus();
      });
    }
  }

  // ── What the cell's editor copies from the document's ──

  private mirroredKey(state: EditorState): string {
    return `${state.readOnly}|${state.facet(commentsVisibilityFacet)}|${state.facet(commentOwnershipFacet)}|${state.field(activeAnchorField, false) ?? ""}`;
  }

  private mirroredExtensions(state: EditorState): Extension {
    return [
      EditorView.editable.of(!state.readOnly),
      commentsVisibilityFacet.of(state.facet(commentsVisibilityFacet)),
      commentOwnershipFacet.of(state.facet(commentOwnershipFacet)),
    ];
  }

  private syncMirroredFacets(state: EditorState): void {
    const editor = this.editor;
    if (!editor) {
      return;
    }
    const key = this.mirroredKey(state);
    if (key === this.mirroredValues) {
      return;
    }
    this.mirroredValues = key;
    const effects: StateEffect<unknown>[] = [this.mirrored.reconfigure(this.mirroredExtensions(state))];
    const anchor = state.field(activeAnchorField, false);
    if (anchor !== undefined && editor.view.state.field(activeAnchorField, false) !== anchor) {
      effects.push(setActiveAnchor.of(anchor));
    }
    editor.view.dispatch({ effects });
  }

  // ── Moving between cells ──

  private exit(direction: CellExit): boolean {
    const view = this.view;
    const value = view.state.field(tableStateField);
    const location = activeCellLocation(value);
    if (!location) {
      return false;
    }
    const { table, row, col } = location;
    const goalX = this.editor?.view.coordsAtPos(this.editor.view.state.selection.main.head)?.left ?? null;
    switch (direction) {
      case "next":
      case "prev": {
        const spec = computeTableTab(view.state, direction === "next");
        if (spec) {
          const moves = Array.isArray(spec.changes) && spec.changes.length === 0;
          view.dispatch({ ...spec, scrollIntoView: true, userEvent: moves ? "select" : "input" });
        }
        return true;
      }
      case "up":
      case "down": {
        const targetRow = row + (direction === "up" ? -1 : 1);
        const target = table.rows[targetRow];
        if (!target) {
          return this.leave(table, direction === "up" ? "before" : "after");
        }
        const targetCol = Math.min(col, target.length - 1);
        const selection = selectCell(table, targetRow, targetCol, direction === "up" ? "end" : "start");
        if (selection) {
          view.dispatch({ selection, userEvent: "select" });
          this.placeAtGoal(goalX, direction === "up");
        }
        return true;
      }
      case "left":
      case "right": {
        const flat = table.rows.flatMap((cells, r) => cells.map((_, c) => ({ r, c })));
        const index = flat.findIndex((entry) => entry.r === row && entry.c === col);
        const target = flat[index + (direction === "left" ? -1 : 1)];
        if (!target) {
          return this.leave(table, direction === "left" ? "before" : "after");
        }
        const selection = selectCell(table, target.r, target.c, direction === "left" ? "end" : "start");
        if (selection) {
          view.dispatch({ selection, userEvent: "select" });
        }
        return true;
      }
      case "escape":
        return this.leave(table, "after", false);
      case "select-all":
        view.dispatch({ selection: EditorSelection.single(0, view.state.doc.length), userEvent: "select" });
        view.focus();
        return true;
    }
    return false;
  }

  /** After moving up or down, put the cursor under the place it came from. */
  private placeAtGoal(goalX: number | null, fromBelow: boolean): void {
    const editor = this.editor;
    if (goalX === null || !editor) {
      return;
    }
    const rect = editor.view.contentDOM.getBoundingClientRect();
    const y = fromBelow ? rect.bottom - 2 : rect.top + 2;
    const pos = editor.view.posAtCoords({ x: goalX, y }, false);
    editor.view.dispatch({ selection: { anchor: pos } });
  }

  /**
   * Out of the table, into the main editor. A table at the very start or
   * end of the document is given a blank line to land on, but only when an
   * arrow key asks. Escape never changes the document.
   */
  private leave(table: TableModel, side: "before" | "after", mayInsert = true): boolean {
    const view = this.view;
    const docLength = view.state.doc.length;
    if (side === "before") {
      if (table.lineFrom > 0) {
        view.dispatch({ selection: { anchor: table.lineFrom - 1 }, scrollIntoView: true, userEvent: "select" });
      } else if (mayInsert) {
        view.dispatch({ changes: { from: 0, insert: "\n" }, selection: { anchor: 0 }, scrollIntoView: true, userEvent: "input" });
      }
    } else if (table.lineTo < docLength) {
      view.dispatch({ selection: { anchor: table.lineTo + 1 }, scrollIntoView: true, userEvent: "select" });
    } else if (mayInsert) {
      view.dispatch({ changes: { from: docLength, insert: "\n" }, selection: { anchor: docLength + 1 }, scrollIntoView: true, userEvent: "input" });
    } else {
      // The table ends the document, so the cursor stays at its end. Where
      // the last row has no closing pipe that is still inside the last
      // cell, and a cursor put there would open it again: the cell is
      // closed by name. Typing then goes on in that cell, never beside it.
      view.dispatch({ selection: { anchor: table.lineTo }, effects: setActiveCell.of(null), scrollIntoView: true, userEvent: "select" });
    }
    view.focus();
    return true;
  }

  // ── The pointer ──

  private cellFromEvent(event: MouseEvent): { row: number; col: number; el: HTMLTableCellElement } | null {
    const target = event.target instanceof Element ? event.target : null;
    const el = target?.closest("th, td") as HTMLTableCellElement | null;
    if (!el || !this.table.contains(el)) {
      return null;
    }
    return { row: Number(el.dataset.row), col: Number(el.dataset.col), el };
  }

  /** Whether an event's target is inside the open cell's editor, which deals with it itself. */
  private inEditor(event: Event): boolean {
    const target = event.target instanceof Node ? event.target : null;
    return !!this.editor && !!target && this.editor.view.dom.contains(target);
  }

  /** Open the cell that was clicked, with the cursor at the click. */
  private onMouseDown(event: MouseEvent): void {
    if (event.button !== 0 || tablesReadOnly(this.view.state)) {
      return;
    }
    if (this.inEditor(event)) {
      return;
    }
    const hit = this.cellFromEvent(event);
    const table = this.model();
    const cell = hit && table?.rows[hit.row]?.[hit.col];
    if (!hit || !table || !cell) {
      return;
    }
    event.preventDefault();
    if (event.target instanceof Element && event.target.matches(CELL_TASK_SELECTOR) && this.toggleCellTask(cell)) {
      return;
    }
    this.selectCellEnd(cell);
    const editor = this.editor;
    if (editor) {
      const pos = editor.view.posAtCoords({ x: event.clientX, y: event.clientY }, false);
      editor.view.dispatch({ selection: { anchor: pos } });
      editor.focus();
    }
  }

  /** Put the cursor at the end of a cell's text. A selection inside a cell is what opens it. */
  private selectCellEnd(cell: CellModel): void {
    this.view.dispatch({ selection: { anchor: cell.innerTo }, userEvent: "select.pointer" });
  }

  /**
   * Tick or untick the box at the start of `cell` by writing the one
   * character between its brackets, which is what a task item's checkbox
   * writes. The cell's editor stays closed.
   *
   * @returns False when the cell no longer starts with a box.
   */
  private toggleCellTask(cell: CellModel): boolean {
    const checked = cellTaskState(this.view.state.doc.sliceString(cell.innerFrom, cell.innerTo));
    if (checked === null) {
      return false;
    }
    this.view.dispatch({ changes: { from: cell.innerFrom + 1, to: cell.innerFrom + 2, insert: checked ? " " : "x" } });
    return true;
  }

  /** A click in a drawn cell: on its checkbox, or on a link. */
  private onClick(event: MouseEvent): void {
    if (this.inEditor(event) || !(event.target instanceof Element)) {
      return;
    }
    if (event.target.matches(CELL_TASK_SELECTOR)) {
      this.onBoxClick(event);
      return;
    }
    const link = event.target.closest("a");
    if (link && this.table.contains(link)) {
      this.onLinkClick(event, link);
    }
  }

  /**
   * The document decides what a cell's box shows, since the cell is drawn
   * again from the text, so the browser never flips it. A press of the
   * pointer has already ticked it in `onMouseDown`. A click with no pointer
   * behind it, which is Space on a box that has the focus, ticks it here.
   */
  private onBoxClick(event: MouseEvent): void {
    event.preventDefault();
    if (event.detail !== 0 || tablesReadOnly(this.view.state)) {
      return;
    }
    const hit = this.cellFromEvent(event);
    const cell = hit && this.model()?.rows[hit.row]?.[hit.col];
    if (cell) {
      this.toggleCellTask(cell);
    }
  }

  /**
   * A link in a drawn cell never takes the page anywhere by itself. A
   * press of the pointer in a table that can be edited opens the cell, and
   * the link is gone before the click. What reaches this handler is a
   * click in a table that cannot be edited, or a link followed from the
   * keyboard, and it is followed through the host: a link to another
   * document by the id the renderer wrote from the host's own answer, and
   * any other only if the navigation policy allows its address.
   */
  private onLinkClick(event: MouseEvent, link: HTMLAnchorElement): void {
    event.preventDefault();
    if (event.button !== 0) {
      return;
    }
    const host = tableHostOf(this.view.state);
    const target = docLinkTarget(link);
    if (target) {
      const newTab = isMacPlatform() ? event.metaKey : event.ctrlKey;
      host.openDocument?.(target.docId, target.fragment, { newTab });
      return;
    }
    openSafeUrl(host, link.getAttribute("href"));
  }

  private onContextMenu(event: MouseEvent): void {
    if (this.inEditor(event)) {
      return;
    }
    const hit = this.cellFromEvent(event);
    const table = this.model();
    const cell = hit && table?.rows[hit.row]?.[hit.col];
    if (!hit || !table || !cell || tablesReadOnly(this.view.state)) {
      return;
    }
    event.preventDefault();
    this.selectCellEnd(cell);
    const editor = this.editor;
    if (editor) {
      const pos = editor.view.posAtCoords({ x: event.clientX, y: event.clientY }, false);
      editor.view.dispatch({ selection: { anchor: pos } });
      editor.focus();
      this.openMenu(pos);
    }
  }

  private openMenu(pos: number): void {
    const editor = this.editor;
    const range = activeCellRange(this.view.state);
    if (!editor || !range) {
      return;
    }
    const loc = locateCell(this.view.state, range.from);
    if (!loc) {
      return;
    }
    const main = editor.view.state.selection.main;
    showCellMenu(editor.view, pos, (close) =>
      tableMenuTooltipView(
        buildTableMenuDom(this.view, loc, {
          copyText: !main.empty && pos >= main.from && pos <= main.to,
          close,
          focusAfter: () => this.editor?.focus(),
          extras: { toggleMarkdown: { label: "Edit as markdown", run: () => this.editAsMarkdown() } },
        }),
        close,
      ),
    );
  }

  /** Show this table as raw pipe text until the cursor leaves it. */
  private editAsMarkdown(): void {
    const table = this.model();
    if (!table || tablesReadOnly(this.view.state)) {
      return;
    }
    const range = activeCellRange(this.view.state);
    const anchor = range ? this.view.state.selection.main.head : (table.rows[0]?.[0]?.innerFrom ?? table.from);
    this.view.dispatch({ effects: toggleTableMarkdown.of(table.from), selection: { anchor }, scrollIntoView: true });
    this.view.focus();
  }

  // ── Geometry ──

  /**
   * Where on screen a position of the document inside this table is. The
   * editor asks for comment tags, tooltips, scrolling into view, and for
   * its own cursor layer, which wants the mirrored cursor on every measure.
   *
   * The answer is read from the page alone, and never through the cell
   * editor's own coordinates. Those make that editor measure at once, and
   * this is called from inside the document editor's measure: the cell's
   * pending scroll would run in the middle of it and move the page under
   * the person typing.
   */
  coordsAt(offset: number, _side: number): { left: number; right: number; top: number; bottom: number } | null {
    const table = this.model();
    if (!table) {
      return null;
    }
    const pos = table.lineFrom + offset;
    const range = activeCellRange(this.view.state);
    if (this.editor && range && pos >= range.from && pos <= range.to) {
      const caret = caretRect(this.editor.view, pos - range.from);
      if (caret) {
        return caret;
      }
    }
    for (let r = 0; r < table.rows.length; r++) {
      const row = table.rows[r]!;
      for (let c = 0; c < row.length; c++) {
        const cell = row[c]!;
        if (pos >= cell.spanFrom && pos <= cell.spanTo) {
          const el = this.cellEls[r]?.[c];
          if (!el) {
            return null;
          }
          const rect = el.getBoundingClientRect();
          return { left: rect.left, right: rect.left, top: rect.top, bottom: rect.bottom };
        }
      }
    }
    return null;
  }

  /**
   * Place the scroller and measure the text column.
   *
   * The scroller starts at the editor's left edge, so a wide table scrolls
   * under the gutter instead of being cut off at the text's margin, and it
   * has left padding to match, so that with no scrolling the table's left
   * edge is where a paragraph's text starts. An editor pads every line, and
   * a widget does not get that padding. The width of the text column is
   * measured here as well: it is what stated column widths are shares of.
   */
  private measureInset(): void {
    this.view.requestMeasure({
      key: this,
      read: (view) => {
        if (this.destroyed || !this.dom.isConnected) {
          return null;
        }
        // What the editor itself measured for this block is the figure to
        // answer next time it asks for an estimate.
        const model = this.model(view.state);
        if (model) {
          const block = view.lineBlockAt(model.lineFrom);
          if (block.from === model.lineFrom && block.height > 0) {
            measuredHeights.set(this.id, block.height);
          }
        }
        const own = this.dom.getBoundingClientRect();
        const gutters = view.dom.querySelector(".cm-gutters");
        const edge = gutters ? gutters.getBoundingClientRect().right : view.scrollDOM.getBoundingClientRect().left;
        const line = view.contentDOM.querySelector(":scope > .cm-line");
        const lineStyle = line ? getComputedStyle(line) : null;
        const linePad = lineStyle ? parseFloat(lineStyle.paddingLeft) || 0 : 0;
        const contentStyle = getComputedStyle(view.contentDOM);
        const textWidth =
          view.contentDOM.clientWidth -
          (parseFloat(contentStyle.paddingLeft) || 0) -
          (parseFloat(contentStyle.paddingRight) || 0) -
          linePad -
          (lineStyle ? parseFloat(lineStyle.paddingRight) || 0 : 0);
        const toLeft = Math.max(0, Math.round(own.left - edge));
        return { toLeft, linePad, textWidth };
      },
      write: (measured) => {
        if (!measured) {
          return;
        }
        this.scroller.style.marginLeft = `${-measured.toLeft}px`;
        this.scroller.style.paddingLeft = `${measured.toLeft + measured.linePad}px`;
        if (Math.abs(measured.textWidth - this.textWidthPx) > 0.5) {
          this.textWidthPx = measured.textWidth;
          this.applyWidths();
        }
        this.updateShadows();
      },
    });
  }

  private updateShadows(): void {
    const { scrollLeft, scrollWidth, clientWidth } = this.scroller;
    this.dom.classList.toggle("cm-table-more-left", scrollLeft > 1);
    this.dom.classList.toggle("cm-table-more-right", scrollLeft + clientWidth < scrollWidth - 1);
  }

  /** A cell reached from the keyboard is brought into view inside the scroller, sideways only. Scrolling the page is the editor's. */
  private scrollCellIntoView(cell: HTMLElement): void {
    const scroller = this.scroller;
    const cellRect = cell.getBoundingClientRect();
    const box = scroller.getBoundingClientRect();
    const padding = parseFloat(scroller.style.paddingLeft) || 0;
    if (cellRect.left < box.left + padding) {
      scroller.scrollLeft -= box.left + padding - cellRect.left;
    } else if (cellRect.right > box.right) {
      scroller.scrollLeft += cellRect.right - box.right;
    }
  }

  // ── Search matches ──

  /** Mark each cell that holds a match of the open search. */
  private paintMatches(state: EditorState, table: TableModel): void {
    const matched = new Set<string>();
    if (searchPanelOpen(state)) {
      const query = getSearchQuery(state);
      if (query.valid) {
        const cursor = query.getCursor(state, table.lineFrom, table.lineTo);
        for (let match = cursor.next(); !match.done; match = cursor.next()) {
          for (let r = 0; r < table.rows.length; r++) {
            table.rows[r]!.forEach((cell, c) => {
              if (match.value.from >= cell.spanFrom && match.value.to <= cell.spanTo) {
                matched.add(`${r}:${c}`);
              }
            });
          }
        }
      }
    }
    this.cellEls.forEach((cells, r) => cells.forEach((el, c) => el.classList.toggle("cm-table-cell-match", matched.has(`${r}:${c}`))));
  }

  focusEditor(): boolean {
    if (!this.editor) {
      return false;
    }
    this.editor.focus();
    return true;
  }

  /** The view of the open cell's editor, if this table has one, for input the main editor received. */
  cellView(): EditorView | null {
    return this.editor?.view ?? null;
  }

  destroy(): void {
    this.destroyed = true;
    this.chrome.destroy();
    this.resizeObserver?.disconnect();
    viewControllers.get(this.view)?.delete(this);
    this.editor?.destroy();
    this.editor = null;
  }
}

/**
 * Where the cursor at `pos` in a cell's editor is drawn, read from the page
 * alone, so it is safe to call from inside another editor's measure. Null
 * when the page cannot say.
 */
function caretRect(view: EditorView, pos: number): { left: number; right: number; top: number; bottom: number } | null {
  try {
    const { node, offset } = view.domAtPos(Math.min(pos, view.state.doc.length));
    const range = document.createRange();
    range.setStart(node, offset);
    range.setEnd(node, offset);
    const rect = range.getClientRects()[0] ?? (node instanceof Element ? node : node.parentElement)?.getBoundingClientRect();
    if (!rect) {
      return null;
    }
    return { left: rect.left, right: rect.left, top: rect.top, bottom: rect.bottom };
  } catch {
    return null;
  }
}

// ── Joining the document's editor ────────────────────────────────────────────

function liveControllers(view: EditorView): TableController[] {
  return Array.from(viewControllers.get(view) ?? []);
}

const tableSyncPlugin = ViewPlugin.fromClass(
  class {
    constructor(readonly view: EditorView) {
      queueMicrotask(() => liveControllers(view).forEach((controller) => controller.sync(null)));
    }

    update(update: ViewUpdate) {
      const refreshed = update.transactions.some((tr) => tr.effects.some((effect) => effect.is(livePreviewRefresh)));
      if (refreshed) {
        forgetCells(tableHostOf(update.state));
      }
      for (const controller of liveControllers(update.view)) {
        if (refreshed) {
          controller.redraw();
        }
        controller.sync(update);
      }
    }
  },
);

/** Move into a table from a key pressed beside it in the main editor. */
function enterTable(view: EditorView, table: TableModel, where: "first" | "last-row" | "last"): boolean {
  const lastRow = table.rows.length - 1;
  const selection =
    where === "first"
      ? selectCell(table, 0, 0, "start")
      : where === "last-row"
        ? selectCell(table, lastRow, 0, "start")
        : selectCell(table, lastRow, (table.rows[lastRow]?.length ?? 1) - 1, "end");
  if (!selection) {
    return false;
  }
  view.dispatch({ selection, scrollIntoView: true, userEvent: "select" });
  return true;
}

function tableStartingAt(value: TablesValue, lineFrom: number): TableModel | null {
  return value.tables.find((table) => table.raw === null && table.lineFrom === lineFrom) ?? null;
}

function tableEndingAt(value: TablesValue, lineTo: number): TableModel | null {
  return value.tables.find((table) => table.raw === null && table.lineTo === lineTo) ?? null;
}

/** The table that starts on the line after an empty selection at the end of its line, in a document that may be edited. */
function tableAfterCursor(view: EditorView): TableModel | null {
  const range = view.state.selection.main;
  const line = view.state.doc.lineAt(range.head);
  return range.empty && range.head === line.to && !tablesReadOnly(view.state) ? tableStartingAt(view.state.field(tableStateField), line.to + 1) : null;
}

/** The table that ends on the line before an empty selection at the start of its line, in a document that may be edited. */
function tableBeforeCursor(view: EditorView): TableModel | null {
  const range = view.state.selection.main;
  const line = view.state.doc.lineAt(range.head);
  return range.empty && range.head === line.from && line.from > 0 && !tablesReadOnly(view.state)
    ? tableEndingAt(view.state.field(tableStateField), line.from - 1)
    : null;
}

/** The main editor's keys beside a drawn table. See the top of the file. */
const outerKeys = Prec.high(
  keymap.of([
    {
      key: "ArrowDown",
      run: (view) => {
        const range = view.state.selection.main;
        if (!range.empty || tablesReadOnly(view.state)) {
          return false;
        }
        const value = view.state.field(tableStateField);
        const next = view.moveVertically(range, true);
        const line = view.state.doc.lineAt(range.head);
        const table = tableStartingAt(value, line.to + 1);
        return !!table && next.head >= table.lineFrom && enterTable(view, table, "first");
      },
    },
    {
      key: "ArrowUp",
      run: (view) => {
        const range = view.state.selection.main;
        if (!range.empty || tablesReadOnly(view.state)) {
          return false;
        }
        const value = view.state.field(tableStateField);
        const next = view.moveVertically(range, false);
        const line = view.state.doc.lineAt(range.head);
        const table = line.from > 0 ? tableEndingAt(value, line.from - 1) : null;
        return !!table && next.head <= table.lineTo && enterTable(view, table, "last-row");
      },
    },
    {
      key: "ArrowRight",
      run: (view) => {
        const table = tableAfterCursor(view);
        return !!table && enterTable(view, table, "first");
      },
    },
    {
      key: "Delete",
      run: (view) => {
        const table = tableAfterCursor(view);
        return !!table && enterTable(view, table, "first");
      },
    },
    {
      key: "ArrowLeft",
      run: (view) => {
        const table = tableBeforeCursor(view);
        return !!table && enterTable(view, table, "last");
      },
    },
    {
      // Backspace at the start of the line after a table would join that
      // line onto the table's last row. It steps into the last cell instead.
      key: "Backspace",
      run: (view) => {
        const table = tableBeforeCursor(view);
        return !!table && enterTable(view, table, "last");
      },
    },
  ]),
);

/** Whether the main selection is inside a drawn table without covering all of it. */
function caretInRenderedTable(view: EditorView): boolean {
  const { from, to } = view.state.selection.main;
  return insideRenderedTable(view.state, from, to);
}

/**
 * Whether input the main editor received at `[from, to]` belongs to a drawn
 * table: it is inside one, or the main selection is inside one and the
 * input arrived at that table's edge.
 *
 * The second case is the browser's caret. An editor whose selection is in
 * a block widget's hidden text parks the caret beside the widget, so text
 * typed there is reported on the line before or after the table, and would
 * be written to that line.
 */
function inputBelongsToTable(view: EditorView, from: number, to: number): boolean {
  if (insideRenderedTable(view.state, from, to)) {
    return true;
  }
  const main = view.state.selection.main;
  if (!insideRenderedTable(view.state, main.from, main.to)) {
    return false;
  }
  const table = widgetTableAt(view.state.field(tableStateField), main.from);
  return !!table && from >= table.lineFrom - 1 && to <= table.lineTo + 1;
}

/**
 * Open the cell at `pos` in a drawn table, or the nearest one, by setting
 * the selection there, which is the one way a cell opens.
 *
 * @returns False when no cell can open: the document is read-only, its
 *   tables may not be edited, or there is no table there.
 */
function openCellNear(view: EditorView, pos: number): boolean {
  const state = view.state;
  if (tablesReadOnly(state)) {
    return false;
  }
  const table = widgetTableAt(state.field(tableStateField), pos);
  const at = table && cellPosNear(table, pos);
  if (at === null || at === undefined) {
    return false;
  }
  view.dispatch({ selection: { anchor: at }, userEvent: "select" });
  return !!activeCellRange(view.state);
}

/** Give the focus to the open cell's editor, if any table has one. */
function focusActiveCell(view: EditorView): boolean {
  return liveControllers(view).some((controller) => controller.focusEditor());
}

/** The view of the open cell's editor, if any table has one. */
function activeCellView(view: EditorView): EditorView | null {
  for (const controller of liveControllers(view)) {
    const cell = controller.cellView();
    if (cell) {
      return cell;
    }
  }
  return null;
}

/** The keys the guard below plays again in the cell, with whatever modifiers they came with. */
const GUARDED_KEYS = new Set(["Enter", "Tab", "Backspace", "Delete"]);

/**
 * A drawn table's text is hidden behind its widget and is edited only
 * through a cell's editor. The main editor can still have its cursor
 * there: someone who may not edit tables moved into one with the arrow
 * keys, or a search match is there while the search field has the focus.
 * So every edit the main editor would make there is refused: typing,
 * Return, Tab, Backspace, Delete, a paste, a cut, a drop.
 *
 * For someone who may edit, the input is not lost. The cell under the
 * cursor opens and takes it (`handToCell`). Changes from elsewhere, a
 * menu's actions and what a cell's editor passes on do not come this way
 * and are not affected.
 */
const outerEditGuard = Prec.highest([
  EditorView.inputHandler.of((view, from, to, text) => {
    if (!inputBelongsToTable(view, from, to)) {
      return false;
    }
    handToCell(view, from, (cell) => {
      const { from: at, to: end } = cell.state.selection.main;
      const insert = flattenCellText(text);
      cell.dispatch({ changes: { from: at, to: end, insert }, selection: { anchor: at + insert.length }, userEvent: "input.type" });
    });
    return true;
  }),
  keymap.of([
    {
      // Played again in the cell through the cell editor's own keys, which
      // write `<br>`, move to the next cell, or delete.
      any: (view, event) => {
        if (event.isComposing || !GUARDED_KEYS.has(event.key) || !caretInRenderedTable(view)) {
          return false;
        }
        handToCell(view, view.state.selection.main.head, (cell) => runScopeHandlers(cell, event, "editor"));
        return true;
      },
    },
  ]),
  EditorView.domEventHandlers({
    paste: (event, view) => {
      const text = event.clipboardData?.getData("text/plain") ?? "";
      return refuseEvent(
        event,
        view,
        text
          ? (cell) => {
              const { from, to } = cell.state.selection.main;
              const insert = flattenCellText(text);
              cell.dispatch({ changes: { from, to, insert }, selection: { anchor: from + insert.length }, userEvent: "input.paste" });
            }
          : undefined,
      );
    },
    cut: (event, view) => refuseEvent(event, view),
    drop: (event, view) => refuseEvent(event, view),
  }),
]);

function refuseEvent(event: Event, view: EditorView, deliver?: (cell: EditorView) => void): boolean {
  if (!caretInRenderedTable(view)) {
    return false;
  }
  event.preventDefault();
  handToCell(view, view.state.selection.main.head, deliver);
  return true;
}

/**
 * Hand input the main editor received for a drawn table's hidden text to a
 * cell's editor. With no cell open, the cell under the main cursor, or the
 * one at `from`, is opened first. `deliver` then applies the input there,
 * and the focus follows. Where no cell can open, the input is dropped.
 */
function handToCell(view: EditorView, from: number, deliver?: (cell: EditorView) => void): void {
  if (!view.state.field(tableStateField).active) {
    const main = view.state.selection.main;
    openCellNear(view, insideRenderedTable(view.state, main.from, main.to) ? main.head : from);
  }
  const cell = activeCellView(view);
  if (!cell) {
    return;
  }
  deliver?.(cell);
  focusActiveCell(view);
}

/**
 * What a Markdown editor installs to draw its tables as tables: the table
 * state, the widgets, the keys beside a table, and the guard that keeps
 * the main editor out of a drawn table's text.
 */
export const tableWidgetExtension: Extension = [
  tableStateField,
  tableDecorationsField,
  tableSyncPlugin,
  outerKeys,
  outerEditGuard,
  // While a cell is edited the document's selection is the cell's, and
  // would be drawn as a band across the whole widget. This class lets a
  // stylesheet hide it.
  EditorView.editorAttributes.compute([tableStateField], (state): Record<string, string> => (state.field(tableStateField).active ? { class: "cm-table-cell-editing" } : {})),
  EditorView.domEventHandlers({
    // The focus arriving at the main editor while a cell is active, as
    // after a menu row or a command, belongs in that cell.
    focus: (_event, view) => {
      if (!view.state.field(tableStateField).active) {
        return false;
      }
      for (const controller of liveControllers(view)) {
        if (controller.focusEditor()) {
          return true;
        }
      }
      return false;
    },
  }),
];
