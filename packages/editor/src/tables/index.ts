// SPDX-License-Identifier: MIT
/**
 * Tables edited as tables. Everything the table code exports is exported
 * from here.
 */
export {
  columnAlignments,
  computeDeleteColumn,
  computeDeleteRow,
  computeDeleteTable,
  computeInsertColumn,
  computeInsertRow,
  computeMoveColumn,
  computeMoveRow,
  computeSetColumnAlign,
  computeSetColumnWidths,
  computeTablePipeEscape,
  computeTableReturn,
  computeTableTab,
  locateCell,
  statedWidths,
  tableEditingExtension,
  type TableCellLocation,
  type TableEdit,
} from "./tableEditing.js";
export { defaultTableIcons, tableHostFacet, tableHostOf, tableIconsOf, type TableHost, type TableIcons } from "./host.js";
export {
  CellEditor,
  cellLanguage,
  cellResync,
  diffChange,
  drawsMath,
  flattenCellText,
  showCellMenu,
  type CellEditorCallbacks,
  type CellExit,
} from "./tableCellEditor.js";
export { TableChrome, resizeLastColumn, type ChromeHost } from "./tableChrome.js";
export { buildTableMenuDom, tableContextMenuExtension, tableMenuTooltipView, type TableMenuExtras } from "./tableContextMenu.js";
export { restoreCellAnchors } from "./cellAnchors.js";
export { measuredTableHeight, tableDecorationsField, tableWidgetExtension } from "./tableWidget.js";
export { setTablesDrawn, setTablesEditable, tableEditing, type TableEditingOptions } from "./install.js";
