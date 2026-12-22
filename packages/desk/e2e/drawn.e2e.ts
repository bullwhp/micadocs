// SPDX-License-Identifier: MIT
/**
 * What the app draws, in both builds as built (run `pnpm build` first):
 * math, a diagram, a chart, a wireframe and a recipe card, in the reading
 * view and in the editor, with every file from the page's own origin, no
 * policy violation and no uncaught error.
 */
import { afterAll, describe, expect, it } from "vitest";
import { closeBrowser } from "./browser.js";
import { BUILDS, openFolder, type OpenFolder } from "./builds.js";
import { DIAGRAMS_FROM_STRINGS, DIAGRAM_KINDS, DRAWN, FROM_STRINGS, KINDS } from "./documents.js";

afterAll(async () => {
  await closeBrowser();
});

describe.each(BUILDS)("what the $name build draws", ({ build }) => {
  let f: OpenFolder;
  afterAll(async () => {
    await f?.close();
  });

  it("opens a document with math, a diagram, a chart, a wireframe and a recipe", async () => {
    f = await openFolder(build, { "Drawn.md": DRAWN });
    await f.open("Drawn");
  });

  it("draws them all in the reading view", async () => {
    const reading = f.w.page.locator(".preview-body.mica-reading-view");
    await expect.poll(async () => reading.locator(".md-math .katex").count()).toBe(2);
    for (const language of ["mermaid", "vega-lite", "wirelith"]) {
      await reading.locator(`pre[data-diagram="${language}"][data-diagram-state="rendered"] .diagram-view svg`).waitFor();
    }
    expect(await reading.locator(".diagram-error").count()).toBe(0);
    const card = reading.locator(".mica-recipe-card");
    await card.waitFor();
    expect(await card.innerText()).toContain("Every Friday");
    expect(await card.innerText()).toContain("Summarise what changed this week.");
    expect(await reading.innerText()).toContain("After the blocks.");
  });

  it("draws them all in the editor, in place of their source", async () => {
    const editor = f.w.page.locator(".cm-content");
    await expect.poll(async () => editor.locator(".katex").count()).toBe(2);
    await expect.poll(async () => editor.locator(".cm-diagram-view svg").count()).toBe(3);
    expect((await editor.locator(".cm-diagram-error").allInnerTexts()).join("")).toBe("");
    await editor.locator(".mica-recipe-card").waitFor();
    const text = await editor.innerText();
    expect(text).not.toContain("flowchart LR");
    expect(text).not.toContain("every: fri");
    expect(text).toContain("After the blocks.");
  });

  it("typesets math in the bundled fonts and gives the diagram its own colours", async () => {
    const page = f.w.page;
    await expect.poll(async () => page.evaluate(() => document.fonts.check("16px KaTeX_Main") && document.fonts.check("italic 16px KaTeX_Math"))).toBe(true);
    const fonts = f.requests.filter((u) => u.endsWith(".woff2"));
    expect(fonts.length).toBeGreaterThan(0);
    // A drawing with its style sheet refused would be filled black.
    const fills = await page.evaluate(() => {
      const shapes = (root: ParentNode): string[] => [...root.querySelectorAll('svg[aria-roledescription^="flowchart"] .node rect')].map((el) => getComputedStyle(el).fill);
      return [...shapes(document), ...shapes(document.querySelector(".editor-pane")?.shadowRoot ?? document)];
    });
    expect(fills.length).toBeGreaterThanOrEqual(6);
    for (const fill of fills) expect(fill).not.toBe("rgb(0, 0, 0)");
  });

  it("compiles the chart in a worker that is a file of its own, on the page's origin", async () => {
    const origin = new URL(f.w.page.url()).origin;
    const workers = f.requests.filter((u) => /\/assets\/chart-worker-[\w-]+\.js$/.test(new URL(u).pathname));
    expect(workers.length).toBeGreaterThan(0);
    for (const u of workers) expect(new URL(u).origin).toBe(origin);
    // The page itself never loads the charting library: only the worker's file holds it.
    const scripts = f.requests.filter((u) => u.endsWith(".js") && !workers.includes(u));
    expect(scripts.some((u) => /vega/i.test(u))).toBe(false);
  });

  it("asked no other origin, broke no policy and threw nothing", () => {
    const origin = new URL(f.w.page.url()).origin;
    expect(f.w.foreign).toEqual([]);
    for (const u of f.requests) if (!u.startsWith("blob:")) expect(new URL(u).origin, u).toBe(origin);
    expect(f.w.violations).toEqual([]);
    expect(f.w.errors).toEqual([]);
  });
});

