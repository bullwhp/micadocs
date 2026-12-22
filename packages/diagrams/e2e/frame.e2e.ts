// SPDX-License-Identifier: MIT
/**
 * The diagram frame in a real browser: diagrams laid out in a document that
 * can fetch nothing, on a page with no policy at all and on a page with a
 * strict one.
 *
 * The proof that the frame holds by itself is the test that turns the check
 * of a diagram's source off: every source found so far that makes the
 * diagram library ask for an address is drawn through the frame, and a
 * second local server, which stands for the address, must hear nothing.
 */
import fs from "node:fs";
import { createRequire } from "node:module";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildPages, closeBrowser, listen, serveFolder, watchedPage, type Listener, type Served, type Watched } from "./harness.js";
import { assembled, CHART, DIAGRAMS, HOSTILE, inert, loaders, NEEDS_MORE, REFUSAL, spelled, WIREFRAME } from "./sources.js";

interface Drawn {
  state: string;
  error: string | null;
  text: string;
  tags: string[];
  width: number;
  height: number;
}

interface Fence {
  lang: string;
  source: string;
}

interface PageApi {
  draw(fences: Fence[]): Promise<Drawn[]>;
  drawDiagramsIn(where: { frame: string } | "page" | "nowhere"): void;
  font(base64: string | null): void;
  loaded(): { paths: string[]; frames: Array<{ sandbox: string | null; shown: boolean }> };
  trusted(): { policies: string[] };
}

const NOT_STARTED = "Mermaid: The diagram frame could not start, so diagrams are not drawn here.";
const NOT_CLOSED = "Mermaid: The diagram frame's document is not closed off, so diagrams are not drawn here.";

let served: Served;
let listener: Listener;
const at = (tag: string) => `${listener.origin}/${tag}`;

const on = (page: Watched) => ({
  draw: (fences: Fence[]) => page.page.evaluate((list) => (window as unknown as { __diagrams: PageApi }).__diagrams.draw(list), fences),
  drawDiagramsIn: (where: { frame: string } | "page" | "nowhere") => page.page.evaluate((w) => (window as unknown as { __diagrams: PageApi }).__diagrams.drawDiagramsIn(w), where),
  font: (base64: string | null) => page.page.evaluate((b) => (window as unknown as { __diagrams: PageApi }).__diagrams.font(b), base64),
  loaded: () => page.page.evaluate(() => (window as unknown as { __diagrams: PageApi }).__diagrams.loaded()),
  trusted: () => page.page.evaluate(() => (window as unknown as { __diagrams: PageApi }).__diagrams.trusted()),
});

async function open(path: string): Promise<Watched> {
  const page = await watchedPage(served.origin);
  await page.page.goto(`${served.origin}/${path}`);
  await page.page.waitForFunction(() => "__diagrams" in window);
  return page;
}

const mermaid = (sources: string[]): Fence[] => sources.map((source) => ({ lang: "mermaid", source }));

/** One of each ordinary kind of diagram, those that need markup set from a string too, and a look of the library's own. */
const ORDINARY = [
  ...Object.values(DIAGRAMS),
  ...NEEDS_MORE.map(([, source]) => source),
  "---\nconfig:\n  look: neo\n  theme: redux-color\n---\nflowchart LR\n  A --> B\n  subgraph one [Group]\n  B\n  end",
];
const NAMES = [...Object.keys(DIAGRAMS), ...NEEDS_MORE.map(([name]) => name), "a look of the library's own"];

/** What reached the page's own server besides pages, frame documents and scripts, since `from`. */
const strays = (from = 0) => served.hits.slice(from).filter((path) => !path.endsWith(".js") && !path.endsWith(".html") && path !== "/favicon.ico");

/** The policy violations of the page itself, and those of the frame inside it. */
const ownViolations = (page: Watched) => page.violations.filter((violation) => !violation.startsWith("frame: "));
const frameViolations = (page: Watched) => page.violations.filter((violation) => violation.startsWith("frame: ")).map((violation) => violation.slice("frame: ".length));
/** The picture each frame asks for once, to read its own policy from the refusal. */
const PROBE = "img-src data";

beforeAll(async () => {
  served = await serveFolder(await buildPages(), {
    "/frame-sent.html": { file: "/frame-open.html", headers: { "content-security-policy": "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; sandbox allow-scripts" } },
    // A policy that only reports refuses nothing: the sandbox is in force, the rest is not.
    "/frame-reporting.html": {
      file: "/frame-open.html",
      headers: { "content-security-policy": "sandbox allow-scripts", "content-security-policy-report-only": "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'" },
    },
  });
  listener = await listen();
});

