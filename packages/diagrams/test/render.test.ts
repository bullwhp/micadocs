// SPDX-License-Identifier: MIT
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DiagramSyntaxError, DiagramTransientError } from "../src/registry.js";
import { configureDiagrams } from "../src/settings.js";

const renderSvg = vi.hoisted(() => vi.fn());
vi.mock("../src/mermaid.js", () => ({ mermaidRenderer: { renderSvg } }));
const drawChart = vi.hoisted(() => vi.fn());
const chartDrawing = (id: string, options?: { width?: number }) => ({
  svg: `<svg xmlns="http://www.w3.org/2000/svg" id="${id}" width="${options?.width ?? 400}" height="210"><text>chart</text></svg>`,
  label: "A chart",
});
vi.mock("../src/chart.js", () => ({ vegaLiteRenderer: { renderSvg: drawChart } }));

const { checkedDiagramTheme, clearDiagramCache, instantiateDiagram, lastDrawnHeight, peekDiagram, PRINT_DIAGRAM_THEME, renderDiagram, standaloneDiagramSvg } =
  await import("../src/render.js");

const THEME = PRINT_DIAGRAM_THEME;

function svgFor(id: string, label: string): string {
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" id="${id}" width="120" height="40" viewBox="0 0 120 40">` +
    `<style>#${id} .label { fill: #333; } #${id} path { marker-end: url(#${id}_arrow); }</style>` +
    `<defs><marker id="${id}_arrow"><path d="M0 0L5 5"/></marker></defs>` +
    `<path d="M0 0L10 10" marker-end="url(#${id}_arrow)"/><text class="label">${label}</text></svg>`
  );
}

beforeEach(() => {
  clearDiagramCache();
  drawChart.mockReset();
  drawChart.mockImplementation(async (_source: string, _theme: unknown, id: string, options?: { width?: number }) => chartDrawing(id, options));
  renderSvg.mockReset();
  renderSvg.mockImplementation(async (source: string, _theme: unknown, id: string) => svgFor(id, source.split("\n")[1] ?? "x"));
});

describe("renderDiagram", () => {
  it("renders, sanitizes and caches by source + theme: an unrelated re-render costs nothing", async () => {
    const first = await renderDiagram("mermaid", "flowchart LR\nhello", THEME);
    expect(first.ok).toBe(true);
    expect(renderSvg).toHaveBeenCalledTimes(1);
    const again = await renderDiagram("mermaid", "\nflowchart LR\nhello\n\n", THEME);
    expect(again).toBe(first);
    expect(renderSvg).toHaveBeenCalledTimes(1);
    expect(peekDiagram("mermaid", "flowchart LR\nhello", THEME)).toBe(first);
    await renderDiagram("mermaid", "flowchart LR\nhello", { ...THEME, dark: true });
    expect(renderSvg).toHaveBeenCalledTimes(2);
  });

  it("reports a syntax error with its line, and caches it too", async () => {
    renderSvg.mockRejectedValueOnce(new DiagramSyntaxError("Parse error: unexpected '-'", 3));
    const result = await renderDiagram("mermaid", "flowchart LR\nA -->", THEME);
    expect(result).toEqual({ ok: false, lang: "mermaid", message: "Parse error: unexpected '-'", line: 3 });
    expect(peekDiagram("mermaid", "flowchart LR\nA -->", THEME)).toBe(result);
  });

  it("refuses an empty or oversized source without rendering", async () => {
    expect((await renderDiagram("mermaid", "   \n", THEME)).ok).toBe(false);
    expect((await renderDiagram("mermaid", `flowchart LR\n${"A-->B\n".repeat(10_000)}`, THEME)).ok).toBe(false);
    expect(renderSvg).not.toHaveBeenCalled();
  });

  it("never hands out renderer markup unsanitized", async () => {
    renderSvg.mockImplementationOnce(
      async (_s: string, _t: unknown, id: string) =>
        `<svg xmlns="http://www.w3.org/2000/svg" id="${id}" width="10" height="10"><script>window.__pwned=1</script><a href="javascript:x"><text>t</text></a></svg>`,
    );
    const result = await renderDiagram("mermaid", "flowchart LR\nx", THEME);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.svg.querySelector("script, a")).toBeNull();
  });

  it("renders one diagram at a time (Mermaid's configuration is global)", async () => {
    let active = 0;
    let maxActive = 0;
    renderSvg.mockImplementation(async (source: string, _t: unknown, id: string) => {
      active++;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active--;
      return svgFor(id, source);
    });
    await Promise.all(["a", "b", "c"].map((name) => renderDiagram("mermaid", `flowchart LR\n${name}`, THEME)));
    expect(maxActive).toBe(1);
  });
});

