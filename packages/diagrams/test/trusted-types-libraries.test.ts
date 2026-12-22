// SPDX-License-Identifier: MIT
// @vitest-environment jsdom
/**
 * What the diagram library asks of a page that enforces Trusted Types, as
 * far as the test DOM can show it: the real library, with a stand-in for
 * layout, on a stand-in page (`trusted-types-page.ts`).
 *
 * The page is made before anything is imported, and lasts the whole file.
 * The library carries a copy of the sanitizing library that looks for the
 * browser's policy factory once, when it is first loaded, as it would on a
 * real page, where the factory is there from the start. So the tests run in
 * order: first with no default policy, then with one.
 *
 * Every kind of diagram, real layout and the chart worker are in the
 * browser suite.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LIGHT, stubSvgLayout } from "./helpers.js";
import { enforceTrustedTypes } from "./trusted-types-page.js";

const NAME = "micadocs-diagrams";

const page = enforceTrustedTypes({ allow: [NAME, "dompurify", "default"] });
type Render = typeof import("../src/render.js");
let render: Render;

beforeAll(async () => {
  stubSvgLayout();
  render = await import("../src/render.js");
});

afterAll(() => page.restore());

describe("the diagram library on a page that enforces Trusted Types", () => {
  it("sets its style sheet from a plain string, which a page with no default policy refuses", async () => {
    const result = await render.renderDiagram("mermaid", "flowchart LR\n  A[Start] --> B[End]", LIGHT);
    expect(result).toMatchObject({ ok: false, message: expect.stringContaining("TrustedHTML") as string });
    expect(page.plain).toHaveLength(1);
    expect(page.plain[0]).toMatchObject({ sink: "Element innerHTML", markup: false, passed: false });
    expect(page.plain[0]!.sample).toMatch(/^#mica-diagram-\d+\{/);
  });

  it("draws once a default policy passes that text, and asks the default policy for nothing else", async () => {
    (window as unknown as { trustedTypes: { createPolicy(name: string, rules: object): unknown } }).trustedTypes.createPolicy("default", {
      createHTML: (input: string, _type: string, sink: string) => (sink === "Element innerHTML" && !input.includes("<") ? input : null),
    });
    page.plain.length = 0;
    const sources = [
      'flowchart LR\n  A["Write <b>the</b> plan"] -->|yes| B{Approved?}\n  B -.->|no| A',
      "sequenceDiagram\n  participant A as Alice\n  A->>B: Hello<br/>there\n  Note over A,B: A note",
      "classDiagram\n  class Animal {\n    +String name\n  }\n  Animal <|-- Dog",
      'pie title Pets\n  "Dogs" : 40\n  "Cats" : 60',
    ];
    for (const source of sources) {
      const result = await render.renderDiagram("mermaid", source, LIGHT);
      expect(result.ok ? "drawn" : result.message, source.split("\n")[0]).toBe("drawn");
    }
    // One string for each diagram: its style sheet, with no `<` in it.
    expect(page.plain.map((entry) => [entry.sink, entry.markup, entry.passed])).toEqual(sources.map(() => ["Element innerHTML", false, true]));
  });

  it("uses the sanitizing library's own policy name once, for its copy of that library, and the package's policy once", () => {
    expect(page.refusedNames).toEqual([]);
    expect([...page.created].sort()).toEqual(["default", "dompurify", NAME]);
    // The library read its labels and its finished drawing through that policy, and the package read the drawing through its own.
    expect(new Set(page.passed.map((entry) => entry.policy))).toEqual(new Set(["dompurify", NAME]));
  });
});
