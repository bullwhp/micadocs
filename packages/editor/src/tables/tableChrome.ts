// SPDX-License-Identifier: MIT
/**
 * The controls drawn around a table while the pointer is over it. The table
 * widget owns the table; this owns everything around it.
 *
 * - One column handle: a small pill on the table's top border, centred over
 *   the column the pointer is in. One row handle: the same pill turned on
 *   its side, on the left border at the pointer's row. A click tints the
 *   column or row and opens its menu (insert on either side, align,
 *   delete). A drag moves it, with a coloured line where it would land and
 *   scrolling near the edges. Nothing moves until the drop, which is one
 *   transaction with the user event `move.table`.
 * - A bar under the table adds a row. A bar the height of the table, just
 *   past its right edge and beyond the edge's own resize zone, adds a
 *   column. The column bar takes the pointer even while it is invisible, so
 *   pointing just outside the right edge shows it.
 * - A button above the top right corner, over the column bar, opens the
 *   table's own menu: comment, edit as Markdown, delete the table.
 * - Resizing: within a few pixels of a column's border the border lights up
 *   and can be dragged. An inner border trades width with the column to its
 *   right. The table's right edge sizes the last column against all the
 *   others in proportion, since a table that states widths fills the text
 *   column and its total is fixed. A transparent strip just past the right
 *   edge gives that edge the same reach on both sides as an inner border
 *   has. The widths follow the pointer, and only the drop writes: one
 *   transaction that rewrites the delimiter row alone, with the user event
 *   `resize.table`.
 *
 * Everything uses pointer events and never the browser's drag and drop, so
 * a page's own drop handling is left alone. Nothing here draws document
 * text. The controls are hidden in a table that cannot be edited. On a
 * touch screen, where nothing hovers, the handles follow the cell being
 * edited. Every action is also in the cell's context menu.
 */
import type { EditorView } from "@codemirror/view";
import { MIN_COLUMN_UNITS, WIDTH_UNITS_PER_TEXT_WIDTH, type ColumnAlignment } from "@micadocs/render";
import { menuDivider, menuIcon, menuRow } from "../extensions/menuRow.js";
import type { TableModel } from "../extensions/tableState.js";
import { listenOutside } from "../helpers/outsideEvents.js";
import { COMMENT_ICON, commentRowAvailable } from "../review/commentMenuItem.js";
import { reviewHostFacet } from "../review/host.js";
import { tableHostOf, tableIconsOf } from "./host.js";
import {
  computeDeleteColumn,
  computeDeleteRow,
  computeDeleteTable,
  computeInsertColumn,
  computeInsertRow,
  computeMoveColumn,
  computeMoveRow,
  computeSetColumnAlign,
  computeSetColumnWidths,
  locateCell,
  type TableCellLocation,
  type TableEdit,
} from "./tableEditing.js";

/** What the controls ask of the table they are drawn around. */
export interface ChromeHost {
  /** The document's editor. */
  readonly view: EditorView;
  /** The table widget's outer element, which the controls are added to. */
  readonly dom: HTMLElement;
  /** The element the table scrolls sideways in. */
  readonly scroller: HTMLElement;
  readonly table: HTMLTableElement;
  /** The table's model now, or null when it is no longer drawn. */
  model(): TableModel | null;
  cellEl(row: number, col: number): HTMLTableCellElement | null;
  readOnly(): boolean;
  editAsMarkdown(): void;
  /** The width of the text column in pixels. A table that states widths fills it. */
  textWidth(): number;
  /** Column widths in pixels to show while a border is dragged. Null goes back to the document's. */
  previewWidths(widths: number[] | null): void;
  /** The cell being edited in this table, if any. */
  activeCell(): { row: number; col: number } | null;
}

type Axis = "col" | "row";

interface ChromeMenuRow {
  label: string;
  icon: string;
  destructive?: boolean;
  run: () => void;
}

const DRAG_THRESHOLD = 4;
const RESIZE_SLOP = 4;
const EDGE_SCROLL_ZONE = 40;
const MIN_COLUMN_PX = 36;
/** The bar that adds a column: its width, and its gap past the right edge's resize zone. */
const ADD_COL_WIDTH = 14;
const ADD_COL_GAP = 2;
const MORE_SIZE = 24;

