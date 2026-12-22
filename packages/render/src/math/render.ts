// SPDX-License-Identifier: MIT
/**
 * Typesetting one math expression: the typesetter under the fixed settings
 * (`settings.ts`), then the closed sanitizer (`sanitize.ts`), cached by
 * display mode and source. The typesetter loads lazily, through `loadKatex`,
 * so a document without math never loads it. Its stylesheet and fonts are
 * the host's to serve: this package fetches nothing.
 *
 * An error is text. A result is either a sanitized node or a one-line
 * message, which callers set with `textContent` or `setAttribute`, never as
 * markup.
 */
import type { KatexOptions } from "katex";
import { sanitizeKatexHtml } from "./sanitize.js";
import { MATH_SOURCE_CAP, katexOptions } from "./settings.js";

/** The part of the typesetter this module calls. */
export interface KatexModule {
  renderToString(tex: string, options?: KatexOptions): string;
}

export type MathResult = { ok: true; node: Element } | { ok: false; message: string };

let katex: KatexModule | null = null;
let loading: Promise<KatexModule> | null = null;

/** Load the typesetter, once. */
export function loadKatex(): Promise<KatexModule> {
  if (katex) return Promise.resolve(katex);
  loading ??= import("katex")
    .then((module) => {
      katex = module.default;
      return katex;
    })
    .catch((error: unknown) => {
      // A failed load may be tried again on the next render.
      loading = null;
      throw error;
    });
  return loading;
}

/** The typesetter if it has loaded, else null: for a render that must not wait. */
export function katexIfLoaded(): KatexModule | null {
  return katex;
}

/** The message shown for source over the cap. Fixed text, never the source. */
export const MATH_TOO_LONG_MESSAGE = `This formula is longer than ${MATH_SOURCE_CAP.toLocaleString("en-US")} characters, so it is shown as text.`;

/** The message shown when typeset output does not survive the sanitizer. */
export const MATH_NOT_DISPLAYED_MESSAGE = "This formula could not be displayed.";

const CACHE_LIMIT = 500;
const cache = new Map<string, MathResult>();

function cacheKey(tex: string, display: boolean): string {
  return `${display ? "D" : "I"}\u0000${tex}`;
}

function remember(key: string, result: MathResult): MathResult {
  if (cache.size >= CACHE_LIMIT) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, result);
  return result;
}

/** A copy a caller may insert. The cached node itself is never handed out. */
function handOut(result: MathResult, doc: Document | undefined): MathResult {
  if (!result.ok) return result;
  return { ok: true, node: (doc ?? document).importNode(result.node, true) };
}

/** A cached result, or null. Never typesets. */
export function peekMath(tex: string, display: boolean, doc?: Document): MathResult | null {
  const hit = cache.get(cacheKey(tex, display));
  return hit ? handOut(hit, doc) : null;
}

/** The typesetter's own message, without its fixed prefix. */
function messageOf(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  return raw.replace(/^KaTeX parse error:\s*/, "").slice(0, 300);
}

/**
 * Typeset `tex` (already normalized, markers removed) with a loaded
 * typesetter. Synchronous and cached.
 */
export function renderMath(engine: KatexModule, tex: string, display: boolean, doc?: Document): MathResult {
  const key = cacheKey(tex, display);
  const hit = cache.get(key);
  if (hit) {
    // Move it to the fresh end of the cache.
    cache.delete(key);
    cache.set(key, hit);
    return handOut(hit, doc);
  }
  if (tex.length > MATH_SOURCE_CAP) {
    return remember(key, { ok: false, message: MATH_TOO_LONG_MESSAGE });
  }
  let markup: string;
  try {
    markup = engine.renderToString(tex, katexOptions(display));
  } catch (error) {
    return remember(key, { ok: false, message: messageOf(error) });
  }
  const node = sanitizeKatexHtml(markup, doc);
  if (!node) {
    return remember(key, { ok: false, message: MATH_NOT_DISPLAYED_MESSAGE });
  }
  return handOut(remember(key, { ok: true, node }), doc);
}

/** For tests: forget every cached result. */
export function clearMathCache(): void {
  cache.clear();
}
