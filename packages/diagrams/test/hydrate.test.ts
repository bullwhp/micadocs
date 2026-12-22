// SPDX-License-Identifier: MIT
// @vitest-environment jsdom
// Drawing the placeholders a Markdown renderer leaves: a <pre data-diagram>
// holding the fence's source as the escaped text of its <code>.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DiagramSyntaxError, DIAGRAM_LANGUAGES, setEnabledDiagramLanguages } from "../src/registry.js";
import { configureDiagrams } from "../src/settings.js";
import { LIGHT, DARK } from "./helpers.js";

const renderSvg = vi.hoisted(() => vi.fn());
vi.mock("../src/mermaid.js", () => ({ mermaidRenderer: { renderSvg } }));
const drawChart = vi.hoisted(() => vi.fn());
vi.mock("../src/chart.js", () => ({ vegaLiteRenderer: { renderSvg: drawChart } }));

const { clearDiagramCache } = await import("../src/render.js");
const { diagramResultOf, diagramSourceOf, disconnectDiagrams, hydrateDiagrams, redrawDiagrams } = await import("../src/hydrate.js");

const escapeHtml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** The markup a renderer writes for a drawn fence. */
function placeholder(lang: string, source: string): string {
  return `<pre data-md-line="3" data-diagram="${lang}"><code>${escapeHtml(source)}</code></pre>`;
}

function mountHtml(html: string): HTMLElement {
  const root = document.createElement("div");
  root.innerHTML = html;
  document.body.appendChild(root);
  return root;
}

function svgFor(id: string, label: string, width = 120): string {
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" id="${id}" width="${width}" height="40" viewBox="0 0 ${width} 40">` +
    `<style>#${id} .label { fill: #333; }</style><text class="label">${escapeHtml(label)}</text></svg>`
  );
}

beforeEach(() => {
  clearDiagramCache();
  renderSvg.mockReset();
  renderSvg.mockImplementation(async (source: string, _theme: unknown, id: string) => svgFor(id, source.split("\n")[1] ?? "x"));
  drawChart.mockReset();
  drawChart.mockImplementation(async (_source: string, _theme: unknown, id: string, options?: { width?: number }) => ({
    svg: svgFor(id, "chart", options?.width ?? 400),
    label: "Sales by region",
    table: { columns: ["a"], rows: [["1"]] },
  }));
});

afterEach(() => {
  disconnectDiagrams();
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  setEnabledDiagramLanguages(DIAGRAM_LANGUAGES);
});

