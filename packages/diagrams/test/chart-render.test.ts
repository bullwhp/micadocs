// SPDX-License-Identifier: MIT
// @vitest-environment jsdom
// The real charting libraries, with no mock: every good chart in the shared
// policy fixture draws while `Function` and `eval` are replaced by functions
// that throw, which is the no-eval guarantee; and what the sanitizer keeps of
// a chart's SVG is exactly what it should.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { chartConfig, withContainerWidth, withParsedInlineText } from "../src/chart.js";
import { checkChartSource } from "../src/chart-policy.js";
import { drawChart, lockedLoader } from "../src/chart-render.js";
import { sanitizeDiagramSvg } from "../src/sanitize-svg.js";
import { LIGHT, readFixture } from "./helpers.js";

interface PolicyCase {
  name: string;
  source: string;
  rows?: number;
  datasets_rows?: Record<string, number>;
}

const good = readFixture<{ good: PolicyCase[] }>("chart-policy.json").good;

const THEME = LIGHT;

function specOf(testCase: PolicyCase): Record<string, unknown> {
  const parsed = JSON.parse(testCase.source) as Record<string, unknown>;
  if (testCase.rows !== undefined) {
    parsed.data = { values: Array.from({ length: testCase.rows }, (_, i) => ({ a: i, b: i })) };
  }
  const checked = checkChartSource(JSON.stringify(parsed));
  if (!checked.ok) throw new Error(`fixture ${testCase.name} no longer passes the policy`);
  return withContainerWidth(withParsedInlineText(checked.spec), 600);
}

describe("drawing with no eval", () => {
  const original = { Function: globalThis.Function, eval: globalThis.eval };

  beforeEach(() => {
    const refuse = function () {
      throw new Error("eval is not allowed");
    } as unknown as FunctionConstructor;
    globalThis.Function = refuse;
    globalThis.eval = refuse as unknown as typeof eval;
  });
  afterEach(() => {
    globalThis.Function = original.Function;
    globalThis.eval = original.eval;
  });

  it("really is stubbed", () => {
    expect(() => new Function("return 1")).toThrow("eval is not allowed");
    expect(() => globalThis.eval("1")).toThrow("eval is not allowed");
  });

  it("draws a spec that carries __proto__ keys as if they were not there, and leaves every prototype alone", async () => {
    const source =
      '{"__proto__": {"title": "planted"}, "data": {"__proto__": {"url": 1}, "values": [{"__proto__": {"b": 9}, "k": "A", "b": 3}, {"k": "B", "b": 5}]}, ' +
      '"mark": {"type": "bar", "__proto__": {"cursor": "pointer"}}, "encoding": {"x": {"field": "k", "type": "nominal"}, "y": {"field": "b", "type": "quantitative"}}}';
    // The policy reads the keys under `__proto__` like any others, so this one is refused for its `url`.
    expect(checkChartSource(source)).toMatchObject({ ok: false, violation: { code: "url" } });
    const checked = checkChartSource(source.replace('"url"', '"other"'));
    if (!checked.ok) throw new Error(checked.violation.message);
    const drawn = await drawChart(withContainerWidth(withParsedInlineText(checked.spec), 600), chartConfig(THEME));
    expect(drawn.svg).toMatch(/^<svg[\s>]/);
    expect(drawn.svg).not.toContain("cursor");
    expect(drawn.svg).not.toContain("planted");
    expect(Object.keys(Object.prototype)).toEqual([]);
    expect(({} as { title?: unknown }).title).toBeUndefined();
  });

  it.each(good)("draws $name", async (testCase) => {
    const drawn = await drawChart(specOf(testCase), chartConfig(THEME));
    expect(drawn.svg).toMatch(/^<svg[\s>]/);
    expect(drawn.width).toBeGreaterThan(0);
  });

  // Beyond the policy fixture: the transforms and encodings authors reach
  // for, each a different code path that might build a function from a string.
  const rows = Array.from({ length: 40 }, (_, i) => ({
    day: `2026-01-${String((i % 28) + 1).padStart(2, "0")}`,
    team: ["a", "b", "c"][i % 3],
    n: (i * 7) % 23,
    m: (i * 3) % 11,
  }));
  const EXTRAS: Array<[string, Record<string, unknown>]> = [
    ["aggregate, sort and a tooltip channel", { mark: "bar", encoding: { x: { field: "team", sort: "-y" }, y: { aggregate: "sum", field: "n" }, tooltip: [{ field: "team" }, { aggregate: "mean", field: "n" }] } }],
    ["bin and count", { mark: "bar", encoding: { x: { bin: { maxbins: 10 }, field: "n" }, y: { aggregate: "count" } } }],
    ["timeUnit on a parsed date", { mark: "line", encoding: { x: { timeUnit: "yearmonthdate", field: "day", type: "temporal" }, y: { field: "n", aggregate: "max" }, color: { field: "team" } } }],
    ["fold, window and joinaggregate", { transform: [{ fold: ["n", "m"], as: ["k", "v"] }, { window: [{ op: "rank", as: "r" }], groupby: ["k"] }, { joinaggregate: [{ op: "sum", field: "v", as: "t" }], groupby: ["k"] }, { calculate: "datum.v / datum.t", as: "share" }], mark: "point", encoding: { x: { field: "r", type: "quantitative" }, y: { field: "share", type: "quantitative" }, color: { field: "k" } } }],
    ["stacked, normalized area with impute", { mark: "area", transform: [{ impute: "n", key: "day", groupby: ["team"], value: 0 }], encoding: { x: { field: "day", type: "ordinal" }, y: { field: "n", type: "quantitative", stack: "normalize" }, color: { field: "team" } } }],
    ["regression and loess layers", { layer: [{ mark: "point", encoding: { x: { field: "n", type: "quantitative" }, y: { field: "m", type: "quantitative" } } }, { mark: "line", transform: [{ regression: "m", on: "n" }], encoding: { x: { field: "n", type: "quantitative" }, y: { field: "m", type: "quantitative" } } }, { mark: "line", transform: [{ loess: "m", on: "n" }], encoding: { x: { field: "n", type: "quantitative" }, y: { field: "m", type: "quantitative" } } }] }],
    ["density and quantile", { transform: [{ density: "n", groupby: ["team"] }], mark: "line", encoding: { x: { field: "value", type: "quantitative" }, y: { field: "density", type: "quantitative" }, color: { field: "team" } } }],
    ["pivot, filter expressions and a text mark with a format", { transform: [{ pivot: "team", value: "n", groupby: ["day"], op: "sum" }, { filter: { field: "a", gt: 1 } }, { filter: "isValid(datum.b) && datum.b !== null" }], mark: { type: "text", align: "left" }, encoding: { y: { field: "day" }, text: { field: "a", format: ".1%" } } }],
    ["arc (pie) with a theta encoding and a legend", { mark: { type: "arc", innerRadius: 30 }, encoding: { theta: { aggregate: "sum", field: "n" }, color: { field: "team", legend: { orient: "bottom" } } } }],
    ["a heatmap with a sequential scheme", { mark: "rect", encoding: { x: { field: "team" }, y: { field: "m", type: "ordinal" }, color: { aggregate: "sum", field: "n", scale: { scheme: "blues" } } } }],
  ];

  it.each(EXTRAS)("draws %s", async (_name, encoding) => {
    const spec = { data: { values: rows }, width: 400, ...encoding };
    expect(checkChartSource(JSON.stringify(spec)).ok).toBe(true);
    const drawn = await drawChart(spec, chartConfig(THEME));
    expect(drawn.svg).toMatch(/^<svg[\s>]/);
  });
});

