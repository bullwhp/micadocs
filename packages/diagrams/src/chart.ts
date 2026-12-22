// SPDX-License-Identifier: MIT
/**
 * `vega-lite` charts: the page's half. This is the only module the registry
 * loads for a chart, so a document without one never loads it; the charting
 * libraries themselves live only in the worker's chunk.
 *
 * 1. The chart policy: inline data only, and the caps.
 * 2. The page's theme as a Vega-Lite config, placed under the spec's own
 *    config (which wins), and the block's width for a chart that asks for it.
 * 3. The worker compiles and draws it, within a few seconds or it is
 *    terminated.
 * 4. The caller sanitizes the SVG string, as for every drawing.
 */
import type { ChartWorkerRequest, ChartWorkerResponse } from "./chart-messages.js";
import { CHART_CAPS, checkChartSource } from "./chart-policy.js";
import { parseCsv } from "./csv.js";
import { diagramFontName, readFaceCount, workerFontFaces } from "./font.js";
import {
  DiagramSyntaxError,
  DiagramTransientError,
  type DiagramRenderer,
  type DiagramRenderOptions,
  type DiagramTheme,
  type RenderedDiagram,
} from "./registry.js";
import { configuredChartWorker, settingsRevision } from "./settings.js";

/**
 * How long one chart may take, from the request for it to its drawing, before
 * its worker is terminated. Whatever a worker does first for that request
 * counts: starting up, and taking the host's font.
 */
export const CHART_TIMEOUT_MS = 3_000;
/** The largest side of a drawn chart, whatever the spec says: facets and steps can multiply. */
export const MAX_DRAWN_PX = 4_000;
/** The narrowest a chart that fills its block is drawn. */
const MIN_CHART_WIDTH = 200;

function fontStack(): string {
  const name = diagramFontName();
  return name ? `"${name}", system-ui, sans-serif` : "system-ui, sans-serif";
}

const PALETTE_LIGHT = ["#0b84a5", "#f6a700", "#d1495b", "#3b9b6d", "#8c564b", "#e377c2", "#7f7f7f", "#9da100", "#17a2b8"];
const PALETTE_DARK = ["#4fb3d9", "#ffc145", "#ef6f7f", "#5fc48c", "#c39a8d", "#f0a3d9", "#b0b0b0", "#d6d64a", "#58d3e0"];