describe("hydrateDiagrams", () => {
  it("draws a marked fence inside its own <pre>, keeping the source in the tree but hidden", async () => {
    const root = mountHtml(`<p>before</p>${placeholder("mermaid", "flowchart LR\nhello")}<p>after</p>`);
    await hydrateDiagrams(root, { theme: LIGHT });
    const pre = root.querySelector("pre")!;
    expect(pre.classList.contains("diagram-block")).toBe(true);
    expect(pre.dataset.diagramHydrated).toBe("true");
    expect(pre.dataset.diagramState).toBe("rendered");
    expect(pre.dataset.mdLine).toBe("3");
    const view = pre.querySelector(":scope > .diagram-view")!;
    expect(view.getAttribute("role")).toBe("img");
    expect(view.getAttribute("aria-label")).toBe("Mermaid diagram");
    expect(view.querySelector("svg text")!.textContent).toBe("hello");
    const code = pre.querySelector<HTMLElement>(":scope > code")!;
    expect(code.hidden).toBe(true);
    expect(code.textContent).toBe("flowchart LR\nhello");
    expect(view.nextElementSibling).toBe(code);
    expect(diagramResultOf(pre)?.ok).toBe(true);
    expect(diagramSourceOf(pre)).toBe("flowchart LR\nhello");
    expect(root.querySelector("p")!.textContent).toBe("before");
  });

  it("takes one placeholder as its target, as well as a container", async () => {
    const root = mountHtml(placeholder("mermaid", "flowchart LR\none") + placeholder("mermaid", "flowchart LR\ntwo"));
    const [first, second] = Array.from(root.querySelectorAll("pre"));
    await hydrateDiagrams(first!, { theme: LIGHT });
    expect(first!.dataset.diagramState).toBe("rendered");
    expect(second!.dataset.diagramState).toBeUndefined();
  });

  it("names a chart by its own description, set as an attribute", async () => {
    const root = mountHtml(placeholder("vega-lite", '{"mark": "bar"}'));
    await hydrateDiagrams(root, { theme: LIGHT });
    expect(root.querySelector(".diagram-view")!.getAttribute("aria-label")).toBe("Sales by region");
  });

  it("leaves a source that cannot be drawn as its code block, with a note set as text", async () => {
    const hostile = '<img src=x onerror="window.__pwned=1">';
    renderSvg.mockRejectedValueOnce(new DiagramSyntaxError(`Parse error near ${hostile}`, 2));
    const root = mountHtml(placeholder("mermaid", "flowchart LR\nA -->"));
    await hydrateDiagrams(root, { theme: LIGHT });
    const pre = root.querySelector("pre")!;
    expect(pre.dataset.diagramState).toBe("error");
    expect(pre.querySelector(".diagram-view")).toBeNull();
    expect(pre.querySelector<HTMLElement>(":scope > code")!.hidden).toBe(false);
    const note = pre.querySelector(".diagram-error")!;
    expect(note.getAttribute("role")).toBe("note");
    expect(note.textContent).toBe(`Mermaid: Parse error near ${hostile} (line 2)`);
    expect(note.children).toHaveLength(0);
    expect(Array.from(pre.children).map((child) => child.className || child.localName)).toEqual(["code", "diagram-error", "diagram-actions"]);
    expect(root.querySelector("img")).toBeNull();
    expect((window as unknown as { __pwned?: number }).__pwned).toBeUndefined();
  });

  it("shows a chart's message as it is, without a second prefix", async () => {
    drawChart.mockRejectedValueOnce(new DiagramSyntaxError("Chart: href links are not supported.", null));
    const root = mountHtml(placeholder("vega-lite", '{"encoding": {"href": {}}}'));
    await hydrateDiagrams(root, { theme: LIGHT });
    expect(root.querySelector(".diagram-error")!.textContent).toBe("Chart: href links are not supported.");
  });

  it("reads the language from the attribute as a registry word only, and leaves anything else as code", async () => {
    const root = mountHtml(
      '<pre data-diagram="javascript"><code>alert(1)</code></pre>' +
        '<pre data-diagram="&quot;&gt;&lt;script&gt;"><code>x</code></pre>' +
        "<pre><code>plain</code></pre>",
    );
    await hydrateDiagrams(root, { theme: LIGHT });
    expect(root.querySelectorAll(".diagram-block")).toHaveLength(0);
    expect(root.querySelectorAll("[data-diagram-hydrated]")).toHaveLength(0);
    expect(renderSvg).not.toHaveBeenCalled();
  });

  it("leaves a language the host turned off as code", async () => {
    setEnabledDiagramLanguages(["vega-lite"]);
    const root = mountHtml(placeholder("mermaid", "flowchart LR\nhello"));
    await hydrateDiagrams(root, { theme: LIGHT });
    expect(root.querySelector("pre")!.dataset.diagramHydrated).toBeUndefined();
    expect(renderSvg).not.toHaveBeenCalled();
  });

  it("is safe to call again: a hydrated block is left alone, and a container rendered anew is put back from the cache at once", async () => {
    const html = placeholder("mermaid", "flowchart LR\nhello");
    const root = mountHtml(html);
    await hydrateDiagrams(root, { theme: LIGHT });
    await hydrateDiagrams(root, { theme: LIGHT });
    expect(renderSvg).toHaveBeenCalledTimes(1);
    expect(root.querySelectorAll(".diagram-view")).toHaveLength(1);
    expect(root.querySelectorAll(".diagram-actions")).toHaveLength(1);
    root.innerHTML = html;
    void hydrateDiagrams(root, { theme: LIGHT });
    // No await: the drawing is back in the same turn.
    expect(root.querySelector("pre")!.dataset.diagramState).toBe("rendered");
    expect(renderSvg).toHaveBeenCalledTimes(1);
  });

  it("gives two copies of one drawing ids of their own", async () => {
    const root = mountHtml(placeholder("mermaid", "flowchart LR\nsame") + placeholder("mermaid", "flowchart LR\nsame"));
    await hydrateDiagrams(root, { theme: LIGHT });
    const ids = Array.from(root.querySelectorAll(".diagram-view > svg")).map((svg) => svg.id);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
    expect(renderSvg).toHaveBeenCalledTimes(1);
  });

  it("removes comment and suggestion markers from the source before drawing", async () => {
    const root = mountHtml(placeholder("mermaid", "flowchart LR\n  A --> <!--mica:c:abc12345-->B<!--/mica:c:abc12345-->"));
    await hydrateDiagrams(root, { theme: LIGHT });
    expect(renderSvg.mock.calls[0]![0]).toBe("flowchart LR\n  A --> B");
    expect(diagramSourceOf(root.querySelector("pre")!)).toBe("flowchart LR\n  A --> B");
  });

  it("lets the host read the source its own way", async () => {
    const root = mountHtml(placeholder("mermaid", "flowchart LR\n  A[[x]]"));
    await hydrateDiagrams(root, { theme: LIGHT, readSource: (code) => (code?.textContent ?? "").replace("[[x]]", "") });
    expect(renderSvg.mock.calls[0]![0]).toBe("flowchart LR\n  A");
  });

  it("tells the host what was drawn", async () => {
    const onDrawn = vi.fn();
    const root = mountHtml(placeholder("mermaid", "flowchart LR\nhello"));
    await hydrateDiagrams(root, { theme: LIGHT, onDrawn });
    expect(onDrawn).toHaveBeenCalledTimes(1);
    expect(onDrawn.mock.calls[0]![0]).toBe(root.querySelector("pre"));
    expect(onDrawn.mock.calls[0]![1]).toMatchObject({ ok: true, lang: "mermaid" });
  });

  it("can leave the toolbar out", async () => {
    const root = mountHtml(placeholder("mermaid", "flowchart LR\nhello"));
    await hydrateDiagrams(root, { theme: LIGHT, toolbar: false });
    expect(root.querySelector(".diagram-actions")).toBeNull();
  });
});

