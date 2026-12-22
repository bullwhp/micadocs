// SPDX-License-Identifier: MIT
// @vitest-environment jsdom
/**
 * The package on a page that enforces Trusted Types: the sanitizer and the
 * dash fix parse through one policy of the package's own, which passes
 * nothing else, and what comes out is what comes out on a page without
 * Trusted Types.
 *
 * The test DOM has no Trusted Types, so the page is a stand-in
 * (`trusted-types-page.ts`). What the diagram library asks of such a page is
 * in `trusted-types-libraries.test.ts`. What a real browser refuses, and the
 * chart worker, which the test DOM does not have, are in the browser suite.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { LIGHT, stubSvgLayout } from "./helpers.js";
import { enforceTrustedTypes, type EnforcedPage } from "./trusted-types-page.js";

const NAME = "micadocs-diagrams";

/** A renderer's raw SVG with things the sanitizer keeps and things it must drop. */
const RAW = [
  '<svg id="mica-diagram-7" xmlns="http://www.w3.org/2000/svg" width="120" height="60" viewBox="0 0 120 60" onload="alert(1)">',
  "<style>#mica-diagram-7 .label { fill: #211f26; } body { display: none } @import url(https://example.com/x.css);</style>",
  '<g class="node"><rect x="0" y="0" width="80" height="30" fill="#f6f4fa"></rect><text x="8" y="20" class="label">Plan</text></g>',
  '<script>alert(2)</script><foreignObject><div onclick="alert(3)">html</div></foreignObject>',
  '<a href="javascript:alert(4)"><text>link</text></a><image href="https://example.com/x.png"></image>',
  "</svg>",
].join("");

/** The diagram library's markup for a dotted edge that its crossing pass flattened. */
const HOPPED = '<svg id="mica-diagram-8"><path class="edge-thickness-normal edge-pattern-dotted flowchart-link" style="stroke-dasharray: 0 0 17.5 2;" d="M0,0L10,10"></path></svg>';

type Sanitize = typeof import("../src/sanitize-svg.js");
type Fixes = typeof import("../src/mermaid-fixes.js");

/** What the package makes of the two samples. */
function drawn(sanitize: Sanitize, fixes: Fixes): { svg: string | null; width: number | null; hopped: string } {
  const clean = sanitize.sanitizeDiagramSvg(RAW, "mica-diagram-7");
  return { svg: clean ? clean.svg.outerHTML : null, width: clean ? clean.width : null, hopped: fixes.restoreHoppedEdgeDashes(HOPPED) };
}

/** The two modules, loaded as a page that has just opened loads them. */
async function load(): Promise<{ sanitize: Sanitize; fixes: Fixes }> {
  vi.resetModules();
  return { sanitize: await import("../src/sanitize-svg.js"), fixes: await import("../src/mermaid-fixes.js") };
}

let baseline: ReturnType<typeof drawn>;
let page: EnforcedPage | null = null;

beforeAll(async () => {
  stubSvgLayout();
  const { sanitize, fixes } = await load();
  baseline = drawn(sanitize, fixes);
  // The samples are fair ones: the sanitizer kept the drawing and dropped the rest, and the dash fix had something to fix.
  expect(baseline.svg).toContain(">Plan</text>");
  expect(baseline.svg).not.toMatch(/script|foreignObject|onload|onclick|javascript|<a\b|<image|@import|body/);
  expect(baseline.width).toBe(120);
  expect(baseline.hopped).toContain("stroke-dasharray: 0 0 2 2 2 2 2 2 2 2 2");
});

afterEach(() => {
  page?.restore();
  page = null;
  document.body.replaceChildren();
});

