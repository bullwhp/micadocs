// SPDX-License-Identifier: MIT
/**
 * The browser suite: the built package, bundled as a host would bundle it,
 * in a real browser. It checks what jsdom cannot: real layout, the chart
 * worker, and that everything runs under a content security policy that
 * allows no `eval` and no request to another origin.
 *
 * Run it with `pnpm --dir packages/diagrams run test:e2e`, after `pnpm build`.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildPages, closeBrowser, listen, serveFolder, watchedPage, type Listener, type Served, type Watched } from "./harness.js";
import { assembled, CHART, DIAGRAMS, HOSTILE, inert, loaders, NEEDS_MORE, REFUSAL, spelled, WIREFRAME } from "./sources.js";

interface Drawn {
  state: string;
  error: string | null;
  label: string | null;
  text: string;
  tags: string[];
  width: number;
  height: number;
  box: number;
  /** The names of the `data-*` attributes left in the drawing. */
  data: string[];
  /** The rules of the drawing's style sheet that are for its root element alone. */
  rootRules: string[];
}

/** What the page shows once a sanitized drawing is in it. */
interface Placed {
  css: string;
  position: string;
  zIndex: string;
  afterShown: boolean;
  coversFarCorner: boolean;
}

/** A plain string the browser asked a page's `default` policy about. */
interface Asked {
  type: string;
  sink: string;
  markup: boolean;
  passed: boolean;
}

interface PageApi {
  draw(fences: Array<{ lang: string; source: string }>): Promise<Drawn[]>;
  image(lang: string, source: string): Promise<{ error?: string; signature?: number[]; bytes?: number; svg?: string }>;
  place(markup: string, rootId: string, options: { styles: boolean; force?: Record<string, string> }): Placed | null;
  startWorkerFrom(who: "package" | "page"): void;
  trusted(): { policies: string[]; asked: Asked[] };
}

let served: Served;
let watched: Watched;

const api = (page: Watched) => ({
  draw: (fences: Array<{ lang: string; source: string }>) =>
    page.page.evaluate((list) => (window as unknown as { __diagrams: PageApi }).__diagrams.draw(list), fences),
  image: (lang: string, source: string) =>
    page.page.evaluate(([l, s]) => (window as unknown as { __diagrams: PageApi }).__diagrams.image(l!, s!), [lang, source]),
  place: (markup: string, rootId: string, options: { styles: boolean; force?: Record<string, string> }) =>
    page.page.evaluate(([m, id, o]) => (window as unknown as { __diagrams: PageApi }).__diagrams.place(m, id, o), [markup, rootId, options] as const),
  startWorkerFrom: (who: "package" | "page") => page.page.evaluate((w) => (window as unknown as { __diagrams: PageApi }).__diagrams.startWorkerFrom(w), who),
  trusted: () => page.page.evaluate(() => (window as unknown as { __diagrams: PageApi }).__diagrams.trusted()),
});

async function open(path: string): Promise<Watched> {
  const page = await watchedPage(served.origin);
  await page.page.goto(`${served.origin}/${path}`);
  await page.page.waitForFunction(() => "__diagrams" in window);
  return page;
}

const draw = (fences: Array<{ lang: string; source: string }>) => api(watched).draw(fences);
const image = (lang: string, source: string) => api(watched).image(lang, source);

beforeAll(async () => {
  served = await serveFolder(await buildPages());
  watched = await open("");
});

afterAll(async () => {
  await closeBrowser();
  await served?.close();
});