describe("drawing only what is near the viewport", () => {
  it("waits for a block to come near before loading its renderer", async () => {
    const observed: Element[] = [];
    let report: (entries: Array<{ isIntersecting: boolean; target: Element }>) => void = () => undefined;
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(callback: typeof report) {
          report = callback;
        }
        observe(element: Element) {
          observed.push(element);
        }
        unobserve() {}
        disconnect() {}
      },
    );
    const root = mountHtml(placeholder("mermaid", "flowchart LR\nfar"));
    await hydrateDiagrams(root, { theme: LIGHT });
    const pre = root.querySelector("pre")!;
    expect(pre.dataset.diagramState).toBe("pending");
    expect(observed).toEqual([pre]);
    expect(renderSvg).not.toHaveBeenCalled();
    report([{ isIntersecting: false, target: pre }]);
    expect(renderSvg).not.toHaveBeenCalled();
    report([{ isIntersecting: true, target: pre }]);
    await vi.waitFor(() => expect(pre.dataset.diagramState).toBe("rendered"));
  });

  it("draws at once when asked to", async () => {
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    const root = mountHtml(placeholder("mermaid", "flowchart LR\nnow"));
    await hydrateDiagrams(root, { theme: LIGHT, lazy: false });
    expect(root.querySelector("pre")!.dataset.diagramState).toBe("rendered");
  });
});

