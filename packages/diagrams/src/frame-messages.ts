// SPDX-License-Identifier: MIT
/**
 * What the page and the diagram frame say to each other, and the checks each
 * side runs on what it is told.
 *
 * The frame first says hello to the window that holds it, with whether its
 * own document is closed off. The page answers with one end of a channel,
 * and everything after that goes over the channel: a request with a number,
 * and one answer with the same number. A channel belongs to the document it
 * was given to, so a frame that went to another address hears nothing more.
 *
 * Nothing here trusts the other side. The page takes an answer only in one
 * of the shapes below, with nothing extra in it and nothing over its size,
 * and still hands the drawing to the sanitizer as hostile text. The frame
 * takes a request only in one of its shapes.
 */
import type { DiagramTheme } from "./registry.js";

/** The mark on the two messages that are sent to a window instead of over the channel. */
export const FRAME_MARK = "micadocs-diagram-frame";

/** The longest drawing the page takes from the frame, in characters. */
export const MAX_FRAME_SVG_CHARS = 8_000_000;
/** The longest message the page shows from the frame. */
export const MAX_FRAME_MESSAGE_CHARS = 300;
/** The longest source the frame takes: the cap on a diagram's source. */
export const MAX_FRAME_SOURCE_CHARS = 50_000;
/** The most font faces, and the most bytes in one, that the frame takes. */
export const MAX_FRAME_FACES = 64;
export const MAX_FRAME_FACE_BYTES = 8 * 1024 * 1024;

/** The frame's first word to the page. */
export interface FrameHello {
  mark: typeof FRAME_MARK;
  kind: "hello";
  /** Whether the frame's document has no origin of its own to act for and a policy that lets nothing be fetched. */
  closed: boolean;
}

/** The page's answer to a hello. One end of the channel travels with it. */
export interface FrameConnect {
  mark: typeof FRAME_MARK;
  kind: "connect";
}

/** One face of the host's font, as bytes. */
export interface FrameFontFace {
  data: ArrayBuffer;
  style: "normal" | "italic";
  weight: string;
  unicodeRange: string | null;
}

export type FrameRequest =
  | { id: number; kind: "fonts"; family: string; faces: FrameFontFace[] }
  | {
      id: number;
      kind: "render";
      source: string;
      theme: DiagramTheme;
      /** The id the drawing's root element is to have. */
      renderId: string;
      /** The width of the page's body, which some kinds of diagram fill. */
      width: number;
    };

export type FrameAnswer =
  | { id: number; ok: true; kind: "fonts" }
  | { id: number; ok: true; kind: "render"; svg: string }
  | { id: number; ok: false; message: string; line: number | null; transient: boolean };

const RENDER_ID_RE = /^mica-diagram-\d{1,12}$/;
const THEME_KEYS: ReadonlyArray<keyof DiagramTheme> = ["dark", "background", "surface", "text", "border", "primary", "subtle"];

/** Whether `value` is a plain object with exactly the keys `keys`, in any order. */
function shaped(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value) as unknown;
  if (proto !== Object.prototype && proto !== null) return false;
  const own = Object.keys(value);
  return own.length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

const isCount = (value: unknown, most: number): value is number => typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= most;

/** `data` as a hello, or null. */
export function checkedHello(data: unknown): FrameHello | null {
  if (!shaped(data, ["mark", "kind", "closed"])) return null;
  if (data.mark !== FRAME_MARK || data.kind !== "hello" || typeof data.closed !== "boolean") return null;
  return { mark: FRAME_MARK, kind: "hello", closed: data.closed };
}

/** Whether `data` is the page's answer to a hello. */
export function isConnect(data: unknown): data is FrameConnect {
  return shaped(data, ["mark", "kind"]) && data.mark === FRAME_MARK && data.kind === "connect";
}

/**
 * `data` as the answer to the request numbered `id` of the kind `kind`, or
 * null when it is anything else: another shape, another number, a key too
 * many, a drawing or a message over its size.
 */
export function checkedAnswer(data: unknown, id: number, kind: FrameRequest["kind"]): FrameAnswer | null {
  if (typeof data !== "object" || data === null) return null;
  const ok = (data as { ok?: unknown }).ok;
  if (ok === false) {
    if (!shaped(data, ["id", "ok", "message", "line", "transient"])) return null;
    if (data.id !== id || typeof data.message !== "string" || data.message.length > MAX_FRAME_MESSAGE_CHARS) return null;
    if (data.line !== null && !(isCount(data.line, MAX_FRAME_SOURCE_CHARS) && data.line > 0)) return null;
    if (typeof data.transient !== "boolean") return null;
    return { id, ok: false, message: data.message, line: data.line, transient: data.transient };
  }
  if (ok !== true) return null;
  if (kind === "fonts") {
    return shaped(data, ["id", "ok", "kind"]) && data.id === id && data.kind === "fonts" ? { id, ok: true, kind: "fonts" } : null;
  }
  if (!shaped(data, ["id", "ok", "kind", "svg"]) || data.id !== id || data.kind !== "render") return null;
  if (typeof data.svg !== "string" || data.svg.length === 0 || data.svg.length > MAX_FRAME_SVG_CHARS) return null;
  return { id, ok: true, kind: "render", svg: data.svg };
}