describe.each(BUILDS)("the kinds of diagram in the $name build", ({ build }) => {
  let f: OpenFolder;
  afterAll(async () => {
    await f?.close();
  });

  /** Open `name`, walk down its diagrams as they are drawn, and answer each block's state with its note. */
  async function drawn(name: string, count: number): Promise<string[]> {
    await f.open(name);
    const blocks = f.w.page.locator(".preview-pane pre[data-diagram]");
    await expect.poll(async () => blocks.count()).toBe(count);
    // A block is drawn as it nears the window, so walk down the document.
    for (let at = 0; at < count; at++) {
      const block = blocks.nth(at);
      await block.scrollIntoViewIfNeeded();
      await expect.poll(async () => block.getAttribute("data-diagram-state"), { timeout: 30_000, message: `block ${at}` }).not.toBe("pending");
    }
    return blocks.evaluateAll((all) => all.map((b) => `${b.getAttribute("data-diagram-state")}${b.querySelector(".diagram-error")?.textContent ?? ""}`));
  }

  it("are drawn under the page's policy, all but the one that needs markup parsed from a string", async () => {
    f = await openFolder(build, { "Kinds.md": KINDS, "From strings.md": FROM_STRINGS });
    await f.w.page.setViewportSize({ width: 1600, height: 1200 });
    const names = Object.keys(DIAGRAM_KINDS);
    const states = await drawn("Kinds", names.length);
    const found = Object.fromEntries(names.map((name, i) => [name, states[i]]));
    const expected = Object.fromEntries(names.map((name) => [name, "rendered"]));
    // Its icons reach the page as markup in a string, which the page's Trusted Types policy refuses.
    expected.architecture = "errorMermaid: this page does not parse markup from a string";
    expect(found).toEqual(expected);
    expect(f.w.foreign).toEqual([]);
    expect(f.w.violations).toEqual([]);
    expect(f.w.errors).toEqual([]);
  });

  it("refuses the three things the diagram library sets from a plain string, and shows a note in place of each drawing", async () => {
    const names = Object.keys(DIAGRAMS_FROM_STRINGS);
    const states = await drawn("From strings", names.length);
    const found = Object.fromEntries(names.map((name, i) => [name, states[i]]));
    // An icon and math are markup set as an element's content: the default policy refuses a string with markup in it.
    expect(found.icon).toBe("errorMermaid: this page does not parse markup from a string");
    expect(found.math).toBe("errorMermaid: this page does not parse markup from a string");
    // An actor's link is a click handler set from a string. No policy of the page makes script, so the browser refuses it.
    expect(found.link).toMatch(/^errorMermaid: .*TrustedScript/);
    // The editor shows the same three notes in place of drawings.
    const editor = f.w.page.locator(".cm-content").first();
    await expect.poll(async () => editor.locator(".cm-diagram-error").count()).toBe(names.length);
    expect(await editor.locator(".cm-diagram-view svg").count()).toBe(0);
    // The refused handler is the one thing the browser reports; the refused markup is an error the diagram library is handed.
    expect(f.w.foreign).toEqual([]);
    expect(new Set(f.w.violations)).toEqual(new Set(["require-trusted-types-for trusted-types-sink"]));
    for (const e of f.w.errors) expect(e).toMatch(/requires 'TrustedScript' assignment/);
    expect(await f.w.page.locator(".preview-pane [onclick], .preview-pane a[href*='example.com']").count()).toBe(0);
  });
});
