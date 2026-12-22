// SPDX-License-Identifier: MIT
// @vitest-environment jsdom
// The chart renderer's page half and the pieces around it: the cache key with
// its width bucket, the worker's time limit, and the data dialog built with
// textContent only.
import { afterEach, describe, expect, it, vi } from "vitest";
import { chartConfig, chartLabel, chartTable, CHART_TIMEOUT_MS, vegaLiteRenderer, withContainerWidth, withParsedInlineText } from "../src/chart.js";
import { openChartDataDialog } from "../src/chart-data.js";
import { parseCsv } from "../src/csv.js";
import { ensureDiagramFont, workerFontFaces } from "../src/font.js";
import { DiagramSyntaxError, DiagramTransientError } from "../src/registry.js";
import { diagramCacheKey, diagramWidthBucket, WIDTH_BUCKET } from "../src/render.js";
import { configureDiagrams } from "../src/settings.js";
import { DARK as THEME } from "./helpers.js";

const WOFF2 = new Uint8Array([0x77, 0x4f, 0x46, 0x32, 1, 2, 3, 4]);

afterEach(() => {
  configureDiagrams({ font: null, chartWorker: null });
});

describe("cache keys", () => {
  it("bucket a chart by width and ignore width for a diagram", () => {
    expect(diagramWidthBucket("vega-lite", { width: 655 })).toBe(640);
    expect(diagramWidthBucket("vega-lite", { width: 679 })).toBe(640);
    expect(diagramWidthBucket("vega-lite", { width: 680 })).toBe(680);
    expect(diagramWidthBucket("vega-lite", { width: 50 })).toBe(WIDTH_BUCKET * 5);
    expect(diagramWidthBucket("vega-lite", {})).toBe(0);
    expect(diagramWidthBucket("mermaid", { width: 655 })).toBe(0);
  });

  it("differ by source, theme and bucket, and an edit elsewhere changes none of them", () => {
    const light = { ...THEME, dark: false, background: "#fff" };
    const key = diagramCacheKey("vega-lite", '{"mark":"bar"}', THEME, 640);
    expect(diagramCacheKey("vega-lite", '{"mark":"bar"}', THEME, 640)).toBe(key);
    expect(diagramCacheKey("vega-lite", '{"mark":"bar"}', THEME, 680)).not.toBe(key);
    expect(diagramCacheKey("vega-lite", '{"mark":"bar"}', light, 640)).not.toBe(key);
    expect(diagramCacheKey("vega-lite", '{"mark":"line"}', THEME, 640)).not.toBe(key);
    expect(diagramCacheKey("mermaid", '{"mark":"bar"}', THEME, 640)).not.toBe(key);
  });
});

