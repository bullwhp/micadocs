// SPDX-License-Identifier: MIT
/**
 * What the app draws, in both builds as built (run `pnpm build` first):
 * math, a diagram, a chart, a wireframe and a recipe card, in the reading
 * view and in the editor, with every file from the page's own origin, no
 * policy violation and no uncaught error. A diagram is laid out in the
 * diagram frame, whose one report is the check of its own policy.
 */
import { afterAll, describe, expect, it } from "vitest";
import { FRAME_CHECK, besidesFrameCheck, closeBrowser, ofThePage } from "./browser.js";
import { BUILDS, FRAME_CHECKS, openFolder, type OpenFolder } from "./builds.js";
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

  it("lays the diagram out in a frame with no origin, which asks for its document and its one script and nothing else", async () => {
    const page = f.w.page;
    const origin = new URL(page.url()).origin;
    const frames = await page.evaluate(() => [...document.querySelectorAll("iframe")].map((el) => [el.getAttribute("sandbox"), el.getAttribute("referrerpolicy"), new URL(el.src).origin, getComputedStyle(el).visibility]));
    expect(frames).toEqual([["allow-scripts", "no-referrer", origin, "hidden"]]);
    const asked = f.frameRequests.map((u) => new URL(u));
    for (const u of asked) expect(u.origin, u.href).toBe(origin);
    const names = asked.map((u) => u.pathname.split("/").pop());
    expect(names.length).toBe(2);
    expect(names[0]).toBe("diagram-frame.html");
    expect(names[1]).toMatch(/^diagram-frame-[0-9a-f]{12}\.js$/);
    // The document inside it has no origin of its own, and the policy it carries.
    const frame = page.frames().find((fr) => fr !== page.mainFrame());
    expect(await frame?.evaluate(() => [window.origin, document.querySelector("meta[http-equiv]")?.getAttribute("content")])).toEqual(["null", "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'"]);
    // The page itself never loads the diagram library: only the frame's script holds it.
    const scripts = f.requests.filter((u) => u.endsWith(".js") && !f.frameRequests.includes(u)).map((u) => new URL(u).pathname);
    expect(scripts.filter((u) => /mermaid/i.test(u) && !/\/assets\/mermaid-frame-[\w-]+\.js$/.test(u))).toEqual([]);
  });

  it("asked no other origin, broke no policy and threw nothing", () => {
    const origin = new URL(f.w.page.url()).origin;
    expect(f.w.foreign).toEqual([]);
    for (const u of f.requests) if (!u.startsWith("blob:")) expect(new URL(u).origin, u).toBe(origin);
    // The one report is the frame's, from the one frame the page started: the check of its own policy.
    expect(f.w.violations).toEqual(Array(FRAME_CHECKS[build]).fill(FRAME_CHECK.violation));
    expect(besidesFrameCheck(f.w).errors).toEqual([]);
    expect(f.w.errors.length).toBe(FRAME_CHECKS[build]);
  });

  it("draws the diagram in the page's colours, light and dark, sent to the same frame with each drawing", async () => {
    const page = f.w.page;
    /** Choose `theme` with the app's own button, and answer the fill of the flowchart's nodes once the reading view has drawn them in it. */
    const fillsIn = async (theme: "light" | "dark"): Promise<string[]> => {
      const button = page.locator(".theme-button");
      await expect
        .poll(async () => {
          if ((await page.evaluate(() => document.documentElement.dataset.themeChoice)) !== theme) await button.click();
          return page.evaluate(() => [document.documentElement.dataset.themeChoice, document.documentElement.dataset.theme]);
        })
        .toEqual([theme, theme]);
      const fills = (): Promise<string[]> => page.evaluate(() => [...document.querySelectorAll('.preview-body svg[aria-roledescription^="flowchart"] .node rect')].map((el) => getComputedStyle(el).fill));
      const other = theme === "light" ? "dark" : "light";
      await expect.poll(async () => page.locator(`.preview-body pre[data-diagram="mermaid"][data-diagram-state="rendered"] .diagram-view svg`).count(), { timeout: 30_000 }).toBe(1);
      await expect.poll(async () => JSON.stringify(await fills()) !== seen[other] && (await fills()).length > 0, { timeout: 30_000, message: theme }).toBe(true);
      seen[theme] = JSON.stringify(await fills());
      return fills();
    };
    const seen: Record<string, string> = { light: "", dark: "" };
    const dark = await fillsIn("dark");
    const light = await fillsIn("light");
    expect(dark.length).toBe(light.length);
    expect(dark).not.toEqual(light);
    for (const fill of [...dark, ...light]) expect(fill).not.toBe("rgb(0, 0, 0)");
    // Dark again draws what dark drew before: the colours come from the page's theme, not from the order of drawing.
    expect(await fillsIn("dark")).toEqual(dark);
    // The theme went with each drawing to the one frame the page started: no second frame, and no second document in it.
    expect(page.frames().length).toBe(2);
    expect(f.frameRequests.length).toBe(2);
    expect(f.w.violations).toEqual(Array(FRAME_CHECKS[build]).fill(FRAME_CHECK.violation));
    expect(ofThePage(f.w)).toEqual({ violations: [], errors: [] });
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

  it("are all drawn, each laid out in the diagram frame", async () => {
    f = await openFolder(build, { "Kinds.md": KINDS, "From strings.md": FROM_STRINGS });
    await f.w.page.setViewportSize({ width: 1600, height: 1200 });
    const names = Object.keys(DIAGRAM_KINDS);
    const states = await drawn("Kinds", names.length);
    const found = Object.fromEntries(names.map((name, i) => [name, states[i]]));
    expect(found).toEqual(Object.fromEntries(names.map((name) => [name, "rendered"])));
    expect(f.w.foreign).toEqual([]);
    expect(besidesFrameCheck(f.w)).toEqual({ violations: [], errors: [], checks: FRAME_CHECKS[build] });
  });

  it("draws the three things the diagram library sets from a plain string, which the page's own policy would refuse", async () => {
    const names = Object.keys(DIAGRAMS_FROM_STRINGS);
    const states = await drawn("From strings", names.length);
    const found = Object.fromEntries(names.map((name, i) => [name, states[i]]));
    // An icon, math and an actor's link are markup, and a handler, that the library sets from strings. It does
    // so in the frame, where no page policy is in its way, and the page takes the finished drawing as text.
    expect(found).toEqual({ icon: "rendered", math: "rendered", link: "rendered" });
    const editor = f.w.page.locator(".cm-content").first();
    await expect.poll(async () => editor.locator(".cm-diagram-view:has(svg)").count()).toBe(names.length);
    expect((await editor.locator(".cm-diagram-error").allInnerTexts()).join("")).toBe("");
    // The page's policy had nothing to refuse. The frame's own policy refused one thing, the handler the
    // library sets for an actor's link, and the drawing came out without it.
    expect(f.w.foreign).toEqual([]);
    expect(ofThePage(f.w)).toEqual({ violations: [], errors: [] });
    const framed = besidesFrameCheck(f.w);
    expect(framed.checks).toBe(FRAME_CHECKS[build]);
    expect(new Set(framed.violations)).toEqual(new Set(["frame: script-src-attr inline"]));
    for (const e of framed.errors) expect(e).toMatch(/^frame: Executing inline event handler violates/);
    // The sanitizer left no handler in what the page shows.
    expect(await f.w.page.evaluate(() => [...document.querySelectorAll("*"), ...(document.querySelector(".editor-pane")?.shadowRoot?.querySelectorAll("*") ?? [])].flatMap((el) => el.getAttributeNames().filter((n) => n.startsWith("on"))))).toEqual([]);
  });
});
