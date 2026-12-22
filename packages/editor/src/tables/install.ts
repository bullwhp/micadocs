// SPDX-License-Identifier: MIT
/**
 * Tables edited as tables, as one extension for the `tables` slot of
 * `micaEditor`, with the two values an application changes while the
 * editor is open, each in a compartment of its own with a function to set
 * it.
 */
import { Compartment, type Extension } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { printedTablesFacet, tableEditableFacet, tableStateField } from "../extensions/tableState.js";
import { tableHostFacet, type TableHost } from "./host.js";
import { tableContextMenuExtension } from "./tableContextMenu.js";
import { tableEditingExtension } from "./tableEditing.js";
import { tableWidgetExtension } from "./tableWidget.js";

export interface TableEditingOptions {
  /**
   * What tables ask of the application. An `EditorHost` can be passed as
   * it is, and should be the one `micaEditor` was given, so that a link, an
   * image or a copy inside a cell goes where it does in the rest of the
   * document. A `TableHost` adds undo and redo for an application with its
   * own undo stack, more extensions for the editor of a cell, and icons.
   */
  host: TableHost;

  /**
   * Whether the person may change the document's tables. True when left
   * out. False draws every table and opens no cell: no editor of a cell, no
   * controls, no menu. A read-only editor is treated the same way whatever
   * is given here. Change it later with `setTablesEditable`.
   */
  editable?: boolean;

  /**
   * Whether tables are drawn as tables at all. True when left out. False
   * shows every table as the pipe text it is, edited in the main editor.
   * Change it later with `setTablesDrawn`.
   */
  drawn?: boolean;
}

const editableCompartment = new Compartment();
const drawnCompartment = new Compartment();

/**
 * Everything an editor installs for tables, in the order in which the
 * parts work together: the table state, whether tables are drawn, the
 * context menu, the main editor's keys for a table shown as pipe text, the
 * widget that draws a table with its keys and its guard, the host, and
 * whether tables may be edited.
 *
 * ```js
 * micaEditor({ host, tables: tableEditing({ host }) });
 * ```
 *
 * It belongs in the `tables` slot of `micaEditor`, which is ahead of the
 * format menu: the context menu here takes a context click inside a table
 * and answers false for every other one. It installs the table state
 * itself. Install it for Markdown documents only.
 */
export function tableEditing(options: TableEditingOptions): Extension {
  return [
    tableStateField,
    drawnCompartment.of(printedTablesFacet.of(options.drawn !== false)),
    tableContextMenuExtension,
    tableEditingExtension,
    tableWidgetExtension,
    tableHostFacet.of(options.host),
    editableCompartment.of(tableEditableFacet.of(options.editable !== false)),
  ];
}

function reconfigure(view: EditorView, compartment: Compartment, content: Extension): boolean {
  if (compartment.get(view.state) === undefined) {
    return false;
  }
  view.dispatch({ effects: compartment.reconfigure(content) });
  return true;
}

/**
 * Say whether the person may change the document's tables. An open cell
 * closes when the answer becomes no. False, and nothing happens, in an
 * editor without `tableEditing`.
 */
export function setTablesEditable(view: EditorView, editable: boolean): boolean {
  return reconfigure(view, editableCompartment, tableEditableFacet.of(editable));
}

/**
 * Say whether tables are drawn as tables or shown as pipe text. False, and
 * nothing happens, in an editor without `tableEditing`.
 */
export function setTablesDrawn(view: EditorView, drawn: boolean): boolean {
  return reconfigure(view, drawnCompartment, printedTablesFacet.of(drawn));
}
