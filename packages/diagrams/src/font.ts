// SPDX-License-Identifier: MIT
/**
 * The font drawings are laid out and drawn in.
 *
 * A drawing on screen could use whatever font the page has, but an image of
 * it (a PNG, a print, a downloaded SVG opened elsewhere) has no web fonts and
 * would fall back to a system font, wider or narrower than the boxes the
 * renderer measured. So the host may hand over a font of its own:
 *
 * - The package ships no font file and fetches from no other origin. The
 *   host passes each face as bytes, or as a URL on the page's own origin.
 * - The faces are registered under one family name and loaded before the
 *   first drawing, so layout and image use the very same glyphs.
 * - In a standalone copy, the faces a drawing uses are embedded as `data:`
 *   URLs. That `<style>` is added after the sanitizer, from the host's bytes;
 *   it is never fetched then and never built from document text.
 *
 * With no font configured none of this happens and drawings use system fonts.
 */
import { configuredFont, settingsRevision, type CheckedFace } from "./settings.js";

const SYSTEM_STACK = 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Helvetica, Arial, sans-serif';

/** The family name the host's faces are registered under, or null when it gave no font. */
export function diagramFontName(): string | null {
  return configuredFont()?.family ?? null;
}

/** The CSS font stack drawings use: the host's family first, when there is one, then system fonts. */
export function diagramFontStack(): string {
  const name = diagramFontName();
  return name ? `"${name}", ${SYSTEM_STACK}` : SYSTEM_STACK;
}

function isWoff2(bytes: Uint8Array): boolean {
  return bytes[0] === 0x77 && bytes[1] === 0x4f && bytes[2] === 0x46 && bytes[3] === 0x32;
}

/** The URL `source` names when it is on the page's own origin, or null. */
function sameOriginUrl(source: string | URL): string | null {
  if (typeof location === "undefined") return null;
  try {
    const base = typeof document !== "undefined" ? document.baseURI : location.href;
    const url = new URL(String(source), base);
    return url.origin === location.origin && url.origin !== "null" ? url.href : null;
  } catch {
    return null;
  }
}

let seenRevision = -1;
const faceBytes = new Map<number, Promise<Uint8Array | null>>();
const faceRegistrations = new Map<number, Promise<void>>();
/** The faces whose bytes have been read under the current settings. */
const readFaces = new Set<number>();

/** Forget what was loaded under earlier settings. */
function syncSettings(): void {
  if (seenRevision !== settingsRevision()) {
    seenRevision = settingsRevision();
    faceRegistrations.clear();
    faceBytes.clear();
    readFaces.clear();
  }
}

/**
 * How many of the host's faces have been read so far, under the current
 * settings. It only goes up, and it goes up when a face that could not be
 * read at first is read on a later try. Whatever was laid out before then
 * was measured without that face: a cached drawing made under a smaller
 * count is not reused, and a chart worker that was handed fewer faces is
 * replaced.
 */
export function readFaceCount(): number {
  syncSettings();
  return readFaces.size;
}

/**
 * One face's bytes, read once: null when they cannot be read, come from
 * another origin, or are not WOFF2. A failure is not remembered.
 */
function bytesOf(face: CheckedFace): Promise<Uint8Array | null> {
  syncSettings();
  let pending = faceBytes.get(face.index);
  if (!pending) {
    pending = readBytes(face).then(
      (bytes) => (bytes && isWoff2(bytes) ? bytes : null),
      () => null,
    );
    const mine = pending;
    void pending.then((value) => {
      // A read that ends after the settings changed belongs to a font that is no longer the host's.
      if (faceBytes.get(face.index) !== mine) return;
      if (value === null) faceBytes.delete(face.index);
      else readFaces.add(face.index);
    });
    faceBytes.set(face.index, pending);
  }
  return pending;
}

async function readBytes(face: CheckedFace): Promise<Uint8Array | null> {
  const source = face.source;
  if (source instanceof Uint8Array) return source;
  if (source instanceof ArrayBuffer) return new Uint8Array(source);
  const url = sameOriginUrl(source);
  if (!url) return null;
  const response = await fetch(url, { credentials: "same-origin", redirect: "error" });
  if (!response.ok) return null;
  return new Uint8Array(await response.arrayBuffer());
}

/** A copy of `bytes` in a buffer of its own, safe to hand to a `FontFace` or transfer to a worker. */
function ownBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.length);
  copy.set(bytes);
  return copy.buffer;
}

/**
 * Register one face and wait for it to load, once. A face whose bytes could
 * not be read is not remembered, like the read itself, so the next call asks
 * for it again; one whose bytes were read is never registered twice. Never
 * rejects.
 */