describe("preparing a spec", () => {
  it("fills the block when the spec has no width or asks for the container, and never overrides a number", () => {
    expect(withContainerWidth({ mark: "bar" }, 600)).toMatchObject({ width: 600, autosize: { type: "fit-x", contains: "padding" } });
    expect(withContainerWidth({ mark: "bar", width: "container" }, 600)).toMatchObject({ width: 600 });
    expect(withContainerWidth({ mark: "bar", width: 300 }, 600)).toMatchObject({ width: 300 });
    expect(withContainerWidth({ mark: "bar", autosize: "none" }, 600)).toMatchObject({ width: 600, autosize: "none" });
    expect(withContainerWidth({ facet: { column: { field: "g" } }, spec: { mark: "bar" } }, 600)).not.toHaveProperty("width");
    expect(withContainerWidth({ mark: "bar" }, undefined)).not.toHaveProperty("width");
  });

  it("parses inline CSV and TSV into rows, so the charting library never parses text", () => {
    const spec = withParsedInlineText({
      data: { values: 'a,b\n1,"x, y"\n2,z\n', format: { type: "csv", parse: { a: "number" } } },
      layer: [{ data: { values: "k\tv\nq\t3", format: { type: "tsv" } }, mark: "bar" }],
    });
    expect(spec.data).toEqual({ values: [{ a: "1", b: "x, y" }, { a: "2", b: "z" }], format: { parse: { a: "number" } } });
    expect((spec.layer as Array<{ data: unknown }>)[0]!.data).toEqual({ values: [{ k: "q", v: "3" }], format: {} });
  });

  it("reads CSV with quotes, doubled quotes, CRLF and no final line break", () => {
    expect(parseCsv('a,b\r\n"say ""hi""",2\r\n,\r\nlast,row')).toEqual([["a", "b"], ['say "hi"', "2"], ["", ""], ["last", "row"]]);
    expect(parseCsv("")).toEqual([]);
    expect(parseCsv('"multi\nline",x\n')).toEqual([["multi\nline", "x"]]);
  });

  it("copies a spec without letting a __proto__ key replace a prototype, and keeps columns with other odd names", () => {
    // JSON.parse makes `__proto__` an own key, so a spec can carry one at any depth.
    const spec = JSON.parse(
      '{"__proto__": {"planted": 1}, "mark": {"type": "bar", "__proto__": {"tooltip": true}}, ' +
        '"data": {"__proto__": {"values": "a\\n1"}, "values": [{"__proto__": {"x": 1}, "constructor": "Ferrari", "prototype": 2, "n": 1}]}, ' +
        '"datasets": {"__proto__": [{"a": 1}], "d": [{"__proto__": {"y": 1}, "a": 1}]}}',
    ) as Record<string, unknown>;
    const out = withParsedInlineText(spec);
    const seen: object[] = [];
    const each = (node: unknown): void => {
      if (typeof node !== "object" || node === null) return;
      seen.push(node);
      for (const value of Object.values(node)) each(value);
    };
    each(out);
    expect(seen.length).toBeGreaterThan(6);
    for (const node of seen) {
      expect(Object.getPrototypeOf(node)).toBe(Array.isArray(node) ? Array.prototype : Object.prototype);
      expect(Object.hasOwn(node, "__proto__")).toBe(false);
    }
    expect((out as { planted?: unknown }).planted).toBeUndefined();
    expect((out.mark as { tooltip?: unknown }).tooltip).toBeUndefined();
    expect(out.data).toEqual({ values: [{ constructor: "Ferrari", prototype: 2, n: 1 }] });
    expect(out.datasets).toEqual({ d: [{ a: 1 }] });
    expect(({} as { planted?: unknown }).planted).toBeUndefined();
    expect(Object.keys(Object.prototype)).toEqual([]);
  });

  it("refuses inline text in any other format rather than hand it to a parser", () => {
    expect(() => withParsedInlineText({ data: { values: '{"a":1}', format: { type: "json" } } })).toThrow(DiagramSyntaxError);
  });

  it("takes the accessible name from the description, then the title", () => {
    expect(chartLabel({ description: "D", title: "T" })).toBe("D");
    expect(chartLabel({ title: { text: ["Two", "lines"] } })).toBe("Two lines");
    expect(chartLabel({ title: "T" })).toBe("T");
    expect(chartLabel({})).toBe("Chart");
  });

  it("finds the inline data the data dialog shows", () => {
    expect(chartTable({ data: { values: [{ a: 1, b: { c: 2 } }, { a: 2, d: null }] } })).toEqual({
      columns: ["a", "b", "d"],
      rows: [["1", '{"c":2}', ""], ["2", "", ""]],
    });
    expect(chartTable({ datasets: { x: [{ q: 1 }], y: [{ r: 2 }] }, data: { name: "y" } })).toEqual({ columns: ["r"], rows: [["2"]] });
    expect(chartTable({ data: { sequence: { start: 0, stop: 3 } } })).toBeNull();
  });

  it("draws in the page's theme, leaving the spec's own config to win", () => {
    const config = chartConfig(THEME);
    expect(config).toMatchObject({
      background: THEME.background,
      mark: { color: THEME.primary },
      axis: { labelColor: THEME.text, gridColor: THEME.border },
    });
    expect((config.range as { category: string[] }).category[0]).toBe(THEME.primary);
    expect(JSON.stringify(config)).not.toMatch(/url\(|https?:/);
  });

  it("names the host's font first when there is one, and only system fonts when there is none", () => {
    expect(chartConfig(THEME).font).toBe("system-ui, sans-serif");
    configureDiagrams({ font: { family: "Example Sans", faces: [{ source: WOFF2 }] } });
    expect(chartConfig(THEME).font).toBe('"Example Sans", system-ui, sans-serif');
  });
});

/** A stand-in worker that answers the fonts message and nothing else, ever. */
function silentWorkers() {
  const terminated: number[] = [];
  const fontMessages: unknown[] = [];
  let created = 0;
  class SilentWorker {
    private readonly n = ++created;
    private listeners = new Set<(event: MessageEvent) => void>();

    addEventListener(type: string, listener: (event: MessageEvent) => void) {
      if (type === "message") this.listeners.add(listener);
    }

    removeEventListener(_type: string, listener: (event: MessageEvent) => void) {
      this.listeners.delete(listener);
    }

    postMessage(message: { kind: string }) {
      if (message.kind !== "fonts") return;
      fontMessages.push(message);
      queueMicrotask(() => {
        for (const listener of [...this.listeners]) listener({ data: { kind: "fonts", ok: true } } as MessageEvent);
      });
    }

    terminate() {
      terminated.push(this.n);
    }
  }
  return { SilentWorker, terminated, fontMessages, created: () => created };
}

/**
 * Stand-in workers that follow a script: whether and how late each one
 * acknowledges the font, and whether it answers a request. Each records the
 * kinds of the messages posted to it.
 */
function scriptedWorkers(script: { answers: boolean; acknowledgesFonts?: boolean; fontDelayMs?: number }) {
  class ScriptedWorker {
    readonly posted: string[] = [];
    /** The font messages this worker was posted. */
    readonly fonts: Array<{ faces: Array<{ weight: string }> }> = [];
    terminated = false;
    private listeners = { message: new Set<(event: MessageEvent) => void>(), error: new Set<(event: Event) => void>() };

    addEventListener(type: "message" | "error", listener: (event: never) => void) {
      this.listeners[type]?.add(listener as never);
    }

    removeEventListener(type: "message" | "error", listener: (event: never) => void) {
      this.listeners[type]?.delete(listener as never);
    }

    private say(data: unknown) {
      if (this.terminated) return;
      for (const listener of [...this.listeners.message]) listener({ data } as MessageEvent);
    }

    postMessage(message: { kind: string; id?: number; faces?: Array<{ weight: string }> }) {
      this.posted.push(message.kind);
      if (message.kind === "fonts") {
        this.fonts.push({ faces: message.faces ?? [] });
        if (script.acknowledgesFonts !== false) setTimeout(() => this.say({ kind: "fonts", ok: true }), script.fontDelayMs ?? 0);
      } else if (script.answers) {
        setTimeout(() => this.say({ kind: "rendered", id: message.id, svg: "<svg/>", width: 10, height: 10 }), 0);
      }
    }

    fail() {
      for (const listener of [...this.listeners.error]) listener(new Event("error"));
    }

    terminate() {
      this.terminated = true;
    }
  }
  const workers: ScriptedWorker[] = [];
  const make = () => {
    const made = new ScriptedWorker();
    workers.push(made);
    return made as unknown as Worker;
  };
  return { workers, make };
}

const SPEC = '{"data": {"values": []}, "mark": "bar"}';

describe("the worker's time limit", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("terminates a worker that does not answer within 3 s and reports it, without hanging", async () => {
    vi.useFakeTimers();
    const { SilentWorker, terminated, fontMessages } = silentWorkers();
    configureDiagrams({ font: { family: "Example Sans", faces: [{ source: WOFF2 }] }, chartWorker: () => new SilentWorker() as unknown as Worker });
    const pending = vegaLiteRenderer.renderSvg(SPEC, THEME, "x");
    const outcome = pending.catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(CHART_TIMEOUT_MS + 10);
    const error = await outcome;
    expect(error).toBeInstanceOf(DiagramSyntaxError);
    expect(error).toBeInstanceOf(DiagramTransientError);
    expect((error as Error).message).toBe("Chart: took longer than 3 s to draw, so it was stopped.");
    expect(terminated).toEqual([1]);
    // The worker was handed the host's font, by value, to measure labels in.
    expect(fontMessages).toHaveLength(1);
    expect(fontMessages[0]).toMatchObject({ kind: "fonts", family: "Example Sans", faces: [{ style: "normal", weight: "400" }] });
  });

  it("starts a fresh worker for the next chart after one was stopped", async () => {
    vi.useFakeTimers();
    const { SilentWorker, terminated, created } = silentWorkers();
    configureDiagrams({ chartWorker: () => new SilentWorker() as unknown as Worker });
    for (const expected of [1, 2]) {
      const outcome = vegaLiteRenderer.renderSvg(SPEC, THEME, "x").catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(CHART_TIMEOUT_MS + 10);
      expect(await outcome).toBeInstanceOf(DiagramTransientError);
      expect(created()).toBe(expected);
    }
    expect(terminated).toEqual([1, 2]);
  });

  it("counts the wait for the host's font: a font that never arrives stops the chart at the limit", async () => {
    vi.useFakeTimers();
    // A font on the page's own origin whose bytes never come.
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => undefined)));
    const { workers, make } = scriptedWorkers({ answers: true });
    configureDiagrams({ font: { family: "Example Sans", faces: [{ source: "/fonts/slow.woff2" }] }, chartWorker: make });
    let outcome: unknown = "waiting";
    void vegaLiteRenderer.renderSvg(SPEC, THEME, "x").then(
      () => (outcome = "drawn"),
      (error: unknown) => (outcome = error),
    );
    await vi.advanceTimersByTimeAsync(CHART_TIMEOUT_MS - 10);
    expect(outcome).toBe("waiting");
    await vi.advanceTimersByTimeAsync(20);
    expect(outcome).toBeInstanceOf(DiagramTransientError);
    expect((outcome as Error).message).toBe("Chart: took longer than 3 s to draw, so it was stopped.");
    expect(workers).toHaveLength(1);
    expect(workers[0]!.terminated).toBe(true);
    expect(workers[0]!.posted).toEqual([]);
  });

  it("counts the wait for a worker to take the font, and never posts a request that was already stopped", async () => {
    vi.useFakeTimers();
    const { workers, make } = scriptedWorkers({ answers: true, acknowledgesFonts: false });
    configureDiagrams({ font: { family: "Example Sans", faces: [{ source: WOFF2 }] }, chartWorker: make });
    const outcome = vegaLiteRenderer.renderSvg(SPEC, THEME, "x").catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(CHART_TIMEOUT_MS + 10);
    expect(await outcome).toBeInstanceOf(DiagramTransientError);
    expect(workers[0]!.terminated).toBe(true);
    // Long after, when the wait for the font has given up by itself, the stopped request still does not go.
    await vi.advanceTimersByTimeAsync(20_000);
    expect(workers[0]!.posted).toEqual(["fonts"]);
    expect(workers).toHaveLength(1);
  });

  it("still hands the worker the font before the request, and draws when both fit the limit", async () => {
    vi.useFakeTimers();
    const { workers, make } = scriptedWorkers({ answers: true, fontDelayMs: 1_000 });
    configureDiagrams({ font: { family: "Example Sans", faces: [{ source: WOFF2 }] }, chartWorker: make });
    const pending = vegaLiteRenderer.renderSvg(SPEC, THEME, "x");
    await vi.advanceTimersByTimeAsync(900);
    expect(workers[0]!.posted).toEqual(["fonts"]);
    await vi.advanceTimersByTimeAsync(200);
    expect(workers[0]!.posted).toEqual(["fonts", "render"]);
    expect(await pending).toMatchObject({ svg: "<svg/>", label: "Chart" });
    expect(workers[0]!.terminated).toBe(false);
    // The worker and its font are kept for the next chart.
    const next = vegaLiteRenderer.renderSvg(SPEC, THEME, "y");
    await vi.advanceTimersByTimeAsync(10);
    await next;
    expect(workers).toHaveLength(1);
    expect(workers[0]!.posted).toEqual(["fonts", "render", "render"]);
  });

  it("replaces a worker that started before a font face could be read, once the page has read it", async () => {
    vi.useFakeTimers();
    let online = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        if (!online) throw new TypeError("Failed to fetch");
        return new Response(WOFF2);
      }),
    );
    // jsdom has neither FontFace nor document.fonts, so both are stood in for.
    vi.stubGlobal(
      "FontFace",
      class {
        async load() {
          return this;
        }
      },
    );
    Object.defineProperty(document, "fonts", { configurable: true, value: { add: () => undefined } });
    try {
      const { workers, make } = scriptedWorkers({ answers: true });
      configureDiagrams({ font: { family: "Example Sans", faces: [{ source: "/fonts/latin.woff2" }] }, chartWorker: make });
      const draw = async (id: string) => {
        const pending = vegaLiteRenderer.renderSvg(SPEC, THEME, id);
        await vi.advanceTimersByTimeAsync(10);
        return pending;
      };

      // The face cannot be read, so the first worker starts without it and measures in its fallback.
      await draw("a");
      expect(workers).toHaveLength(1);
      expect(workers[0]!.posted).toEqual(["render"]);
      // Nothing has changed, so the worker is kept.
      await draw("b");
      expect(workers).toHaveLength(1);
      expect(workers[0]!.posted).toEqual(["render", "render"]);

      // A later drawing asks for the face again, and the page reads it.
      online = true;
      await ensureDiagramFont();

      // The next chart is not measured by the worker that never had the face.
      await draw("c");
      expect(workers).toHaveLength(2);
      expect(workers[0]!.terminated).toBe(true);
      expect(workers[0]!.posted).toEqual(["render", "render"]);
      expect(workers[1]!.posted).toEqual(["fonts", "render"]);
      // And the worker that has it is kept.
      await draw("d");
      expect(workers).toHaveLength(2);
      expect(workers[1]!.posted).toEqual(["fonts", "render", "render"]);
      expect(workers[1]!.terminated).toBe(false);
    } finally {
      delete (document as unknown as { fonts?: unknown }).fonts;
    }
  });

  it("replaces a worker that was handed only some of the faces, and not one that has them all", async () => {
    vi.useFakeTimers();
    let boldOnline = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => (url.includes("bold") && !boldOnline ? new Response("busy", { status: 503 }) : new Response(WOFF2))),
    );
    const { workers, make } = scriptedWorkers({ answers: true });
    configureDiagrams({
      font: { family: "Example Sans", faces: [{ source: "/fonts/latin.woff2" }, { source: "/fonts/latin-bold.woff2", weight: "700" }] },
      chartWorker: make,
    });
    const draw = async (id: string) => {
      const pending = vegaLiteRenderer.renderSvg(SPEC, THEME, id);
      await vi.advanceTimersByTimeAsync(10);
      return pending;
    };
    const sentTo = (index: number) => workers[index]!.fonts.map((message) => message.faces.map((face) => face.weight));

    await draw("a");
    await draw("b");
    expect(workers).toHaveLength(1);
    expect(sentTo(0)).toEqual([["400"]]);
    // The bold face is read by something else on the page: here, the faces a second worker would be given.
    boldOnline = true;
    expect((await workerFontFaces())?.faces).toHaveLength(2);
    await draw("c");
    expect(workers).toHaveLength(2);
    expect(workers[0]!.terminated).toBe(true);
    expect(sentTo(1)).toEqual([["400", "700"]]);
    await draw("d");
    expect(workers).toHaveLength(2);
  });

  it("reports a worker that fails while it is taking the font as one that could not start", async () => {
    vi.useFakeTimers();
    const { workers, make } = scriptedWorkers({ answers: true, acknowledgesFonts: false });
    configureDiagrams({ font: { family: "Example Sans", faces: [{ source: WOFF2 }] }, chartWorker: make });
    const outcome = vegaLiteRenderer.renderSvg(SPEC, THEME, "x").catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(100);
    workers[0]!.fail();
    const error = await outcome;
    expect(error).toBeInstanceOf(DiagramTransientError);
    expect((error as Error).message).toBe("Chart: the chart worker could not start, so charts are not drawn here.");
    expect(workers[0]!.terminated).toBe(true);
  });

  it("refuses a policy violation before any worker exists", async () => {
    const created = vi.fn();
    configureDiagrams({
      chartWorker: () => {
        created();
        throw new Error("no worker should be made");
      },
    });
    await expect(
      vegaLiteRenderer.renderSvg('{"data": {"url": "https://evil.example/x.csv"}, "mark": "bar"}', THEME, "x"),
    ).rejects.toThrow("never fetches a url");
    expect(created).not.toHaveBeenCalled();
  });

  it("never compiles a chart on the page when no worker can start", async () => {
    // jsdom has no Worker, and the host's own factory may fail too.
    await expect(vegaLiteRenderer.renderSvg(SPEC, THEME, "x")).rejects.toBeInstanceOf(DiagramTransientError);
    configureDiagrams({
      chartWorker: () => {
        throw new Error("blocked");
      },
    });
    await expect(vegaLiteRenderer.renderSvg(SPEC, THEME, "x")).rejects.toThrow("the chart worker could not start");
  });
});