function button(className: string, label: string, icon: string): HTMLButtonElement {
  const el = document.createElement("button");
  el.type = "button";
  el.className = className;
  el.setAttribute("aria-label", label);
  el.title = label;
  el.appendChild(menuIcon(icon, "cm-table-chrome-icon"));
  // A control never takes the focus, or the selection, from the editor or from a cell.
  el.addEventListener("mousedown", (event) => event.preventDefault());
  return el;
}

/**
 * The widths after the table's right edge is dragged: the last column
 * becomes `target` pixels, held so that every other column keeps at least
 * `min`, and the others share the rest of the unchanged total in the
 * proportions they had. One that would fall below `min` stays at `min`,
 * and the rest share what is left.
 */
export function resizeLastColumn(widths: readonly number[], target: number, min: number): number[] {
  const n = widths.length;
  if (n < 2) {
    return [...widths];
  }
  const total = widths.reduce((sum, w) => sum + w, 0);
  const floor = Math.min(min, total / n);
  const last = Math.max(floor, Math.min(total - floor * (n - 1), target));
  const out = widths.slice(0, n - 1);
  let free = out.map((_, index) => index);
  let remaining = total - last;
  // Fix whatever would drop below the floor at the floor, share the rest, and repeat until nothing drops.
  for (;;) {
    const share = free.reduce((sum, index) => sum + widths[index]!, 0);
    const pinned = free.filter((index) => share > 0 && (widths[index]! / share) * remaining < floor);
    if (!pinned.length) {
      for (const index of free) {
        out[index] = share > 0 ? (widths[index]! / share) * remaining : remaining / free.length;
      }
      break;
    }
    for (const index of pinned) {
      out[index] = floor;
      remaining -= floor;
    }
    free = free.filter((index) => !pinned.includes(index));
    if (!free.length) {
      break;
    }
  }
  out.push(last);
  return out;
}

export class TableChrome {
  private readonly colHandle: HTMLButtonElement;
  private readonly rowHandle: HTMLButtonElement;
  private readonly addRow: HTMLButtonElement;
  private readonly addCol: HTMLButtonElement;
  private readonly more: HTMLButtonElement;
  private readonly resizeLine: HTMLDivElement;
  private readonly edgeZone: HTMLDivElement;
  private readonly dropLine: HTMLDivElement;
  private hover: { row: number; col: number } | null = null;
  private hovering = false;
  private resizeBorder: number | null = null;
  private drag: { axis: Axis; from: number; pointerId: number; startX: number; startY: number; moved: boolean; target: number | null } | null = null;
  private resize: { col: number; pointerId: number; startX: number; widths: number[] } | null = null;
  private autoScroll = 0;
  private menu: { el: HTMLElement; close: () => void } | null = null;

