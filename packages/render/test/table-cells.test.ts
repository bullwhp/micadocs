// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";
import {
  columnWidthUnits,
  delimiterRowCellSpans,
  encodeColumnWidths,
  formatColumnSpec,
  markdownParser,
  parseColumnSpec,
  tableCellSpans,
} from "../src/index.js";
import { at } from "./helpers.js";

function rowNode(doc: string, nodeName: "TableHeader" | "TableRow" = "TableHeader") {
  const table = markdownParser().parse(doc).topNode.getChild("Table");
  if (!table) throw new Error(`not a table: ${doc}`);
  const node = table.getChild(nodeName);
  if (!node) throw new Error(`no ${nodeName} in: ${doc}`);
  return node;
}

function alignmentNode(doc: string) {
  const node = markdownParser().parse(doc).topNode.getChild("Table")?.getChildren("TableDelimiter")[0];
  if (!node) throw new Error(`no alignment row in: ${doc}`);
  return node;
}

function spansOf(doc: string, nodeName: "TableHeader" | "TableRow" = "TableHeader"): string[] {
  return tableCellSpans((from, to) => doc.slice(from, to), rowNode(doc, nodeName)).map(({ from, to }) => doc.slice(from, to));
}

describe("tableCellSpans", () => {
  it("splits a header that ends with a pipe into one span per column, padding included", () => {
    expect(spansOf("| A | B |\n| --- | --- |\n| 1 | 2 |")).toEqual([" A ", " B "]);
  });

  it("keeps a leading blank header cell instead of shifting the row left", () => {
    expect(spansOf("| | B |\n| --- | --- |\n| 1 | 2 |")).toEqual([" ", " B "]);
  });

  it("makes no extra last cell out of the space after a row's closing pipe", () => {
    expect(spansOf("| A | B | \n| --- | --- |\n| 1 | 2 |")).toEqual([" A ", " B "]);
  });

  it("gives an empty span for two pipes with nothing between them", () => {
    const doc = "| A | B |\n| --- | --- |\n| x ||";
    const spans = tableCellSpans((from, to) => doc.slice(from, to), rowNode(doc, "TableRow"));
    expect(spans).toHaveLength(2);
    expect(at(spans, 1).from).toBe(at(spans, 1).to);
  });

  it("does not split on an escaped pipe inside a cell", () => {
    expect(spansOf("| a \\| b | c |\n| --- | --- |\n| x | y |")).toEqual([" a \\| b ", " c "]);
  });

  it("reads a row written without outer pipes", () => {
    expect(spansOf("a | b\n--- | ---\n1 | 2")).toEqual(["a ", " b"]);
  });

  it("reports document positions, not offsets inside the node", () => {
    const doc = "Intro\n\n| A | B |\n| --- | --- |\n| 1 | 2 |";
    const spans = tableCellSpans((from, to) => doc.slice(from, to), rowNode(doc, "TableHeader"));
    expect(at(spans, 0).from).toBeGreaterThan(0);
    expect(doc.slice(at(spans, 0).from, at(spans, 0).to)).toBe(" A ");
  });
});

describe("delimiterRowCellSpans", () => {
  it("splits an alignment row that ends with a pipe into one span per column", () => {
    const doc = "| A | B |\n| --- | --- |\n| 1 | 2 |";
    const spans = delimiterRowCellSpans((from, to) => doc.slice(from, to), alignmentNode(doc));
    expect(spans.map(({ from, to }) => doc.slice(from, to))).toEqual([" --- ", " --- "]);
  });

  it("keeps alignment colons", () => {
    const doc = "| A | B | C |\n| :--- | :---: | ---: |\n| 1 | 2 | 3 |";
    const spans = delimiterRowCellSpans((from, to) => doc.slice(from, to), alignmentNode(doc));
    expect(spans.map(({ from, to }) => doc.slice(from, to))).toEqual([" :--- ", " :---: ", " ---: "]);
  });

  it("reads an alignment row written without outer pipes", () => {
    const doc = "a | b\n--- | ---\n1 | 2";
    const spans = delimiterRowCellSpans((from, to) => doc.slice(from, to), alignmentNode(doc));
    expect(spans.map(({ from, to }) => doc.slice(from, to))).toEqual(["--- ", " ---"]);
  });
});

describe("column widths", () => {
  const specs = (row: string) => row.split("|").filter((cell) => cell.trim()).map(parseColumnSpec);

  it("reads a spec's alignment and length", () => {
    expect(parseColumnSpec(" :---: ")).toEqual({ align: "center", units: 5, dashes: 3, raw: 7 });
    expect(parseColumnSpec("---:")).toMatchObject({ align: "right", units: 4, dashes: 3 });
    expect(parseColumnSpec(":--")).toMatchObject({ align: "left", units: 3, dashes: 2 });
    expect(parseColumnSpec("-----")).toMatchObject({ align: null, units: 5, dashes: 5 });
  });

  it("states no widths for equal dash counts, a single column or a narrow table", () => {
    expect(columnWidthUnits(specs("| --- | ---: |"))).toBeNull();
    expect(columnWidthUnits(specs("| ---------- |"))).toBeNull();
    expect(columnWidthUnits(specs("| --- | ----------- |"))).toBeNull();
  });

  it("states widths for a wide table whose dash counts differ", () => {
    const wide = `| ${"-".repeat(20)} | ${"-".repeat(60)} |`;
    expect(columnWidthUnits(specs(wide))).toEqual([20, 60]);
  });

  it("states none for a table whose source is lined up cell for cell", () => {
    const delimiter = [` ${"-".repeat(20)} `, ` ${"-".repeat(60)} `];
    const row = [" ".repeat(22), " ".repeat(62)];
    expect(columnWidthUnits(delimiter.map(parseColumnSpec), [row])).toBeNull();
    expect(columnWidthUnits(delimiter.map(parseColumnSpec), [[" a ", " b "]])).toEqual([20, 60]);
  });

  it("encodes a resize so that its widths always apply", () => {
    const units = encodeColumnWidths([100, 300], [null, "right"]);
    const cells = units.map((n, i) => formatColumnSpec(i === 1 ? "right" : null, n));
    expect(columnWidthUnits(cells.map(parseColumnSpec))).toEqual(units);
    const even = encodeColumnWidths([1, 1, 1], [null, null, null]);
    expect(new Set(even).size).toBeGreaterThan(1);
    expect(columnWidthUnits(even.map((n) => parseColumnSpec(formatColumnSpec(null, n))))).toEqual(even);
  });

  it("never writes fewer than three dashes", () => {
    expect(formatColumnSpec("center", 1)).toBe(":---:");
    expect(formatColumnSpec("left", 6)).toBe(":-----");
    expect(formatColumnSpec(null, 2)).toBe("---");
  });
});
