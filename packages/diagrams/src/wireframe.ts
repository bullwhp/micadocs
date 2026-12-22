// SPDX-License-Identifier: MIT
/**
 * `wirelith` wireframes. This is the only module that imports the wireframe
 * library, and it is reached only through the registry's dynamic import, so
 * a document without a `wirelith` fence, or a host that turned the language
 * off, never loads it.
 *
 * The library is pure and synchronous: it reads no files, makes no network
 * requests, touches no DOM and enforces its own caps on source size,
 * elements, screens, depth and canvas size before layout, so it runs on the
 * main thread. Its output is raw renderer markup and goes straight to the
 * sanitizer, exactly as Mermaid's does; the sanitizer's allowlist is not
 * widened for it.
 *
 * - Rendered with `embedSource: false`: a drawing in a page never carries its
 *   source. A downloaded SVG gets the source added back after sanitizing.
 * - `idPrefix` is the id of this one render, so two wireframes in one
 *   document never share an id.
 * - The page's light or dark theme goes in through the library's public
 *   `themes` and `defaultTheme` options only. A theme the source names or
 *   defines wins.
 * - When the host supplies a font, the library's text font is rewritten to
 *   it, so that standalone copies can embed it.
 */
import { render } from "@wirelith/core";
import { diagramFontName } from "./font.js";
import { DiagramSyntaxError } from "./errors.js";
import type { DiagramRenderer, DiagramTheme } from "./registry.js";

/** The name the page's theme is passed under. A `theme` line in the source still wins. */
export const MICA_WIREFRAME_THEME = "mica";

/** The family the library writes for its sans-serif font. */
const LIBRARY_SANS = 'font-family="Inter, sans-serif"';

const HEX_RE = /^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const RGB_RE = /^rgba?\(\s*([\d.]+%?)[\s,]+([\d.]+%?)[\s,]+([\d.]+%?)(?:[\s,/]+[\d.]+%?)?\s*\)$/i;
const HSL_RE = /^hsla?\(\s*([\d.]+)(?:deg)?[\s,]+([\d.]+)%[\s,]+([\d.]+)%(?:[\s,/]+[\d.]+%?)?\s*\)$/i;

const clampByte = (n: number) => Math.max(0, Math.min(255, Math.round(n)));
const hex2 = (n: number) => clampByte(n).toString(16).padStart(2, "0");

/**
 * A theme colour as `#rrggbb`, the only form the library accepts, or null.
 * It reads `#hex`, `rgb()` and `hsl()`; alpha is dropped.
 */
export function toHexColor(value: string): string | null {
  const color = value.trim();
  const hex = HEX_RE.exec(color);
  if (hex) {
    let digits = hex[1]!.toLowerCase();
    if (digits.length <= 4) digits = digits.slice(0, 3).replace(/./g, (c) => c + c);
    return `#${digits.slice(0, 6)}`;
  }
  const rgb = RGB_RE.exec(color);
  if (rgb) {
    const channel = (part: string) => (part.endsWith("%") ? (Number.parseFloat(part) * 255) / 100 : Number.parseFloat(part));
    return `#${hex2(channel(rgb[1]!))}${hex2(channel(rgb[2]!))}${hex2(channel(rgb[3]!))}`;
  }
  const hsl = HSL_RE.exec(color);
  if (hsl) {
    const h = (((Number.parseFloat(hsl[1]!) % 360) + 360) % 360) / 360;
    const s = Math.min(100, Number.parseFloat(hsl[2]!)) / 100;
    const l = Math.min(100, Number.parseFloat(hsl[3]!)) / 100;
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    const hue = (t: number) => {
      const x = t < 0 ? t + 1 : t > 1 ? t - 1 : t;
      if (x < 1 / 6) return p + (q - p) * 6 * x;
      if (x < 1 / 2) return q;
      if (x < 2 / 3) return p + (q - p) * (2 / 3 - x) * 6;
      return p;
    };
    return `#${hex2(hue(h + 1 / 3) * 255)}${hex2(hue(h) * 255)}${hex2(hue(h - 1 / 3) * 255)}`;
  }
  return null;
}

function luminance(hex: string): number {
  const channel = (i: number) => {
    const c = Number.parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(0) + 0.7152 * channel(1) + 0.0722 * channel(2);
}

/** White or near-black, whichever reads better on `primary`. */
function onColor(primary: string): string {
  const l = luminance(primary);
  return 1.05 / (l + 0.05) >= (l + 0.05) / 0.0617 ? "#ffffff" : "#16181c";
}

/**
 * The wireframe theme for `theme`: the page's colours as the library's
 * tokens, extending the library's `paper` (light) or `ink` (dark) theme for
 * everything the page has no colour for. A colour that cannot be read as hex
 * is left to the base theme.
 */
export function micaWireframeTheme(theme: DiagramTheme): { extends: string; tokens: Record<string, string> } {
  const tokens: Record<string, string> = {};
  const set = (token: string, value: string) => {
    const hex = toHexColor(value);
    if (hex) tokens[token] = hex;
  };
  set("color.bg", theme.background);
  set("color.surface", theme.surface);
  set("color.border", theme.border);
  set("color.text", theme.text);
  set("color.primary", theme.primary);
  if (tokens["color.primary"]) tokens["color.on-primary"] = onColor(tokens["color.primary"]);
  return { extends: theme.dark ? "ink" : "paper", tokens };
}

/** The library's message without its own "Line N: " at the front. The caller adds the line. */
function shortMessage(message: string): string {
  return message.replace(/^Line \d+:\s*/, "");
}

export const wirelithRenderer: DiagramRenderer = {
  async renderSvg(source: string, theme: DiagramTheme, id: string) {
    const result = render(source, {
      themes: { [MICA_WIREFRAME_THEME]: micaWireframeTheme(theme) },
      defaultTheme: MICA_WIREFRAME_THEME,
      idPrefix: id,
      embedSource: false,
    });
    if (result.svg === null) {
      const error = result.diagnostics.find((d) => d.severity === "error") ?? result.diagnostics[0];
      throw new DiagramSyntaxError(
        error ? `${error.code}: ${shortMessage(error.message)}` : "This wireframe could not be drawn.",
        error?.line ?? null,
      );
    }
    // The root's `aria-labelledby` names the ids of the library's <title> and
    // <desc>. Making a fresh copy of a drawing renames ids and follows only
    // `#id` references, so the attribute would dangle: it is removed. The
    // <title> still names the image, and the block around it carries an
    // `aria-label`. The root also takes the render's id, as Mermaid's does.
    let svg = result.svg.replace(/ aria-labelledby="[^"]*"/, "").replace(/^<svg /, `<svg id="${id}" `);
    const family = diagramFontName();
    if (family) svg = svg.split(LIBRARY_SANS).join(`font-family="'${family}', Inter, sans-serif"`);
    return { svg };
  },
};