describe("in a real browser, under a strict content security policy", () => {
  it("loads no drawing library until a fence of its language is drawn", async () => {
    const before = watched.requests.filter((path) => path.endsWith(".js")).length;
    expect(before).toBeGreaterThan(0);
    const [plain] = await draw([{ lang: "javascript", source: "alert(1)" }]);
    expect(plain!.state).toBeUndefined();
    expect(watched.requests.filter((path) => path.endsWith(".js"))).toHaveLength(before);
  });

  it("draws a diagram with real layout", async () => {
    const [flow] = await draw([{ lang: "mermaid", source: "flowchart LR\n  A[Write the plan] --> B{Approved?}\n  B -->|yes| C[Ship]\n  B -.->|no| A" }]);
    expect(flow!.error).toBeNull();
    expect(flow!.state).toBe("rendered");
    expect(flow!.label).toBe("Mermaid diagram");
    expect(flow!.text).toContain("Write the plan");
    expect(flow!.width).toBeGreaterThan(200);
    expect(flow!.height).toBeGreaterThan(40);
    expect(flow!.box).toBeGreaterThan(200);
    expect(flow!.tags).toContain("path");
    expect(flow!.tags).not.toContain("foreignObject");
  });

  it("draws a journey with its labels wrapped as text", async () => {
    const [journey] = await draw([
      { lang: "mermaid", source: "journey\n  title A first visit\n  section Discover\n    Reads a long post about the product on a forum: 5: Visitor\n    Opens the page: 3: Visitor" },
    ]);
    expect(journey!.error).toBeNull();
    expect(journey!.state).toBe("rendered");
    expect(journey!.tags).toContain("tspan");
    expect(journey!.text).toContain("Reads a long post");
  });

  it("compiles a chart in the worker, with expressions and no eval, and fills the block's width", async () => {
    const [chart] = await draw([{ lang: "vega-lite", source: CHART }]);
    expect(chart!.error).toBeNull();
    expect(chart!.state).toBe("rendered");
    expect(chart!.label).toBe("Sales by region");
    expect(chart!.text).toContain("North");
    expect(chart!.width).toBeGreaterThan(500);
    expect(chart!.width).toBeLessThanOrEqual(720);
  });

  it("refuses a chart the policy forbids, and shows a spec error as text", async () => {
    const [url, link, broken] = await draw([
      { lang: "vega-lite", source: '{"data": {"url": "https://evil.example/data.csv"}, "mark": "bar"}' },
      { lang: "vega-lite", source: '{"data": {"values": [{"a": 1}]}, "mark": {"type": "point", "href": "https://evil.example"}}' },
      { lang: "vega-lite", source: '{"data": {"values": [{"a": 1}]}, "mark": "<img src=x onerror=window.__pwned=1>"}' },
    ]);
    expect(url!.state).toBe("error");
    expect(url!.error).toBe("Chart: data must be inline (data.values); Mica never fetches a url.");
    expect(link!.state).toBe("error");
    expect(link!.error).toBe("Chart: href links are not supported.");
    expect(broken!.state).toBe("error");
    expect(broken!.error).toMatch(/^Chart: /);
    expect(await watched.page.evaluate(() => document.querySelector("#root img"))).toBeNull();
  });

  it("draws a wireframe", async () => {
    const [frame] = await draw([{ lang: "wirelith", source: 'screen "Sign in"\n  h1 "Welcome back"\n  input "Email"\n  button "Continue" primary\n' }]);
    expect(frame!.error).toBeNull();
    expect(frame!.state).toBe("rendered");
    expect(frame!.label).toBe("Wirelith wireframe");
    expect(frame!.text).toContain("Welcome back");
  });

  it("turns a drawing into a PNG without tainting the canvas", async () => {
    for (const [lang, source] of [
      ["mermaid", "flowchart LR\n  A --> B"],
      ["vega-lite", CHART],
      ["wirelith", 'screen "Home"\n  h1 "Hello"\n'],
    ] as const) {
      const out = await image(lang, source);
      expect(out.error).toBeUndefined();
      expect(out.signature).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      expect(out.bytes).toBeGreaterThan(200);
      expect(out.svg).toMatch(/^<svg/);
    }
  });

  it("broke no policy, asked no other origin for anything, and threw nothing", () => {
    expect(watched.violations).toEqual([]);
    expect(watched.foreign).toEqual([]);
    expect(watched.errors).toEqual([]);
  });
});

