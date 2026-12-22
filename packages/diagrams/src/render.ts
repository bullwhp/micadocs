// SPDX-License-Identifier: MIT
/**
 * The one entry point for drawing a fence, shared by every surface that
 * shows one: a reading view, an editor, print and export code.
 *
 * - Every result is SANITIZED before it is cached or returned. Nothing here
 *   hands out a renderer's markup.
 * - Results are cached by language, theme and a hash of the normalized
 *   source, least recently used first out, so re-rendering a whole document
 *   after an edit elsewhere redraws nothing. The key also holds how many of
 *   the host's font faces had been read when the drawing was laid out, so a
 *   drawing measured while a face was missing is drawn again once it is in.
 * - Renders run one at a time, because Mermaid's configuration is global.
 * - A cached drawing is never shown twice as it is: `instantiateDiagram`
 *   hands out a copy whose ids, and every reference to them, are fresh, so
 *   two copies on one page never share a marker id.
 */
import { diagramFontFaceCss, ensureDiagramFont, readFaceCount } from "./font.js";
import {
  DIAGRAM_LABELS,
  DIAGRAM_NOUNS,
  DiagramSyntaxError,
  DiagramTransientError,
  loadDiagramRenderer,
  MAX_SOURCE_LENGTH,
  WIDTH_AWARE,
  type DiagramLanguage,
  type DiagramRenderer,
  type DiagramTheme,
  type RenderedDiagram,
} from "./registry.js";
import { sanitizeDiagramSvg } from "./sanitize-svg.js";
import { settingsRevision } from "./settings.js";
import { normalizeDiagramSource, quickHash } from "./source.js";
import { embedWirelithSource } from "./wireframe-source.js";

/** The longest Mermaid source rendered at all. The library's own limit is set to the same number. */
export const MAX_DIAGRAM_SOURCE = MAX_SOURCE_LENGTH.mermaid;

/** The step a chart's width is rounded down to, so that a resize redraws it only when it crosses one. */
export const WIDTH_BUCKET = 40;

/** A drawn and sanitized fence, or the reason there is none. */
export type DiagramResult =
  | {
      ok: true;
      lang: DiagramLanguage;
      svg: SVGSVGElement;
      width: number;
      height: number;
      background: string;
      /** Plain text for `aria-label`: a chart's description or title. */
      label?: string;
      /** A chart's inline data, as strings. */
      table?: RenderedDiagram["table"];
    }
  // `transient`: not a property of the source (offline, a timeout). Shown, never cached.
  | { ok: false; lang: DiagramLanguage; message: string; line: number | null; transient?: true };

/** A fence that was drawn. */
export type DrawnDiagram = Extract<DiagramResult, { ok: true }>;

/** Where a fence is drawn. Today that is the block's width, for languages that use it. */
export interface DiagramPlacement {
  width?: number;
}

/** The width a language is drawn at for `placement`: a bucket, or 0 when the language ignores width. */
export function diagramWidthBucket(lang: DiagramLanguage, placement: DiagramPlacement = {}): number {
  if (!WIDTH_AWARE.has(lang) || !placement.width || placement.width <= 0) return 0;
  return Math.max(WIDTH_BUCKET * 5, Math.floor(placement.width / WIDTH_BUCKET) * WIDTH_BUCKET);
}

const FALLBACK_LIGHT: DiagramTheme = {
  dark: false,
  background: "#ffffff",
  surface: "#ffffff",
  subtle: "#f6f4fa",
  text: "#211f26",
  border: "#e4e1ec",
  primary: "#6e56cf",
};

const FALLBACK_DARK: DiagramTheme = {
  dark: true,
  background: "#17151c",
  surface: "#211f29",
  subtle: "#1d1b24",
  text: "#ecebf0",
  border: "#34313e",
  primary: "#9583e4",
};

/** A light theme, on white. */
export const LIGHT_DIAGRAM_THEME: DiagramTheme = FALLBACK_LIGHT;

/** A dark theme. */
export const DARK_DIAGRAM_THEME: DiagramTheme = FALLBACK_DARK;

/** The theme print and export code should draw in: light, on white. */
export const PRINT_DIAGRAM_THEME: DiagramTheme = FALLBACK_LIGHT;

/** Where print and export code should draw a chart: the text column of a Letter or A4 page (6.5 in at 96 dpi, rounded to a bucket). */
export const PRINT_DIAGRAM_PLACEMENT: DiagramPlacement = { width: 640 };

