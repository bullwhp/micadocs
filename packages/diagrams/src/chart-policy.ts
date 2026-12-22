// SPDX-License-Identifier: MIT
/**
 * What a `vega-lite` fence may hold, checked before anything compiles or
 * draws it. The shared fixture `chart-policy.json` pins the rules, their
 * order and the text of each message.
 *
 * Data is inline only: no `url` key anywhere, no `href` as a channel or as a
 * property of a mark, no `image` mark and no bound inputs, with caps on the
 * source's size, the rows of data, generated sequences and the drawn size in
 * pixels. The worker's
 * loader refuses every fetch even if this check were to miss one; this is the
 * first layer, and the one that says why.
 */

/** The policy's caps. */
export const CHART_CAPS = {
  maxSourceBytes: 102_400,
  maxRows: 5_000,
  maxSequence: 5_000,
  maxSizePx: 2_000,
} as const;

/** The code of a violation: a closed set. */
export type ChartPolicyCode =
  | "too_large"
  | "invalid_json"
  | "not_object"
  | "url"
  | "href_channel"
  | "image_mark"
  | "bind"
  | "too_wide"
  | "sequence_too_long"
  | "too_many_rows";

/** The fixed text shown for each code. None of it is taken from the source. */
export const CHART_POLICY_MESSAGES: Record<ChartPolicyCode, string> = {
  too_large: "Chart: the spec is over 100 KB.",
  invalid_json: "Chart: JSON error at line {line}, column {column}.",
  not_object: "Chart: the spec must be one JSON object.",
  url: "Chart: data must be inline (data.values); Mica never fetches a url.",
  href_channel: "Chart: href links are not supported.",
  image_mark: "Chart: image marks are not supported.",
  bind: "Chart: bound inputs (params[].bind) are not supported; charts are static.",
  too_wide: "Chart: width and height are capped at 2,000 px.",
  sequence_too_long: "Chart: a sequence generator makes more than 5,000 rows.",
  too_many_rows: "Chart: more than 5,000 rows of inline data.",
};

export interface ChartPolicyViolation {
  code: ChartPolicyCode;
  message: string;
  /** 1-based, within the fence's source. Set only for `invalid_json`. */
  line: number | null;
  column: number | null;
}

export type ChartPolicyResult =
  | { ok: true; spec: Record<string, unknown> }
  | { ok: false; violation: ChartPolicyViolation };

function violation(code: ChartPolicyCode, line: number | null = null, column: number | null = null): ChartPolicyResult {
  const message = CHART_POLICY_MESSAGES[code].replace("{line}", String(line)).replace("{column}", String(column));
  return { ok: false, violation: { code, message, line, column } };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Where `JSON.parse` stopped, as a 1-based line and column of `source`. One
 * engine reports "line L column C", another "at position P"; a message with
 * neither leaves the place unknown instead of guessing it.
 */
export function jsonErrorLocation(source: string, error: unknown): { line: number | null; column: number | null } {
  const message = error instanceof Error ? error.message : "";
  const lineColumn = /line (\d+) column (\d+)/i.exec(message);
  if (lineColumn) return { line: Number(lineColumn[1]), column: Number(lineColumn[2]) };
  const position = /position (\d+)/i.exec(message);
  if (position) {
    const before = source.slice(0, Number(position[1]));
    const lines = before.split("\n");
    return { line: lines.length, column: lines[lines.length - 1]!.length + 1 };
  }
  return { line: null, column: null };
}

function sequenceRows(sequence: unknown): number {
  if (!isObject(sequence)) return 0;
  const { start, stop } = sequence;
  const step = sequence.step === undefined ? 1 : sequence.step;
  if (
    typeof start !== "number" ||
    typeof stop !== "number" ||
    typeof step !== "number" ||
    !Number.isFinite(start) ||
    !Number.isFinite(stop) ||
    !Number.isFinite(step)
  ) {
    return Number.POSITIVE_INFINITY;
  }
  if (step === 0) return Number.POSITIVE_INFINITY;
  const count = Math.ceil((stop - start) / step);
  return count < 0 ? Number.POSITIVE_INFINITY : count;
}

/**
 * Every line end the reader of inline text accepts: CRLF, a lone CR and LF.
 * The count below has to end a line wherever that reader does. If it counted
 * LF alone, text whose lines end in CR would count as one line and then be
 * read as any number of rows.
 */
const LINE_END = /\r\n|\r|\n/;

/** The rows of one inline dataset: the items of a list, or the lines of text. Never fewer than the reader makes of it. */
function inlineRows(values: unknown): number {
  if (Array.isArray(values)) return values.length;
  if (typeof values === "string") return values.split(LINE_END).length;
  return 0;
}

interface Walk {
  rows: number;
  found: ChartPolicyResult | null;
}

/**
 * The keys under which an `href` makes a mark a link: a channel of an
 * `encoding`, a property of a `mark`, and a default in `config`. An `href`
 * key anywhere inside the value of one of them is refused. Elsewhere it is
 * only a name, such as a column of the data.
 */
const LINK_SCOPES = new Set(["encoding", "mark", "config"]);

/**
 * Depth first, in key order. Records the first rule a node breaks.
 * `inLinkScope`: the node is inside the value of one of `LINK_SCOPES`.
 */
function walk(node: unknown, parentKey: string | null, state: Walk, inLinkScope = false): void {
  if (state.found) return;
  if (Array.isArray(node)) {
    for (const item of node) {
      if (parentKey === "params" && isObject(item) && Object.hasOwn(item, "bind")) {
        state.found = violation("bind");
        return;
      }
      walk(item, null, state, inLinkScope);
      if (state.found) return;
    }
    return;
  }
  if (!isObject(node)) return;
  if (parentKey === "data") {
    if (Object.hasOwn(node, "values")) state.rows += inlineRows(node.values);
  }
  for (const key of Object.keys(node)) {
    const value = node[key];
    if (key === "url") {
      state.found = violation("url");
      return;
    }
    if (key === "href" && inLinkScope) {
      state.found = violation("href_channel");
      return;
    }
    if (key === "mark" && (value === "image" || (isObject(value) && value.type === "image"))) {
      state.found = violation("image_mark");
      return;
    }
    if ((key === "width" || key === "height") && typeof value === "number" && value > CHART_CAPS.maxSizePx) {
      state.found = violation("too_wide");
      return;
    }
    if (key === "sequence" && parentKey === "data" && sequenceRows(value) > CHART_CAPS.maxSequence) {
      state.found = violation("sequence_too_long");
      return;
    }
    walk(value, key, state, inLinkScope || LINK_SCOPES.has(key));
    if (state.found) return;
  }
}

/** Run the policy, in the fixture's order. The parsed spec comes back only when it passes. */
export function checkChartSource(source: string): ChartPolicyResult {
  if (new TextEncoder().encode(source).length > CHART_CAPS.maxSourceBytes) return violation("too_large");
  let spec: unknown;
  try {
    spec = JSON.parse(source);
  } catch (error) {
    const { line, column } = jsonErrorLocation(source, error);
    return violation("invalid_json", line, column);
  }
  if (!isObject(spec)) return violation("not_object");
  const state: Walk = { rows: 0, found: null };
  walk(spec, null, state);
  if (state.found) return state.found;
  if (isObject(spec.datasets)) {
    for (const rows of Object.values(spec.datasets)) state.rows += inlineRows(rows);
  }
  if (state.rows > CHART_CAPS.maxRows) return violation("too_many_rows");
  return { ok: true, spec };
}