// ── Trusted Types ────────────────────────────────────────────────────────────
//
// Two pages send `require-trusted-types-for 'script'`. Each starts the chart
// worker through a policy of its own, as a host does. `trusted.html` lists
// that policy and the package's, and nothing else. `trusted-default.html`
// also lists the sanitizing library's name and has a `default` policy that
// passes one thing: a string with no `<` in it, set as an element's content.

/** What a second chart needs to differ by, so that it is not taken from the cache. */
const chartOf = (sales: number) =>
  JSON.stringify({ description: "Sales", data: { values: [{ region: "North", sales }] }, mark: "bar", encoding: { x: { field: "region", type: "nominal" }, y: { field: "sales", type: "quantitative" } } });

const SINK = "require-trusted-types-for trusted-types-sink";

/** The violations a page has reported, once those still on their way from the browser have arrived. */
async function violationsOf(page: Watched): Promise<string[]> {
  await page.page.waitForTimeout(200);
  return page.violations;
}

describe("under Trusted Types, with the package's policy and no default policy", () => {
  let page: Watched;
  beforeAll(async () => {
    page = await open("trusted.html");
  });
  afterAll(async () => {
    await page.page.context().close();
  });

  it("draws a chart and a wireframe and turns them into pictures, with one policy of its own", async () => {
    const [chart, frame] = await api(page).draw([
      { lang: "vega-lite", source: CHART },
      { lang: "wirelith", source: WIREFRAME },
    ]);
    expect(chart).toMatchObject({ error: null, state: "rendered", label: "Sales by region" });
    expect(frame).toMatchObject({ error: null, state: "rendered", label: "Wirelith wireframe" });
    for (const [lang, source] of [
      ["vega-lite", CHART],
      ["wirelith", WIREFRAME],
    ] as const) {
      const out = await api(page).image(lang, source);
      expect(out.error).toBeUndefined();
      expect(out.signature).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    }
    // The page's own policy for the worker, then the package's, made once. The sanitizing library made none.
    expect((await api(page).trusted()).policies).toEqual(["test-page", "micadocs-diagrams"]);
    expect(await violationsOf(page)).toEqual([]);
    expect(page.errors).toEqual([]);
  });

  it("keeps hostile charts and wireframes text, and nothing runs", async () => {
    const drawn = await api(page).draw(HOSTILE.filter((fence) => fence.lang !== "mermaid"));
    for (const block of drawn) {
      expect(["rendered", "error"]).toContain(block.state);
      for (const tag of ["script", "img", "a", "foreignObject", "iframe", "image", "use"]) expect(block.tags).not.toContain(tag);
    }
    expect(await page.page.evaluate(() => (window as unknown as { __pwned?: unknown }).__pwned ?? null)).toBeNull();
    expect(await violationsOf(page)).toEqual([]);
  });

  it("cannot start the chart worker itself: the page starts it through a policy of its own", async () => {
    // On a page of its own, so that no worker is running yet.
    const fresh = await open("trusted.html");
    await api(fresh).startWorkerFrom("package");
    const [refused] = await api(fresh).draw([{ lang: "vega-lite", source: chartOf(2) }]);
    expect(refused).toMatchObject({ state: "error", error: "Chart: the chart worker could not start, so charts are not drawn here." });
    expect(await violationsOf(fresh)).toEqual([SINK]);
    await api(fresh).startWorkerFrom("page");
    const [drawn] = await api(fresh).draw([{ lang: "vega-lite", source: chartOf(3) }]);
    expect(drawn).toMatchObject({ state: "rendered", error: null });
    expect(await violationsOf(fresh)).toEqual([SINK]);
    await fresh.page.context().close();
  });

  it("cannot draw a diagram: the diagram library sets its style sheet from a plain string, and the browser refuses it", async () => {
    const [flow] = await api(page).draw([{ lang: "mermaid", source: DIAGRAMS.flowchart! }]);
    expect(flow!.state).toBe("error");
    expect(flow!.error).toBe("Mermaid: Failed to set the 'innerHTML' property on 'Element': This document requires 'TrustedHTML' assignment.");
    // The library's own copy of the sanitizing library asked for a policy by that library's name, which this page does not list.
    expect((await api(page).trusted()).policies).toEqual(["test-page", "micadocs-diagrams", "dompurify"]);
    expect(new Set(await violationsOf(page))).toEqual(new Set(["trusted-types trusted-types-policy", SINK]));
    expect(page.errors).toEqual([]);
  });
});

