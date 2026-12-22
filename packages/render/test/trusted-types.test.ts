// SPDX-License-Identifier: MIT
// @vitest-environment jsdom
/**
 * The package on a page that enforces Trusted Types: the two sanitizers
 * share one policy of the package's own, no plain string reaches a parser,
 * the typesetter needs nothing, and what comes out is what comes out on a
 * page without Trusted Types.
 *
 * The test DOM has no Trusted Types, so the page is a stand-in
 * (`trusted-types-page.ts`). Each case loads the package anew, because the
 * policy is made once for the life of a page.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { enforceTrustedTypes, type EnforcedPage } from "./trusted-types-page.js";

type Render = typeof import("../src/index.js");

const NAME = "micadocs-render";

/** Raw HTML that the allowlist keeps, raw HTML it must drop, a collapsible section, and math. */
const DOC = [
  '<div style="text-align: center; font-weight: bold">Quarterly notes</div>',
  "",
  'Fees are due within <u>thirty days</u><sup>1</sup>. <img src=x onerror="alert(1)"> <script>alert(2)</script>',
  "",
  "<details open><summary>More <b>detail</b></summary>",
  "",
  "Inside the section.",
  "",
  "</details>",
  "",
  "Inline $a^2 + b^2 = c^2$ and a block:",
  "",
  "$$",
  "\\int_0^1 x^2 \\, dx = \\frac{1}{3}",
  "$$",
  "",
].join("\n");

const MATH = ["a^2 + b^2 = c^2", "\\sqrt{x} + \\frac{1}{2}", "\\cancel{x} \\xrightarrow{f} y"];
const OPTIONS = { allowHtml: true, math: true } as const;

/** What the package makes of the sample: the HTML, and each expression typeset. */
function drawn(render: Render): { html: string; math: string[] } {
  const engine = render.katexIfLoaded();
  if (!engine) throw new Error("the typesetter has not loaded");
  return {
    html: render.renderMarkdownToHtml(DOC, OPTIONS),
    math: MATH.map((tex) => {
      const result = render.renderMath(engine, tex, false);
      return result.ok ? result.node.outerHTML : `failed: ${result.message}`;
    }),
  };
}

/** The package, loaded as a page that has just opened loads it. */
async function load(): Promise<Render> {
  vi.resetModules();
  const render = await import("../src/index.js");
  await render.loadKatex();
  return render;
}

let baseline: { html: string; math: string[] };
let page: EnforcedPage | null = null;

beforeAll(async () => {
  baseline = drawn(await load());
  // The sample is a fair one: the allowlist had something to keep and something to drop, and the math was typeset.
  expect(baseline.html).toContain('<p style="text-align: center"><span style="font-weight: bold">Quarterly notes</span></p>');
  expect(baseline.html).toContain("<u>thirty days</u><sup>1</sup>");
  expect(baseline.html).toContain('<details class="md-details" open>');
  expect(baseline.html).not.toMatch(/<img|<script|onerror/);
  expect(baseline.math.every((markup) => markup.startsWith('<span class="katex'))).toBe(true);
});

afterEach(() => {
  page?.restore();
  page = null;
  document.body.replaceChildren();
});