afterAll(async () => {
  await closeBrowser();
  await served?.close();
  await listener?.close();
});

describe("diagrams laid out in the frame, on a page with no policy", () => {
  let page: Watched;
  beforeAll(async () => {
    page = await open("open.html");
    await on(page).drawDiagramsIn({ frame: "./frame.html" });
  });
  afterAll(async () => {
    await page.page.context().close();
  });

  it("the listener hears a request the page makes, so its silence means something", async () => {
    await page.page.evaluate((address) => fetch(address, { mode: "no-cors" }).catch(() => undefined), at("control"));
    expect(listener.hits).toEqual(["/control"]);
    listener.hits.length = 0;
    page.foreign.length = 0;
  });

  it("draws every ordinary kind of diagram, and the diagram library never loads into the page", async () => {
    const drawn = await on(page).draw(mermaid(ORDINARY));
    expect(drawn.map((block, index) => [NAMES[index], block.state, block.error])).toEqual(NAMES.map((name) => [name, "rendered", null]));
    for (const block of drawn) for (const tag of ["script", "img", "image", "a", "foreignObject", "iframe", "use"]) expect(block.tags).not.toContain(tag);
    const { paths, frames } = await on(page).loaded();
    // The page has the frame's page-side module and no part of the library. The library's files were asked for by the frame.
    expect(paths.filter((path) => /\/mermaid[.-](?!frame)/.test(path))).toEqual([]);
    expect(page.framed.filter((path) => /\/mermaid[.-]/.test(path)).length).toBeGreaterThan(0);
    // One frame served them all: scripts and nothing else allowed in it, and never shown.
    expect(frames).toEqual([{ sandbox: "allow-scripts", shown: false }]);
    expect(listener.hits).toEqual([]);
    expect(page.foreign).toEqual([]);
    expect(strays()).toEqual([]);
    expect(page.errors).toEqual([]);
  });

  it("draws each one the size the page itself would draw it", async () => {
    const other = await open("open.html");
    const inPage = await on(other).draw(mermaid(ORDINARY));
    await other.page.context().close();
    const inFrame = await on(page).draw(mermaid(ORDINARY));
    // A git graph names its commits at random, so two drawings of one differ by a few pixels wherever they are made.
    const sizes = (blocks: Drawn[]) => blocks.map((block, index) => [NAMES[index], block.width, NAMES[index] === "git graph" ? 0 : block.height]);
    expect(sizes(inFrame)).toEqual(sizes(inPage));
    const graph = NAMES.indexOf("git graph");
    expect(Math.abs(inFrame[graph]!.height - inPage[graph]!.height)).toBeLessThan(8);
  });

  it("refuses a source that names an address inside the frame as it does in the page", async () => {
    const cases = [...loaders(at), ...spelled(at), ...assembled(at)];
    const drawn = await on(page).draw(mermaid(cases.map(([, source]) => source)));
    expect(drawn.map((block, index) => [cases[index]![0], block.state, block.error])).toEqual(cases.map(([name]) => [name, "error", REFUSAL]));
    await page.page.waitForTimeout(500);
    expect(listener.hits).toEqual([]);
    expect(page.foreign).toEqual([]);
    expect(strays()).toEqual([]);
  });

  it("with the check of the source turned off, lets no request out for any source that names an address", async () => {
    await on(page).drawDiagramsIn({ frame: "./frame-unchecked.html" });
    const cases = [...loaders(at), ...spelled(at), ...assembled(at), ...inert(at)];
    const drawn = await on(page).draw(mermaid(cases.map(([, source]) => source)));
    // Nothing was refused for what it names: each was drawn, or the library could not read or draw it.
    expect(drawn.filter((block) => block.error === REFUSAL)).toEqual([]);
    // Most of them are drawn, the ones that asked the listener for an address when drawn in a page among them.
    const rendered = new Set(cases.filter((_case, index) => drawn[index]!.state === "rendered").map(([name]) => name));
    expect(rendered.size).toBeGreaterThan(60);
    for (const name of [
      "a state's class definition",
      "a class definition with escapes",
      "a style statement in a class diagram",
      "a theme value of one kind of diagram",
      "a theme value with an escape ended by a carriage return and a line feed",
      "a directive in the middle of url(, in a state's class definition",
      "a semicolon in the middle of url(, in a state's class definition",
      "a semicolon in the middle of url(, after a colour, in a block diagram",
    ]) {
      expect(rendered, name).toContain(name);
    }
    // Give an image, a style sheet or a font every chance to be asked for.
    await page.page.waitForTimeout(1_000);
    // The sources did name their addresses to the browser: it began a request for dozens of them, inside the frame.
    expect(page.foreign.length).toBeGreaterThan(40);
    // The browser refused every one before it was sent, by the frame's policy or because the frame has no origin, and neither server heard anything.
    expect(page.foreign.filter((url) => !page.refused.includes(url))).toEqual([]);
    expect(listener.hits).toEqual([]);
    expect(strays()).toEqual([]);
    page.foreign.length = 0;
    // And nothing that loads reached the page in a drawing.
    for (const block of drawn) for (const tag of ["script", "img", "image", "a", "foreignObject", "iframe", "use"]) expect(block.tags).not.toContain(tag);
    expect(page.errors).toEqual([]);
    await on(page).drawDiagramsIn({ frame: "./frame.html" });
  });

  it("measures labels in the host's font, as the page does", async () => {
    // A face with other widths than any system font: one the diagram library's own dependencies ship.
    const fromLibrary = createRequire(createRequire(import.meta.url).resolve("mermaid/package.json"));
    const face = fs.readFileSync(fromLibrary.resolve("katex/dist/fonts/KaTeX_Typewriter-Regular.woff2")).toString("base64");
    const source = mermaid(["flowchart LR\n  A[Wide label WWW] --> B[mmm iii lll] --> C[WWW mmm WWW] --> D[iii lll WWW mmm]"]);
    const [system] = await on(page).draw(source);
    await on(page).font(face);
    const [framed] = await on(page).draw(source);
    await on(page).drawDiagramsIn("page");
    const [inPage] = await on(page).draw(source);
    await on(page).font(null);
    await on(page).drawDiagramsIn({ frame: "./frame.html" });
    expect(framed!.state).toBe("rendered");
    expect([framed!.width, framed!.height]).toEqual([inPage!.width, inPage!.height]);
    // The face is narrower than a system font, so the labels fit their boxes without the break they needed before.
    expect(system!.height - framed!.height).toBeGreaterThan(10);
    expect(listener.hits).toEqual([]);
    expect(page.foreign).toEqual([]);
  });

  it.each([
    ["has no policy", "./frame-open.html"],
    ["has a policy that lets pictures in", "./frame-loose.html"],
    ["has a policy that only reports what it would refuse", "./frame-reporting.html"],
  ])("does not draw in a frame whose document %s", async (_name, address) => {
    await on(page).drawDiagramsIn({ frame: address });
    const drawn = await on(page).draw(mermaid([DIAGRAMS.flowchart!, DIAGRAMS.sequence!]));
    expect(drawn.map((block) => [block.state, block.error])).toEqual([
      ["error", NOT_CLOSED],
      ["error", NOT_CLOSED],
    ]);
    expect((await on(page).loaded()).frames).toEqual([]);
    await on(page).drawDiagramsIn({ frame: "./frame.html" });
  });

  it("takes the frame's policy from a response header too, with the sandbox said there as well", async () => {
    const fresh = await open("open.html");
    // The document with no policy written in it, at an address the server sends the policy for, as the README tells a host to.
    await on(fresh).drawDiagramsIn({ frame: "./frame-sent.html" });
    const drawn = await on(fresh).draw(mermaid([DIAGRAMS.flowchart!, DIAGRAMS.sequence!]));
    expect(drawn.map((block) => [block.state, block.error])).toEqual(drawn.map(() => ["rendered", null]));
    await fresh.page.context().close();
  });

  it("listens for a hello only from its own frame's window", async () => {
    const fresh = await open("open.html");
    // The package's frame will never speak: its document is not there. Another frame on the page says hello meanwhile, as the package's would.
    await on(fresh).drawDiagramsIn({ frame: "./no-such-frame.html" });
    await fresh.page.evaluate(() => {
      const stranger = document.createElement("iframe");
      stranger.id = "stranger";
      stranger.setAttribute("sandbox", "allow-scripts");
      stranger.src = "./frame-double.html?mode=honest";
      document.body.append(stranger);
      // And the page itself is told the same by a script of its own.
      setInterval(() => window.postMessage({ mark: "micadocs-diagram-frame", kind: "hello", closed: true }, "*"), 50);
    });
    const [block] = await on(fresh).draw(mermaid([DIAGRAMS.flowchart!]));
    expect(block).toMatchObject({ state: "error", error: NOT_STARTED });
    await fresh.page.context().close();
  });

  it("says so when the frame's document is not there, and does not wait again for each diagram", async () => {
    const fresh = await open("open.html");
    await on(fresh).drawDiagramsIn({ frame: "./no-such-frame.html" });
    const started = Date.now();
    const drawn = await on(fresh).draw(mermaid([DIAGRAMS.flowchart!, DIAGRAMS.sequence!, DIAGRAMS.class!]));
    expect(drawn.map((block) => [block.state, block.error])).toEqual(drawn.map(() => ["error", NOT_STARTED]));
    expect(Date.now() - started).toBeLessThan(15_000);
    // The library was not loaded into the page to draw them there instead.
    expect((await on(fresh).loaded()).paths.filter((path) => /\/mermaid[.-](?!frame)/.test(path))).toEqual([]);
    await fresh.page.context().close();
  });

  it("draws nothing where the host has set no frame and has turned drawing in the page off", async () => {
    await on(page).drawDiagramsIn("nowhere");
    const [flow] = await on(page).draw(mermaid([DIAGRAMS.flowchart!]));
    expect(flow).toMatchObject({ state: "error", error: "Mermaid: Diagrams are not set up on this page, so this one is not drawn." });
    await on(page).drawDiagramsIn({ frame: "./frame.html" });
  });
});

