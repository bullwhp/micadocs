// SPDX-License-Identifier: MIT
/**
 * Which fenced-code languages are drawn, and how each renderer is loaded.
 * This is the one place a fence's info string is matched: a Markdown
 * renderer, an editor, print and export code all ask here.
 *
 * There are three entries: Mermaid diagrams, Vega-Lite charts and Wirelith
 * wireframes. Each renderer sits behind a dynamic `import()`, so a document
 * without that fence never loads its library.
 *
 * A registry key is also the value of the `data-diagram` attribute a renderer
 * writes on a placeholder, so it is a fixed lowercase word and never
 * something read from a document.
 */
import { DiagramTransientError } from "./errors.js";
import { diagramDrawing } from "./settings.js";

/** What a drawing is made for. Today that is only the width a chart fills. */
export interface DiagramRenderOptions {
  /** The block's width in CSS pixels, for a language in `WIDTH_AWARE`. */
  width?: number;
}

/** What a renderer may answer besides markup: an accessible name and, for a chart, its inline data. */
export interface RenderedDiagram {
  svg: string;
  /** Plain text for `aria-label`. Set it with `setAttribute`; it is never markup. */
  label?: string;
  /** A chart's inline data as a table of strings. Build it with `textContent`. */
  table?: { columns: string[]; rows: string[][] } | null;
}

/** What a renderer module provides. */
export interface DiagramRenderer {
  /**
   * Draw `source` as an SVG markup string, or a {@link RenderedDiagram}
   * holding one. This is the renderer's raw output and is NOT sanitized: only
   * `renderDiagram` should see it, and it hands it straight to the sanitizer.
   * Rejects with a {@link DiagramSyntaxError} when the source cannot be read.
   */
  renderSvg(source: string, theme: DiagramTheme, id: string, options?: DiagramRenderOptions): Promise<string | RenderedDiagram>;
}

/** The colours a drawing is made in. Part of every cache key. */
export interface DiagramTheme {
  dark: boolean;
  /** The background, also painted into standalone SVG and PNG copies. */
  background: string;
  surface: string;
  text: string;
  border: string;
  primary: string;
  subtle: string;
}

export { DiagramSyntaxError, DiagramTransientError } from "./errors.js";

/** The fence languages that are drawn. */
export type DiagramLanguage = "mermaid" | "vega-lite" | "wirelith";

/** What a diagram is answered with where the host has set no frame and has turned drawing in the page off. */
const NO_DIAGRAMS: DiagramRenderer = {
  renderSvg: () => Promise.reject(new DiagramTransientError("Diagrams are not set up on this page, so this one is not drawn.")),
};

/**
 * The diagram library's renderer, by where the host has diagrams drawn: in
 * the diagram frame, in which case the library never loads into the page;
 * in the page; or nowhere.
 */
const MERMAID: Record<ReturnType<typeof diagramDrawing>, () => Promise<DiagramRenderer>> = {
  frame: () => import("./mermaid-frame.js").then((module) => module.framedMermaidRenderer),
  page: () => import("./mermaid.js").then((module) => module.mermaidRenderer),
  none: () => Promise.resolve(NO_DIAGRAMS),
};

const RENDERERS: Record<DiagramLanguage, () => Promise<DiagramRenderer>> = {
  mermaid: () => MERMAID[diagramDrawing()](),
  "vega-lite": () => import("./chart.js").then((module) => module.vegaLiteRenderer),
  wirelith: () => import("./wireframe.js").then((module) => module.wirelithRenderer),
};

/** Every registry key, in a fixed order. */
export const DIAGRAM_LANGUAGES: readonly DiagramLanguage[] = ["mermaid", "vega-lite", "wirelith"];

/** Other spellings of a language's fence. A `vega` fence (full Vega) is deliberately not one: it stays code. */
const ALIASES: Record<string, DiagramLanguage> = {
  vegalite: "vega-lite",
};

/** A name for each language, for labels such as "Mermaid diagram". */
export const DIAGRAM_LABELS: Record<DiagramLanguage, string> = {
  mermaid: "Mermaid",
  "vega-lite": "Vega-Lite",
  wirelith: "Wirelith",
};

/** What one drawing is called: a diagram, a chart or a wireframe. */
export const DIAGRAM_NOUNS: Record<DiagramLanguage, string> = {
  mermaid: "diagram",
  "vega-lite": "chart",
  wirelith: "wireframe",
};

/** Languages drawn at the block's width, which is then part of their cache key. */
export const WIDTH_AWARE: ReadonlySet<DiagramLanguage> = new Set<DiagramLanguage>(["vega-lite"]);

/** The longest source that is drawn at all, per language, in characters. */
export const MAX_SOURCE_LENGTH: Record<DiagramLanguage, number> = {
  mermaid: 50_000,
  "vega-lite": 102_400,
  // The wireframe library's own cap is 64 KB of UTF-8. This is the same
  // number in characters, so a source past it never reaches the library.
  wirelith: 65_536,
};

const enabled = new Set<DiagramLanguage>(DIAGRAM_LANGUAGES);

/**
 * Choose which languages are drawn. A language left out is treated as plain
 * code everywhere: {@link diagramLanguageOf} answers null for it, and its
 * library never loads. All three are on until this is called.
 */
export function setEnabledDiagramLanguages(languages: readonly DiagramLanguage[]): void {
  enabled.clear();
  for (const lang of DIAGRAM_LANGUAGES) {
    if (languages.includes(lang)) enabled.add(lang);
  }
}

/** Whether `lang` is drawn. */
export function isDiagramLanguageEnabled(lang: DiagramLanguage): boolean {
  return enabled.has(lang);
}

/**
 * The language a fence's info string names, or null. Only the first word
 * counts, compared exactly and without regard to case: `mermaid`,
 * `Mermaid title` and `vegalite` match; `notmermaid` does not. A language
 * that is turned off gives null.
 */
export function diagramLanguageOf(info: string | null | undefined): DiagramLanguage | null {
  const word = (info ?? "").trim().split(/\s+/, 1)[0]?.toLowerCase() ?? "";
  const lang = Object.hasOwn(RENDERERS, word)
    ? (word as DiagramLanguage)
    : Object.hasOwn(ALIASES, word)
      ? ALIASES[word]!
      : null;
  return lang && isDiagramLanguageEnabled(lang) ? lang : null;
}

const loaded = new Map<string, Promise<DiagramRenderer>>();

/**
 * Load the renderer for `lang`, once. Its library arrives in a chunk of its
 * own. For a diagram the renderer is the one for where the host has
 * diagrams drawn at the time of asking.
 */
export function loadDiagramRenderer(lang: DiagramLanguage): Promise<DiagramRenderer> {
  const key = lang === "mermaid" ? `${lang} ${diagramDrawing()}` : lang;
  let promise = loaded.get(key);
  if (!promise) {
    promise = RENDERERS[lang]();
    // A chunk that failed to load, when offline for example, can be asked for again.
    promise.catch(() => loaded.delete(key));
    loaded.set(key, promise);
  }
  return promise;
}