/** The page's look as a Vega-Lite config, from the same theme every drawing uses. It holds plain colours only. */
export function chartConfig(theme: DiagramTheme): Record<string, unknown> {
  const font = fontStack();
  const palette = [theme.primary, ...(theme.dark ? PALETTE_DARK : PALETTE_LIGHT)];
  const label = { labelColor: theme.text, titleColor: theme.text, labelFont: font, titleFont: font };
  return {
    background: theme.background,
    font,
    padding: 8,
    title: { color: theme.text, font, fontSize: 14, fontWeight: 600, anchor: "start", subtitleColor: theme.text },
    axis: {
      ...label,
      domainColor: theme.border,
      tickColor: theme.border,
      gridColor: theme.border,
      labelFontSize: 11,
      titleFontSize: 12,
      titleFontWeight: 600,
    },
    legend: { ...label, labelFontSize: 11, titleFontSize: 12 },
    header: { ...label },
    view: { stroke: "transparent" },
    range: { category: palette },
    mark: { color: theme.primary },
    rule: { color: theme.border },
    text: { color: theme.text, font },
  };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const MULTI_VIEW_KEYS = ["facet", "repeat", "concat", "hconcat", "vconcat"];

/**
 * A spec with no width, or with `"width": "container"`, fills its block.
 * This applies to a single view only: facets and concatenations size their
 * own cells. A number the spec gives always wins.
 */
export function withContainerWidth(spec: Record<string, unknown>, width: number | undefined): Record<string, unknown> {
  if (!width || MULTI_VIEW_KEYS.some((key) => Object.hasOwn(spec, key))) return spec;
  if (spec.width !== undefined && spec.width !== "container") return spec;
  return {
    ...spec,
    width: Math.max(MIN_CHART_WIDTH, Math.floor(width)),
    autosize: spec.autosize ?? { type: "fit-x", contains: "padding" },
  };
}

/**
 * Inline CSV or TSV (`"values": "a,b\n1,2"`) is parsed here into rows, so the
 * charting library never parses text: its own CSV reader builds each row with
 * `new Function`, which the no-`eval` rule forbids. Any other text format is
 * refused instead of being handed to a parser that might evaluate code. Every
 * `data` object is visited, nested ones included, and `datasets` too.
 *
 * The answer is a copy. Every object in it is a plain object whose keys are
 * its own properties, and a `__proto__` key is left out: written with an
 * assignment it would replace the copy's prototype, and no part of a chart
 * has that name. Keys such as `constructor` stay, as the ordinary names of
 * columns they can be.
 */
export function withParsedInlineText(spec: Record<string, unknown>): Record<string, unknown> {
  const rowsOf = (text: string, format: unknown): Array<Record<string, string>> => {
    const type = isObject(format) && typeof format.type === "string" ? format.type : "csv";
    if (type !== "csv" && type !== "tsv") {
      throw new DiagramSyntaxError("Chart: inline data as text must be CSV or TSV; or give data.values as a list of objects.", null);
    }
    const table = type === "tsv" ? text.split("\n").map((line) => line.split("\t")) : parseCsv(text);
    const [header, ...body] = table;
    if (!header) return [];
    return body
      .filter((row) => row.some((value) => value !== ""))
      .map((row) => Object.fromEntries(header.map((name, i) => [name, row[i] ?? ""])));
  };
  const visit = (node: unknown, parentKey: string | null): unknown => {
    if (Array.isArray(node)) return node.map((item) => visit(item, null));
    if (!isObject(node)) return node;
    const out: Record<string, unknown> = Object.fromEntries(
      Object.entries(node)
        .filter(([key]) => key !== "__proto__")
        .map(([key, value]) => [key, visit(value, key)]),
    );
    if (parentKey === "data" && typeof out.values === "string") {
      const format = out.format;
      out.values = rowsOf(out.values, format);
      if (isObject(format)) {
        // `parse` (types, dates) still applies to rows and is kept. The text type goes.
        const { type: _type, delimiter: _delimiter, ...rest } = format;
        out.format = rest;
      }
    }
    if (parentKey === null && isObject(out.datasets)) {
      out.datasets = Object.fromEntries(
        Object.entries(out.datasets).map(([name, rows]) => [name, typeof rows === "string" ? rowsOf(rows, null) : rows]),
      );
    }
    return out;
  };
  return visit(spec, null) as Record<string, unknown>;
}

/** A chart's accessible name: its `description`, or else its `title`. Plain text, for the caller to set as an attribute. */
export function chartLabel(spec: Record<string, unknown>): string {
  const pick = (value: unknown): string => {
    if (typeof value === "string") return value;
    if (isObject(value) && typeof value.text === "string") return value.text;
    if (isObject(value) && Array.isArray(value.text)) return value.text.filter((part) => typeof part === "string").join(" ");
    return "";
  };
  return (pick(spec.description) || pick(spec.title) || "Chart").slice(0, 500);
}

/** A chart's inline data as a table of strings. The caller builds any display of it with `textContent`. */
export interface ChartTable {
  columns: string[];
  rows: string[][];
}

const MAX_TABLE_COLUMNS = 50;

function cell(value: unknown): string {
  if (value === null || value === undefined) return "";
  return typeof value === "object" ? JSON.stringify(value) : String(value);
}

function tableOf(values: unknown, format: unknown): ChartTable | null {
  if (typeof values === "string") {
    const type = isObject(format) && typeof format.type === "string" ? format.type : "csv";
    if (type !== "csv" && type !== "tsv") return null;
    const rows = type === "tsv" ? values.split("\n").map((line) => line.split("\t")) : parseCsv(values);
    const [header, ...body] = rows;
    return header
      ? { columns: header.slice(0, MAX_TABLE_COLUMNS), rows: body.map((row) => row.slice(0, MAX_TABLE_COLUMNS)) }
      : null;
  }
  if (!Array.isArray(values) || !values.length) return null;
  const columns: string[] = [];
  for (const row of values) {
    if (!isObject(row)) continue;
    for (const key of Object.keys(row)) {
      if (!columns.includes(key) && columns.length < MAX_TABLE_COLUMNS) columns.push(key);
    }
  }
  if (!columns.length) return { columns: ["value"], rows: values.map((value) => [cell(value)]) };
  return { columns, rows: values.map((row) => columns.map((column) => cell(isObject(row) ? row[column] : undefined))) };
}

/** The first inline dataset a chart draws from: `data.values`, or the dataset `data.name` names, or the first of `datasets`. */
export function chartTable(spec: Record<string, unknown>): ChartTable | null {
  const data = isObject(spec.data) ? spec.data : null;
  if (data && Object.hasOwn(data, "values")) return tableOf(data.values, data.format);
  const datasets = isObject(spec.datasets) ? spec.datasets : null;
  if (datasets) {
    const named =
      data && typeof data.name === "string" && Object.hasOwn(datasets, data.name)
        ? datasets[data.name]
        : Object.values(datasets)[0];
    return tableOf(named, null);
  }
  return null;
}

// The worker

let worker: Worker | null = null;
let workerRevision = -1;
let fontsLoaded: Promise<void> | null = null;
/** How many of the host's font faces the worker was handed, or null until that is known. */
let workerFaces: number | null = null;
let nextId = 0;

class ChartTimeout extends Error {}
class ChartWorkerFailed extends Error {}

function startWorker(): Worker {
  const source = configuredChartWorker();
  let started: Worker;
  try {
    if (typeof source === "function") {
      started = source();
    } else if (typeof Worker === "undefined") {
      throw new ChartWorkerFailed();
    } else if (source !== null) {
      started = new Worker(source, { type: "module", name: "mica-chart" });
    } else {
      // The form bundlers recognise: they build the file beside this one as a worker chunk.
      started = new Worker(new URL("./chart-worker.js", import.meta.url), { type: "module", name: "mica-chart" });
    }
  } catch {
    throw new ChartWorkerFailed();
  }
  fontsLoaded = sendFonts(started);
  return started;
}

/**
 * Hand the host's font to the worker, so the chart's labels are measured in
 * it. A worker takes the font once, when it starts, so how many faces it was
 * given is kept: `ask` replaces a worker that was given fewer than have been
 * read since.
 */
async function sendFonts(target: Worker): Promise<void> {
  try {
    const font = await workerFontFaces();
    if (worker === target) workerFaces = font ? font.faces.length : 0;
    if (!font) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 10_000);
      const onMessage = (event: MessageEvent<ChartWorkerResponse>) => {
        if (event.data.kind === "fonts") {
          clearTimeout(timer);
          target.removeEventListener("message", onMessage);
          resolve();
        }
      };
      target.addEventListener("message", onMessage);
      target.postMessage(
        { kind: "fonts", family: font.family, faces: font.faces } satisfies ChartWorkerRequest,
        font.faces.map((face) => face.data),
      );
    });
  } catch {
    // Without the font the worker measures in its fallback, and the chart still draws.
  }
}