describe("under Trusted Types, with a default policy that passes only text set as an element's content", () => {
  let page: Watched;
  beforeAll(async () => {
    page = await open("trusted-default.html");
  });
  afterAll(async () => {
    await page.page.context().close();
  });

  it("draws every kind of diagram that is SVG text, asking the default policy for the style sheet and nothing else", async () => {
    const names = Object.keys(DIAGRAMS);
    const drawn = await api(page).draw(names.map((name) => ({ lang: "mermaid", source: DIAGRAMS[name]! })));
    expect(drawn.map((block, index) => [names[index], block.state, block.error])).toEqual(names.map((name) => [name, "rendered", null]));
    for (const block of drawn) expect(block.tags).not.toContain("foreignObject");
    const { policies, asked } = await api(page).trusted();
    // One string for each diagram: its style sheet, which has no `<` in it.
    expect(asked).toHaveLength(names.length);
    expect(new Set(asked.map((entry) => JSON.stringify(entry)))).toEqual(new Set([JSON.stringify({ type: "TrustedHTML", sink: "Element innerHTML", markup: false, passed: true })]));
    // The sanitizing library's name is used once, by the diagram library's own copy of it. The package's sanitizer uses the package's policy.
    expect([...policies].sort()).toEqual(["default", "dompurify", "micadocs-diagrams", "test-page"]);
    expect(await violationsOf(page)).toEqual([]);
    expect(page.errors).toEqual([]);
  });

  it("draws a chart and a wireframe without asking the default policy for anything", async () => {
    const before = (await api(page).trusted()).asked.length;
    const drawn = await api(page).draw([
      { lang: "vega-lite", source: CHART },
      { lang: "wirelith", source: WIREFRAME },
    ]);
    expect(drawn.map((block) => [block.state, block.error])).toEqual([
      ["rendered", null],
      ["rendered", null],
    ]);
    expect((await api(page).trusted()).asked).toHaveLength(before);
    expect(await violationsOf(page)).toEqual([]);
  });

  it.each(NEEDS_MORE)("does not draw %s, which needs more than that policy passes", async (_name, source, type, sink) => {
    const before = (await api(page).trusted()).asked.length;
    const violations = page.violations.length;
    const [block] = await api(page).draw([{ lang: "mermaid", source }]);
    expect(block!.state).toBe("error");
    expect(block!.error).toMatch(new RegExp(`^Mermaid: Failed to .* This document requires '${type}' assignment and the 'default' policy failed to execute\\.$`));
    const asked = (await api(page).trusted()).asked.slice(before);
    // The style sheet first, as for any diagram, and then the one thing this policy refuses.
    expect(asked).toEqual([
      { type: "TrustedHTML", sink: "Element innerHTML", markup: false, passed: true },
      { type, sink, markup: type === "TrustedHTML", passed: false },
    ]);
    expect((await violationsOf(page)).slice(violations)).toEqual([SINK]);
    expect(page.errors).toEqual([]);
  });

  it("keeps hostile fences text, and nothing runs", async () => {
    const violations = page.violations.length;
    const drawn = await api(page).draw(HOSTILE);
    expect(drawn).toHaveLength(HOSTILE.length);
    for (const block of drawn) {
      expect(["rendered", "error"]).toContain(block.state);
      for (const tag of ["script", "img", "a", "foreignObject", "iframe", "image", "use"]) expect(block.tags).not.toContain(tag);
    }
    await page.page.waitForTimeout(500);
    expect(await page.page.evaluate(() => (window as unknown as { __pwned?: unknown }).__pwned ?? null)).toBeNull();
    expect(page.foreign).toEqual([]);
    expect(page.errors).toEqual([]);
    // As on any page with a policy: the handler attribute the browser reports while the library reads a label.
    expect((await violationsOf(page)).slice(violations).filter((violation) => violation !== "script-src-attr inline" && violation !== SINK)).toEqual([]);
  });
});