describe("the data dialog", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("writes every header and cell as text, never markup", () => {
    const hostile = '<img src=x onerror="window.__pwned=1">';
    openChartDataDialog({ columns: [hostile, "b"], rows: [[hostile, "<script>window.__pwned=2</script>"]] }, `${hostile} title`);
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.querySelector("img, script")).toBeNull();
    expect(dialog.querySelector("th")!.textContent).toBe(hostile);
    expect(dialog.querySelector("td")!.textContent).toBe(hostile);
    expect(dialog.textContent).toContain(`${hostile} title — data`);
    expect((window as unknown as { __pwned?: number }).__pwned).toBeUndefined();
  });

  it("closes on Escape and on the close button", () => {
    openChartDataDialog({ columns: ["a"], rows: [["1"]] }, "T");
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    openChartDataDialog({ columns: ["a"], rows: [["1"]] }, "T");
    document.querySelector<HTMLButtonElement>('[aria-label="Close"]')!.click();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it("closes when the button that opened it leaves the page", async () => {
    const surface = document.createElement("div");
    const opener = document.createElement("button");
    surface.appendChild(opener);
    document.body.appendChild(surface);
    openChartDataDialog({ columns: ["a"], rows: [["1"]] }, "T", opener);
    surface.appendChild(document.createElement("p"));
    await Promise.resolve();
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    surface.remove();
    await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
  });
});
