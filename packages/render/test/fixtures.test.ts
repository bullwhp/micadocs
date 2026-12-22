// SPDX-License-Identifier: MIT
/**
 * The list in `fixtures/formatting.json` of what is drawn beyond plain
 * Markdown is the list this package draws from.
 */
import { describe, expect, it } from "vitest";
import { ALERT_TYPES, DIAGRAM_LANGUAGES, RENDERED_MARKDOWN_EXTENSIONS, diagramLanguageOf } from "../src/index.js";
import { loadFixture } from "./helpers.js";

interface Formatting {
  fences: Array<{ language: string; literal: string }>;
  extensions: string[];
  alert_types: string[];
}

const formatting = loadFixture<Formatting>("formatting.json");

describe("fixtures/formatting.json", () => {
  it("lists every diagram language this package marks", () => {
    expect(formatting.fences.map((fence) => fence.language).sort()).toEqual([...DIAGRAM_LANGUAGES].sort());
    for (const fence of formatting.fences) {
      expect(diagramLanguageOf(fence.literal.replace(/^`+/, ""))).toBe(fence.language);
    }
  });

  it("lists every Markdown extension this package draws", () => {
    expect([...RENDERED_MARKDOWN_EXTENSIONS].sort()).toEqual([...formatting.extensions].sort());
  });

  it("lists exactly the closed set of callout types", () => {
    expect(formatting.alert_types).toEqual(ALERT_TYPES.map((type) => type.toUpperCase()));
  });
});