describe("on a page that enforces Trusted Types and lists the package's policy", () => {
  it("makes one policy, shared by both sanitizers, and hands no plain string to a parser", async () => {
    page = enforceTrustedTypes({ allow: [NAME] });
    const render = await load();
    expect(page.created, "nothing is made until a sanitizer runs").toEqual([]);
    drawn(render);
    drawn(render);
    expect(page.created).toEqual([NAME]);
    // A second policy of the name, or one of the sanitizing library's own, would have been refused and listed here.
    expect(page.refusedNames).toEqual([]);
    expect(page.plain).toEqual([]);
  });

  it("gives the HTML and the math a page without Trusted Types gets", async () => {
    page = enforceTrustedTypes({ allow: [NAME] });
    expect(drawn(await load())).toEqual(baseline);
  });

  it("typesets a rendered document in place with no plain string: the typesetter needs no policy", async () => {
    page = enforceTrustedTypes({ allow: [NAME, "test-page"] });
    const render = await load();
    // The page puts the renderer's HTML in through a policy of its own, as a host does.
    const host = (window as unknown as { trustedTypes: { createPolicy(name: string, rules: { createHTML(input: string): string }): { createHTML(input: string): string } } }).trustedTypes.createPolicy(
      "test-page",
      { createHTML: (input) => input },
    );
    const root = document.body.appendChild(document.createElement("div"));
    root.innerHTML = host.createHTML(render.renderMarkdownToHtml(DOC, OPTIONS));
    await render.hydrateMathIn(root);
    expect(root.querySelectorAll(".katex").length).toBeGreaterThan(1);
    expect(page.plain).toEqual([]);
    expect(page.created.sort()).toEqual([NAME, "test-page"]);
  });

  it("passes only what a sanitizer is reading: a document's raw HTML and the typesetter's markup", async () => {
    page = enforceTrustedTypes({ allow: [NAME] });
    drawn(await load());
    const passed = page.passed.filter((entry) => entry.input !== "");
    expect(passed.length).toBeGreaterThan(0);
    for (const entry of passed) {
      expect(entry.policy).toBe(NAME);
      // `<!-->` is what the sanitizing library reads in place of an empty string.
      const known = entry.input === "<!-->" || DOC.includes(entry.input.trim()) || entry.input.startsWith('<span class="katex');
      expect(known, entry.input.slice(0, 60)).toBe(true);
    }
  });

  it("refuses a string from anywhere but a sanitizer's own read, and has no rule for script or its address", async () => {
    page = enforceTrustedTypes({ allow: [NAME] });
    drawn(await load());
    const rules = page.rules.get(NAME);
    expect(rules).toBeDefined();
    expect(() => rules!.createHTML!("<img src=x onerror=alert(1)>")).toThrow(TypeError);
    expect(() => rules!.createHTML!("plain words")).toThrow(TypeError);
    expect(() => rules!.createHTML!("")).toThrow(TypeError);
    expect(rules!.createScript).toBeUndefined();
    expect(rules!.createScriptURL).toBeUndefined();
  });

  it("drops markup whose attributes a browser guards, without asking the policy for a script's address", async () => {
    page = enforceTrustedTypes({ allow: [NAME] });
    const render = await load();
    const hostile = [
      '<iframe srcdoc="<script>alert(1)</script>"></iframe>',
      '<script src="https://example.com/x.js"></script>',
      '<embed src="https://example.com/x.swf"><object data="https://example.com/x"></object>',
      '<div onclick="alert(2)" style="text-align: center">kept words</div>',
    ].join("\n");
    const html = render.renderMarkdownToHtml(hostile, { allowHtml: true });
    expect(html).toContain('<p style="text-align: center">kept words</p>');
    expect(html).not.toMatch(/<iframe|<script|<embed|<object|onclick|srcdoc/);
    expect(page.plain).toEqual([]);
  });
});

describe("on a page that enforces Trusted Types and does not list the package's policy", () => {
  it("asks for its policy once, and the sanitizing library then asks for its own", async () => {
    page = enforceTrustedTypes({ allow: ["dompurify"], allowDuplicates: true });
    const render = await load();
    const first = drawn(render);
    drawn(render);
    expect(page.refusedNames).toEqual([NAME]);
    // One for each sanitizer: the duplicate that the package's own policy does away with.
    expect(page.created).toEqual(["dompurify", "dompurify"]);
    expect(first).toEqual(baseline);
    expect(page.plain).toEqual([]);
  });

  it("trusts nothing where the page allows no policy at all: raw HTML is not read, and nothing of it gets through", async () => {
    page = enforceTrustedTypes({ allow: [] });
    // The sanitizing library says on the console that it has no policy.
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
    const render = await load();
    const html = render.renderMarkdownToHtml(DOC, OPTIONS);
    warned.mockRestore();
    // Every tag the document wrote is shown as the text it is, but for the one tag that needs no parser.
    expect(html).not.toMatch(/<(?:img|script|b|div style|details|summary|sup)\b/);
    expect(html).toContain("&lt;script&gt;alert(2)&lt;/script&gt;");
    expect(html).toContain("<u>thirty days</u>");
    expect(page.created).toEqual([]);
    expect(page.plain.length).toBeGreaterThan(0);
    expect(page.plain.every((entry) => !entry.passed)).toBe(true);
  });
});

describe("where the browser has no Trusted Types", () => {
  it("makes no policy and works as it always did", async () => {
    expect((window as unknown as { trustedTypes?: unknown }).trustedTypes).toBeUndefined();
    expect(drawn(await load())).toEqual(baseline);
  });
});