describe("the theme a host passes", () => {
  it("reaches a renderer only as plain colours; anything else becomes the built-in value", async () => {
    const hostile = {
      dark: false,
      background: "url(https://evil.example/bg)",
      surface: "red; } body { display: none",
      subtle: "expression(alert(1))",
      text: "</style><script>alert(1)</script>",
      border: "rgb(10, 20, 30)",
      primary: "#123abc",
    };
    expect(checkedDiagramTheme(hostile)).toEqual({ ...PRINT_DIAGRAM_THEME, border: "rgb(10, 20, 30)", primary: "#123abc" });
    const result = await renderDiagram("mermaid", "flowchart LR\nthemed", hostile);
    expect(renderSvg.mock.calls[0]![1]).toEqual(checkedDiagramTheme(hostile));
    if (!result.ok) throw new Error("expected a drawing");
    expect(result.background).toBe("#ffffff");
    const standalone = await standaloneDiagramSvg(result);
    expect(standalone).not.toContain("evil.example");
    expect(standalone).not.toContain("script");
  });
});

describe("a chart that ran out of time", () => {
  it("shows its error but is never cached, so the next draw tries again", async () => {
    drawChart.mockRejectedValueOnce(new DiagramTransientError("Chart: took longer than 3 s to draw, so it was stopped."));
    const first = await renderDiagram("vega-lite", '{"mark": "bar"}', THEME, { width: 640 });
    expect(first).toMatchObject({ ok: false, message: "Chart: took longer than 3 s to draw, so it was stopped.", transient: true });
    expect(peekDiagram("vega-lite", '{"mark": "bar"}', THEME, { width: 640 })).toBeUndefined();
    const again = await renderDiagram("vega-lite", '{"mark": "bar"}', THEME, { width: 640 });
    expect(again.ok).toBe(true);
    expect(drawChart).toHaveBeenCalledTimes(2);
  });

  it("a spec error is still cached: it fails the same way every time", async () => {
    drawChart.mockRejectedValueOnce(new DiagramSyntaxError("Chart: bad", null));
    const first = await renderDiagram("vega-lite", '{"mark": "nope"}', THEME, { width: 640 });
    expect(first.ok).toBe(false);
    expect(peekDiagram("vega-lite", '{"mark": "nope"}', THEME, { width: 640 })).toBe(first);
  });
});