function dropWorker(current: Worker): void {
  current.terminate();
  if (worker === current) {
    worker = null;
    fontsLoaded = null;
    workerFaces = null;
  }
}

/**
 * Whether the worker measures without a face the page has since read: one
 * that could not be read when the worker started and was read on a later
 * try. Such a worker would lay labels out in its fallback font while the
 * page draws them in the host's.
 */
function workerLacksFaces(): boolean {
  return workerFaces !== null && workerFaces < readFaceCount();
}

/**
 * One request to the worker, answered or timed out. A timeout terminates the
 * worker, so a runaway spec cannot hold it; so does a worker that fails to
 * start or stops with an error.
 *
 * A worker is kept from one chart to the next while the settings stay the
 * same and it has every font face the page has read. Otherwise it is
 * replaced by a new one, which takes the font as it starts.
 *
 * The time limit runs from the call, not from the moment the request is
 * posted. A new worker is handed the host's font first, and reading a font
 * from a URL has no time limit of its own, so that wait is inside the limit
 * too: a font that is slow or never arrives stops the chart like anything
 * else that overruns.
 */
async function ask(request: Extract<ChartWorkerRequest, { kind: "render" | "measure" }>): Promise<ChartWorkerResponse> {
  if (worker && (workerRevision !== settingsRevision() || workerLacksFaces())) dropWorker(worker);
  if (!worker) {
    workerFaces = null;
    worker = startWorker();
    workerRevision = settingsRevision();
  }
  const current = worker;
  const fonts = fontsLoaded;
  return new Promise<ChartWorkerResponse>((resolve, reject) => {
    let waiting = true;
    const done = () => {
      waiting = false;
      clearTimeout(timer);
      current.removeEventListener("message", onMessage);
      current.removeEventListener("error", onError);
    };
    const timer = setTimeout(() => {
      done();
      dropWorker(current);
      reject(new ChartTimeout());
    }, CHART_TIMEOUT_MS);
    const onMessage = (event: MessageEvent<ChartWorkerResponse>) => {
      const answer = event.data;
      if ("id" in answer && answer.id === request.id) {
        done();
        resolve(answer);
      }
    };
    const onError = () => {
      done();
      dropWorker(current);
      reject(new ChartWorkerFailed());
    };
    current.addEventListener("message", onMessage);
    current.addEventListener("error", onError);
    // The request goes once the worker has the font, so labels are measured
    // in it. A request that was already stopped is never posted.
    void Promise.resolve(fonts).then(() => {
      if (waiting) current.postMessage(request);
    });
  });
}