describe("on a page that enforces Trusted Types and lists the package's policy", () => {
  it("makes one policy for the sanitizer and the dash fix, and hands no plain string to a parser", async () => {
    page = enforceTrustedTypes({ allow: [NAME] });
    const { sanitize, fixes } = await load();
    expect(page.created, "nothing is made until something is parsed").toEqual([]);
    drawn(sanitize, fixes);
    drawn(sanitize, fixes);
    expect(page.created).toEqual([NAME]);
    // A second policy of the name, or one of the sanitizing library's own, would have been refused and listed here.
    expect(page.refusedNames).toEqual([]);
    expect(page.plain).toEqual([]);
  });

  it("gives the drawing and the repaired markup a page without Trusted Types gets", async () => {
    page = enforceTrustedTypes({ allow: [NAME] });
    const { sanitize, fixes } = await load();
    expect(drawn(sanitize, fixes)).toEqual(baseline);
  });

  it("passes only a renderer's markup on its way into a parser", async () => {
    page = enforceTrustedTypes({ allow: [NAME] });
    const { sanitize, fixes } = await load();
    const out = drawn(sanitize, fixes);
    const passed = page.passed.filter((entry) => entry.input !== "");
    expect(passed.map((entry) => entry.policy)).toEqual([NAME, NAME]);
    expect(passed.map((entry) => entry.input)).toEqual([RAW, HOPPED]);
    // What the dash fix hands on is a string again, and it is read by the sanitizer like any other.
    page.passed.length = 0;
    expect(sanitize.sanitizeDiagramSvg(out.hopped, "mica-diagram-8")).toBeNull();
    expect(page.passed.filter((entry) => entry.input !== "").map((entry) => entry.input)).toEqual([out.hopped]);
  });

  it("refuses a string from anywhere but those two reads, and has no rule for script or its address", async () => {
    page = enforceTrustedTypes({ allow: [NAME] });
    const { sanitize, fixes } = await load();
    drawn(sanitize, fixes);
    const rules = page.rules.get(NAME);
    expect(rules).toBeDefined();
    expect(() => rules!.createHTML!(RAW)).toThrow(TypeError);
    expect(() => rules!.createHTML!("plain words")).toThrow(TypeError);
    expect(() => rules!.createHTML!("")).toThrow(TypeError);
    expect(rules!.createScript).toBeUndefined();
    expect(rules!.createScriptURL).toBeUndefined();
  });

  it("refuses again once a read has failed part of the way through", async () => {
    page = enforceTrustedTypes({ allow: [NAME] });
    const { sanitize, fixes } = await load();
    drawn(sanitize, fixes);
    const parse = vi.spyOn(DOMParser.prototype, "parseFromString").mockImplementation(() => {
      throw new Error("the parser gave up");
    });
    expect(() => fixes.restoreHoppedEdgeDashes(HOPPED)).toThrow("the parser gave up");
    parse.mockRestore();
    expect(() => page!.rules.get(NAME)!.createHTML!(RAW)).toThrow(TypeError);
  });
});

describe("on a page that enforces Trusted Types and does not list the package's policy", () => {
  it("asks for its policy once, and the sanitizing library then asks for its own", async () => {
    page = enforceTrustedTypes({ allow: ["dompurify", "default"] });
    // The dash fix hands the parser a plain string there, which only a default policy can pass.
    (window as unknown as { trustedTypes: { createPolicy(name: string, rules: object): unknown } }).trustedTypes.createPolicy("default", {
      createHTML: (input: string, _type: string, sink: string) => (sink === "DOMParser parseFromString" ? input : null),
    });
    const { sanitize, fixes } = await load();
    expect(drawn(sanitize, fixes)).toEqual(baseline);
    drawn(sanitize, fixes);
    expect(page.refusedNames).toEqual([NAME]);
    expect(page.created).toEqual(["default", "dompurify"]);
    expect(page.plain.map((entry) => [entry.sink, entry.passed])).toEqual([
      ["DOMParser parseFromString", true],
      ["DOMParser parseFromString", true],
    ]);
  });

  it("the check of a source reads its references through the sanitizing library's policy, and a colour before a semicolon is no cause to refuse", async () => {
    page = enforceTrustedTypes({ allow: ["dompurify"] });
    vi.resetModules();
    const loaders = await import("../src/style-loaders.js");
    expect(loaders.namesStyleLoader("classDef k fill:#f96,stroke:#333;")).toBe(false);
    expect(loaders.namesStyleLoader('A["#quot;quoted#quot; &amp; #9829;"]')).toBe(false);
    expect(loaders.namesStyleLoader("u#sol;#ast;#ast;#sol;rl(x)")).toBe(true);
    expect(page.created).toEqual(["dompurify"]);
    expect(page.plain).toEqual([]);
  });

  it("the check of a source cannot read a reference where the page allows no policy at all, and says so", async () => {
    page = enforceTrustedTypes({ allow: [] });
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.resetModules();
    const loaders = await import("../src/style-loaders.js");
    expect(() => loaders.namesStyleLoader("classDef k fill:#f96;")).toThrow();
    // A text with no reference in it asks the parser nothing.
    expect(loaders.namesStyleLoader("classDef k fill:red")).toBe(false);
    warned.mockRestore();
  });

  it("trusts nothing where the page allows no policy at all: nothing is drawn", async () => {
    page = enforceTrustedTypes({ allow: [] });
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { sanitize, fixes } = await load();
    expect(sanitize.sanitizeDiagramSvg(RAW, "mica-diagram-7")).toBeNull();
    expect(() => fixes.restoreHoppedEdgeDashes(HOPPED)).toThrow(TypeError);
    warned.mockRestore();
    expect(page.created).toEqual([]);
    expect(page.plain.every((entry) => !entry.passed)).toBe(true);
  });
});

describe("the wireframe library on a page that enforces Trusted Types", () => {
  it("asks for nothing: its drawing reaches the sanitizer as a string, through the package's policy", async () => {
    page = enforceTrustedTypes({ allow: [NAME] });
    vi.resetModules();
    const render = await import("../src/render.js");
    const result = await render.renderDiagram("wirelith", 'screen "Sign in"\n  h1 "Welcome back"\n  button "Continue" primary\n', LIGHT);
    expect(result.ok).toBe(true);
    expect(page.plain).toEqual([]);
    expect(page.created).toEqual([NAME]);
  });
});