describe("a font face that could not be read at first", () => {
  // jsdom has neither FontFace nor document.fonts, so both are stood in for.
  const WOFF2 = new Uint8Array([0x77, 0x4f, 0x46, 0x32, 1, 2, 3, 4]);
  let online: boolean;
  let added: number;

  beforeEach(() => {
    online = false;
    added = 0;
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
    Object.defineProperty(document, "fonts", { configurable: true, value: { add: () => added++ } });
    configureDiagrams({ font: { family: "Example Sans", faces: [{ source: "/fonts/latin.woff2" }] } });
  });
  afterEach(() => {
    delete (document as unknown as { fonts?: unknown }).fonts;
    vi.unstubAllGlobals();
    configureDiagrams({ font: null });
  });

  it("is not the font of a cached drawing: once the face is in, a drawing laid out without it is drawn again", async () => {
    const first = await renderDiagram("mermaid", "flowchart LR\nearly", THEME);
    expect(first.ok).toBe(true);
    expect(added).toBe(0);
    // While the face is still missing, the drawing made without it is the right one to reuse.
    expect(peekDiagram("mermaid", "flowchart LR\nearly", THEME)).toBe(first);
    expect(await renderDiagram("mermaid", "flowchart LR\nearly", THEME)).toBe(first);
    expect(renderSvg).toHaveBeenCalledTimes(1);

    // Another drawing tries the face again, and this time it is read.
    online = true;
    const other = await renderDiagram("mermaid", "flowchart LR\nlater", THEME);
    expect(added).toBe(1);
    expect(renderSvg).toHaveBeenCalledTimes(2);

    // The early drawing was measured in the fallback font. It is not handed out again.
    expect(peekDiagram("mermaid", "flowchart LR\nearly", THEME)).toBeUndefined();
    expect(lastDrawnHeight("mermaid", "flowchart LR\nearly", THEME)).toBeUndefined();
    const again = await renderDiagram("mermaid", "flowchart LR\nearly", THEME);
    expect(again).not.toBe(first);
    expect(again.ok).toBe(true);
    expect(renderSvg).toHaveBeenCalledTimes(3);

    // What was laid out with the face stays cached: the one drawn as the face arrived, and the one drawn again.
    expect(peekDiagram("mermaid", "flowchart LR\nlater", THEME)).toBe(other);
    expect(await renderDiagram("mermaid", "flowchart LR\nearly", THEME)).toBe(again);
    expect(renderSvg).toHaveBeenCalledTimes(3);
  });

  it("holds for a chart at its width too", async () => {
    const first = await renderDiagram("vega-lite", '{"mark": "bar"}', THEME, { width: 640 });
    online = true;
    await renderDiagram("mermaid", "flowchart LR\nlater", THEME);
    expect(peekDiagram("vega-lite", '{"mark": "bar"}', THEME, { width: 640 })).toBeUndefined();
    expect(await renderDiagram("vega-lite", '{"mark": "bar"}', THEME, { width: 640 })).not.toBe(first);
    expect(drawChart).toHaveBeenCalledTimes(2);
  });

  it("changes nothing when every face is read the first time", async () => {
    online = true;
    const first = await renderDiagram("mermaid", "flowchart LR\nearly", THEME);
    await renderDiagram("mermaid", "flowchart LR\nlater", THEME);
    expect(await renderDiagram("mermaid", "flowchart LR\nearly", THEME)).toBe(first);
    expect(renderSvg).toHaveBeenCalledTimes(2);
    expect(added).toBe(1);
  });
});

describe("the height an editor reserves for a block", () => {
  it("is a chart's last drawn height, though the chart is cached per width bucket", async () => {
    expect(lastDrawnHeight("vega-lite", '{"mark": "bar"}', THEME)).toBeUndefined();
    const drawn = await renderDiagram("vega-lite", '{"mark": "bar"}', THEME, { width: 640 });
    expect(drawn.ok && drawn.height).toBe(210);
    expect(lastDrawnHeight("vega-lite", '{"mark": "bar"}', THEME)).toBe(210);
  });

  it("is still a Mermaid diagram's drawn height", async () => {
    await renderDiagram("mermaid", "flowchart LR\nhello", THEME);
    expect(lastDrawnHeight("mermaid", "flowchart LR\nhello", THEME)).toBe(40);
  });
});

describe("instantiateDiagram", () => {
  it("gives every copy fresh ids, and moves every reference with them", async () => {
    const result = await renderDiagram("mermaid", "flowchart LR\nhello", THEME);
    if (!result.ok) throw new Error("expected a drawing");
    const a = instantiateDiagram(result);
    const b = instantiateDiagram(result);
    expect(a.id).not.toBe(b.id);
    expect(a.id).not.toBe(result.svg.id);
    const marker = a.querySelector("marker")!.id;
    expect(a.querySelector("path[marker-end]")!.getAttribute("marker-end")).toBe(`url(#${marker})`);
    const css = a.querySelector("style")!.textContent!;
    expect(css).toContain(`#${a.id} `);
    expect(css).toMatch(new RegExp(`url\\("?#${marker}"?\\)`));
    expect(css).not.toContain(`#${result.svg.id} `);
    // The cached original is untouched.
    expect(result.svg.querySelector("marker")!.id).not.toBe(marker);
  });
});
