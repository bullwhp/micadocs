// SPDX-License-Identifier: MIT
/**
 * The context menu of a table: insert, move, align and delete for the row
 * and column that were clicked, and delete for the table.
 *
 * It is built like the format menu: a state field that holds what is open,
 * shown as a tooltip made of plain elements, opened by a context click, and
 * closed by a mousedown outside it, by Escape or by any change to the
 * document.
 *
 * The format menu opens on every context click. This menu is for a click
 * inside a table only, so its extension goes ahead of the format menu's in
 * an editor, and its handler answers false for a click anywhere else, which
 * leaves that click to the format menu.
 */
import { StateEffect, StateField } from "@codemirror/state";
import type { EditorState, Extension } from "@codemirror/state";
import { EditorView, showTooltip } from "@codemirror/view";
import type { Tooltip, TooltipView } from "@codemirror/view";
import { appendCopyTextGroup, selectionCoversPos } from "../extensions/copyTextMenuItem.js";
import { menuDivider, menuRow } from "../extensions/menuRow.js";
import { tableStateField, tablesReadOnly, toggleTableMarkdown } from "../extensions/tableState.js";
import { listenOutside } from "../helpers/outsideEvents.js";
import { tableHostFacet, tableHostOf, tableIconsOf, type TableIcons } from "./host.js";
import {
  computeDeleteColumn,
  computeDeleteRow,
  computeDeleteTable,
  computeInsertColumn,
  computeInsertRow,
  computeMoveColumn,
  computeMoveRow,
  computeSetColumnAlign,
  locateCell,
  type TableCellLocation,
  type TableEdit,
} from "./tableEditing.js";

interface TableMenuState {
  loc: TableCellLocation;
  pos: number;
  /** Whether the click landed inside a selection, which is when the menu leads with "Copy text". */
  copyText: boolean;
}

const setTableMenu = StateEffect.define<TableMenuState | null>();

interface MenuActionDef {
  label: string;
  icon: keyof TableIcons;
  destructive?: boolean;
  run: (state: EditorState, loc: TableCellLocation) => TableEdit | null;
}

// Rows that add come first, then rows that rearrange, then rows that
// delete. A divider is drawn only between groups that each have a row to
// show, so a click on the header, where "Insert row above" is not offered,
// never leaves a divider with nothing beside it.
const ACTION_GROUPS: MenuActionDef[][] = [
  [
    { label: "Insert row above", icon: "rowAbove", run: (state, loc) => computeInsertRow(state, loc, "above") },
    { label: "Insert row below", icon: "rowBelow", run: (state, loc) => computeInsertRow(state, loc, "below") },
    { label: "Insert column left", icon: "columnLeft", run: (state, loc) => computeInsertColumn(state, loc, "left") },
    { label: "Insert column right", icon: "columnRight", run: (state, loc) => computeInsertColumn(state, loc, "right") },
  ],
  // What dragging a handle and a handle's menu do, so that the keyboard
  // reaches them too. Each row is offered only where it would do something.
  [
    { label: "Move row up", icon: "moveUp", run: (state, loc) => computeMoveRow(state, loc.table, loc.rowIndex, loc.rowIndex - 1) },
    { label: "Move row down", icon: "moveDown", run: (state, loc) => computeMoveRow(state, loc.table, loc.rowIndex, loc.rowIndex + 1) },
    {
      label: "Move column left",
      icon: "moveLeft",
      run: (state, loc) => (loc.colIndex > 0 ? computeMoveColumn(state, loc.table, loc.colIndex, loc.colIndex - 1) : null),
    },
    { label: "Move column right", icon: "moveRight", run: (state, loc) => computeMoveColumn(state, loc.table, loc.colIndex, loc.colIndex + 1) },
    { label: "Align column left", icon: "alignLeft", run: (state, loc) => computeSetColumnAlign(state, loc, "left") },
    { label: "Align column center", icon: "alignCenter", run: (state, loc) => computeSetColumnAlign(state, loc, "center") },
    { label: "Align column right", icon: "alignRight", run: (state, loc) => computeSetColumnAlign(state, loc, "right") },
  ],
  [
    { label: "Delete row", icon: "deleteRow", destructive: true, run: (state, loc) => computeDeleteRow(state, loc) },
    { label: "Delete column", icon: "deleteColumn", destructive: true, run: (state, loc) => computeDeleteColumn(state, loc) },
  ],
  [{ label: "Delete table", icon: "deleteTable", destructive: true, run: (state, loc) => computeDeleteTable(state, loc) }],
];

/** Rows a caller may add to the menu. */
export interface TableMenuExtras {
  /**
   * The row that switches the table between a drawn table and its pipe
   * text: "Edit as markdown" for a drawn table, "Edit as table" for one
   * that was switched to raw text. It gets a group of its own, above the
   * rows that delete.
   */
  toggleMarkdown?: { label: string; run: () => void };
}

/**
 * The table menu's rows, as one element.
 *
 * Every action is worked out on the state of `outer`, the document's
 * editor, and dispatched to it, whichever editor opened the menu: the
 * document's own over a raw table, or a cell's over a drawn one.
 * `focusAfter` gives the focus back to the editor the menu was opened in.
 *
 * No row asks for confirmation, "Delete table" included. Each is one edit
 * to a document that is being edited, and one undo takes it back.
 */