describe("what the page takes from a frame, on a page with no policy", () => {
  let page: Watched;
  beforeAll(async () => {
    page = await open("open.html");
  });
  afterAll(async () => {
    await page.page.context().close();
  });

  const through = async (mode: string, more = "") => {
    await on(page).drawDiagramsIn({ frame: `./frame-double.html?mode=${mode}${more}` });
    return on(page).draw(mermaid([`flowchart LR\n  A --> ${mode.replace(/-/g, "")}`]));
  };

  it("takes a drawing in the one shape an answer has", async () => {
    const [block] = await through("honest");
    expect(block).toMatchObject({ state: "rendered", error: null, text: "from the stand-in" });
  });

  it.each([
    ["with a key too many", "extra-key"],
    ["to another request", "other-number"],
    ["of another kind", "other-kind"],
    ["over the size a drawing may have", "too-large"],
    ["with a message over the length one may have", "long-message"],
    ["whose drawing is not text", "not-text"],
  ])("takes no answer %s, and ends the frame", async (_name, mode) => {
    const [block] = await through(mode);
    expect(block).toMatchObject({ state: "error", error: NOT_STARTED });
    expect((await on(page).loaded()).frames).toEqual([]);
  });

  it("ends a frame that loads another document", async () => {
    const [block] = await through("moves");
    expect(block).toMatchObject({ state: "error", error: NOT_STARTED });
    expect((await on(page).loaded()).frames).toEqual([]);
  });

  it("does not use a frame that says its document is not closed off", async () => {
    const [block] = await through("honest", "&closed=no");
    expect(block).toMatchObject({ state: "error", error: NOT_CLOSED });
  });

  it("treats a drawing from the frame as hostile text: the sanitizer keeps what is inert and nothing else", async () => {
    listener.hits.length = 0;
    const [block] = await through("markup", `&at=${encodeURIComponent(listener.origin)}`);
    expect(block).toMatchObject({ state: "rendered", text: "kept" });
    expect(block!.tags).toEqual(["svg", "text"]);
    await page.page.waitForTimeout(500);
    expect(listener.hits).toEqual([]);
    expect(page.foreign).toEqual([]);
    expect(page.errors).toEqual([]);
  });

  it("hears an answer only over the channel, and stops a diagram that takes too long", async () => {
    const started = Date.now();
    const [block] = await through("to-the-window");
    expect(block).toMatchObject({ state: "error", error: "Mermaid: Took longer than 20 s to draw, so it was stopped." });
    expect(Date.now() - started).toBeGreaterThan(19_000);
    expect((await on(page).loaded()).frames).toEqual([]);
    // The next diagram starts a new frame.
    await on(page).drawDiagramsIn({ frame: "./frame.html" });
    const [next] = await on(page).draw(mermaid([DIAGRAMS.flowchart!]));
    expect(next).toMatchObject({ state: "rendered", error: null });
  }, 60_000);
});

