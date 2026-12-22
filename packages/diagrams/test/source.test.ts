// SPDX-License-Identifier: MIT
import { afterEach, describe, expect, it } from "vitest";
import { extractDiagramFences } from "../src/fences.js";
import { diagramLanguageOf, isDiagramLanguageEnabled, setEnabledDiagramLanguages, DIAGRAM_LANGUAGES } from "../src/registry.js";
import { diagramSourceKey, normalizeDiagramSource } from "../src/source.js";
import { WIREFRAME_STARTER_SOURCE } from "../src/wireframe-source.js";
import { readFixture } from "./helpers.js";

// The keys in the fixture were written by another implementation, over a
// different Markdown parser. This side has to arrive at every one of them.
const KEYS = readFixture<{ cases: Array<{ name: string; markdown: string; keys: string[] }> }>("diagram-keys.json");

afterEach(() => setEnabledDiagramLanguages(DIAGRAM_LANGUAGES));

describe("diagramLanguageOf", () => {
  it("matches the first word of the info string, case-insensitively and exactly", () => {
    expect(diagramLanguageOf("mermaid")).toBe("mermaid");
    expect(diagramLanguageOf('  Mermaid title="x"')).toBe("mermaid");
    expect(diagramLanguageOf("mermaidx")).toBeNull();
    expect(diagramLanguageOf("notmermaid")).toBeNull();
    expect(diagramLanguageOf("js")).toBeNull();
    expect(diagramLanguageOf("")).toBeNull();
    expect(diagramLanguageOf("constructor")).toBeNull();
    expect(diagramLanguageOf("__proto__")).toBeNull();
  });

  it("draws vega-lite and vegalite fences as a chart, and leaves a vega fence (full Vega) as code", () => {
    expect(diagramLanguageOf("vega-lite")).toBe("vega-lite");
    expect(diagramLanguageOf("VegaLite title")).toBe("vega-lite");
    expect(diagramLanguageOf("vega")).toBeNull();
    expect(diagramLanguageOf("vega-lite-x")).toBeNull();
    expect(diagramLanguageOf("mermaid")).toBe("mermaid");
  });
});

describe("a language the host turned off", () => {
  it("stays plain code until it is turned on, and the others are left alone", () => {
    setEnabledDiagramLanguages(["mermaid", "vega-lite"]);
    expect(diagramLanguageOf("wirelith")).toBeNull();
    expect(isDiagramLanguageEnabled("wirelith")).toBe(false);
    expect(diagramLanguageOf("mermaid")).toBe("mermaid");
    setEnabledDiagramLanguages(["mermaid", "vega-lite", "wirelith"]);
    expect(diagramLanguageOf("wirelith")).toBe("wirelith");
    expect(diagramLanguageOf("Wirelith title")).toBe("wirelith");
    expect(diagramLanguageOf("wireframe")).toBeNull();
    setEnabledDiagramLanguages(["mermaid"]);
    expect(diagramLanguageOf("wirelith")).toBeNull();
    expect(diagramLanguageOf("vega-lite")).toBeNull();
  });

  it("is not found in a document either, so nothing is drawn or exported for it", () => {
    const doc = `# Doc\n\n\`\`\`wirelith\n${WIREFRAME_STARTER_SOURCE}\`\`\`\n`;
    setEnabledDiagramLanguages(["mermaid", "vega-lite"]);
    expect(extractDiagramFences(doc)).toEqual([]);
    setEnabledDiagramLanguages(DIAGRAM_LANGUAGES);
    expect(extractDiagramFences(doc).map((fence) => fence.lang)).toEqual(["wirelith"]);
  });
});

describe("normalizeDiagramSource", () => {
  it("normalizes line ends, trims blank lines at both ends, removes only the shared indentation", () => {
    expect(normalizeDiagramSource("\r\n\r\n  flowchart LR\r\n    A --> B\r\n\r\n")).toBe("flowchart LR\n  A --> B");
    expect(normalizeDiagramSource("graph TD\n  %% keep me\n  A")).toBe("graph TD\n  %% keep me\n  A");
    expect(normalizeDiagramSource('%%{init: {"theme": "forest"}}%%\nerDiagram')).toBe('%%{init: {"theme": "forest"}}%%\nerDiagram');
  });
});

describe("source keys match the fixture's, case by case (fixtures/diagram-keys.json)", () => {
  for (const testCase of KEYS.cases) {
    it(testCase.name, async () => {
      const keys = await Promise.all(extractDiagramFences(testCase.markdown).map((fence) => diagramSourceKey(fence.source)));
      expect(keys).toEqual(testCase.keys);
    });
  }
});
