// SPDX-License-Identifier: MIT
// The chart policy, held to its fixture: the rules, the order they are
// checked in, the caps and the text of each message.
import { describe, expect, it } from "vitest";
import { withParsedInlineText } from "../src/chart.js";
import { CHART_CAPS, CHART_POLICY_MESSAGES, checkChartSource } from "../src/chart-policy.js";
import { readFixture } from "./helpers.js";

interface PolicyCase {
  name: string;
  source: string;
  expect?: string;
  line?: number;
  column?: number;
  rows?: number;
  datasets_rows?: Record<string, number>;
  pad_to_bytes?: number;
}

interface PolicyFixture {
  caps: { max_source_bytes: number; max_rows: number; max_sequence: number; max_size_px: number };
  messages: Record<string, string>;
  good: PolicyCase[];
  bad: PolicyCase[];
}

const fixture = readFixture<PolicyFixture>("chart-policy.json");

/** A case's source after the fixture's generators (rows, datasets_rows, pad_to_bytes). */
function caseSource(testCase: PolicyCase): string {
  let source = testCase.source;
  if (testCase.rows !== undefined || testCase.datasets_rows !== undefined) {
    const spec = JSON.parse(source) as { data?: { values?: unknown[] }; datasets?: Record<string, unknown[]> };
    const make = (n: number) => Array.from({ length: n }, (_, i) => ({ a: i, b: i }));
    if (testCase.rows !== undefined) spec.data = { ...(spec.data ?? {}), values: make(testCase.rows) };
    for (const [name, n] of Object.entries(testCase.datasets_rows ?? {})) {
      spec.datasets = { ...(spec.datasets ?? {}), [name]: make(n) };
    }
    source = JSON.stringify(spec);
  }
  if (testCase.pad_to_bytes !== undefined) {
    const bytes = new TextEncoder().encode(source).length;
    source = source.replace(/^\{/, `{${" ".repeat(Math.max(0, testCase.pad_to_bytes - bytes))}`);
  }
  return source;
}

describe("the chart policy (fixtures/chart-policy.json)", () => {
  it("uses the fixture's caps and messages", () => {
    expect(CHART_CAPS).toEqual({
      maxSourceBytes: fixture.caps.max_source_bytes,
      maxRows: fixture.caps.max_rows,
      maxSequence: fixture.caps.max_sequence,
      maxSizePx: fixture.caps.max_size_px,
    });
    expect(CHART_POLICY_MESSAGES).toEqual(fixture.messages);
  });

  it.each(fixture.good)("passes $name", (testCase) => {
    const result = checkChartSource(caseSource(testCase));
    expect(result.ok ? "ok" : result.violation.code).toBe("ok");
  });

  it.each(fixture.bad)("refuses $name", (testCase) => {
    const source = caseSource(testCase);
    if (testCase.pad_to_bytes !== undefined) {
      expect(new TextEncoder().encode(source).length).toBe(testCase.pad_to_bytes);
    }
    const result = checkChartSource(source);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.violation.code).toBe(testCase.expect);
      if (testCase.line !== undefined) {
        expect([result.violation.line, result.violation.column]).toEqual([testCase.line, testCase.column]);
        expect(result.violation.message).toBe(`Chart: JSON error at line ${testCase.line}, column ${testCase.column}.`);
      }
    }
  });

  it("never echoes the spec in a message", () => {
    const planted = "PLANTED-9431";
    for (const source of [`{"data": {"url": "${planted}"}}`, `{"mark": "image", "${planted}": 1}`, `{"${planted}": `]) {
      const result = checkChartSource(source);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.violation.message).not.toContain(planted);
    }
  });
});