describe("diagrams laid out in the frame, under a strict policy and Trusted Types with no default policy", () => {
  let page: Watched;
  beforeAll(async () => {
    page = await open("framed.html");
  });
  afterAll(async () => {
    await page.page.context().close();
  });

  it("draws every ordinary kind of diagram, a chart and a wireframe, with the page's own policy and the package's and no other", async () => {
    const drawn = await on(page).draw([...mermaid(ORDINARY), { lang: "vega-lite", source: CHART }, { lang: "wirelith", source: WIREFRAME }]);
    expect(drawn.map((block) => [block.state, block.error])).toEqual(drawn.map(() => ["rendered", null]));
    await page.page.waitForTimeout(300);
    // No `default` policy and no second policy for the diagram library's own copy of the sanitizing library: neither is asked for in the page.
    expect((await on(page).trusted()).policies).toEqual(["test-page", "micadocs-diagrams"]);
    // The page broke no rule of its policy. Inside the frame, the frame's own policy refused the picture it asks for to read that policy, and the handler the diagram library writes on a participant with links.
    expect(ownViolations(page)).toEqual([]);
    expect([...new Set(frameViolations(page))].sort()).toEqual([PROBE, "script-src-attr inline"]);
    expect(page.errors).toEqual([]);
    expect(page.foreign).toEqual([]);
    expect((await on(page).loaded()).frames).toEqual([{ sandbox: "allow-scripts", shown: false }]);
  });

  it("refuses a source that names an address, and no request leaves", async () => {
    listener.hits.length = 0;
    const cases = [...loaders(at), ...assembled(at)];
    const drawn = await on(page).draw(mermaid(cases.map(([, source]) => source)));
    expect(drawn.map((block, index) => [cases[index]![0], block.state, block.error])).toEqual(cases.map(([name]) => [name, "error", REFUSAL]));
    await page.page.waitForTimeout(500);
    expect(listener.hits).toEqual([]);
    expect(page.foreign).toEqual([]);
    expect(ownViolations(page)).toEqual([]);
  });
});