export function buildTableMenuDom(
  outer: EditorView,
  loc: TableCellLocation,
  options: { copyText: boolean; close: () => void; focusAfter: () => void; extras?: TableMenuExtras },
): HTMLElement {
  const { close, focusAfter } = options;
  const host = tableHostOf(outer.state);
  const icons = tableIconsOf(host);
  const dom = document.createElement("div");
  dom.className = "cm-live-table-menu mica-doc-menu";
  dom.setAttribute("role", "menu");

  // The selection group ends with its own divider, so the loop below starts
  // with none pending. It is built on the document's editor, whose
  // selection is the cell's, so a copy or a comment acts on the same text
  // either way. A state that was given no table host has nothing to copy
  // through, and gets no group.
  if (options.copyText && outer.state.facet(tableHostFacet)) {
    appendCopyTextGroup(host, dom, outer, close);
  }

  const toggle = options.extras?.toggleMarkdown;
  const groups: (MenuActionDef | "toggle")[][] = [ACTION_GROUPS[0]!, ...(toggle ? [["toggle" as const]] : []), ...ACTION_GROUPS.slice(1)];
  let pendingDivider = false;
  for (const group of groups) {
    let groupHadButton = false;
    for (const action of group) {
      if (action === "toggle") {
        if (!toggle) {
          continue;
        }
        if (pendingDivider) {
          dom.appendChild(menuDivider());
          pendingDivider = false;
        }
        groupHadButton = true;
        const button = menuRow({ label: toggle.label, icon: icons.source }, icons);
        button.addEventListener("click", () => {
          close();
          toggle.run();
        });
        dom.appendChild(button);
        continue;
      }
      // Tried against the location the menu was opened with, so an action
      // that would do nothing there, such as "Insert row above" on the
      // header, gets no row at all.
      if (!action.run(outer.state, loc)) {
        continue;
      }
      if (pendingDivider) {
        dom.appendChild(menuDivider());
        pendingDivider = false;
      }
      groupHadButton = true;
      const button = menuRow({ label: action.label, icon: icons[action.icon], destructive: action.destructive }, icons);
      button.addEventListener("click", () => {
        // Asked at click time: the document may have become read-only since the menu opened.
        const spec = tablesReadOnly(outer.state) ? null : action.run(outer.state, loc);
        close();
        if (spec) {
          outer.dispatch({ ...spec, scrollIntoView: true });
        }
        focusAfter();
      });
      dom.appendChild(button);
    }
    if (groupHadButton) {
      pendingDivider = true;
    }
  }
  return dom;
}

/**
 * A built menu as a tooltip that closes on a mousedown outside it and on
 * Escape. "Outside" is asked of the event's path, so it holds for an editor
 * in a shadow root.
 */
export function tableMenuTooltipView(dom: HTMLElement, close: () => void): TooltipView {
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close();
    }
  };
  let stopListening: (() => void) | null = null;
  return {
    dom,
    mount() {
      stopListening = listenOutside(dom, "mousedown", close);
      document.addEventListener("keydown", onKeyDown, true);
    },
    destroy() {
      stopListening?.();
      stopListening = null;
      document.removeEventListener("keydown", onKeyDown, true);
    },
  };
}

function buildMenuView(view: EditorView, menu: TableMenuState): TooltipView {
  const close = () => view.dispatch({ effects: setTableMenu.of(null) });
  // A table that was switched to raw text by hand is offered the way back.
  const tables = view.state.field(tableStateField, false);
  const switched = tables?.tables.find((table) => table.from === menu.loc.table.from && table.raw === "markdown");
  const extras: TableMenuExtras | undefined = switched
    ? {
        toggleMarkdown: {
          label: "Edit as table",
          run: () => view.dispatch({ effects: toggleTableMarkdown.of(switched.from), selection: { anchor: menu.pos } }),
        },
      }
    : undefined;
  const dom = buildTableMenuDom(view, menu.loc, { copyText: menu.copyText, close, focusAfter: () => view.focus(), extras });
  return tableMenuTooltipView(dom, close);
}

function tooltipFor(menu: TableMenuState): Tooltip {
  return {
    pos: menu.pos,
    above: false,
    create: (view) => buildMenuView(view, menu),
  };
}

const tableMenuField = StateField.define<TableMenuState | null>({
  create() {
    return null;
  },
  update(value, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setTableMenu)) {
        return effect.value;
      }
    }
    // The location's positions belong to the document they were read from,
    // so any change closes the menu.
    return value && tr.docChanged ? null : value;
  },
  provide: (field) => showTooltip.from(field, (value) => (value ? tooltipFor(value) : null)),
});

/**
 * The table context menu for the document's editor, which is where a click
 * on a raw table lands. A drawn table opens the same menu from its cell's
 * editor.
 *
 * The handler answers false, and prevents nothing, for a click that is not
 * in a table cell and for a document whose tables may not be edited, so
 * the next handler has the click.
 */
export const tableContextMenuExtension: Extension = [
  tableMenuField,
  EditorView.domEventHandlers({
    contextmenu(event, view) {
      const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
      const loc = pos == null || tablesReadOnly(view.state) ? null : locateCell(view.state, pos);
      if (!loc || pos == null) {
        return false;
      }
      event.preventDefault();
      view.dispatch({ effects: setTableMenu.of({ loc, pos, copyText: selectionCoversPos(view.state.selection.main, pos) }) });
      return true;
    },
  }),
];