// Inline text is counted by its lines, and a line ends wherever the reader of
// that text ends one. A line end the count did not know would let any number
// of rows past the cap as a single line.
describe("the row cap on inline text", () => {
  const LINE_ENDS = [
    { name: "LF", end: "\n" },
    { name: "CRLF", end: "\r\n" },
    { name: "a lone CR", end: "\r" },
  ];
  /** A header and then data lines, `lines` in all, with no line end after the last. */
  const text = (lines: number, end: string) => ["n", ...Array.from({ length: lines - 1 }, (_, i) => String(i))].join(end);
  const flood = (end: string) => ["n", ...Array.from({ length: CHART_CAPS.maxRows * 3 - 1 }, () => "1")].join(end);
  const code = (spec: unknown) => {
    const result = checkChartSource(JSON.stringify(spec));
    return result.ok ? "ok" : result.violation.code;
  };

  it.each(LINE_ENDS)("counts lines that end in $name: the cap passes and one line more is refused", ({ end }) => {
    expect(code({ data: { values: text(CHART_CAPS.maxRows, end) }, mark: "point" })).toBe("ok");
    expect(code({ data: { values: text(CHART_CAPS.maxRows + 1, end) }, mark: "point" })).toBe("too_many_rows");
  });

  it.each(LINE_ENDS)("counts lines that end in $name in a nested data object and in datasets", ({ end }) => {
    const over = text(CHART_CAPS.maxRows + 1, end);
    expect(code({ layer: [{ data: { values: over }, mark: "point" }] })).toBe("too_many_rows");
    expect(code({ datasets: { a: over }, data: { name: "a" }, mark: "point" })).toBe("too_many_rows");
    expect(code({ datasets: { a: text(CHART_CAPS.maxRows, end) }, data: { name: "a" }, mark: "point" })).toBe("ok");
  });

  it("counts a line end written as a JSON escape, and adds text to the rows of a list", () => {
    const escaped = `{"data": {"values": "n${"\\u000d1".repeat(CHART_CAPS.maxRows)}"}, "mark": "point"}`;
    expect(checkChartSource(escaped)).toMatchObject({ ok: false, violation: { code: "too_many_rows" } });
    const half = text(CHART_CAPS.maxRows / 2 + 1, "\r");
    expect(code({ datasets: { a: half, b: Array.from({ length: CHART_CAPS.maxRows / 2 }, () => ({ n: 1 })) }, mark: "point" })).toBe("too_many_rows");
  });

  it("counts a mix of line ends, with CRLF as one", () => {
    const lines = Array.from({ length: CHART_CAPS.maxRows }, (_, i) => String(i));
    const mixed = lines.map((line, i) => line + ["\n", "\r\n", "\r"][i % 3]).join("");
    // A final line end counts one more line.
    expect(code({ data: { values: mixed.replace(/[\r\n]+$/, "") }, mark: "point" })).toBe("ok");
    expect(code({ data: { values: mixed }, mark: "point" })).toBe("too_many_rows");
  });

  it.each(LINE_ENDS)("never passes text that the reader turns into more rows than the cap ($name)", ({ end }) => {
    const rowsRead = (values: string, format?: { type: string }) =>
      (withParsedInlineText({ data: { values, ...(format ? { format } : {}) } }).data as { values: unknown[] }).values.length;
    for (const format of [undefined, { type: "csv" }, { type: "tsv" }]) {
      // The largest text that passes: its header and its data rows are all within the cap.
      const allowed = text(CHART_CAPS.maxRows, end);
      expect(code({ data: { values: allowed, ...(format ? { format } : {}) }, mark: "point" })).toBe("ok");
      expect(rowsRead(allowed, format)).toBeLessThanOrEqual(CHART_CAPS.maxRows);
      // Three times the cap, in lines short enough to fit the size cap, is refused.
      expect(code({ data: { values: flood(end), ...(format ? { format } : {}) }, mark: "point" })).toBe("too_many_rows");
    }
    // What the reader makes of CR-only text is why the count has to know CR.
    if (end === "\r") expect(rowsRead(flood(end))).toBe(CHART_CAPS.maxRows * 3 - 1);
  });
});