describe("the locked loader", () => {
  it.each(["load", "sanitize", "http", "file"] as const)("%s refuses", async (method) => {
    const locked = lockedLoader() as unknown as Record<string, (uri: string) => Promise<unknown>>;
    await expect(locked[method]!("https://evil.example/data.csv")).rejects.toThrow("Charts load nothing");
  });

  it("a url that slipped past the policy still loads nothing", async () => {
    const spec = { data: { url: "https://evil.example/data.json" }, mark: "bar", encoding: { x: { field: "a", type: "nominal" } } };
    const drawn = await drawChart(spec, chartConfig(THEME));
    // The refused load is logged and an empty chart is drawn: nothing came back from anywhere.
    expect(drawn.svg).not.toContain("evil.example");
  });
});

describe("what the sanitizer keeps of a chart's SVG", () => {
  /** Every element and attribute name in a markup string, parsed as SVG. */
  function inventory(markup: string): { tags: Set<string>; attrs: Set<string> } {
    const doc = new DOMParser().parseFromString(markup, "image/svg+xml");
    const tags = new Set<string>();
    const attrs = new Set<string>();
    for (const el of [doc.documentElement, ...Array.from(doc.documentElement.querySelectorAll("*"))]) {
      tags.add(el.localName);
      for (const attr of Array.from(el.attributes)) attrs.add(attr.name);
    }
    return { tags, attrs };
  }

  it("keeps every element and attribute a chart draws with, and drops only the inert ones", async () => {
    const dropped = { tags: new Set<string>(), attrs: new Set<string>() };
    for (const testCase of good) {
      const { svg } = await drawChart(specOf(testCase), chartConfig(THEME));
      const clean = sanitizeDiagramSvg(svg, "chart-test");
      expect(clean).not.toBeNull();
      const before = inventory(svg);
      const after = inventory(new XMLSerializer().serializeToString(clean!.svg));
      for (const tag of before.tags) if (!after.tags.has(tag)) dropped.tags.add(tag);
      for (const attr of before.attrs) if (!after.attrs.has(attr)) dropped.attrs.add(attr);
    }
    expect([...dropped.tags].sort()).toEqual([]);
    // The closed sets need NO addition for charts. What they drop draws
    // nothing: `pointer-events` (hit testing, which a static image has none
    // of), the library's own `role="graphics-*"` (the block around the chart
    // carries role="img" and the label) and the `xmlns:xlink` declaration. A
    // new name here means a chart draws with something the sanitizer
    // removes: look before adding it.
    expect([...dropped.attrs].sort()).toEqual(["pointer-events", "role", "xmlns:xlink"]);
  });
});