// ── A drawing stays in its block ─────────────────────────────────────────────
//
// On a page with no policy, so that nothing but the package stands between a
// drawing's style sheet and the page.

const PLACED_ID = "mica-diagram-77";
const COVER = "position: fixed; top: 0; left: 0; width: 100vw; height: 100vh; z-index: 2147483647";

/** A renderer's raw markup: a small drawing with `sheet` as its style sheet. */
const drawingWith = (sheet: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" id="${PLACED_ID}" width="200" height="100" viewBox="0 0 200 100"><style>${sheet}</style>` +
  '<rect class="a" width="200" height="100" fill="#6e56cf"/><text x="10" y="20">drawn</text></svg>';

/** Style sheets that try to put the drawing over the page, or to hide what follows it. */
const REACHING_SHEETS: Array<[name: string, sheet: string]> = [
  ["fixes the root over the window", `#${PLACED_ID} { ${COVER}; }`],
  ["fixes the root through a class, a pseudo-class and a list", `#${PLACED_ID}:not(.x), #${PLACED_ID} .a { ${COVER}; } #${PLACED_ID}[id] { ${COVER}; }`],
  ["hides every later sibling", `#${PLACED_ID} ~ * { display: none; } #${PLACED_ID} + * { display: none; }`],
  ["hides what follows its block, from the root", `:has(> div > #${PLACED_ID}) ~ p { display: none; } #${PLACED_ID}:is(svg) ~ * { display: none; }`],
  ["nests a rule that steps sideways", `#${PLACED_ID} { fill: red; & ~ * { display: none; } & { ${COVER}; } }`],
  ["nests a rule for the page inside a rule for the drawing", `#${PLACED_ID} .a { fill: red; body:has(&) p { display: none; } }`],
  ["nests a condition that fixes the root", `#${PLACED_ID} { fill: red; @media all { ${COVER}; } @supports (display: block) { ${COVER}; } }`],
  ["paints far outside the root", `#${PLACED_ID} { box-shadow: 0 0 0 9999px red; outline: 9999px solid red; transform: scale(60); margin: -2000px; }`],
];

describe("a drawing's own style sheet, in a real browser with no policy", () => {
  let page: Watched;
  beforeAll(async () => {
    page = await open("open.html");
  });
  afterAll(async () => {
    await page.page.context().close();
  });

  it.each(REACHING_SHEETS)("a sheet that %s leaves the page as it was, even where the host has no style sheet for blocks", async (_name, sheet) => {
    const placed = await api(page).place(drawingWith(sheet), PLACED_ID, { styles: false });
    expect(placed).toMatchObject({ position: "static", zIndex: "auto", afterShown: true, coversFarCorner: false });
    expect(placed!.css).not.toMatch(/position|z-index|display|box-shadow|outline|transform|margin|@|&/);
  });

  it("keeps the rules a diagram really has: the root's font and fill, and rules for what is inside", async () => {
    const placed = await api(page).place(
      drawingWith(`#${PLACED_ID} { font-family: sans-serif; font-size: 14px; fill: #211f26; } #${PLACED_ID} .a { fill: #eee; stroke: #333; } #${PLACED_ID} .a ~ text { fill: #111; }`),
      PLACED_ID,
      { styles: false },
    );
    expect(placed!.css.split("\n")).toEqual([
      `#${PLACED_ID} { font-family: sans-serif; font-size: 14px; fill: rgb(33, 31, 38); }`,
      `#${PLACED_ID} .a { fill: rgb(238, 238, 238); stroke: rgb(51, 51, 51); }`,
      `#${PLACED_ID} .a ~ text { fill: rgb(17, 17, 17); }`,
    ]);
  });

  it("the package's style sheet holds a drawing inside its block, whatever is set on the drawing's root", async () => {
    const force = { position: "fixed", top: "0", left: "0", width: "100vw", height: "100vh", "z-index": "2147483647" };
    // With no style sheet for blocks, a root styled this way would cover the window: the point the test stands on.
    const bare = await api(page).place(drawingWith(""), PLACED_ID, { styles: false, force });
    expect(bare).toMatchObject({ position: "fixed", coversFarCorner: true });
    const held = await api(page).place(drawingWith(""), PLACED_ID, { styles: true, force });
    expect(held).toMatchObject({ position: "fixed", afterShown: true, coversFarCorner: false });
  });

  it("draws every kind of diagram with its root rule whole and no data attribute but the two its sheet selects by", async () => {
    const names = Object.keys(DIAGRAMS);
    const drawn = await api(page).draw([
      ...names.map((name) => ({ lang: "mermaid", source: DIAGRAMS[name]! })),
      { lang: "mermaid", source: "---\nconfig:\n  look: neo\n  theme: redux-color\n---\nflowchart LR\n  A --> B\n  subgraph one [Group]\n  B\n  end" },
      { lang: "vega-lite", source: CHART },
      { lang: "wirelith", source: WIREFRAME },
    ]);
    expect(drawn.map((block) => block.state)).toEqual(drawn.map(() => "rendered"));
    drawn.slice(0, names.length + 1).forEach((block, index) => {
      expect(block.rootRules, names[index]).toHaveLength(1);
      expect(block.rootRules[0], names[index]).toMatch(/^#[\w-]+ \{ font-family: [^;]+; font-size: 14px; fill: rgb\(33, 31, 38\); \}$/);
    });
    for (const block of drawn) expect(block.data.filter((name) => name !== "data-look" && name !== "data-color-id")).toEqual([]);
    expect(drawn[names.length]!.data).toEqual(["data-color-id", "data-look"]);
    expect(page.errors).toEqual([]);
  });

  it("a document cannot name the font, or write styles through a font name", async () => {
    const planted = "Planted; position: fixed; top: 0; left: 0; width: 100vw; height: 100vh; z-index: 2147483647";
    const drawn = await api(page).draw([
      { lang: "mermaid", source: `%%{init: ${JSON.stringify({ fontFamily: planted })}}%%\nflowchart LR\n  A --> B` },
      { lang: "mermaid", source: `%%{init: ${JSON.stringify({ themeVariables: { fontFamily: "Planted" } })}}%%\nflowchart LR\n  A --> B` },
      { lang: "mermaid", source: `---\nconfig:\n  fontFamily: "${planted}"\n---\nflowchart LR\n  A --> B` },
    ]);
    for (const block of drawn) {
      expect(block.state).toBe("rendered");
      expect(block.rootRules).toHaveLength(1);
      expect(block.rootRules[0]).not.toMatch(/Planted|position/);
    }
    const state = await page.page.evaluate(() => ({
      planted: Array.from(document.querySelectorAll("#root style")).some((sheet) => /Planted|position:\s*fixed/.test(sheet.textContent ?? "")),
      fixed: Array.from(document.querySelectorAll("#root svg")).filter((svg) => getComputedStyle(svg).position !== "static").length,
    }));
    expect(state).toEqual({ planted: false, fixed: 0 });
  });
});

// ── A diagram loads nothing ──────────────────────────────────────────────────
//
// The diagram library lays a diagram out in the page, so an address in a
// diagram would be asked for while it draws, before the sanitizer sees the
// result. On a page with no policy nothing but the package is in the way. A
// second local server stands for the address, and keeps what reaches it.

describe("a diagram that names an address, in a real browser with no policy", () => {
  let page: Watched;
  let listener: Listener;
  const at = (tag: string) => `${listener.origin}/${tag}`;
  /** Requests the page made to its own server for anything but the package's script chunks. */
  const strays = () => page.requests.filter((path) => !path.endsWith(".js") && path !== "/open.html");

  beforeAll(async () => {
    listener = await listen();
    page = await open("open.html");
    // The diagram library's chunks are in before the first address is tried.
    const [flow] = await api(page).draw([{ lang: "mermaid", source: "flowchart LR\n  A --> B" }]);
    expect(flow!.state).toBe("rendered");
  });
  afterAll(async () => {
    await page.page.context().close();
    await listener.close();
  });

  it("the listener hears a request the page makes, so its silence means something", async () => {
    await page.page.evaluate((address) => fetch(address, { mode: "no-cors" }).catch(() => undefined), at("control"));
    expect(listener.hits).toEqual(["/control"]);
    expect(page.foreign).toEqual([at("control")]);
    listener.hits.length = 0;
    page.foreign.length = 0;
  });

  it("refuses every source that would load one, and no request leaves the page", async () => {
    const cases = loaders(at);
    const drawn = await api(page).draw(cases.map(([, source]) => ({ lang: "mermaid", source })));
    expect(drawn.map((block, index) => [cases[index]![0], block.state, block.error])).toEqual(cases.map(([name]) => [name, "error", REFUSAL]));
    // Give an image, a style sheet or a font every chance to be asked for.
    await page.page.waitForTimeout(700);
    expect(listener.hits).toEqual([]);
    expect(page.foreign).toEqual([]);
    expect(strays()).toEqual([]);
    expect(await page.page.evaluate(() => document.querySelectorAll("#root img, #root image, body > [id^='dmica-diagram']").length)).toBe(0);
    expect(page.errors).toEqual([]);
  });

  it("refuses url( however a style sheet could be handed it, and no request leaves the page", async () => {
    const cases = spelled(at);
    const drawn = await api(page).draw(cases.map(([, source]) => ({ lang: "mermaid", source })));
    expect(drawn.map((block, index) => [cases[index]![0], block.state, block.error])).toEqual(cases.map(([name]) => [name, "error", REFUSAL]));
    await page.page.waitForTimeout(700);
    expect(listener.hits).toEqual([]);
    expect(page.foreign).toEqual([]);
    expect(strays()).toEqual([]);
    expect(page.errors).toEqual([]);
  });

  it("refuses url( that the library would put together itself, and no request leaves the page", async () => {
    const cases = assembled(at);
    const drawn = await api(page).draw(cases.map(([, source]) => ({ lang: "mermaid", source })));
    expect(drawn.map((block, index) => [cases[index]![0], block.state, block.error])).toEqual(cases.map(([name]) => [name, "error", REFUSAL]));
    await page.page.waitForTimeout(700);
    expect(listener.hits).toEqual([]);
    expect(page.foreign).toEqual([]);
    expect(strays()).toEqual([]);
    expect(page.errors).toEqual([]);
  });

  it("still draws references, semicolons and directives where a diagram has them", async () => {
    const drawn = await api(page).draw(
      [
        "stateDiagram-v2\n  [*] --> A\n  classDef k fill:#f96,stroke:#333;\n  note right of A: first; second\n  class A k",
        "flowchart LR\n  A --> B\n  style A fill:#f9f,stroke:#333,stroke-width:4px;",
        'flowchart LR\n  A["#quot;quoted#quot; #9829; #35;1 &amp; one; two"] --> B["see https://example.com/a #quot;here#quot;"]',
        "sequenceDiagram\n  A->>B: three #lpar;four#rpar; #35;5 #59; six",
        'flowchart LR\n  A --> B\n%%{init: {"theme": "forest"}}%%\n  B --> C',
        "flowchart LR\n  A --> B; B --> C; style A fill:#f96",
      ].map((source) => ({ lang: "mermaid", source })),
    );
    expect(drawn.map((block) => [block.state, block.error])).toEqual(drawn.map(() => ["rendered", null]));
    await page.page.waitForTimeout(300);
    expect(listener.hits).toEqual([]);
    expect(page.foreign).toEqual([]);
    expect(strays()).toEqual([]);
    expect(page.errors).toEqual([]);
  });

  it("still draws a backslash in a label, in math and beside a style statement", async () => {
    const drawn = await api(page).draw(
      [
        'flowchart LR\n  A["Service\\n(v2)"] --> B["C:\\tools\\run (old)"]',
        "sequenceDiagram\n  A->>B: $$\\left(\\frac{a}{b}\\right)$$",
        "stateDiagram-v2\n  [*] --> A\n  classDef k fill:#f96\n  A: one\\ntwo\n  class A k",
      ].map((source) => ({ lang: "mermaid", source })),
    );
    expect(drawn.map((block) => [block.state, block.error])).toEqual(drawn.map(() => ["rendered", null]));
    await page.page.waitForTimeout(300);
    expect(listener.hits).toEqual([]);
    expect(page.foreign).toEqual([]);
    expect(strays()).toEqual([]);
    expect(page.errors).toEqual([]);
  });

  it("draws a source whose address the library does not load, and still no request leaves", async () => {
    const cases = inert(at);
    const drawn = await api(page).draw(cases.map(([, source]) => ({ lang: "mermaid", source })));
    expect(drawn.map((block, index) => [cases[index]![0], block.state, block.error])).toEqual(cases.map(([name]) => [name, "rendered", null]));
    for (const block of drawn) for (const tag of ["img", "image", "a", "foreignObject", "video", "use"]) expect(block.tags).not.toContain(tag);
    await page.page.waitForTimeout(700);
    expect(listener.hits).toEqual([]);
    expect(page.foreign).toEqual([]);
    expect(strays()).toEqual([]);
  });

  it("still draws every ordinary kind of diagram, a chart and a wireframe, asking nobody for anything", async () => {
    const names = Object.keys(DIAGRAMS);
    const drawn = await api(page).draw([
      ...names.map((name) => ({ lang: "mermaid", source: DIAGRAMS[name]! })),
      ...NEEDS_MORE.map(([, source]) => ({ lang: "mermaid", source })),
      { lang: "vega-lite", source: CHART },
      { lang: "wirelith", source: WIREFRAME },
    ]);
    expect(drawn.map((block) => [block.state, block.error])).toEqual(drawn.map(() => ["rendered", null]));
    await page.page.waitForTimeout(300);
    expect(listener.hits).toEqual([]);
    expect(page.foreign).toEqual([]);
    expect(strays()).toEqual([]);
    expect(page.errors).toEqual([]);
  });
});

describe.each([
  ["under the strict policy", ""],
  ["with no policy at all to catch a mistake", "open.html"],
])("hostile fences in a real browser, %s", (_name, path) => {
  it("stay text, and nothing runs", async () => {
    const page = await open(path);
    const drawn = await api(page).draw(HOSTILE);
    expect(drawn).toHaveLength(HOSTILE.length);
    for (const block of drawn) {
      expect(["rendered", "error"]).toContain(block.state);
      for (const tag of ["script", "img", "a", "foreignObject", "iframe", "image", "use"]) expect(block.tags).not.toContain(tag);
    }
    // Give a handler or an image request every chance to happen.
    await page.page.waitForTimeout(500);
    const state = await page.page.evaluate(() => ({
      pwned: (window as unknown as { __pwned?: unknown }).__pwned ?? null,
      bodyShown: getComputedStyle(document.body).display !== "none",
      handlers: Array.from(document.querySelectorAll("#root *"))
        .flatMap((el) => Array.from(el.attributes).map((attr) => attr.name))
        .filter((name) => name.startsWith("on")),
      live: document.querySelectorAll("script:not([src]), img, iframe, a[href]").length,
    }));
    expect(state).toEqual({ pwned: null, bodyShown: true, handlers: [], live: 0 });
    expect(page.foreign).toEqual([]);
    expect(page.errors).toEqual([]);
    // Under the policy, the browser reports a handler attribute as soon as
    // markup holding one is parsed, even in a document that can run nothing:
    // that is the diagram library reading a label. No other directive is touched.
    expect(page.violations.filter((violation) => violation !== "script-src-attr inline")).toEqual([]);
    await page.page.context().close();
  });
});
