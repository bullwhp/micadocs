// SPDX-License-Identifier: MIT
/**
 * `@micadocs/render`: a Mica Markdown document as sanitized HTML.
 *
 * `renderMarkdown` is the renderer. The rest is what a view or an editor
 * needs to stay in step with it: the configured parser, the callout,
 * footnote and math rules, the table helpers, math typesetting under fixed
 * settings, and the recipe block's card.
 */
export { renderMarkdown, renderMarkdownToHtml, PAGE_BREAK_TOKEN, type RenderOptions, type RenderResult } from "./render.js";
export { escapeHtml } from "./html.js";

export {
  LINK_TITLES,
  SAFE_FRAGMENT_HREF_RE,
  SAFE_HREF_RE,
  bareDestination,
  docLinkTarget,
  isHostIdLink,
  isSafeHostUrl,
  isSafeImageSrc,
  safeFragment,
  sectionLine,
  wikiLinkLabel,
  type DocHref,
  type ImageLookup,
  type LinkLookup,
} from "./links.js";

export {
  ANCHOR_PLACEHOLDER_DELIMITER,
  MARKER_SHAPE_RE,
  anchorPlaceholder,
  anchorPlaceholderPattern,
  isAnchorKey,
  mintAnchorKey,
  parseAnchorPlaceholder,
  placeholderMarkers,
  stripMarkers,
  type AnchorKind,
  type AnchorPlaceholder,
} from "./anchors.js";

export { ALL_MARKDOWN_EXTENSIONS, MARKDOWN_EXTENSIONS, RENDERED_MARKDOWN_EXTENSIONS, markdownParser } from "./markdown/parser.js";
export {
  ALERT_ICONS,
  ALERT_LABELS,
  ALERT_TYPES,
  alertMarkerOf,
  alertTypeOfMarker,
  type AlertMarker,
  type AlertType,
} from "./markdown/alerts.js";
export {
  FootnoteDefinitions,
  FootnoteReferences,
  Footnotes,
  footnoteInventory,
  footnoteLabelOf,
  type FootnoteInventory,
} from "./markdown/footnotes.js";
export {
  InlineMath,
  MathBlock,
  MathExtension,
  closesMathBlock,
  interruptsParagraph,
  isMathFence,
  isMathFenceInfo,
  isMathNode,
  mathSpansOf,
  normalizeMathTex,
  opensMathBlock,
  rawMathSourceOf,
  scanInlineMath,
  type MathSpan,
} from "./markdown/math.js";
export {
  DIAGRAM_LANGUAGES,
  diagramLanguageOf,
  fenceInfoOf,
  fencedCodeContent,
  sourceReader,
  type DiagramLanguage,
  type SourceText,
} from "./markdown/fences.js";

export {
  ALLOWED_TAGS,
  BLOCK_TAGS,
  CONTENT_DROPPED_TAGS,
  MAX_LENGTH_POINTS,
  STYLE_VALUES,
  VOID_TAGS,
  cleanStyle,
  forcedBreakAfter,
  forcedBreakBefore,
  lengthPoints,
  mayBeDetailsBlock,
  nodesHtml,
  openTag,
  parseStyle,
  probeTag,
  readDetailsBlock,
  readElement,
  sanitizeFragment,
  sanitizeHtml,
  tagToken,
  type DetailsBlock,
} from "./html-allowlist.js";

export {
  MAX_COLUMN_UNITS,
  MIN_COLUMN_UNITS,
  WIDTH_UNITS_PER_TEXT_WIDTH,
  columnWidthUnits,
  delimiterRowCellSpans,
  encodeColumnWidths,
  formatColumnSpec,
  parseColumnSpec,
  tableCellSpans,
  type CellSpan,
  type ColumnAlignment,
  type ColumnSpec,
  type SliceText,
} from "./table-cells.js";
export { firstStrayLine, replacedLines, separateReplacement, separateTables, startsAKeptLine } from "./table-breaks.js";
export {
  CELL_TASK_RE,
  cellTaskState,
  cellTaskToggleChange,
  taskToggleChange,
  type TaskToggleChange,
  type TextLines,
} from "./task-toggle.js";

export { KATEX_FIXED_SETTINGS, MATH_SOURCE_CAP, freshMacros, katexOptions } from "./math/settings.js";
export { MATH_CLASSES, MATH_STYLE, cleanMathStyle, sanitizeKatexHtml } from "./math/sanitize.js";
export {
  MATH_NOT_DISPLAYED_MESSAGE,
  MATH_TOO_LONG_MESSAGE,
  clearMathCache,
  katexIfLoaded,
  loadKatex,
  peekMath,
  renderMath,
  type KatexModule,
  type MathResult,
} from "./math/render.js";
export { splitMathMarkers, splitMathPlaceholders, type MathAnchorSplit } from "./math/anchors.js";
export { LAZY_MATH_THRESHOLD, drawMathIn, hydrateMathIn, installMathCopy, mathSourceOf, prepareMathIn } from "./math/hydrate.js";

export {
  RECIPE_FENCE_INFO,
  RECIPE_REASON_WORDS,
  RECIPE_RUNS_ON_WORDS,
  RECIPE_TEMPLATE,
  asItStands,
  parseRecipeBlock,
  readDocRecipe,
  recipeOpeningOffset,
  recipeProblemWords,
  recipeTemplate,
  runOnLine,
  type ParsedRecipe,
  type RunOnLine,
} from "./recipes/parse.js";
export { OUTCOME_WORDS, cadenceWords, clockWords, relativeWords, scheduleWords, whenWords, zoneWords, type ScheduleWords } from "./recipes/words.js";
export {
  EXTRA_RECIPE_NOTE,
  RECIPE_CHANGES_WORDS,
  RECIPE_CLAMP_LINES,
  RECIPE_FOLDER_SCOPE_WORDS,
  RECIPE_INVALID_TITLE,
  RECIPE_READ_FIRST,
  buildExtraRecipeNote,
  notifyLine,
  recipeCardView,
  renderRecipeCard,
  type CardButton,
  type CardLine,
  type CardNotice,
  type ChipTone,
  type NoticeTone,
  type RecipeCardHandlers,
  type RecipeCardHost,
  type RecipeCardInput,
  type RecipeCardView,
} from "./recipes/card.js";
