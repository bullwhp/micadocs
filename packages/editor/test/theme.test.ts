// SPDX-License-Identifier: MIT
/**
 * The stylesheets follow the page: a colour that must change between light
 * and dark is a custom property with a value for each, and every font is one
 * of the four font slots, so a host that sets a slot changes the text it
 * names everywhere.
 */
import fs from "node:fs";
import { describe, expect, it } from "vitest";

const STYLES = new URL("../src/styles/", import.meta.url);
const read = (name: string): string => fs.readFileSync(new URL(name, STYLES), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const SHEETS = fs
  .readdirSync(STYLES)
  .filter((name) => name.endsWith(".css") && name !== "tokens.css")
  .sort();

/** The declarations of the rule whose selector is exactly `selector`. */
function declarationsOf(css: string, selector: string): Map<string, string> {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const body = new RegExp(`(?:^|\\})\\s*${escaped}\\s*\\{([^}]*)\\}`).exec(css)?.[1];
  expect(body, `no rule for ${selector}`).toBeDefined();
  return new Map(
    (body ?? "")
      .split(";")
      .map((declaration) => declaration.trim())
      .filter(Boolean)
      .map((declaration) => {
        const colon = declaration.indexOf(":");
        return [declaration.slice(0, colon).trim(), declaration.slice(colon + 1).trim()] as [string, string];
      }),
  );
}

/** The relative luminance of a `#rrggbb` colour. */
function luminance(hex: string): number {
  const channels = [1, 3, 5].map((at) => {
    const value = parseInt(hex.slice(at, at + 2), 16) / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

/** The contrast ratio of two `#rrggbb` colours, from 1 to 21. */
function contrast(a: string, b: string): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (light + 0.05) / (dark + 0.05);
}

describe("inline code in the editor", () => {
  const tokens = read("tokens.css");
  const themes = { light: declarationsOf(tokens, ":root"), dark: declarationsOf(tokens, "[data-theme='dark']") };

  it("takes its colour from a custom property, which has a value for each theme", () => {
    const colour = declarationsOf(read("editor.css"), ".cm-live-code").get("color") ?? "";
    const property = /^var\((--color-[a-z-]+)\)$/.exec(colour)?.[1];
    expect(property, `the colour is ${colour}`).toBeDefined();
    expect(themes.light.get(property!)).toMatch(/^#[0-9a-f]{6}$/);
    expect(themes.dark.get(property!)).toMatch(/^#[0-9a-f]{6}$/);
    expect(themes.dark.get(property!)).not.toBe(themes.light.get(property!));
  });

  it.each(["light", "dark"] as const)("can be read on the %s page and on its surfaces", (theme) => {
    const values = themes[theme];
    const code = values.get("--color-code") ?? "";
    for (const surface of ["--color-bg", "--color-surface", "--color-surface-raised"]) {
      expect(contrast(code, values.get(surface) ?? ""), `${theme} ${surface}`).toBeGreaterThanOrEqual(4.5);
    }
  });
});

describe("fonts", () => {
  it.each(SHEETS)("%s names no font of its own: each font-family reads a font slot or inherits", (name) => {
    const families = [...read(name).matchAll(/font-family\s*:\s*([^;}]+)/g)].map((match) => (match[1] ?? "").trim());
    expect(families.filter((family) => family !== "inherit" && !/^var\(--font-[a-z]+\b/.test(family))).toEqual([]);
  });

  it("sets code in the reading view in the monospace slot, as the editor sets it", () => {
    const family = declarationsOf(read("reading.css"), ".mica-reading-view code").get("font-family") ?? "";
    expect(family).toMatch(/^var\(--font-mono(space)?\b/);
    expect(declarationsOf(read("editor.css"), ".cm-live-code").get("font-family")).toBe(family);
    // The shorter name is the same slot.
    expect(read("tokens.css")).toMatch(/--font-mono:\s*var\(--font-monospace\);/);
  });
});