function checkedTheme(value: unknown): DiagramTheme | null {
  if (!shaped(value, THEME_KEYS)) return null;
  if (typeof value.dark !== "boolean") return null;
  for (const key of THEME_KEYS) {
    if (key === "dark") continue;
    const colour = value[key];
    if (typeof colour !== "string" || colour.length > 64) return null;
  }
  return value as unknown as DiagramTheme;
}

function checkedFace(value: unknown): FrameFontFace | null {
  if (!shaped(value, ["data", "style", "weight", "unicodeRange"])) return null;
  if (!(value.data instanceof ArrayBuffer) || value.data.byteLength === 0 || value.data.byteLength > MAX_FRAME_FACE_BYTES) return null;
  if (value.style !== "normal" && value.style !== "italic") return null;
  if (typeof value.weight !== "string" || value.weight.length > 16) return null;
  if (value.unicodeRange !== null && (typeof value.unicodeRange !== "string" || value.unicodeRange.length > 4_096)) return null;
  return { data: value.data, style: value.style, weight: value.weight, unicodeRange: value.unicodeRange };
}

/** `data` as a request, or null. */
export function checkedRequest(data: unknown): FrameRequest | null {
  if (typeof data !== "object" || data === null) return null;
  const kind = (data as { kind?: unknown }).kind;
  if (kind === "fonts") {
    if (!shaped(data, ["id", "kind", "family", "faces"]) || !isCount(data.id, Number.MAX_SAFE_INTEGER)) return null;
    if (typeof data.family !== "string" || data.family.length > 64) return null;
    if (!Array.isArray(data.faces) || data.faces.length === 0 || data.faces.length > MAX_FRAME_FACES) return null;
    const faces = data.faces.map(checkedFace);
    if (faces.some((face) => face === null)) return null;
    return { id: data.id, kind: "fonts", family: data.family, faces: faces as FrameFontFace[] };
  }
  if (kind !== "render") return null;
  if (!shaped(data, ["id", "kind", "source", "theme", "renderId", "width"]) || !isCount(data.id, Number.MAX_SAFE_INTEGER)) return null;
  if (typeof data.source !== "string" || data.source.length > MAX_FRAME_SOURCE_CHARS) return null;
  if (typeof data.renderId !== "string" || !RENDER_ID_RE.test(data.renderId)) return null;
  if (!isCount(data.width, 100_000)) return null;
  const theme = checkedTheme(data.theme);
  if (!theme) return null;
  return { id: data.id, kind: "render", source: data.source, theme, renderId: data.renderId, width: data.width };
}

/**
 * What a content security policy must say for a frame's document to count
 * as closed off: nothing is loaded by default, a script comes only from
 * where the document's own does, a style is only written in the document,
 * and no kind of thing that is fetched is opened again.
 */
export function closesOffFetching(policy: string): boolean {
  const directives = new Map<string, string[]>();
  for (const part of policy.split(";")) {
    const [name, ...values] = part.trim().split(/\s+/);
    // A browser reads the first of two directives with one name.
    if (name && !directives.has(name.toLowerCase())) directives.set(name.toLowerCase(), values.map((value) => value.toLowerCase()));
  }
  const only = (name: string, allowed: (value: string) => boolean): boolean => {
    const values = directives.get(name);
    return values === undefined || values.every(allowed);
  };
  const none = (value: string) => value === "'none'";
  const fallback = directives.get("default-src");
  if (!fallback || fallback.length !== 1 || !none(fallback[0]!)) return false;
  // A script from the document's own site, or from one address written out. Nothing written in the document, and nothing built from text.
  const script = (value: string) => value === "'self'" || /^https?:\/\/[^*'"]+$/.test(value);
  for (const name of ["script-src", "script-src-elem"]) if (!only(name, script)) return false;
  if (!only("script-src-attr", none)) return false;
  // A style written in the document. A style sheet from an address is a fetch, and can itself name more.
  const style = (value: string) => value === "'unsafe-inline'" || none(value);
  for (const name of ["style-src", "style-src-elem", "style-src-attr"]) if (!only(name, style)) return false;
  for (const name of ["img-src", "font-src", "connect-src", "media-src", "object-src", "frame-src", "child-src", "worker-src", "manifest-src", "prefetch-src", "fenced-frame-src"]) {
    if (!only(name, none)) return false;
  }
  return true;
}