describe("a chart and the width of its block", () => {
  const CHART = '{"mark": "bar"}';
  let report: (entries: Array<{ target: Element }>) => void = () => undefined;
  let observed: Set<Element>;

  beforeEach(() => {
    observed = new Set();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: typeof report) {
          report = callback;
        }
        observe(element: Element) {
          observed.add(element);
        }
        unobserve(element: Element) {
          observed.delete(element);
        }
        disconnect() {}
      },
    );
  });
  afterEach(() => vi.useRealTimers());

  /** A chart placeholder whose block reports the width the test sets. */
  function chartBlock(width: { value: number }) {
    const root = mountHtml(placeholder("vega-lite", CHART));
    const pre = root.querySelector("pre")!;
    Object.defineProperty(pre, "clientWidth", { get: () => width.value, configurable: true });
    return { root, pre };
  }

  const drawnWidth = (pre: Element) => pre.querySelector(".diagram-view > svg")!.getAttribute("width");

  it("is drawn at the block's width, in buckets, and again once a resize has settled into another bucket", async () => {
    vi.useFakeTimers();
    const width = { value: 655 };
    const { root, pre } = chartBlock(width);
    await hydrateDiagrams(root, { theme: LIGHT });
    expect(drawChart.mock.calls[0]![3]).toEqual({ width: 640 });
    expect(drawnWidth(pre)).toBe("640");
    // Inside the same bucket: nothing is drawn again.
    width.value = 670;
    report([{ target: pre }]);
    await vi.advanceTimersByTimeAsync(250);
    expect(drawChart).toHaveBeenCalledTimes(1);
    // Many resize reports, one redraw, after they stop.
    for (const next of [700, 800, 905]) {
      width.value = next;
      report([{ target: pre }]);
      await vi.advanceTimersByTimeAsync(50);
    }
    expect(drawChart).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(250);
    expect(drawChart).toHaveBeenCalledTimes(2);
    expect(drawChart.mock.calls[1]![3]).toEqual({ width: 880 });
    expect(drawnWidth(pre)).toBe("880");
    expect(pre.querySelectorAll(".diagram-view")).toHaveLength(1);
  });

  it("resized while a draw is under way, shows the newest width whichever draw finishes last", async () => {
    vi.useFakeTimers();
    // The wider drawing is already in the cache, so it can land while the narrower one is still being made.
    const { renderDiagram } = await import("../src/render.js");
    await renderDiagram("vega-lite", CHART, LIGHT, { width: 900 });
    let release: () => void = () => undefined;
    drawChart.mockImplementationOnce(
      (_source: string, _theme: unknown, id: string, options?: { width?: number }) =>
        new Promise((resolve) => (release = () => resolve({ svg: svgFor(id, "slow", options?.width), label: "Slow" }))),
    );
    const width = { value: 655 };
    const { root, pre } = chartBlock(width);
    const first = hydrateDiagrams(root, { theme: LIGHT, lazy: false });
    await vi.advanceTimersByTimeAsync(0);
    expect(pre.dataset.diagramState).toBe("pending");
    width.value = 900;
    report([{ target: pre }]);
    await vi.advanceTimersByTimeAsync(250);
    expect(drawnWidth(pre)).toBe("880");
    release();
    await first;
    await vi.advanceTimersByTimeAsync(0);
    expect(drawnWidth(pre)).toBe("880");
    expect(pre.querySelectorAll(".diagram-view")).toHaveLength(1);
  });

  it("lets go of the blocks a new render replaced: only live ones are watched", async () => {
    const { root, pre } = chartBlock({ value: 655 });
    await hydrateDiagrams(root, { theme: LIGHT });
    expect([...observed]).toEqual([pre]);
    root.innerHTML = placeholder("vega-lite", CHART);
    await hydrateDiagrams(root, { theme: LIGHT });
    expect([...observed]).toEqual([root.querySelector("pre")]);
    expect(observed.has(pre)).toBe(false);
  });

  it("does not watch a diagram, which ignores width", async () => {
    const root = mountHtml(placeholder("mermaid", "flowchart LR\nhello"));
    await hydrateDiagrams(root, { theme: LIGHT });
    expect(observed.size).toBe(0);
  });
});

