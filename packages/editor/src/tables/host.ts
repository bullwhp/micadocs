// SPDX-License-Identifier: MIT
/**
 * What tables edited as tables need from the application that mounts the
 * editor.
 *
 * A table host is the editor's own host with a few optional members added,
 * so an application's `EditorHost` can be passed as it is. Links, images
 * and the clipboard inside a cell go through the same members as in the
 * rest of the document.
 */
import { Facet, type EditorState, type Extension } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import type { EditorHost, EditorIcons } from "../host.js";
import { defaultIcons } from "../icons.js";

/**
 * The icons the table controls and menus draw besides the editor's own,
 * each as SVG path data for a 24 by 24 view box. Path data is only ever set
 * as a path's `d` attribute.
 */
export interface TableIcons {
  /** The row handle, the column handle and the table's own menu button. */
  more: string;
  /** The bars that add a row or a column. */
  add: string;
  rowAbove: string;
  rowBelow: string;
  columnLeft: string;
  columnRight: string;
  deleteRow: string;
  deleteColumn: string;
  deleteTable: string;
  /** Switch a table between a drawn table and its pipe text. */
  source: string;
  moveUp: string;
  moveDown: string;
  moveLeft: string;
  moveRight: string;
  alignLeft: string;
  alignCenter: string;
  alignRight: string;
}

// The strokes of a small cross, drawn from its upper left arm.
const CROSS = "l2.8 2.8 2.8-2.8 1.4 1.4-2.8 2.8 2.8 2.8-1.4 1.4-2.8-2.8-2.8 2.8-1.4-1.4 2.8-2.8-2.8-2.8z";

/** The package's own table icons: plain shapes drawn for it. */
export const defaultTableIcons: TableIcons = {
  // Three dots in a row.
  more: "M6 10a2 2 0 1 0 0 4 2 2 0 0 0 0-4zm6 0a2 2 0 1 0 0 4 2 2 0 0 0 0-4zm6 0a2 2 0 1 0 0 4 2 2 0 0 0 0-4z",
  // A plus.
  add: "M11 5h2v6h6v2h-6v6h-2v-6H5v-2h6V5z",
  // A row with a plus above it.
  rowAbove: "M4 13h16v6H4v-6zm2 2v2h12v-2H6zM11 3h2v3h3v2h-3v3h-2V8H8V6h3V3z",
  // A row with a plus below it.
  rowBelow: "M4 5h16v6H4V5zm2 2v2h12V7H6zM11 13h2v3h3v2h-3v3h-2v-3H8v-2h3v-3z",
  // A column with a plus to its left.
  columnLeft: "M13 4h6v16h-6V4zm2 2v12h2V6h-2zM6 8h2v3h3v2H8v3H6v-3H3v-2h3V8z",
  // A column with a plus to its right.
  columnRight: "M5 4h6v16H5V4zm2 2v12h2V6H7zM16 8h2v3h3v2h-3v3h-2v-3h-3v-2h3V8z",
  // A row with a cross below it.
  deleteRow: `M4 4h16v6H4V4zm2 2v2h12V6H6zM9.2 13.8${CROSS}`,
  // A column with a cross to its right.
  deleteColumn: `M4 4h6v16H4V4zm2 2v12h2V6H6zM14.2 7.8${CROSS}`,
  // A frame with a cross in its corner.
  deleteTable: `M3 4h18v9h-2V6H5v12h7v2H3V4zM14.2 13.8${CROSS}`,
  // A frame holding a capital M and a down arrow.
  source: "M3 6h18v12H3V6zm2 2v8h14V8H5zm2 7V9h1.6l1.4 2 1.4-2H13v6h-1.5v-3.4L10 13.4l-1.5-1.8V15H7zm8.5-6H17v3h1.5l-2.3 3-2.2-3h1.5V9z",
  moveUp: "M11 20V7.8l-5.6 5.6L4 12l8-8 8 8-1.4 1.4L13 7.8V20h-2z",
  moveDown: "M13 4v12.2l5.6-5.6L20 12l-8 8-8-8 1.4-1.4 5.6 5.6V4h2z",
  moveLeft: "M20 13H7.8l5.6 5.6L12 20l-8-8 8-8 1.4 1.4L7.8 11H20v2z",
  moveRight: "M4 11h12.2l-5.6-5.6L12 4l8 8-8 8-1.4-1.4 5.6-5.6H4v-2z",
  // Four lines, set left, centred or set right.
  alignLeft: "M4 5h16v2H4V5zm0 4h10v2H4V9zm0 4h16v2H4v-2zm0 4h10v2H4v-2z",
  alignCenter: "M4 5h16v2H4V5zm3 4h10v2H7V9zm-3 4h16v2H4v-2zm3 4h10v2H7v-2z",
  alignRight: "M4 5h16v2H4V5zm6 4h10v2H10V9zm-6 4h16v2H4v-2zm6 4h10v2H10v-2z",
};

export interface TableHost extends EditorHost {
  /** Icons to draw in place of the package's own. Any left out keep the default. */
  icons?: Partial<EditorIcons & TableIcons>;

  /**
   * Undo the last change of the document. The editor of a cell keeps no
   * history of its own: its undo and redo keys call these with the
   * document's editor, and the cell then shows whatever the document holds.
   * Return true when the key was handled.
   *
   * Without these members the `undo` and `redo` commands of
   * `@codemirror/commands` are run, which work when the application
   * installed that package's history. An application that keeps another
   * undo stack passes its own.
   */
  undo?(outer: EditorView): boolean;
  /** Redo the last undone change of the document. See `undo`. */
  redo?(outer: EditorView): boolean;

  /**
   * More extensions for the editor of a cell, placed after the cell's own
   * keys and ahead of everything else in it: a completion source, or keys
   * the application wants to work while a cell has the focus. `outer` is
   * the document's editor. The cell's own keys step aside while a
   * completion list is open.
   *
   * Do not put a transaction filter that rewrites changes here. Each change
   * made in a cell is passed on to the document's editor, and that editor's
   * filters act on it there.
   */
  cellExtensions?(outer: EditorView): Extension;
}

/**
 * The table host of an editor state, or null in a state that was given
 * none. `tableEditing` provides it. The last one provided wins.
 */
export const tableHostFacet = Facet.define<TableHost, TableHost | null>({
  combine: (values) => values[values.length - 1] ?? null,
});

/** A host that does nothing, for a state that was given none: no link opens and nothing is copied. */
const INERT_HOST: TableHost = {
  openLink() {},
  writeClipboard: () => Promise.resolve(false),
};

/** The table host of `state`, or one that does nothing when the state has none. */
export function tableHostOf(state: EditorState): TableHost {
  return state.facet(tableHostFacet) ?? INERT_HOST;
}

/** The icons to draw for `host`: its own where it gives one, the defaults elsewhere. */
export function tableIconsOf(host: Pick<TableHost, "icons">): EditorIcons & TableIcons {
  const icons: EditorIcons & TableIcons = { ...defaultIcons, ...defaultTableIcons };
  for (const name of Object.keys(icons) as (keyof (EditorIcons & TableIcons))[]) {
    const own = host.icons?.[name];
    if (typeof own === "string" && own !== "") icons[name] = own;
  }
  return icons;
}