/** Widths of `texts` in `font`, measured inside the worker: a way to check that labels are placed in the font the page draws. */
export async function measureInWorker(font: string, texts: string[]): Promise<number[]> {
  const answer = await ask({ kind: "measure", id: ++nextId, font, texts });
  return answer.kind === "measured" ? answer.widths : [];
}

/** A compiler or runtime error as one short line. It is about the author's own spec; show it as text. */
function shortMessage(message: string): string {
  const first = message.split("\n")[0]!.trim();
  return `Chart: ${first.length > 200 ? `${first.slice(0, 197)}…` : first}`;
}

export const vegaLiteRenderer: DiagramRenderer = {
  async renderSvg(source: string, theme: DiagramTheme, _id: string, options: DiagramRenderOptions = {}): Promise<RenderedDiagram> {
    const checked = checkChartSource(source);
    if (!checked.ok) throw new DiagramSyntaxError(checked.violation.message, checked.violation.line);
    const spec = withContainerWidth(withParsedInlineText(checked.spec), options.width);
    let answer: ChartWorkerResponse;
    try {
      answer = await ask({ kind: "render", id: ++nextId, spec, config: chartConfig(theme) });
    } catch (error) {
      // Neither says anything about the source, so neither is cached: the next draw tries again.
      if (error instanceof ChartTimeout) {
        throw new DiagramTransientError(`Chart: took longer than ${CHART_TIMEOUT_MS / 1000} s to draw, so it was stopped.`);
      }
      if (error instanceof ChartWorkerFailed) {
        throw new DiagramTransientError("Chart: the chart worker could not start, so charts are not drawn here.");
      }
      throw error;
    }
    if (answer.kind === "failed") throw new DiagramSyntaxError(shortMessage(answer.message), null);
    if (answer.kind !== "rendered") throw new DiagramSyntaxError("Chart: could not be drawn.", null);
    if (answer.width > MAX_DRAWN_PX || answer.height > MAX_DRAWN_PX) {
      throw new DiagramSyntaxError(
        `Chart: the drawn chart is over ${MAX_DRAWN_PX.toLocaleString()} px; draw fewer categories or set a width.`,
        null,
      );
    }
    return { svg: answer.svg, label: chartLabel(spec), table: chartTable(spec) };
  },
};

export { CHART_CAPS };