describe("redrawDiagrams", () => {
  it("draws every hydrated block again in a new theme, keeping one toolbar", async () => {
    const root = mountHtml(placeholder("mermaid", "flowchart LR\nhello"));
    await hydrateDiagrams(root, { theme: LIGHT });
    const before = root.querySelector(".diagram-view > svg")!.id;
    await redrawDiagrams(root, { theme: DARK });
    expect(renderSvg).toHaveBeenCalledTimes(2);
    expect(renderSvg.mock.calls[1]![1]).toMatchObject({ dark: true });
    expect(root.querySelectorAll(".diagram-view")).toHaveLength(1);
    expect(root.querySelector(".diagram-view > svg")!.id).not.toBe(before);
    expect(root.querySelectorAll(".diagram-actions")).toHaveLength(1);
  });

  it("keeps the options a block was hydrated with, so a new theme changes nothing else", async () => {
    // Present but never reporting: a block left to wait for the viewport would stay pending.
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    const onDrawn = vi.fn();
    const readSource = vi.fn((code: Element | null) => (code?.textContent ?? "").replace("[[x]]", ""));
    const root = mountHtml(placeholder("mermaid", "flowchart LR\n  A[[x]]"));
    await hydrateDiagrams(root, { theme: LIGHT, lazy: false, toolbar: false, readSource, onDrawn });
    await redrawDiagrams(root, { theme: DARK });
    const pre = root.querySelector("pre")!;
    // lazy: false is kept, so the redraw was waited for.
    expect(pre.dataset.diagramState).toBe("rendered");
    expect(renderSvg).toHaveBeenCalledTimes(2);
    expect(renderSvg.mock.calls[1]![0]).toBe("flowchart LR\n  A");
    expect(renderSvg.mock.calls[1]![1]).toMatchObject({ dark: true });
    expect(diagramSourceOf(pre)).toBe("flowchart LR\n  A");
    expect(readSource).toHaveBeenCalledTimes(2);
    expect(root.querySelector(".diagram-actions")).toBeNull();
    expect(onDrawn).toHaveBeenCalledTimes(2);
    // With no options at all, every earlier one stays, the theme included.
    await redrawDiagrams(root);
    expect(renderSvg).toHaveBeenCalledTimes(2);
    expect(root.querySelector(".diagram-actions")).toBeNull();
    expect(onDrawn).toHaveBeenCalledTimes(3);
  });

  it("replaces only the options a redraw gives, and an undefined one gives nothing", async () => {
    const first = vi.fn();
    const second = vi.fn();
    const root = mountHtml(placeholder("mermaid", "flowchart LR\nhello"));
    await hydrateDiagrams(root, { theme: LIGHT, toolbar: false, onDrawn: first });
    await redrawDiagrams(root, { theme: DARK, onDrawn: second, toolbar: undefined });
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
    expect(root.querySelector(".diagram-actions")).toBeNull();
    expect(renderSvg.mock.calls[1]![1]).toMatchObject({ dark: true });
  });

  it("hydrates a block that was never hydrated with the redraw's own options", async () => {
    const root = mountHtml(placeholder("mermaid", "flowchart LR\none"));
    await hydrateDiagrams(root, { theme: LIGHT, toolbar: false });
    root.insertAdjacentHTML("beforeend", placeholder("mermaid", "flowchart LR\ntwo"));
    await redrawDiagrams(root, { theme: DARK });
    const [one, two] = Array.from(root.querySelectorAll("pre"));
    expect(one!.querySelector(".diagram-actions")).toBeNull();
    expect(two!.dataset.diagramState).toBe("rendered");
    expect(two!.querySelector(".diagram-actions")).not.toBeNull();
  });

  it("lets only the newest draw of a block land", async () => {
    let release: (value: string) => void = () => undefined;
    renderSvg.mockImplementationOnce((_source: string, _theme: unknown, id: string) => new Promise((resolve) => (release = () => resolve(svgFor(id, "slow")))));
    const root = mountHtml(placeholder("mermaid", "flowchart LR\nhello"));
    const first = hydrateDiagrams(root, { theme: LIGHT });
    const second = redrawDiagrams(root, { theme: DARK });
    await vi.waitFor(() => expect(renderSvg).toHaveBeenCalledTimes(1));
    release("");
    await Promise.all([first, second]);
    expect(root.querySelectorAll(".diagram-view")).toHaveLength(1);
    expect(root.querySelector(".diagram-view text")!.textContent).toBe("hello");
  });
});