  constructor(private readonly host: ChromeHost) {
    const dom = host.dom;
    const icons = this.icons();
    this.colHandle = button("cm-table-handle cm-table-handle-col", "Column options (drag to move)", icons.more);
    this.rowHandle = button("cm-table-handle cm-table-handle-row", "Row options (drag to move)", icons.more);
    this.addRow = button("cm-table-add-row", "Add a row", icons.add);
    this.addCol = button("cm-table-add-col", "Add a column", icons.add);
    this.more = button("cm-table-more", "Table options", icons.more);
    this.resizeLine = document.createElement("div");
    this.resizeLine.className = "cm-table-resize-line";
    this.dropLine = document.createElement("div");
    this.dropLine.className = "cm-table-drop-line";
    this.edgeZone = document.createElement("div");
    this.edgeZone.className = "cm-table-edge-zone";
    this.edgeZone.setAttribute("aria-hidden", "true");
    dom.append(this.colHandle, this.rowHandle, this.addRow, this.addCol, this.more, this.resizeLine, this.dropLine, this.edgeZone);

    dom.addEventListener("pointerenter", () => this.setHovering(true));
    dom.addEventListener("pointerleave", () => {
      if (!this.drag && !this.resize) {
        this.setHovering(false);
      }
    });
    dom.addEventListener("pointermove", (event) => this.onPointerMove(event));
    // In the capture phase: a drag on a border must come before the table's
    // own mousedown, which opens the cell under the pointer.
    dom.addEventListener("pointerdown", (event) => this.onResizeDown(event), true);
    host.scroller.addEventListener("scroll", () => this.place(), { passive: true });

    for (const [handle, axis] of [
      [this.colHandle, "col"],
      [this.rowHandle, "row"],
    ] as const) {
      handle.addEventListener("pointerdown", (event) => this.onHandleDown(event, axis));
      handle.addEventListener("pointermove", (event) => this.onHandleMove(event));
      handle.addEventListener("pointerup", (event) => this.onHandleUp(event));
      handle.addEventListener("pointercancel", () => this.endDrag(false));
      handle.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          this.openAxisMenu(axis);
        }
      });
    }
    this.addRow.addEventListener("click", () => this.appendRow());
    this.addCol.addEventListener("click", () => this.appendColumn());
    this.more.addEventListener("click", () => this.openTableMenu());
  }

  private icons() {
    return tableIconsOf(tableHostOf(this.host.view.state));
  }

  // ── Placing the controls ──

  private setHovering(on: boolean): void {
    this.hovering = on;
    this.host.dom.classList.toggle("cm-table-hover", on);
    if (!on) {
      this.hover = null;
      this.setResizeBorder(null);
    }
    this.place();
  }

  /** Whether the pointer is over the table. */
  get isHovering(): boolean {
    return this.hovering;
  }

  /** Called after every update of the document's editor: the table may have changed shape. */
  sync(docChanged: boolean): void {
    if (docChanged && this.menu) {
      this.closeMenu();
    }
    const model = this.host.model();
    if (this.hover && model && (this.hover.row >= model.rows.length || this.hover.col >= (model.rows[this.hover.row]?.length ?? 0))) {
      this.hover = null;
    }
    this.host.dom.classList.toggle("cm-table-has-active", !!this.host.activeCell());
    this.place();
  }

  /** The table changed size, so the controls are placed again. */
  layoutChanged(): void {
    this.place();
  }

  /** The cell the handles point at: the one under the pointer, else the one being edited. */
  private anchor(): { row: number; col: number } | null {
    return this.hover ?? this.host.activeCell();
  }

  private place(): void {
    const { dom, scroller, table } = this.host;
    if (this.host.readOnly() || !table.isConnected) {
      return;
    }
    const box = dom.getBoundingClientRect();
    const tableRect = table.getBoundingClientRect();
    const view = scroller.getBoundingClientRect();
    const visLeft = Math.max(tableRect.left, view.left);
    const visRight = Math.min(tableRect.right, view.right);
    const at = this.anchor();
    const cell = at ? this.host.cellEl(at.row, at.col) : null;
    const set = (el: HTMLElement, left: number, top: number) => {
      el.style.left = `${Math.round(left - box.left)}px`;
      el.style.top = `${Math.round(top - box.top)}px`;
    };
    if (cell) {
      const rect = cell.getBoundingClientRect();
      const colCenter = Math.min(Math.max((Math.max(rect.left, visLeft) + Math.min(rect.right, visRight)) / 2, visLeft), visRight);
      set(this.colHandle, colCenter, tableRect.top);
      this.colHandle.hidden = rect.right < visLeft || rect.left > visRight;
      set(this.rowHandle, visLeft, (rect.top + rect.bottom) / 2);
      this.rowHandle.hidden = false;
    } else {
      this.colHandle.hidden = true;
      this.rowHandle.hidden = true;
    }
    // The resize strip outside the right edge, then the bar that adds a
    // column beyond it, both as tall as the table. The strip is there only
    // while the last column's right edge is on screen: the edge of a table
    // scrolled sideways is not the edge of what is shown.
    const height = `${Math.max(0, Math.round(tableRect.height))}px`;
    this.edgeZone.hidden = tableRect.right > view.right + 1;
    set(this.edgeZone, visRight, tableRect.top);
    this.edgeZone.style.width = `${RESIZE_SLOP}px`;
    this.edgeZone.style.height = height;
    const barLeft = visRight + RESIZE_SLOP + ADD_COL_GAP;
    set(this.addCol, barLeft, tableRect.top);
    this.addCol.style.width = `${ADD_COL_WIDTH}px`;
    this.addCol.style.height = height;
    this.addCol.hidden = false;
    set(this.addRow, visLeft, tableRect.bottom);
    this.addRow.style.width = `${Math.max(0, Math.round(visRight - visLeft))}px`;
    // Above the top right corner, centred over the column bar: clear of the
    // column handle on the top border and of the bar itself.
    set(this.more, barLeft + ADD_COL_WIDTH / 2 - MORE_SIZE / 2, tableRect.top - MORE_SIZE - 2);
    this.placeResizeLine();
  }

  // ── The pointer: which cell it is over, and whether it is on a border ──

  private onPointerMove(event: PointerEvent): void {
    if (this.drag || this.resize || this.host.readOnly()) {
      return;
    }
    const target = event.target instanceof Element ? event.target : null;
    const cell = target?.closest("th, td") as HTMLTableCellElement | null;
    if (cell && this.host.table.contains(cell)) {
      const row = Number(cell.dataset.row);
      const col = Number(cell.dataset.col);
      if (!this.hover || this.hover.row !== row || this.hover.col !== col) {
        this.hover = { row, col };
        this.place();
      }
    }
    this.setResizeBorder(this.borderAt(event.clientX, event.clientY));
  }

  /**
   * The column border within reach of the pointer, as the index of the
   * column to its left, which for the table's right edge is the last
   * column. A table with one column has nothing to trade width with, so it
   * has no border to drag.
   */
  private borderAt(x: number, y: number): number | null {
    const table = this.host.table.getBoundingClientRect();
    if (y < table.top || y > table.bottom) {
      return null;
    }
    const model = this.host.model();
    const columns = model?.rows[0]?.length ?? 0;
    if (columns < 2) {
      return null;
    }
    for (let col = 0; col < columns; col++) {
      const el = this.host.cellEl(0, col);
      if (el && Math.abs(el.getBoundingClientRect().right - x) <= RESIZE_SLOP) {
        return col;
      }
    }
    return null;
  }

  private setResizeBorder(col: number | null): void {
    if (this.resizeBorder === col) {
      return;
    }
    this.resizeBorder = col;
    this.host.dom.classList.toggle("cm-table-resizing-hot", col !== null);
    this.placeResizeLine();
  }

  private placeResizeLine(): void {
    const col = this.resize?.col ?? this.resizeBorder;
    const el = col === null ? null : this.host.cellEl(0, col);
    this.resizeLine.hidden = !el;
    if (!el) {
      return;
    }
    const box = this.host.dom.getBoundingClientRect();
    const table = this.host.table.getBoundingClientRect();
    this.resizeLine.style.left = `${Math.round(el.getBoundingClientRect().right - box.left - 1)}px`;
    this.resizeLine.style.top = `${Math.round(table.top - box.top)}px`;
    this.resizeLine.style.height = `${Math.round(table.height)}px`;
  }

  // ── Resizing ──

  private onResizeDown(event: PointerEvent): void {
    if (event.button !== 0 || this.resizeBorder === null || this.host.readOnly()) {
      return;
    }
    const model = this.host.model();
    const columns = model?.rows[0]?.length ?? 0;
    let widths: number[] = [];
    for (let col = 0; col < columns; col++) {
      widths.push(this.host.cellEl(0, col)?.getBoundingClientRect().width ?? MIN_COLUMN_PX);
    }
    // A table that states widths fills the text column, so the preview does
    // too: what is dragged is what gets written.
    const textWidth = this.host.textWidth();
    const sum = widths.reduce((total, w) => total + w, 0);
    if (textWidth > 0 && sum > 0) {
      widths = widths.map((w) => (w / sum) * textWidth);
    }
    event.preventDefault();
    event.stopPropagation();
    this.resize = { col: this.resizeBorder, pointerId: event.pointerId, startX: event.clientX, widths };
    this.host.dom.setPointerCapture(event.pointerId);
    this.host.dom.classList.add("cm-table-resizing");
    const move = (ev: PointerEvent) => this.onResizeMove(ev);
    const up = (ev: PointerEvent) => {
      this.host.dom.removeEventListener("pointermove", move);
      this.host.dom.removeEventListener("pointerup", up);
      this.host.dom.removeEventListener("pointercancel", cancel);
      this.onResizeUp(ev, true);
    };
    const cancel = (ev: PointerEvent) => {
      this.host.dom.removeEventListener("pointermove", move);
      this.host.dom.removeEventListener("pointerup", up);
      this.host.dom.removeEventListener("pointercancel", cancel);
      this.onResizeUp(ev, false);
    };
    this.host.dom.addEventListener("pointermove", move);
    this.host.dom.addEventListener("pointerup", up);
    this.host.dom.addEventListener("pointercancel", cancel);
  }

  /**
   * The widths for the pointer at `clientX`. The border between a column
   * and the next trades width between those two, because the total is
   * fixed, and never takes either below the width three dashes stand for,
   * so the preview is what the drop writes. The right edge sizes the last
   * column, and the others share what is left (`resizeLastColumn`).
   */
  private currentWidths(clientX: number): number[] {
    const resize = this.resize!;
    const widths = [...resize.widths];
    const i = resize.col;
    const textWidth = this.host.textWidth();
    const min = Math.max(MIN_COLUMN_PX, textWidth > 0 ? ((MIN_COLUMN_UNITS + 1) / WIDTH_UNITS_PER_TEXT_WIDTH) * textWidth : 0);
    if (i === widths.length - 1) {
      return resizeLastColumn(resize.widths, resize.widths[i]! + clientX - resize.startX, min);
    }
    const pair = resize.widths[i]! + resize.widths[i + 1]!;
    const left = Math.max(min, Math.min(pair - min, resize.widths[i]! + clientX - resize.startX));
    widths[i] = left;
    widths[i + 1] = pair - left;
    return widths;
  }

  private onResizeMove(event: PointerEvent): void {
    if (!this.resize || event.pointerId !== this.resize.pointerId) {
      return;
    }
    // A preview only. The document is written on the drop.
    this.host.previewWidths(this.currentWidths(event.clientX));
    this.placeResizeLine();
  }

  private onResizeUp(event: PointerEvent, commit: boolean): void {
    const resize = this.resize;
    if (!resize) {
      return;
    }
    const widths = this.currentWidths(event.clientX);
    this.resize = null;
    this.host.dom.classList.remove("cm-table-resizing");
    if (this.host.dom.hasPointerCapture(resize.pointerId)) {
      this.host.dom.releasePointerCapture(resize.pointerId);
    }
    this.host.previewWidths(null);
    if (!commit || Math.abs(event.clientX - resize.startX) < 1) {
      this.placeResizeLine();
      return;
    }
    const loc = this.locate(0, 0);
    if (!loc) {
      return;
    }
    const spec = computeSetColumnWidths(this.host.view.state, loc.table, widths);
    if (spec) {
      this.host.view.dispatch({ ...spec, userEvent: "resize.table" });
    }
    this.placeResizeLine();
  }

  // ── The handles: a click opens the menu, a drag moves the row or column ──

  private onHandleDown(event: PointerEvent, axis: Axis): void {
    const at = this.anchor();
    if (event.button !== 0 || !at || this.host.readOnly()) {
      return;
    }
    event.preventDefault();
    const handle = axis === "col" ? this.colHandle : this.rowHandle;
    handle.setPointerCapture(event.pointerId);
    this.drag = { axis, from: axis === "col" ? at.col : at.row, pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, moved: false, target: null };
  }

  private onHandleMove(event: PointerEvent): void {
    const drag = this.drag;
    if (!drag || event.pointerId !== drag.pointerId) {
      return;
    }
    if (!drag.moved) {
      const distance = drag.axis === "col" ? Math.abs(event.clientX - drag.startX) : Math.abs(event.clientY - drag.startY);
      // The header row never moves.
      const movable = drag.axis === "col" || drag.from > 0;
      if (distance < DRAG_THRESHOLD || !movable) {
        return;
      }
      drag.moved = true;
      this.host.dom.classList.add("cm-table-dragging");
      this.select(drag.axis, drag.from);
    }
    drag.target = this.dropTarget(drag.axis, event.clientX, event.clientY);
    this.placeDropLine(drag.axis, drag.target);
    this.updateAutoScroll(drag.axis === "col" ? event.clientX : null);
  }

  private onHandleUp(event: PointerEvent): void {
    const drag = this.drag;
    if (!drag || event.pointerId !== drag.pointerId) {
      return;
    }
    if (!drag.moved) {
      this.endDrag(false);
      this.openAxisMenu(drag.axis, drag.from);
      return;
    }
    this.endDrag(true);
  }

  private endDrag(commit: boolean): void {
    const drag = this.drag;
    this.drag = null;
    this.updateAutoScroll(null);
    this.dropLine.hidden = true;
    this.host.dom.classList.remove("cm-table-dragging");
    if (!drag || !drag.moved) {
      return;
    }
    this.clearSelection();
    if (!commit || drag.target === null) {
      return;
    }
    // The drop line is on boundary `target`, which is before column or row
    // `target`. Moving down or to the right, the item lands one before it.
    const to = drag.target > drag.from ? drag.target - 1 : drag.target;
    if (to === drag.from) {
      return;
    }
    const loc = this.locate(0, 0);
    if (!loc) {
      return;
    }
    const state = this.host.view.state;
    const spec = drag.axis === "col" ? computeMoveColumn(state, loc.table, drag.from, to) : computeMoveRow(state, loc.table, drag.from, to);
    if (spec) {
      this.host.view.dispatch({ ...spec, userEvent: "move.table" });
    }
  }

  /** The boundary nearest the pointer, numbered by the column or row it comes before. Rows start after the header. */
  private dropTarget(axis: Axis, x: number, y: number): number {
    const model = this.host.model();
    if (!model) {
      return 0;
    }
    if (axis === "col") {
      const columns = model.rows[0]?.length ?? 0;
      let best = 0;
      let bestDistance = Infinity;
      for (let b = 0; b <= columns; b++) {
        const el = this.host.cellEl(0, Math.min(b, columns - 1));
        if (!el) {
          continue;
        }
        const rect = el.getBoundingClientRect();
        const edge = b === columns ? rect.right : rect.left;
        const distance = Math.abs(edge - x);
        if (distance < bestDistance) {
          bestDistance = distance;
          best = b;
        }
      }
      return best;
    }
    let best = 1;
    let bestDistance = Infinity;
    for (let b = 1; b <= model.rows.length; b++) {
      const el = this.host.cellEl(Math.min(b, model.rows.length - 1), 0);
      if (!el) {
        continue;
      }
      const rect = el.getBoundingClientRect();
      const edge = b === model.rows.length ? rect.bottom : rect.top;
      const distance = Math.abs(edge - y);
      if (distance < bestDistance) {
        bestDistance = distance;
        best = b;
      }
    }
    return best;
  }

  private placeDropLine(axis: Axis, boundary: number): void {
    const model = this.host.model();
    if (!model) {
      return;
    }
    const box = this.host.dom.getBoundingClientRect();
    const table = this.host.table.getBoundingClientRect();
    const line = this.dropLine;
    line.hidden = false;
    line.classList.toggle("cm-table-drop-line-row", axis === "row");
    if (axis === "col") {
      const columns = model.rows[0]?.length ?? 0;
      const el = this.host.cellEl(0, Math.min(boundary, columns - 1));
      if (!el) {
        return;
      }
      const rect = el.getBoundingClientRect();
      line.style.left = `${Math.round((boundary === columns ? rect.right : rect.left) - box.left - 1)}px`;
      line.style.top = `${Math.round(table.top - box.top)}px`;
      line.style.width = "3px";
      line.style.height = `${Math.round(table.height)}px`;
    } else {
      const el = this.host.cellEl(Math.min(boundary, model.rows.length - 1), 0);
      if (!el) {
        return;
      }
      const rect = el.getBoundingClientRect();
      line.style.left = `${Math.round(Math.max(table.left, this.host.scroller.getBoundingClientRect().left) - box.left)}px`;
      line.style.top = `${Math.round((boundary === model.rows.length ? rect.bottom : rect.top) - box.top - 1)}px`;
      line.style.width = `${Math.round(Math.min(table.width, this.host.scroller.clientWidth))}px`;
      line.style.height = "3px";
    }
  }

  /** Scroll the table sideways while a column is dragged near either edge of what is shown. */
  private updateAutoScroll(x: number | null): void {
    cancelAnimationFrame(this.autoScroll);
    this.autoScroll = 0;
    if (x === null) {
      return;
    }
    const view = this.host.scroller.getBoundingClientRect();
    const speed = x < view.left + EDGE_SCROLL_ZONE ? -12 : x > view.right - EDGE_SCROLL_ZONE ? 12 : 0;
    if (!speed) {
      return;
    }
    const step = () => {
      const drag = this.drag;
      if (!drag) {
        return;
      }
      this.host.scroller.scrollLeft += speed;
      drag.target = this.dropTarget("col", x, 0);
      this.placeDropLine("col", drag.target);
      this.autoScroll = requestAnimationFrame(step);
    };
    this.autoScroll = requestAnimationFrame(step);
  }

  // ── The tint on a chosen row or column ──

  private select(axis: Axis, index: number): void {
    this.clearSelection();
    const model = this.host.model();
    model?.rows.forEach((row, r) =>
      row.forEach((_, c) => {
        if ((axis === "col" && c === index) || (axis === "row" && r === index)) {
          this.host.cellEl(r, c)?.classList.add("cm-table-cell-selected");
        }
      }),
    );
  }

  private clearSelection(): void {
    for (const el of this.host.table.querySelectorAll(".cm-table-cell-selected")) {
      el.classList.remove("cm-table-cell-selected");
    }
  }

  // ── Actions ──

  /** Where the cell at a row and column is in the document, in the form the edits take. */
  private locate(row: number, col: number): TableCellLocation | null {
    const cell = this.host.model()?.rows[row]?.[col];
    return cell ? locateCell(this.host.view.state, cell.spanFrom) : null;
  }

  private run(spec: TableEdit | null, userEvent = "input"): void {
    if (spec && !this.host.readOnly()) {
      this.host.view.dispatch({ ...spec, scrollIntoView: true, userEvent });
    }
  }

  private appendRow(): void {
    const model = this.host.model();
    const loc = model && this.locate(model.rows.length - 1, 0);
    if (loc) {
      this.run(computeInsertRow(this.host.view.state, loc, "below"));
    }
  }

  private appendColumn(): void {
    const model = this.host.model();
    const last = (model?.rows[0]?.length ?? 0) - 1;
    const loc = model && last >= 0 ? this.locate(0, last) : null;
    if (!loc || this.host.readOnly()) {
      return;
    }
    this.run(computeInsertColumn(this.host.view.state, loc, "right"));
    // Open the new column's header cell.
    const next = this.host.model();
    const cell = next?.rows[0]?.[last + 1];
    if (cell) {
      this.host.view.dispatch({ selection: { anchor: cell.innerFrom }, userEvent: "select" });
    }
  }

  // ── Menus ──

  private openAxisMenu(axis: Axis, index?: number): void {
    const at = this.anchor();
    const i = index ?? (axis === "col" ? at?.col : at?.row);
    if (i === undefined || this.host.readOnly()) {
      return;
    }
    const loc = axis === "col" ? this.locate(0, i) : this.locate(i, 0);
    if (!loc) {
      return;
    }
    this.select(axis, i);
    const state = this.host.view.state;
    const icons = this.icons();
    const rows: (ChromeMenuRow | "divider")[] = [];
    if (axis === "col") {
      rows.push(
        { label: "Insert column left", icon: icons.columnLeft, run: () => this.run(computeInsertColumn(state, loc, "left")) },
        { label: "Insert column right", icon: icons.columnRight, run: () => this.run(computeInsertColumn(state, loc, "right")) },
        "divider",
      );
      const current = this.host.model()?.aligns[i] ?? null;
      const aligns: [ColumnAlignment, string, string][] = [
        ["left", "Align left", icons.alignLeft],
        ["center", "Align center", icons.alignCenter],
        ["right", "Align right", icons.alignRight],
      ];
      for (const [align, label, icon] of aligns) {
        // Choosing the alignment a column already has clears it.
        rows.push({ label: current === align ? `${label} ✓` : label, icon, run: () => this.run(computeSetColumnAlign(state, loc, current === align ? null : align)) });
      }
      rows.push("divider", { label: "Delete column", icon: icons.deleteColumn, destructive: true, run: () => this.run(computeDeleteColumn(state, loc)) });
    } else {
      if (i > 0) {
        rows.push({ label: "Insert row above", icon: icons.rowAbove, run: () => this.run(computeInsertRow(state, loc, "above")) });
      }
      rows.push({ label: "Insert row below", icon: icons.rowBelow, run: () => this.run(computeInsertRow(state, loc, "below")) });
      if (i > 0) {
        rows.push("divider", { label: "Delete row", icon: icons.deleteRow, destructive: true, run: () => this.run(computeDeleteRow(state, loc)) });
      }
    }
    this.showMenu(axis === "col" ? this.colHandle : this.rowHandle, axis === "col" ? "below" : "right", rows);
  }

  private openTableMenu(): void {
    const loc = this.locate(0, 0);
    if (!loc || this.host.readOnly()) {
      return;
    }
    const view = this.host.view;
    const icons = this.icons();
    const rows: (ChromeMenuRow | "divider")[] = [];
    if (commentRowAvailable(view.state)) {
      const review = view.state.facet(reviewHostFacet);
      rows.push({
        label: "Comment…",
        icon: review?.commentIcon || COMMENT_ICON,
        run: () => {
          // A comment on the table is anchored on its first header cell:
          // the one place a marker pair can go without breaking the table.
          // A marker at the start of the header's line would turn the line
          // into a block of HTML.
          const cell = this.host.model()?.rows[0]?.[0];
          if (cell) {
            view.dispatch({ selection: { anchor: cell.innerFrom, head: cell.innerTo }, userEvent: "select" });
            review?.requestComment?.();
          }
        },
      });
    }
    rows.push(
      { label: "Edit as markdown", icon: icons.source, run: () => this.host.editAsMarkdown() },
      "divider",
      { label: "Delete table", icon: icons.deleteTable, destructive: true, run: () => this.run(computeDeleteTable(view.state, loc)) },
    );
    this.showMenu(this.more, "below", rows);
  }

  private showMenu(anchor: HTMLElement, side: "below" | "right", rows: (ChromeMenuRow | "divider")[]): void {
    this.closeMenu(false);
    const el = document.createElement("div");
    el.className = "cm-table-chrome-menu mica-doc-menu";
    el.setAttribute("role", "menu");
    const close = () => this.closeMenu();
    const icons = this.icons();
    for (const row of rows) {
      if (row === "divider") {
        el.appendChild(menuDivider());
        continue;
      }
      const item = menuRow({ label: row.label, icon: row.icon, destructive: row.destructive }, icons);
      item.addEventListener("mousedown", (event) => event.preventDefault());
      item.addEventListener("click", () => {
        close();
        row.run();
      });
      el.appendChild(item);
    }
    // Inside the editor's element, so the page's theme applies to it, and placed against the window.
    this.host.view.dom.appendChild(el);
    const rect = anchor.getBoundingClientRect();
    const menuRect = el.getBoundingClientRect();
    let left = side === "below" ? rect.left : rect.right + 4;
    let top = side === "below" ? rect.bottom + 4 : rect.top;
    left = Math.max(8, Math.min(left, window.innerWidth - menuRect.width - 8));
    if (top + menuRect.height > window.innerHeight - 8) {
      top = Math.max(8, (side === "below" ? rect.top - 4 : rect.bottom) - menuRect.height);
    }
    el.style.left = `${Math.round(left)}px`;
    el.style.top = `${Math.round(top)}px`;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        close();
      }
    };
    // A press anywhere but on the menu closes it, wherever the editor is mounted.
    const stopListening = listenOutside(el, "pointerdown", close);
    document.addEventListener("keydown", onKey, true);
    this.menu = {
      el,
      close: () => {
        stopListening();
        document.removeEventListener("keydown", onKey, true);
        el.remove();
      },
    };
  }

  private closeMenu(clear = true): void {
    this.menu?.close();
    this.menu = null;
    if (clear) {
      this.clearSelection();
    }
  }

  destroy(): void {
    this.closeMenu();
    this.endDrag(false);
    cancelAnimationFrame(this.autoScroll);
  }
}
