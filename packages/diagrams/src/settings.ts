// SPDX-License-Identifier: MIT
/**
 * What the host page supplies: the font drawings are measured and drawn in,
 * the worker that compiles charts, and the frame diagrams are laid out in.
 * All are optional. With no font, drawings use system fonts; with no worker
 * given, the package starts its own from the `chart-worker` file beside this
 * one; with no frame, diagrams are laid out in the page.
 */

/** One face of the host's font. */
export interface DiagramFontFace {
  /**
   * The face's WOFF2 bytes, or a URL on the page's own origin that serves
   * them. A URL on any other origin is refused, and so is a redirect.
   */
  source: ArrayBuffer | Uint8Array | string | URL;
  /** Default `normal`. */
  style?: "normal" | "italic";
  /** A CSS `font-weight` descriptor: one weight, or a range such as `400 700`. Default `400`. */
  weight?: string;
  /** A CSS `unicode-range` list such as `U+0000-00FF, U+0131`. Leave it out for a face that covers everything. */
  unicodeRange?: string;
}

/** The font drawings use. */
export interface DiagramFont {
  /** The family name the faces are registered under. Default `Mica Diagram`. */
  family?: string;
  faces: readonly DiagramFontFace[];
}

/**
 * How the chart worker is started: a function that makes one, or the URL of
 * the worker file on the page's own origin.
 *
 * On a page that enforces Trusted Types, pass the function, and make the
 * worker's address in it with a policy of the page's own: this package has
 * no policy for a script's address, so a URL given here reaches the browser
 * as a plain string.
 */
export type ChartWorkerSource = (() => Worker) | string | URL;

/**
 * The address of the diagram frame's document, on the page's own origin:
 * the HTML file the host serves for it, whose script is built from
 * `@micadocs/diagrams/diagram-frame`.
 */
export type DiagramFrameSource = string | URL;

export interface DiagramSettings {
  font?: DiagramFont | null;
  chartWorker?: ChartWorkerSource | null;
  /**
   * Where diagrams of the diagram library are laid out. With a frame set,
   * every one is drawn in it, in a document that can fetch nothing, and
   * never in the page: a frame that cannot start leaves the diagram
   * undrawn. `null` clears it.
   */
  diagramFrame?: DiagramFrameSource | null;
  /**
   * Whether such diagrams may be drawn in the page itself where no frame is
   * set. There the check of a diagram's source is the package's only guard
   * against a diagram that names an address to load, and the page needs a
   * content security policy of its own. Default `true`; `false` leaves
   * diagrams undrawn until a frame is set.
   */
  diagramsInPage?: boolean;
}

/** A face after its descriptors were checked. */
export interface CheckedFace {
  index: number;
  source: ArrayBuffer | Uint8Array | string | URL;
  style: "normal" | "italic";
  weight: string;
  unicodeRange: string | null;
}

export const DEFAULT_FONT_FAMILY = "Mica Diagram";

// Each of these is written into CSS or an SVG attribute, so each has a closed shape.
const FAMILY_RE = /^[A-Za-z][A-Za-z0-9 _-]{0,63}$/;
const WEIGHT_RE = /^[1-9]\d{0,3}(?: [1-9]\d{0,3})?$/;
const RANGE_PART_RE = /^U\+(?:[0-9A-F]{1,6}(?:-[0-9A-F]{1,6})?|[0-9A-F?]{1,6})$/i;

let font: { family: string; faces: CheckedFace[] } | null = null;
let chartWorker: ChartWorkerSource | null = null;
let diagramFrame: string | null = null;
let diagramsInPage = true;
let revision = 0;

/** `source` as an address on the page's own origin. */
function checkedFrameAddress(source: DiagramFrameSource): string {
  let url: URL;
  try {
    url = new URL(String(source), typeof document !== "undefined" ? document.baseURI : undefined);
  } catch {
    throw new TypeError("configureDiagrams: diagramFrame is the address of the frame's document");
  }
  if (typeof location !== "undefined" && (url.origin !== location.origin || url.origin === "null")) {
    throw new TypeError("configureDiagrams: diagramFrame is an address on the page's own origin");
  }
  return url.href;
}

function checkedFont(input: DiagramFont): { family: string; faces: CheckedFace[] } {
  const family = input.family ?? DEFAULT_FONT_FAMILY;
  if (!FAMILY_RE.test(family)) {
    throw new TypeError("configureDiagrams: a font family is letters, digits, spaces, hyphens and underscores, starting with a letter");
  }
  const faces = input.faces.map((face, index): CheckedFace => {
    const style = face.style ?? "normal";
    if (style !== "normal" && style !== "italic") throw new TypeError("configureDiagrams: a face's style is normal or italic");
    const weight = face.weight ?? "400";
    if (!WEIGHT_RE.test(weight)) throw new TypeError("configureDiagrams: a face's weight is one number or two, such as 400 or 400 700");
    let unicodeRange: string | null = null;
    if (face.unicodeRange !== undefined) {
      const parts = face.unicodeRange.split(",").map((part) => part.trim());
      if (!parts.length || !parts.every((part) => RANGE_PART_RE.test(part))) {
        throw new TypeError("configureDiagrams: a face's unicodeRange is a list such as U+0000-00FF, U+0131");
      }
      unicodeRange = parts.join(", ");
    }
    return { index, source: face.source, style, weight, unicodeRange };
  });
  return { family, faces };
}

/**
 * Set the font, the chart worker and the diagram frame. Call it once,
 * before the first drawing: a drawing made earlier keeps the font it was
 * measured in until it is drawn again. A key left out keeps its value;
 * `null` clears it.
 */
export function configureDiagrams(settings: DiagramSettings): void {
  if (settings.font !== undefined) font = settings.font === null ? null : checkedFont(settings.font);
  if (settings.chartWorker !== undefined) chartWorker = settings.chartWorker;
  if (settings.diagramFrame !== undefined) diagramFrame = settings.diagramFrame === null ? null : checkedFrameAddress(settings.diagramFrame);
  if (settings.diagramsInPage !== undefined) diagramsInPage = settings.diagramsInPage === true;
  revision++;
}

/** The host's font after checking, or null when it gave none. */
export function configuredFont(): { family: string; faces: readonly CheckedFace[] } | null {
  return font;
}

/** How the host wants the chart worker started, or null to use the package's own file. */
export function configuredChartWorker(): ChartWorkerSource | null {
  return chartWorker;
}

/** The address of the diagram frame's document, or null when the host set none. */
export function configuredDiagramFrame(): string | null {
  return diagramFrame;
}

/** Where diagrams of the diagram library are drawn: in the frame, in the page, or nowhere. */
export function diagramDrawing(): "frame" | "page" | "none" {
  return diagramFrame !== null ? "frame" : diagramsInPage ? "page" : "none";
}

/** Goes up each time the settings change, so caches made under earlier settings are not reused. */
export function settingsRevision(): number {
  return revision;
}
