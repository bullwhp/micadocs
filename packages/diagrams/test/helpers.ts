// SPDX-License-Identifier: MIT
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));

/** Read one of the shared fixtures beside the tests. */
export function readFixture<T>(name: string): T {
  const path = join(HERE, "fixtures", name);
  if (!existsSync(path)) throw new Error(`Missing shared fixture ${name}`);
  return JSON.parse(readFileSync(path, "utf8")) as T;
}

/** A light theme and a dark one, as a host would pass them. */
export const LIGHT = { dark: false, background: "#ffffff", surface: "#ffffff", subtle: "#f6f4fa", text: "#211f26", border: "#e4e1ec", primary: "#6e56cf" };
export const DARK = { dark: true, background: "#17151c", surface: "#211f29", subtle: "#1d1b24", text: "#ecebf0", border: "#34313e", primary: "#9583e4" };

/**
 * jsdom lays nothing out, so it has no `getBBox`. Give every SVG element a
 * fixed box, which is enough for the diagram library to draw: positions are
 * not real, but every element and attribute it would write is there.
 */
export function stubSvgLayout(): void {
  const proto = (window as unknown as { SVGElement: { prototype: Record<string, unknown> } }).SVGElement.prototype;
  proto.getBBox = () => ({ x: 0, y: 0, width: 80, height: 20 });
  proto.getComputedTextLength = () => 80;
}
