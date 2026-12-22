// SPDX-License-Identifier: MIT
/**
 * `@micadocs/diagrams`: draws the diagram, chart and wireframe code fences
 * of a Mica Markdown document as sanitized SVG, with no framework.
 *
 * The libraries that do the drawing are loaded with a dynamic `import()` the
 * first time a fence of their language is drawn, so importing this module
 * loads none of them.
 */
import { renderDiagram, currentDiagramTheme, type DiagramPlacement, type DiagramResult } from "./render.js";
import type { DiagramTheme } from "./registry.js";

export {
  DIAGRAM_LABELS,
  DIAGRAM_LANGUAGES,
  DIAGRAM_NOUNS,
  diagramLanguageOf,
  DiagramSyntaxError,
  DiagramTransientError,
  isDiagramLanguageEnabled,
  loadDiagramRenderer,
  MAX_SOURCE_LENGTH,
  setEnabledDiagramLanguages,
  WIDTH_AWARE,
  type DiagramLanguage,
  type DiagramRenderer,
  type DiagramRenderOptions,
  type DiagramTheme,
  type RenderedDiagram,
} from "./registry.js";
export { diagramSourceKey, normalizeDiagramSource, quickHash } from "./source.js";
export { sanitizeDiagramCss, sanitizeDiagramSvg, sanitizeDiagramSvg as sanitizeSvg, type SanitizedDiagram } from "./sanitize-svg.js";
export {
  CHART_CAPS,
  CHART_POLICY_MESSAGES,
  checkChartSource,
  type ChartPolicyCode,
  type ChartPolicyResult,
  type ChartPolicyViolation,
} from "./chart-policy.js";
export {
  configureDiagrams,
  type ChartWorkerSource,
  type DiagramFont,
  type DiagramFontFace,
  type DiagramFrameSource,
  type DiagramSettings,
} from "./settings.js";
export {
  checkedDiagramTheme,
  clearDiagramCache,
  currentDiagramTheme,
  DARK_DIAGRAM_THEME,
  diagramCacheKey,
  diagramThemeKey,
  diagramToPng,
  diagramWidthBucket,
  instantiateDiagram,
  lastDrawnHeight,
  LIGHT_DIAGRAM_THEME,
  peekDiagram,
  PRINT_DIAGRAM_PLACEMENT,
  PRINT_DIAGRAM_THEME,
  renderDiagram,
  standaloneDiagramSvg,
  WIDTH_BUCKET,
  type DiagramPlacement,
  type DiagramResult,
  type DrawnDiagram,
} from "./render.js";
export {
  diagramResultOf,
  diagramSourceOf,
  disconnectDiagrams,
  hydrateDiagrams,
  redrawDiagrams,
  type HydrateDiagramsOptions,
} from "./hydrate.js";
export { createDiagramToolbar, type DiagramAction, type DiagramActionTarget, type DiagramToolbarOptions } from "./toolbar.js";
export { openChartDataDialog } from "./chart-data.js";
export { DIAGRAM_STYLES } from "./styles.js";
export { WIREFRAME_STARTER_SOURCE, WIRELITH_SPEC_VERSION } from "./wireframe-source.js";

/** What the three per-language functions below take. */
export interface RenderOptions extends DiagramPlacement {
  /** The colours to draw in. By default they are read from the page. */
  theme?: DiagramTheme;
}

/** Draw a `mermaid` fence's source. The result is sanitized, and a failure is a result with `ok: false`. */
export function renderMermaid(source: string, options: RenderOptions = {}): Promise<DiagramResult> {
  return renderDiagram("mermaid", source, options.theme ?? currentDiagramTheme());
}

/**
 * Draw a `vega-lite` fence's source at `options.width`. The spec passes the
 * chart policy before a worker compiles it. The result is sanitized, and a
 * failure is a result with `ok: false`.
 */
export function renderChart(source: string, options: RenderOptions = {}): Promise<DiagramResult> {
  return renderDiagram("vega-lite", source, options.theme ?? currentDiagramTheme(), { width: options.width });
}

/** Draw a `wirelith` fence's source. The result is sanitized, and a failure is a result with `ok: false`. */
export function renderWireframe(source: string, options: RenderOptions = {}): Promise<DiagramResult> {
  return renderDiagram("wirelith", source, options.theme ?? currentDiagramTheme());
}