const COLOR_RE = /^(#[0-9a-f]{3,8}|rgba?\([\d\s.,%]+\)|hsla?\([\d\s.,%deg]+\))$/i;
const COLOR_KEYS = ["background", "surface", "subtle", "text", "border", "primary"] as const;

/**
 * `theme` with every colour checked to be a plain colour (`#hex`, `rgb()` or
 * `hsl()`). Anything else is replaced by the built-in light or dark value,
 * so no other string reaches a renderer's configuration or a standalone copy.
 */
export function checkedDiagramTheme(theme: DiagramTheme): DiagramTheme {
  const dark = theme.dark === true;
  const fallback = dark ? FALLBACK_DARK : FALLBACK_LIGHT;
  const out: DiagramTheme = { ...fallback, dark };
  for (const key of COLOR_KEYS) {
    const value = typeof theme[key] === "string" ? theme[key].trim() : "";
    if (COLOR_RE.test(value)) out[key] = value;
  }
  return out;
}

/**
 * The theme a page is showing: dark when `<html data-theme="dark">`, and
 * colours from the custom properties `--color-bg`, `--color-surface`,
 * `--color-bg-subtle`, `--color-text`, `--color-border` and `--color-primary`
 * on the root element. Each is checked to be a plain colour, and a missing or
 * odd one falls back to a built-in value.
 */
export function currentDiagramTheme(): DiagramTheme {
  if (typeof document === "undefined") return FALLBACK_LIGHT;
  const root = document.documentElement;
  const dark = root.dataset.theme === "dark";
  const fallback = dark ? FALLBACK_DARK : FALLBACK_LIGHT;
  const style = getComputedStyle(root);
  const read = (name: string, fallbackValue: string) => {
    const value = style.getPropertyValue(name).trim();
    return COLOR_RE.test(value) ? value : fallbackValue;
  };
  return {
    dark,
    background: read("--color-bg", fallback.background),
    surface: read("--color-surface", fallback.surface),
    subtle: read("--color-bg-subtle", fallback.subtle),
    text: read("--color-text", fallback.text),
    border: read("--color-border", fallback.border),
    primary: read("--color-primary", fallback.primary),
  };
}

const CACHE_LIMIT = 64;
const cache = new Map<string, { source: string; result: DiagramResult }>();
const inflight = new Map<string, Promise<DiagramResult>>();
let queue: Promise<unknown> = Promise.resolve();
let renderCount = 0;

/** A stable key for a theme's colours. */
export function diagramThemeKey(theme: DiagramTheme): string {
  return quickHash(JSON.stringify(checkedDiagramTheme(theme)));
}

/** The key of a drawing laid out under `settings`, with `faces` of the host's font faces read. */
function cacheKeyUnder(settings: number, faces: number, lang: DiagramLanguage, source: string, theme: DiagramTheme, bucket: number): string {
  return `${settings}.${faces}/${lang}:${diagramThemeKey(theme)}:${bucket}:${quickHash(source)}`;
}

/**
 * Language, theme, width bucket (0 for a language that ignores width) and a
 * hash of the source, under the settings and the font faces the page has
 * now.
 */
export function diagramCacheKey(lang: DiagramLanguage, source: string, theme: DiagramTheme, bucket = 0): string {
  return cacheKeyUnder(settingsRevision(), readFaceCount(), lang, source, theme, bucket);
}

// The height each fence was last drawn at, at ANY width. An editor has to
// reserve room for a block before it knows the block's width, and a chart's
// cache entry is keyed by its width bucket, so a lookup without a width
// would never find one.
const lastHeights = new Map<string, { source: string; height: number }>();

const anyWidthKey = (key: string) => key.replace(/:\d+:([^:]+)$/, ":*:$1");

function remember(key: string, source: string, result: DiagramResult): void {
  cache.delete(key);
  cache.set(key, { source, result });
  while (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value!);
  if (result.ok) {
    const anyWidth = anyWidthKey(key);
    lastHeights.delete(anyWidth);
    lastHeights.set(anyWidth, { source, height: result.height });
    while (lastHeights.size > CACHE_LIMIT) lastHeights.delete(lastHeights.keys().next().value!);
  }
}

/** The height this fence was last drawn at, whatever the width, or undefined if it never was. */
export function lastDrawnHeight(lang: DiagramLanguage, source: string, theme: DiagramTheme): number | undefined {
  const normalized = normalizeDiagramSource(source);
  const hit = lastHeights.get(anyWidthKey(diagramCacheKey(lang, normalized, theme)));
  return hit && hit.source === normalized ? hit.height : undefined;
}

/** The cached result for this fence, if it was drawn before. Synchronous, so a re-render can put it back without a flash. */
export function peekDiagram(
  lang: DiagramLanguage,
  source: string,
  theme: DiagramTheme,
  placement: DiagramPlacement = {},
): DiagramResult | undefined {
  const normalized = normalizeDiagramSource(source);
  const key = diagramCacheKey(lang, normalized, theme, diagramWidthBucket(lang, placement));
  const hit = cache.get(key);
  if (hit && hit.source === normalized) {
    remember(key, normalized, hit.result);
    return hit.result;
  }
  return undefined;
}

/** Draw `source`, or return its drawing from the cache. Never rejects: a failure is a result with `ok: false`. */
export function renderDiagram(
  lang: DiagramLanguage,
  source: string,
  theme: DiagramTheme,
  placement: DiagramPlacement = {},
): Promise<DiagramResult> {
  const normalized = normalizeDiagramSource(source);
  const cached = peekDiagram(lang, normalized, theme, placement);
  if (cached) return Promise.resolve(cached);
  const bucket = diagramWidthBucket(lang, placement);
  const key = diagramCacheKey(lang, normalized, theme, bucket);
  const pending = inflight.get(key);
  if (pending) return pending;
  const checked = checkedDiagramTheme(theme);
  const settings = settingsRevision();
  const laidOut: LaidOut = { faces: readFaceCount() };
  const run = queue.then(() => renderNow(lang, normalized, checked, bucket, laidOut));
  queue = run.catch(() => undefined);
  const settled = run.then((result) => {
    inflight.delete(key);
    // A chunk that failed to load or a chart that ran out of time says
    // nothing about the source. It is left out of the cache, so the next
    // draw tries again.
    //
    // The drawing is kept under the faces it was laid out with. That may be
    // more than when it was asked for, because the font is loaded on the way.
    if (result.ok || !result.transient) remember(cacheKeyUnder(settings, laidOut.faces, lang, normalized, theme, bucket), normalized, result);
    return result;
  });
  inflight.set(key, settled);
  return settled;
}

const LOAD_FAILED = "Diagrams could not load. Check your connection.";

/** How many of the host's font faces had been read when a drawing was laid out. */
interface LaidOut {
  faces: number;
}

async function renderNow(lang: DiagramLanguage, source: string, theme: DiagramTheme, bucket: number, laidOut: LaidOut): Promise<DiagramResult> {
  const noun = DIAGRAM_NOUNS[lang];
  if (!source.trim()) return { ok: false, lang, message: `This ${DIAGRAM_LABELS[lang]} block is empty.`, line: null };
  if (source.length > MAX_SOURCE_LENGTH[lang]) {
    return {
      ok: false,
      lang,
      message: `This ${noun} is too long to draw (over ${MAX_SOURCE_LENGTH[lang].toLocaleString()} characters).`,
      line: null,
    };
  }
  let renderer: DiagramRenderer;
  try {
    renderer = await loadDiagramRenderer(lang);
  } catch {
    return { ok: false, lang, message: LOAD_FAILED, line: null, transient: true };
  }
  // A renderer measures labels as it lays them out, so the host's font has to be ready first.
  await ensureDiagramFont();
  // Counted here, before the layout: a face read while the renderer works comes too late for this drawing.
  laidOut.faces = readFaceCount();
  const id = `mica-diagram-${++renderCount}`;
  try {
    const rendered = await renderer.renderSvg(source, theme, id, bucket ? { width: bucket } : {});
    const { svg: markup, label, table } =
      typeof rendered === "string" ? { svg: rendered, label: undefined, table: undefined } : rendered;
    const clean = sanitizeDiagramSvg(markup, id);
    if (!clean) return { ok: false, lang, message: `This ${noun} could not be displayed.`, line: null };
    return { ok: true, lang, ...clean, background: theme.background, ...(label ? { label } : {}), ...(table ? { table } : {}) };
  } catch (error) {
    if (error instanceof DiagramTransientError) return { ok: false, lang, message: error.message, line: null, transient: true };
    if (error instanceof DiagramSyntaxError) return { ok: false, lang, message: error.message, line: error.line };
    return { ok: false, lang, message: `This ${noun} could not be drawn.`, line: null };
  }
}

let instanceCount = 0;

/**
 * A fresh, independent copy of a drawing. Every id gets a new suffix, and
 * every reference to one follows: `url(#…)`, `href="#…"`, and the `#id`
 * selectors in the drawing's own `<style>`.
 */
export function instantiateDiagram(result: DrawnDiagram): SVGSVGElement {
  const svg = result.svg.cloneNode(true) as SVGSVGElement;
  const suffix = `-i${++instanceCount}`;
  const renamed = new Map<string, string>();
  for (const el of [svg, ...Array.from(svg.querySelectorAll("[id]"))]) {
    const id = el.getAttribute("id");
    if (id) {
      renamed.set(id, `${id}${suffix}`);
      el.setAttribute("id", `${id}${suffix}`);
    }
  }
  if (!renamed.size) return svg;
  const swap = (value: string) =>
    value.replace(/#([A-Za-z_][\w.:-]*)/g, (whole, id: string) => (renamed.has(id) ? `#${renamed.get(id)}` : whole));
  for (const el of Array.from(svg.querySelectorAll("*"))) {
    if (el.localName === "style") {
      el.textContent = swap(el.textContent ?? "");
      continue;
    }
    for (const attr of Array.from(el.attributes)) {
      if (attr.name !== "id" && attr.value.includes("#")) el.setAttribute(attr.name, swap(attr.value));
    }
  }
  return svg;
}

/**
 * The drawing as a standalone SVG document: the copy that leaves the page,
 * as a downloaded SVG or as the source of a PNG. Its background is painted
 * in, and when the host supplied a font, the faces the drawing uses are
 * embedded as `data:` URLs, so it looks the same wherever it is opened. That
 * `<style>` is this package's own, added after sanitizing; the drawing's own
 * CSS can still carry no `@font-face` and no `url()`.
 *
 * `embedSource`: a wireframe's source, added as the element the wireframe
 * language's tools read back. It too is added after sanitizing, as text. It
 * is ignored for any other language.
 */
export async function standaloneDiagramSvg(result: DrawnDiagram, options: { embedSource?: string } = {}): Promise<string> {
  const svg = instantiateDiagram(result);
  if (result.lang === "wirelith" && options.embedSource !== undefined) embedWirelithSource(svg, options.embedSource);
  const fontCss = await diagramFontFaceCss(svg);
  if (fontCss) {
    const fonts = document.createElementNS("http://www.w3.org/2000/svg", "style");
    fonts.textContent = fontCss;
    svg.insertBefore(fonts, svg.firstChild);
  }
  const rect = document.createElementNS("http://www.w3.org/2000/svg", "rect");
  rect.setAttribute("x", "0");
  rect.setAttribute("y", "0");
  rect.setAttribute("width", "100%");
  rect.setAttribute("height", "100%");
  rect.setAttribute("fill", result.background);
  const style = svg.querySelector(":scope > style");
  svg.insertBefore(rect, style ? style.nextSibling : svg.firstChild);
  return new XMLSerializer().serializeToString(svg);
}

const MAX_RASTER_SIDE = 16384;
const MAX_RASTER_AREA = 100_000_000;

/**
 * The drawing as PNG bytes at `scale` times its size, capped to what a
 * canvas can hold. It is drawn from the sanitized SVG through a `blob:`
 * image. With no `foreignObject` and no outside reference in it, the canvas
 * is never tainted.
 */
export async function diagramToPng(result: DrawnDiagram, scale = 2): Promise<Blob> {
  const url = URL.createObjectURL(new Blob([await standaloneDiagramSvg(result)], { type: "image/svg+xml" }));
  try {
    const image = new Image();
    image.decoding = "async";
    const loaded = new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error("Diagram image failed to load"));
    });
    image.src = url;
    await loaded;
    const fit = Math.min(
      scale,
      MAX_RASTER_SIDE / Math.max(result.width, result.height),
      Math.sqrt(MAX_RASTER_AREA / (result.width * result.height)),
    );
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(result.width * fit));
    canvas.height = Math.max(1, Math.round(result.height * fit));
    const context = canvas.getContext("2d");
    if (!context) throw new Error("No 2D canvas");
    context.fillStyle = result.background;
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("PNG encoding failed"))), "image/png");
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Forget every cached drawing. */
export function clearDiagramCache(): void {
  cache.clear();
  lastHeights.clear();
  inflight.clear();
}