function registerFace(family: string, face: CheckedFace): Promise<void> {
  const known = faceRegistrations.get(face.index);
  if (known) return known;
  let read = false;
  const pending = (async () => {
    const bytes = await bytesOf(face);
    if (!bytes) return;
    read = true;
    const loaded = new FontFace(family, ownBuffer(bytes), {
      style: face.style,
      weight: face.weight,
      ...(face.unicodeRange ? { unicodeRange: face.unicodeRange } : {}),
      display: "block",
    });
    document.fonts.add(loaded);
    await loaded.load();
  })().catch(() => undefined);
  void pending.then(() => {
    if (!read && faceRegistrations.get(face.index) === pending) faceRegistrations.delete(face.index);
  });
  faceRegistrations.set(face.index, pending);
  return pending;
}

/**
 * Register the host's faces and wait for them to load. A renderer measures
 * label widths as it lays a drawing out, so every face has to be ready before
 * a render. Each face is registered once per page; a face that could not be
 * read leaves the system font in its place for this drawing and is tried
 * again before the next. Never rejects.
 */
export function ensureDiagramFont(): Promise<void> {
  syncSettings();
  const font = configuredFont();
  if (!font || typeof document === "undefined" || typeof FontFace === "undefined" || !document.fonts) {
    return Promise.resolve();
  }
  return Promise.all(font.faces.map((face) => registerFace(font.family, face))).then(() => undefined);
}

/** What the chart worker needs to measure text in the host's font. */
export interface WorkerFontFace {
  data: ArrayBuffer;
  style: string;
  weight: string;
  unicodeRange: string | null;
}

/** The host's faces as buffers a worker can take ownership of; empty when there is no font. */
export async function workerFontFaces(): Promise<{ family: string; faces: WorkerFontFace[] } | null> {
  const font = configuredFont();
  if (!font) return null;
  const faces: WorkerFontFace[] = [];
  for (const face of font.faces) {
    const bytes = await bytesOf(face);
    if (bytes) faces.push({ data: ownBuffer(bytes), style: face.style, weight: face.weight, unicodeRange: face.unicodeRange });
  }
  return faces.length ? { family: font.family, faces } : null;
}

/** A CSS `unicode-range` list as pairs of first and last code point. */
function parseRange(range: string): Array<[number, number]> {
  return range.split(",").map((part) => {
    const text = part.trim().replace(/^U\+/i, "");
    if (text.includes("?")) {
      return [Number.parseInt(text.replace(/\?/g, "0"), 16), Number.parseInt(text.replace(/\?/g, "F"), 16)] as [number, number];
    }
    const [from, to] = text.split("-");
    const start = Number.parseInt(from!, 16);
    return [start, to ? Number.parseInt(to, 16) : start] as [number, number];
  });
}

const within = (code: number, ranges: Array<[number, number]>) => ranges.some(([from, to]) => code >= from && code <= to);

/**
 * Whether `text` holds a character that `range` draws and none of `earlier`
 * does. Subset files of one font overlap at their edges, so a later subset
 * is needed only for a character no earlier one covers.
 */
export function needsRange(text: string, range: string, earlier: readonly string[] = []): boolean {
  const mine = parseRange(range);
  const others = earlier.flatMap(parseRange);
  for (const char of text) {
    const code = char.codePointAt(0)!;
    if (within(code, mine) && !within(code, others)) return true;
  }
  return false;
}

/**
 * The faces an image of `svg` needs. For each style, the first face is always
 * taken and a later one only when the text holds a character it alone
 * covers; an italic face is taken only when the drawing has italic text.
 */
export function facesFor(svg: SVGSVGElement): CheckedFace[] {
  const font = configuredFont();
  if (!font) return [];
  const text = svg.textContent ?? "";
  const italic = /italic/i.test(new XMLSerializer().serializeToString(svg));
  const seen: Record<string, string[] | undefined> = {};
  const out: CheckedFace[] = [];
  for (const face of font.faces) {
    const earlier = seen[face.style];
    const needed = !earlier || face.unicodeRange === null || needsRange(text, face.unicodeRange, earlier);
    (seen[face.style] ??= []).push(face.unicodeRange ?? "U+0-10FFFF");
    if (needed && (face.style === "italic" ? italic : true)) out.push(face);
  }
  return out;
}

function dataUrl(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:font/woff2;base64,${btoa(binary)}`;
}

/**
 * `@font-face` rules for the faces `svg` uses, each carrying the host's
 * bytes as a `data:` URL: for the standalone copy of a drawing, the one that
 * becomes an image or a file. Empty when there is no font or no face could
 * be read; the image then uses a system font.
 */
export async function diagramFontFaceCss(svg: SVGSVGElement): Promise<string> {
  const font = configuredFont();
  if (!font) return "";
  const rules: string[] = [];
  for (const face of facesFor(svg)) {
    const bytes = await bytesOf(face);
    if (!bytes) continue;
    rules.push(
      `@font-face{font-family:"${font.family}";font-style:${face.style};font-weight:${face.weight};` +
        (face.unicodeRange ? `unicode-range:${face.unicodeRange};` : "") +
        `src:url(${dataUrl(bytes)}) format("woff2");}`,
    );
  }
  return rules.join("\n");
}
