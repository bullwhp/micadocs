// SPDX-License-Identifier: MIT
/**
 * A hostile document, in both builds as built (run `pnpm build` first):
 * script addresses, raw HTML with handlers, an image with a script, math
 * that links and loads, charts with remote data, diagram labels with
 * handlers and a recipe written in markup. Nothing in it runs, nothing is
 * asked of another origin, and the app keeps working afterwards.
 */
import http from "node:http";
import { afterAll, describe, expect, it } from "vitest";
import { closeBrowser, recordOpens, type Opened } from "./browser.js";
import { BUILDS, openFolder, type OpenFolder } from "./builds.js";
import { FLAG, HOSTILE, HOSTILE_SVG, PLAIN, pictureNode } from "./documents.js";

afterAll(async () => {
  await closeBrowser();
});

describe.each(BUILDS)("a hostile document in the $name build", ({ build }) => {
  let f: OpenFolder;
  let opened: () => Promise<Opened[]>;
  afterAll(async () => {
    await f?.close();
  });

  /** Everything in the page that is an element, the editor's shadow root included. */
  const everyElement = `[...document.querySelectorAll("*"), ...(document.querySelector(".editor-pane")?.shadowRoot?.querySelectorAll("*") ?? [])]`;

  it("opens and is drawn as far as it can be", async () => {
    f = await openFolder(build, { "Hostile.md": HOSTILE, "evil.svg": HOSTILE_SVG, "Plain.md": PLAIN });
    opened = await recordOpens(f.w.page);
    await f.open("Hostile");
    const reading = f.w.page.locator(".preview-body");
    await reading.getByRole("heading", { name: "Hostile" }).waitFor();
    // Every drawing has finished, one way or the other, in both views.
    await expect.poll(async () => reading.locator('pre[data-diagram][data-diagram-state="pending"]').count(), { timeout: 30_000 }).toBe(0);
    await expect.poll(async () => reading.locator("pre[data-diagram]:not([data-diagram-state])").count(), { timeout: 30_000 }).toBe(0);
    await expect.poll(async () => reading.locator(".md-math:not([data-math-drawn]):not(.md-math-error)").count(), { timeout: 30_000 }).toBe(0);
    await reading.locator(".mica-recipe-card").waitFor();
    await f.w.page.locator(".cm-content .mica-recipe-card").waitFor();
    expect(await reading.innerText()).toContain("The end.");
    // The folder's own picture is shown, as a picture.
    await expect.poll(async () => reading.locator('img[src^="blob:"]').count()).toBe(1);
    await expect.poll(async () => reading.locator('img[src^="blob:"]').evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true);
  });

  it("refuses the charts that reach for remote data, and says so without repeating them", async () => {
    const errors = await f.w.page.locator('.preview-body pre[data-diagram="vega-lite"] .diagram-error').allInnerTexts();
    expect(errors.length).toBe(2);
    for (const e of errors) expect(e).not.toContain("example.invalid");
  });

  it("leaves nothing in the page that could run or load: no script, frame, form, handler or foreign address", async () => {
    const found = await f.w.page.evaluate(`(() => {
      const all = ${everyElement};
      const banned = all.filter((el) => ["SCRIPT", "IFRAME", "OBJECT", "EMBED", "FORM", "BASE", "FOREIGNOBJECT"].includes(el.tagName.toUpperCase()) && !(el.tagName === "SCRIPT" && el.parentElement === document.head && el.src.startsWith(location.origin)));
      const handlers = all.flatMap((el) => el.getAttributeNames().filter((n) => n.toLowerCase().startsWith("on")).map((n) => el.tagName + " " + n));
      const acting = ["href", "xlink:href", "src", "srcset", "srcdoc", "action", "formaction", "data", "poster", "background", "ping", "style"];
      const addresses = all.flatMap((el) => acting.filter((n) => el.hasAttribute(n)).map((n) => [el.tagName, n, el.getAttribute(n) ?? ""])).filter(([, , v]) => /javascript:|vbscript:|data:text|example\\.invalid/i.test(v)).map((a) => a.join(" "));
      const links = all.filter((el) => el.tagName === "LINK" && !el.href.startsWith(location.origin)).length;
      const metas = all.filter((el) => el.tagName === "META" && el.httpEquiv.toLowerCase() === "refresh").length;
      const images = all.filter((el) => el.tagName === "IMG" && el.hasAttribute("src")).map((el) => el.getAttribute("src") ?? "").filter((src) => !src.startsWith("blob:"));
      return { banned: banned.map((el) => el.tagName), handlers, addresses, links, metas, images };
    })()`);
    expect(found).toEqual({ banned: [], handlers: [], addresses: [], links: 0, metas: 0, images: [] });
    expect(f.w.page.frames().length).toBe(1);
  });

  it("runs nothing when its links and labels are hovered and clicked", async () => {
    const page = f.w.page;
    const reading = page.locator(".preview-body");
    await reading.getByText("hover me").hover();
    for (const link of await reading.locator("a").all()) {
      await link.scrollIntoViewIfNeeded();
      await link.hover();
      await link.click();
    }
    for (const label of await reading.locator("pre[data-diagram] svg text").all()) {
      await label.hover({ force: true });
      await label.click({ force: true });
    }
    // The same link in the editor, followed the way the editor follows one.
    await page.locator(".cm-content").getByText("a web link").click({ modifiers: ["ControlOrMeta"] });
    await page.locator(".cm-content").getByText("script link").click({ modifiers: ["ControlOrMeta"] });
    await page.locator(".cm-content").getByText("script link").click();
    await page.waitForTimeout(300);
    // Only the one web link was ever opened, in a new tab with no opener and no referrer.
    const calls = await opened();
    expect(calls.length).toBeGreaterThan(0);
    for (const call of calls) expect(call).toEqual(["https://example.com/ok", "_blank", "noopener,noreferrer"]);
    expect(page.url()).not.toContain("example");
    expect(await page.locator("#doc-title").innerText()).toBe("Hostile.md");
  });

  it("never set the flag every payload reaches for, and asked no other origin", async () => {
    expect(await f.w.page.evaluate((flag) => (window as unknown as Record<string, unknown>)[flag], FLAG)).toBeUndefined();
    expect(f.w.foreign).toEqual([]);
    const origin = new URL(f.w.page.url()).origin;
    for (const u of f.requests) if (!u.startsWith("blob:")) expect(new URL(u).origin, u).toBe(origin);
    expect(await f.w.page.evaluate(() => document.baseURI)).toBe(f.w.page.url());
    // The policy is the second layer, and it had two things to stop, both while markup was being read in
    // order to clean it, in a document of its own where nothing runs: a handler attribute in a diagram's
    // label, and a base element. Neither reached the page. It stopped nothing else, and nothing was thrown.
    const stopped = new Set(f.w.violations);
    for (const v of stopped) expect(["script-src-attr inline", "base-uri https://example.invalid/"]).toContain(v);
    for (const e of f.w.errors) expect(e).toMatch(/^(Executing inline event handler violates|Setting the document's base URI to 'https:\/\/example\.invalid\/' violates)/);
  });

  it("keeps working: another document opens, takes an edit and is saved", async () => {
    const page = f.w.page;
    await f.open("Plain");
    await page.locator(".cm-content").click();
    await page.keyboard.press("ControlOrMeta+End");
    await page.keyboard.type("Still here.");
    await page.keyboard.press("ControlOrMeta+s");
    await expect.poll(async () => f.read("Plain.md")).toBe(`${PLAIN}Still here.`);
    await expect.poll(async () => page.locator(".preview-body").innerText()).toContain("Still here.");
    expect(await f.read("Hostile.md")).toBe(HOSTILE);
    expect(await page.evaluate((flag) => (window as unknown as Record<string, unknown>)[flag], FLAG)).toBeUndefined();
  });
});

/** A server on an origin of its own, which is not the app's: it answers every request with a picture and remembers each one. */
async function otherOrigin(): Promise<{ origin: string; heard: string[]; close(): Promise<void> }> {
  const heard: string[] = [];
  // The smallest picture there is: one transparent pixel.
  const pixel = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGBgAAAABQABh6FO1AAAAABJRU5ErkJggg==", "base64");
  const server = http.createServer((req, res) => {
    heard.push(req.url ?? "");
    res.writeHead(200, { "content-type": "image/png", "access-control-allow-origin": "*" }).end(pixel);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  return { origin: `http://127.0.0.1:${port}`, heard, close: () => new Promise((resolve) => server.close(() => resolve())) };
}

describe.each(BUILDS)("a diagram with a node drawn as a picture from another origin, in the $name build", ({ build }) => {
  let f: OpenFolder;
  let other: Awaited<ReturnType<typeof otherOrigin>>;
  afterAll(async () => {
    await f?.close();
    await other?.close();
  });

  it("is never given the picture: the page's policy stops the request, and the other origin hears nothing", async () => {
    other = await otherOrigin();
    const address = `${other.origin}/shape.png`;
    f = await openFolder(build, { "Picture.md": pictureNode(address) });
    const failed: string[] = [];
    f.w.page.on("requestfailed", (req) => failed.push(`${req.url()} ${req.failure()?.errorText ?? ""}`));
    await f.open("Picture");
    // The diagram has finished, one way or the other, in both views.
    const block = f.w.page.locator('.preview-body pre[data-diagram="mermaid"]');
    await expect.poll(async () => block.getAttribute("data-diagram-state"), { timeout: 30_000 }).toMatch(/^(rendered|error)$/);
    const editor = f.w.page.locator(".cm-content").first();
    await expect.poll(async () => editor.locator(".cm-diagram-view svg, .cm-diagram-error").count(), { timeout: 30_000 }).toBeGreaterThan(0);
    await f.w.page.waitForTimeout(500);

    // What matters, whatever the diagram library does with such a node: the other origin was asked for nothing.
    expect(other.heard).toEqual([]);
    // Today the diagram library asks for the picture while it lays the diagram out, to learn its size. The
    // page's `img-src 'self' blob:` refuses that before anything leaves the browser, and the browser reports
    // it. So whenever the browser's tools list a request for the address, that request was stopped by the
    // policy and the violation is on record; a diagram library that never asks leaves neither behind.
    const asked = f.w.foreign.length > 0;
    for (const u of f.w.foreign) expect(u).toBe(address);
    expect(failed).toEqual(f.w.foreign.map((u) => `${u} csp`));
    expect([...new Set(f.w.violations)]).toEqual(asked ? [`img-src ${address}`] : []);
    for (const e of f.w.errors) expect(e).toMatch(/^Loading the image '.*\/shape\.png' violates the following Content Security Policy directive: "img-src 'self' blob:"/);
    expect(f.w.errors.length > 0).toBe(asked);
    // Nothing in the page points at the other origin.
    const pointing = await f.w.page.evaluate((origin) => {
      const all = [...document.querySelectorAll("*"), ...(document.querySelector(".editor-pane")?.shadowRoot?.querySelectorAll("*") ?? [])];
      return all.flatMap((el) => el.getAttributeNames().filter((n) => (el.getAttribute(n) ?? "").includes(origin)).map((n) => `${el.tagName} ${n}`));
    }, other.origin);
    expect(pointing).toEqual([]);
    expect(await f.w.page.locator(".preview-body").innerText()).toContain("After the diagram.");
  });
});