describe.each([
  ["a page with no policy", "open.html", "./frame-unchecked.html"],
  ["a page with a strict policy and Trusted Types", "framed.html", "./frame.html"],
])("hostile fences laid out in the frame, on %s", (_name, path, frame) => {
  it("stay text, and nothing runs in the page or in the frame", async () => {
    const page = await open(path);
    await on(page).drawDiagramsIn({ frame });
    const drawn = await on(page).draw(HOSTILE);
    expect(drawn).toHaveLength(HOSTILE.length);
    for (const block of drawn) {
      expect(["rendered", "error"]).toContain(block.state);
      for (const tag of ["script", "img", "a", "foreignObject", "iframe", "image", "use"]) expect(block.tags).not.toContain(tag);
    }
    // Give a handler or an image request every chance to happen.
    await page.page.waitForTimeout(500);
    const ran = await Promise.all(page.page.frames().map((each) => each.evaluate(() => (window as unknown as { __pwned?: unknown }).__pwned ?? null)));
    expect(ran).toEqual([null, null]);
    const state = await page.page.evaluate(() => ({
      bodyShown: getComputedStyle(document.body).display !== "none",
      handlers: Array.from(document.querySelectorAll("#root *"))
        .flatMap((el) => Array.from(el.attributes).map((attr) => attr.name))
        .filter((name) => name.startsWith("on")),
      live: document.querySelectorAll("script:not([src]), img, a[href]").length,
    }));
    expect(state).toEqual({ bodyShown: true, handlers: [], live: 0 });
    expect(page.foreign.filter((url) => !page.refused.includes(url))).toEqual([]);
    expect(ownViolations(page)).toEqual([]);
    expect(page.errors).toEqual([]);
    await page.page.context().close();
  });
});

describe("a page whose policy does not let it hold the frame", () => {
  it("leaves diagrams undrawn and says so, and does not draw them in the page instead", async () => {
    // The strict page of the other tests: its policy names no frame, so the browser refuses one.
    const page = await open("");
    await on(page).drawDiagramsIn({ frame: "./frame.html" });
    const drawn = await on(page).draw([...mermaid([DIAGRAMS.flowchart!, DIAGRAMS.sequence!]), { lang: "wirelith", source: WIREFRAME }]);
    expect(drawn.map((block) => [block.state, block.error])).toEqual([
      ["error", NOT_STARTED],
      ["error", NOT_STARTED],
      ["rendered", null],
    ]);
    expect(ownViolations(page).some((violation) => violation.startsWith("frame-src"))).toBe(true);
    expect((await on(page).loaded()).paths.filter((path) => /\/mermaid[.-](?!frame)/.test(path))).toEqual([]);
    await page.page.context().close();
  });
});
