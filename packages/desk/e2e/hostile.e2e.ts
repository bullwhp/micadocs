// SPDX-License-Identifier: MIT
/**
 * A hostile document, in both builds as built (run `pnpm build` first):
 * script addresses, raw HTML with handlers, an image with a script, math
 * that links and loads, charts with remote data, diagram labels with
 * handlers and a recipe written in markup. Nothing in it runs, nothing is
 * asked of another origin, and the app keeps working afterwards. Then
 * diagrams that name an address to load, and a diagram frame whose document
 * came with the wrong policy.
 */
import http from "node:http";
import { afterAll, describe, expect, it } from "vitest";
import { APP_POLICY, FRAME_HEADER_POLICY } from "../src/server/server.js";
import { FRAME_POLICY } from "../src/shared/frame.js";
import { besidesFrameCheck, closeBrowser, ofThePage, recordOpens, type Opened } from "./browser.js";
import { BUILDS, FRAME_CHECKS, openFolder, type OpenFolder } from "./builds.js";
import { DRAWN, FLAG, HOSTILE, HOSTILE_SVG, NAMES_AN_ADDRESS, PLAIN, diagramsDocument, inertDiagrams, loadingDiagrams, pictureNode } from "./documents.js";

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

  it("leaves nothing in the page that could run or load: no script, form, handler or foreign address, and no frame but the diagram frame", async () => {
    const found = await f.w.page.evaluate(`(() => {
      const all = ${everyElement};
      // The one frame the page may hold is the diagram frame: the app's own document, put at the end of the page by the diagrams package, with scripts and nothing else allowed.
      const diagramFrame = (el) => el.tagName === "IFRAME" && el.parentElement === document.body && el.getAttribute("sandbox") === "allow-scripts" && !el.hasAttribute("srcdoc") && new URL(el.src).origin === location.origin && new URL(el.src).pathname.endsWith("/diagram-frame.html");
      const frames = all.filter(diagramFrame).length;
      const banned = all.filter((el) => ["SCRIPT", "IFRAME", "OBJECT", "EMBED", "FORM", "BASE", "FOREIGNOBJECT"].includes(el.tagName.toUpperCase()) && !(el.tagName === "SCRIPT" && el.parentElement === document.head && el.src.startsWith(location.origin)) && !diagramFrame(el));
      const handlers = all.flatMap((el) => el.getAttributeNames().filter((n) => n.toLowerCase().startsWith("on")).map((n) => el.tagName + " " + n));
      const acting = ["href", "xlink:href", "src", "srcset", "srcdoc", "action", "formaction", "data", "poster", "background", "ping", "style"];
      const addresses = all.flatMap((el) => acting.filter((n) => el.hasAttribute(n)).map((n) => [el.tagName, n, el.getAttribute(n) ?? ""])).filter(([, , v]) => /javascript:|vbscript:|data:text|example\\.invalid/i.test(v)).map((a) => a.join(" "));
      const links = all.filter((el) => el.tagName === "LINK" && !el.href.startsWith(location.origin)).length;
      const metas = all.filter((el) => el.tagName === "META" && el.httpEquiv.toLowerCase() === "refresh").length;
      const images = all.filter((el) => el.tagName === "IMG" && el.hasAttribute("src")).map((el) => el.getAttribute("src") ?? "").filter((src) => !src.startsWith("blob:"));
      return { banned: banned.map((el) => el.tagName), frames, handlers, addresses, links, metas, images };
    })()`);
    expect(found).toEqual({ banned: [], frames: 1, handlers: [], addresses: [], links: 0, metas: 0, images: [] });
    // The page and the diagram frame, and no document besides: the hostile document's own frame never came to be.
    expect(f.w.page.frames().length).toBe(2);
    // The frame asked for its own document and its one script, and for nothing a diagram named.
    const origin = new URL(f.w.page.url()).origin;
    expect(f.frameRequests.map((u) => [new URL(u).origin === origin, /\/(diagram-frame\.html|diagram-frame-[0-9a-f]{12}\.js)$/.test(new URL(u).pathname)])).toEqual([[true, true], [true, true]]);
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
    for (const frame of f.w.page.frames()) expect(await frame.evaluate((flag) => (window as unknown as Record<string, unknown>)[flag], FLAG)).toBeUndefined();
    expect(f.w.foreign).toEqual([]);
    const origin = new URL(f.w.page.url()).origin;
    for (const u of f.requests) if (!u.startsWith("blob:")) expect(new URL(u).origin, u).toBe(origin);
    expect(await f.w.page.evaluate(() => document.baseURI)).toBe(f.w.page.url());
    // The policy is the second layer, and it had two things to stop, both while markup was being read in
    // order to clean it, in a document of its own where nothing runs: a handler attribute in a diagram's
    // label, and a base element. Neither reached the page. It stopped nothing else, and nothing was thrown.
    const page = ofThePage(f.w);
    const stopped = new Set(page.violations);
    for (const v of stopped) expect(["script-src-attr inline", "base-uri https://example.invalid/"]).toContain(v);
    for (const e of page.errors) expect(e).toMatch(/^(Executing inline event handler violates|Setting the document's base URI to 'https:\/\/example\.invalid\/' violates)/);
    // The diagram frame's document is a third place a handler in a label is set and refused: the library lays
    // the label out there, under the frame's own policy. Besides that the frame reported the check of its
    // policy, from the one frame the page started, and nothing else.
    const framed = besidesFrameCheck(f.w);
    expect(framed.checks).toBe(FRAME_CHECKS[build]);
    // Whether the frame reports that refusal depends on the browser's build, so none is required; nothing else is allowed.
    for (const v of framed.violations.filter((v) => v.startsWith("frame: "))) expect(v).toBe("frame: script-src-attr inline");
    for (const e of framed.errors.filter((e) => e.startsWith("frame: "))) expect(e).toMatch(/^frame: Executing inline event handler violates/);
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

  it("is not drawn, and the picture is never asked for: not by the page, not by the frame", async () => {
    other = await otherOrigin();
    const address = `${other.origin}/shape.png`;
    f = await openFolder(build, { "Picture.md": pictureNode(address) });
    const failed: string[] = [];
    f.w.page.on("requestfailed", (req) => failed.push(`${req.url()} ${req.failure()?.errorText ?? ""}`));
    await f.open("Picture");
    // The diagram has finished, in both views: a note stands in its place.
    const block = f.w.page.locator('.preview-body pre[data-diagram="mermaid"]');
    await expect.poll(async () => block.getAttribute("data-diagram-state"), { timeout: 30_000 }).toBe("error");
    expect(await block.locator(".diagram-error").innerText()).toBe(NAMES_AN_ADDRESS);
    const editor = f.w.page.locator(".cm-content").first();
    await expect.poll(async () => (await editor.locator(".cm-diagram-error").allInnerTexts()).join(""), { timeout: 30_000 }).toBe(NAMES_AN_ADDRESS);
    expect(await f.w.page.locator(".preview-body pre[data-diagram] .diagram-view svg, .cm-content .cm-diagram-view svg").count()).toBe(0);
    await f.w.page.waitForTimeout(500);

    // The other origin was asked for nothing, and the browser never began a request for the address: the
    // source is read before the diagram library is handed it, and a diagram that names an address to load
    // is refused there. Were it not, the library would lay the diagram out in the diagram frame, whose
    // policy lets no picture load; the diagrams package tests that layer with the reading switched off.
    expect(other.heard).toEqual([]);
    expect(f.w.foreign).toEqual([]);
    expect(failed).toEqual([]);
    expect(f.requests.filter((u) => u.includes("shape.png"))).toEqual([]);
    expect(ofThePage(f.w)).toEqual({ violations: [], errors: [] });
    expect(besidesFrameCheck(f.w)).toEqual({ violations: [], errors: [], checks: f.frameRequests.length > 0 ? FRAME_CHECKS[build] : 0 });
    // Nothing in the page points at the other origin.
    const pointing = await f.w.page.evaluate((origin) => {
      const all = [...document.querySelectorAll("*"), ...(document.querySelector(".editor-pane")?.shadowRoot?.querySelectorAll("*") ?? [])];
      return all.flatMap((el) => el.getAttributeNames().filter((n) => (el.getAttribute(n) ?? "").includes(origin)).map((n) => `${el.tagName} ${n}`));
    }, other.origin);
    expect(pointing).toEqual([]);
    expect(await f.w.page.locator(".preview-body").innerText()).toContain("After the diagram.");
  });
});

describe.each(BUILDS)("diagrams that name an address to load, in the $name build", ({ build }) => {
  let f: OpenFolder;
  let other: Awaited<ReturnType<typeof otherOrigin>>;
  afterAll(async () => {
    await f?.close();
    await other?.close();
  });

  /** Open `name` and answer each diagram's state with its note, once every one has finished in both views. */
  async function drawn(name: string, count: number): Promise<string[]> {
    await f.open(name);
    const blocks = f.w.page.locator(".preview-pane pre[data-diagram]");
    await expect.poll(async () => blocks.count()).toBe(count);
    for (let at = 0; at < count; at++) {
      await blocks.nth(at).scrollIntoViewIfNeeded();
      await expect.poll(async () => blocks.nth(at).getAttribute("data-diagram-state"), { timeout: 30_000, message: `block ${at}` }).toMatch(/^(rendered|error)$/);
    }
    const editor = f.w.page.locator(".cm-content").first();
    await expect.poll(async () => editor.locator(".cm-diagram-view:has(svg), .cm-diagram-error:not(:empty)").count(), { timeout: 30_000 }).toBeGreaterThan(0);
    await f.w.page.waitForTimeout(500);
    return blocks.evaluateAll((all) => all.map((b) => `${b.getAttribute("data-diagram-state")}${b.querySelector(".diagram-error")?.textContent ?? ""}`));
  }

  /** What the page and its frame asked the app's own origin for that a diagram named, and whether the frame asked for anything but its own two files. */
  function asked(): { named: string[]; frame: string[] } {
    const origin = new URL(f.w.page.url()).origin;
    return {
      named: f.requests.filter((u) => /own-site|shape/.test(u)),
      frame: f.frameRequests.filter((u) => new URL(u).origin !== origin || !/\/(diagram-frame\.html|diagram-frame-[0-9a-f]{12}\.js)$/.test(new URL(u).pathname)),
    };
  }

  it("asks another origin for nothing, and shows a note in place of each", async () => {
    other = await otherOrigin();
    const far = loadingDiagrams((tag) => `${other.origin}/shape-${tag}.png`);
    const near = loadingDiagrams((tag) => `own-site-${tag}.png`);
    const rooted = loadingDiagrams((tag) => `/own-site-rooted-${tag}.png`);
    const inert = { ...inertDiagrams((tag) => `${other.origin}/shape-inert-${tag}.png`), ...Object.fromEntries(Object.entries(inertDiagrams((tag) => `own-site-inert-${tag}.png`)).map(([k, v]) => [`own ${k}`, v])) };
    f = await openFolder(build, {
      "Far.md": diagramsDocument("Far", far),
      "Near.md": diagramsDocument("Near", near),
      "Rooted.md": diagramsDocument("Rooted", rooted),
      "Inert.md": diagramsDocument("Inert", inert),
      "Drawn.md": DRAWN,
    });
    const names = Object.keys(far);
    const states = await drawn("Far", names.length);
    expect(Object.fromEntries(names.map((name, i) => [name, states[i]]))).toEqual(Object.fromEntries(names.map((name) => [name, `error${NAMES_AN_ADDRESS}`])));
    expect(other.heard).toEqual([]);
    expect(f.w.foreign).toEqual([]);
    expect(asked()).toEqual({ named: [], frame: [] });
  });

  it("asks the app's own origin for nothing a diagram names, whether the address is written beside the page or from the root", async () => {
    const names = Object.keys(loadingDiagrams(() => ""));
    for (const document of ["Near", "Rooted"]) {
      const states = await drawn(document, names.length);
      expect(Object.fromEntries(names.map((name, i) => [name, states[i]])), document).toEqual(Object.fromEntries(names.map((name) => [name, `error${NAMES_AN_ADDRESS}`])));
    }
    expect(f.w.foreign).toEqual([]);
    expect(asked()).toEqual({ named: [], frame: [] });
  });

  it("draws a diagram whose labels and math only hold an address, and asks for nothing", async () => {
    const states = await drawn("Inert", 4);
    expect(states).toEqual(["rendered", "rendered", "rendered", "rendered"]);
    expect(other.heard).toEqual([]);
    expect(f.w.foreign).toEqual([]);
    expect(asked()).toEqual({ named: [], frame: [] });
    // Nothing in the page points at any of the addresses.
    const pointing = await f.w.page.evaluate(() => {
      const all = [...document.querySelectorAll("*"), ...(document.querySelector(".editor-pane")?.shadowRoot?.querySelectorAll("*") ?? [])];
      return all.flatMap((el) => el.getAttributeNames().filter((n) => !["data-diagram-source"].includes(n) && /own-site|shape-/.test(el.getAttribute(n) ?? "")).map((n) => `${el.tagName} ${n}`));
    });
    expect(pointing).toEqual([]);
  });

  it("still draws an ordinary diagram afterwards, and the page itself reported nothing", async () => {
    await f.open("Drawn");
    await f.w.page.locator('.preview-body pre[data-diagram="mermaid"][data-diagram-state="rendered"] .diagram-view svg').waitFor();
    expect(ofThePage(f.w)).toEqual({ violations: [], errors: [] });
    expect(other.heard).toEqual([]);
    expect(asked()).toEqual({ named: [], frame: [] });
    // All the frame reported, over every document above, is the check of its own policy, from the one frame the page started.
    expect(besidesFrameCheck(f.w)).toEqual({ violations: [], errors: [], checks: FRAME_CHECKS[build] });
  });
});

/** What the frame's document is served under, in place of its own policy: `policy` enforced (null for none), or only reported. */
interface Served {
  policy: string | null;
  reported?: string;
}

/** The frame's document as the app serves it, but under another policy, or under none. */
async function serveFrameUnder(f: OpenFolder, build: string, { policy, reported }: Served): Promise<void> {
  // The frame's script is answered here as well, unchanged: a document answered by the test and not by a
  // server on this machine is not let ask this machine for anything, by the browser's rule for local networks.
  await f.w.page.route(/\/diagram-frame-[0-9a-f]{12}\.js$/, async (route) => route.fulfill({ response: await route.fetch() }));
  await f.w.page.route(/\/diagram-frame\.html$/, async (route) => {
    const res = await route.fetch();
    const body = await res.text();
    expect(body).toContain(`content="${FRAME_POLICY}"`);
    const headers = { ...res.headers() };
    // The local server sends the policy as a header too: that is changed with it, and still says `sandbox`.
    expect(headers["content-security-policy"]).toBe(build === "local" ? FRAME_HEADER_POLICY : undefined);
    delete headers["content-security-policy"];
    if (policy !== null && build === "local") headers["content-security-policy"] = `${policy}; sandbox allow-scripts`;
    if (reported !== undefined) headers["content-security-policy-report-only"] = reported;
    await route.fulfill({
      status: res.status(),
      headers,
      body: policy === null ? body.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, "") : body.replace(`content="${FRAME_POLICY}"`, `content="${policy}"`),
    });
  });
}

describe.each(BUILDS)("a diagram frame whose document came with the wrong policy, in the $name build", ({ build }) => {
  const NOT_CLOSED = "Mermaid: The diagram frame's document is not closed off, so diagrams are not drawn here.";
  const wrong: Array<[name: string, served: Served]> = [
    ["no policy at all", { policy: null }],
    ["its own policy, reported and not enforced", { policy: null, reported: FRAME_POLICY }],
    ["its own policy with pictures let in again", { policy: `${FRAME_POLICY}; img-src *` }],
    ["its own policy with scripts from anywhere", { policy: FRAME_POLICY.replace("script-src 'self'", "script-src *") }],
    ["the page's policy", { policy: APP_POLICY.replace("; frame-ancestors 'none'", "") }],
  ];

  it.each(wrong)("draws nothing under %s", async (_name, served) => {
    const f = await openFolder(build, { "Drawn.md": DRAWN });
    try {
      await serveFrameUnder(f, build, served);
      await f.open("Drawn");
      const block = f.w.page.locator('.preview-body pre[data-diagram="mermaid"]');
      await expect.poll(async () => block.getAttribute("data-diagram-state"), { timeout: 30_000 }).toBe("error");
      expect(await block.locator(".diagram-error").innerText()).toBe(NOT_CLOSED);
      expect(await f.w.page.locator('.preview-body pre[data-diagram="mermaid"] .diagram-view svg').count()).toBe(0);
      const editor = f.w.page.locator(".cm-content").first();
      await expect.poll(async () => (await editor.locator(".cm-diagram-error").allInnerTexts()).join(""), { timeout: 30_000 }).toBe(NOT_CLOSED);
      // The frame's document did load, with its script: it is the script that looked at the policy and would not draw.
      expect(f.frameRequests.map((u) => new URL(u).pathname.split("/").pop()?.replace(/-[0-9a-f]{12}/, ""))).toEqual(["diagram-frame.html", "diagram-frame.js"]);
      // Nothing was asked of another origin, and the page itself reported nothing.
      expect(f.w.foreign).toEqual([]);
      expect(ofThePage(f.w)).toEqual({ violations: [], errors: [] });
      // The chart and the wireframe do not need the frame, and are drawn.
      for (const language of ["vega-lite", "wirelith"]) {
        const other = f.w.page.locator(`.preview-body pre[data-diagram="${language}"]`);
        await expect.poll(async () => other.getAttribute("data-diagram-state"), { timeout: 60_000, message: language }).toBe("rendered");
        expect(await other.locator(".diagram-view svg").count(), language).toBe(1);
      }
    } finally {
      await f.close();
    }
  });
});
