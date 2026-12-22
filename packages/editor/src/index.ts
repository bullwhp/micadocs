// SPDX-License-Identifier: MIT
/**
 * Mica's live-preview Markdown editor, as editor extensions, helpers and
 * stylesheets with no UI framework.
 *
 * The package is being built in parts. `micaEditor` assembles what is here
 * so far: the Markdown language, the live preview, and the menus, keys and
 * input rules around them. Block previews, tables edited as tables, and
 * review come with later parts, each into a slot `micaEditor` keeps for it.
 *
 * The stylesheets are separate files: `@micadocs/editor/styles/tokens.css`,
 * `editor.css`, `reading.css` and `recipe-card.css`.
 */

// The host: what the editor needs from the application around it.
export type { EditorHost, EditorIcons } from "./host.js";
export { browserHost } from "./browserHost.js";
export { defaultIcons, iconsOf } from "./icons.js";

// Helpers.
export { isMacContextClick, isMacPlatform } from "./helpers/clickGesture.js";
export { writeToClipboard } from "./helpers/clipboardWrite.js";
export {
  COPY_FEEDBACK_MS,
  createCodeCopyButton,
  runCodeCopy,
  type CodeCopyClassPrefix,
  type CodeSource,
  type CopyButtonKind,
} from "./helpers/codeBlockCopy.js";
export {
  docSections,
  encodeFragment,
  normalizeFragment,
  resolveDocFragment,
  sectionAtLine,
  sectionAtPos,
  sectionUrl,
  slugifyHeading,
  type DocSection,
} from "./helpers/docSections.js";
export {
  bumpDocRevision,
  clearEditorCommands,
  docRevision,
  docSavedTick,
  noteDocSaved,
  outlineRefresh,
  registerEditorCommands,
  requestOutlineRefresh,
  useEditorCommands,
  type BulkAcceptResult,
  type BulkRevertResult,
  type EditorCommandSet,
  type EditorSelectionInfo,
  type ListKind,
} from "./helpers/editorCommands.js";
export type { OutlineHeading } from "./helpers/outline.js";
export { openSafeUrl, safeNavigationUrl } from "./helpers/safeNavigation.js";
export { signal, type ReadonlySignal, type Signal } from "./helpers/signal.js";

// The Markdown parser the helpers and extensions share.
export { MICA_MARKDOWN_EXTENSIONS, micaMarkdownParser } from "./markdown/parser.js";

// Extensions and the pure functions behind them.
export {
  codeBlockEdgesExtension,
  computeFenceAutoClose,
  computeFenceExit,
  computeFenceLineEscape,
  computeFenceOnType,
} from "./extensions/codeBlockEdges.js";
export { commentShortcutExtension } from "./extensions/commentShortcut.js";
export { computeOrderedListRenumber, orderedListRenumberExtension } from "./extensions/listRenumber.js";
export { menuDivider, menuIcon, menuRow, menuRowLabel, type MenuRowSpec } from "./extensions/menuRow.js";
export {
  lineSyntax,
  openingSyntax,
  outOfOpeningSyntax,
  shareOpeningSyntax,
  type LineSyntax,
  type OtherLines,
} from "./extensions/openingSyntax.js";
export { blockRangeAt, computeSelectBlockChange, selectBlockExtension } from "./extensions/selectBlock.js";
export { selectionTouches } from "./extensions/selection.js";
export {
  SUGGEST_TOKEN_SOURCE,
  SUGGEST_TOKEN_WINDOW,
  suggestTokenSpansAround,
  suggestionSafeRange,
  suggestionTokenSpans,
  type TokenSpan,
} from "./extensions/suggestTokens.js";
export { computeTextPatternDecorations, isInsideCode, textPatternsPlugin } from "./extensions/textPatterns.js";

// ── The live preview and the function that assembles the editor ─────────────
// Everything from here to the end of the file belongs to this one group.
export { selectionTouchesBlock } from "./extensions/selection.js";
export {
  activeCellLocation,
  activeCellRange,
  cellAtPos,
  cellInner,
  cellPosNear,
  cellRecoveryReport,
  insideRenderedTable,
  isWidgetTable,
  printedTablesFacet,
  readingCell,
  selectCell,
  setActiveCell,
  tableCellSync,
  tableEditableFacet,
  tableStateField,
  tablesForAnchoring,
  tablesReadOnly,
  toggleTableMarkdown,
  widgetTableAt,
  type ActiveCell,
  type CellModel,
  type ColumnAlign,
  type RawReason,
  type TableCellLayout,
  type TableModel,
  type TablesValue,
} from "./extensions/tableState.js";
export {
  TaskCheckboxWidget,
  computeLiveDecorations,
  docChipClickAction,
  docChipIgnoresEventType,
  docLinkClickHandler,
  fencedCodeTextAt,
  findLinkAt,
  linkClickHandler,
  liveMarkdownPlugin,
  livePreviewRefresh,
  refreshLivePreview,
  remeasureWhenLoaded,
  scrollToSectionLink,
  sectionLinkAt,
  shouldOpenLinkClick,
} from "./extensions/decorations.js";
export { FLASH_DURATION_MS, flashField, flashRange, setFlash } from "./extensions/flash.js";
export {
  computeBlockquoteToggle,
  computeCalloutInsert,
  computeCodeBlockChange,
  computeFootnoteInsert,
  computeListToggle,
  computeMathBlockChange,
  computeTableInsert,
  computeWireframeInsert,
  insertCallout,
  insertCodeBlock,
  insertFootnote,
  insertMathBlock,
  insertTable,
  insertWireframe,
  toggleBlockquote,
  toggleList,
} from "./extensions/blockInserts.js";
export { clipboardExportExtension } from "./extensions/clipboardExport.js";
export { appendCopyTextGroup, selectionCoversPos, selectionMenuItems, type SelectionMenuItem } from "./extensions/copyTextMenuItem.js";
export {
  FORMAT_TEXT_MENU,
  INSERT_CALLOUT_MENU,
  computeCodeChange,
  computeHeadingChange,
  computeWrapChange,
  formatMenuExtension,
  formatShortcutsExtension,
  openFormatMenu,
  shortcutHint,
  shouldPreserveSelection,
  type MenuAction,
  type MenuBranch,
  type MenuNode,
} from "./extensions/formatMenu.js";
export { buildLinkTransaction, computeLinkEditorState, linkEditorExtension, openLinkEditor, type LinkEditorState } from "./extensions/linkEditor.js";
export { computePageBreakDecorations, computePageBreakInsert, insertPageBreak, pageBreakField } from "./extensions/pageBreak.js";
export { editableCompartment, editorBaseTheme, micaEditor, setEditable, type MicaEditorOptions } from "./editor.js";

// The block previews: math, diagram and recipe blocks drawn in place.
export * from "./blocks/index.js";

// The review layer: comments and suggested changes.
export * from "./review/index.js";
export * from "./tables/index.js";