describe("a font face that is read only on a later try", () => {
  const WOFF2 = new Uint8Array([0x77, 0x4f, 0x46, 0x32, 1, 2, 3, 4]);

  afterEach(() => {
    delete (document as unknown as { fonts?: unknown }).fonts;
    configureDiagrams({ font: null });
  });

  it("is not behind a drawing put back from the cache: the page and a redraw both draw again", async () => {
    let online = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        if (!online) throw new TypeError("Failed to fetch");
        return new Response(WOFF2);
      }),
    );
    vi.stubGlobal(
      "FontFace",
      class {
        async load() {
          return this;
        }
      },
    );
    Object.defineProperty(document, "fonts", { configurable: true, value: { add: () => undefined } });
    configureDiagrams({ font: { family: "Example Sans", faces: [{ source: "/fonts/latin.woff2" }] } });

    // Drawn while the face cannot be read: laid out in the fallback font.
    const root = mountHtml(placeholder("mermaid", "flowchart LR\nearly"));
    await hydrateDiagrams(root, { theme: LIGHT, lazy: false });
    expect(renderSvg).toHaveBeenCalledTimes(1);

    // A later block tries the face again, and it is read.
    online = true;
    await hydrateDiagrams(mountHtml(placeholder("mermaid", "flowchart LR\nlater")), { theme: LIGHT, lazy: false });
    expect(renderSvg).toHaveBeenCalledTimes(2);

    // The same fence rendered anew is drawn again, not given the fallback layout.
    const fresh = mountHtml(placeholder("mermaid", "flowchart LR\nearly"));
    await hydrateDiagrams(fresh, { theme: LIGHT, lazy: false });
    expect(renderSvg).toHaveBeenCalledTimes(3);
    expect(fresh.querySelector("pre")!.dataset.diagramState).toBe("rendered");

    // And so is the block that was already on the page, when the host draws it again.
    const stale = diagramResultOf(root.querySelector("pre")!);
    await redrawDiagrams(root, { lazy: false });
    expect(diagramResultOf(root.querySelector("pre")!)).not.toBe(stale);
    expect(diagramResultOf(root.querySelector("pre")!)).toBe(diagramResultOf(fresh.querySelector("pre")!));
    expect(renderSvg).toHaveBeenCalledTimes(3);
  });
});

describe("the real wireframe library, from placeholder to page", () => {
  it("draws a wireframe and keeps a hostile label as text", async () => {
    const source = 'screen "<script>alert(1)</script>"\n  h1 "<img src=x onerror=alert(1)>"\n  button "Go" primary\n';
    const root = mountHtml(placeholder("wirelith", source));
    await hydrateDiagrams(root, { theme: LIGHT });
    const pre = root.querySelector("pre")!;
    expect(pre.dataset.diagramState).toBe("rendered");
    expect(pre.querySelector(".diagram-view")!.getAttribute("aria-label")).toBe("Wirelith wireframe");
    expect(pre.querySelector(".diagram-view script, .diagram-view img, .diagram-view foreignObject")).toBeNull();
    expect(pre.querySelector(".diagram-view")!.textContent).toContain("<img src=x onerror=alert(1)>");
  });
});
