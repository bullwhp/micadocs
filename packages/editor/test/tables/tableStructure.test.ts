// SPDX-License-Identifier: MIT
/** A table's structure as text changes: column widths, alignment, and moving rows and columns. */
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import type { SyntaxNode } from "@lezer/common";
import { columnWidthUnits, encodeColumnWidths, formatColumnSpec, parseColumnSpec, renderMarkdownToHtml } from "@micadocs/render";
import { describe, expect, it } from "vitest";
import {
  columnAlignments,
  computeDeleteColumn,
  computeInsertColumn,
  computeMoveColumn,
  computeMoveRow,
  computeSetColumnAlign,
  computeSetColumnWidths,
  locateCell,
  statedWidths,
  type TableEdit,
} from "../../src/tables/tableEditing.js";
import { at, must } from "../support/at.js";

function stateFor(doc: string): EditorState {
  const state = EditorState.create({ doc, extensions: [markdown({ base: markdownLanguage })] });
  ensureSyntaxTree(state, state.doc.length, 5000);
  return state;
}

function tableOf(state: EditorState): SyntaxNode {
  let found: SyntaxNode | null = null;
  syntaxTree(state).iterate({
    enter(ref) {
      if (ref.name === "Table" && !found) {
        found = ref.node;
      }
    },
  });
  return must<SyntaxNode>(found, "a table");
}

function apply(state: EditorState, spec: TableEdit | null): string {
  return state.update(must(spec, "an edit")).state.doc.toString();
}

function cellAt(state: EditorState, pos: number) {
  return must(locateCell(state, pos), "a cell");
}

/** The widths the table of `doc` states. */
function widthsOf(doc: string): number[] | null {
  const state = stateFor(doc);
  return statedWidths(state, tableOf(state));
}

const T = "| A | B | C |\n| --- | :---: | ---: |\n| 1 | 2 | 3 |\n| x \\| y |  | <br>z |";

describe("column specs and the widths a delimiter row states", () => {
  it("measures a spec as its dashes plus its colons", () => {
    expect(parseColumnSpec(" :---: ")).toMatchObject({ align: "center", units: 5, dashes: 3 });
    expect(parseColumnSpec("------:")).toMatchObject({ align: "right", units: 7, dashes: 6 });
    expect(parseColumnSpec("---")).toMatchObject({ align: null, units: 3, dashes: 3 });
  });

  it("states no widths for equal dashes, even with alignment colons", () => {
    const specs = ["---", ":---:", "---:"].map(parseColumnSpec);
    expect(columnWidthUnits(specs)).toBeNull();
  });

  it("states widths for a wide table whose dash counts differ", () => {
    const specs = ["-".repeat(40), ":" + "-".repeat(20) + ":", "-".repeat(12) + ":"].map(parseColumnSpec);
    expect(columnWidthUnits(specs)).toEqual([40, 22, 13]);
  });

  it("states none for a narrow table written by hand with uneven dashes", () => {
    const specs = [" --- ", " ----------- "].map(parseColumnSpec);
    expect(
      columnWidthUnits(specs, [
        [" A ", " A long heading "],
        [" 1 ", " 2 "],
      ]),
    ).toBeNull();
  });

  it("states widths when a row makes the source wide, even with few dashes", () => {
    const specs = [" --- ", " ------- "].map(parseColumnSpec);
    expect(
      columnWidthUnits(specs, [
        [" A ", " B "],
        [" 1 ", ` ${"x".repeat(80)} `],
      ]),
    ).toEqual([3, 7]);
  });

  it("states none for a table lined up in its source, each row's cells as long as the delimiter's", () => {
    const wide = (n: number, ch = "-") => ` ${ch.repeat(n)} `;
    const specs = [wide(50), wide(30)].map(parseColumnSpec);
    expect(columnWidthUnits(specs, [[wide(50, "a"), wide(30, "b")]])).toBeNull();
    expect(columnWidthUnits(specs, [[wide(50, "a"), wide(10, "b")]])).toEqual([50, 30]);
  });

  it("encodes a resize as spec lengths that count as widths and are never all equal", () => {
    const units = encodeColumnWidths([100, 100], [null, null]);
    expect(units[0]).not.toBe(units[1]);
    expect(units.reduce((a, b) => a + b, 0) + 3).toBeGreaterThan(72);
    const specs = units.map((u) => parseColumnSpec(formatColumnSpec(null, u)));
    expect(columnWidthUnits(specs)).toEqual(units);
  });

  it("formats a spec with its colons and at least three dashes", () => {
    expect(formatColumnSpec("center", 10)).toBe(":--------:");
    expect(formatColumnSpec(null, 1)).toBe("---");
    expect(formatColumnSpec("right", 4)).toBe("---:");
  });
});

describe("computeSetColumnWidths", () => {
  it("rewrites the delimiter row alone, in proportion to the widths, keeping each column's alignment", () => {
    const state = stateFor(T);
    const next = apply(state, computeSetColumnWidths(state, tableOf(state), [20, 10, 8]));
    const lines = next.split("\n");
    expect(lines[1]).toBe(`| ${"-".repeat(36)} | :${"-".repeat(16)}: | ${"-".repeat(14)}: |`);
    expect([lines[0], lines[2], lines[3]]).toEqual([T.split("\n")[0], T.split("\n")[2], T.split("\n")[3]]);
    expect(widthsOf(next)).toEqual([36, 18, 15]);
  });

  it("keeps three dashes, plus colons, for a column dragged to almost nothing", () => {
    const state = stateFor(T);
    const lines = apply(state, computeSetColumnWidths(state, tableOf(state), [1, 200, 4])).split("\n");
    expect(lines[1]).toBe(`| --- | :${"-".repeat(65)}: | ---: |`);
  });

  it("never writes equal dashes, which would read as no widths", () => {
    const state = stateFor("| A | B |\n| --- | --- |\n| 1 | 2 |");
    const next = apply(state, computeSetColumnWidths(state, tableOf(state), [10, 10]));
    expect(widthsOf(next)).not.toBeNull();
  });

  it("handles a table that ends the document and rows with no closing pipe", () => {
    const state = stateFor("| A | B\n| --- | ---\n| 1 | 2");
    const next = apply(state, computeSetColumnWidths(state, tableOf(state), [12, 6]));
    expect(next).toBe(`| A | B\n| ${"-".repeat(47)} | ${"-".repeat(23)}\n| 1 | 2`);
  });

  it("answers null for a list of widths that does not match the columns", () => {
    const state = stateFor(T);
    expect(computeSetColumnWidths(state, tableOf(state), [10, 10])).toBeNull();
  });
});

describe("computeSetColumnAlign", () => {
  it("rewrites one delimiter cell and keeps its count of dashes", () => {
    const state = stateFor(T);
    expect(at(apply(state, computeSetColumnAlign(state, cellAt(state, T.indexOf("A")), "center")).split("\n"), 1)).toBe("| :---: | :---: | ---: |");
    const right = cellAt(state, T.indexOf("C"));
    expect(at(apply(state, computeSetColumnAlign(state, right, null)).split("\n"), 1)).toBe("| --- | :---: | --- |");
    expect(computeSetColumnAlign(state, right, "right")).toBeNull();
  });

  it("reads each column's alignment from the delimiter row", () => {
    const state = stateFor(T);
    expect(columnAlignments(state, tableOf(state))).toEqual([null, "center", "right"]);
  });
});

describe("computeSetColumnAlign in a table that states widths", () => {
  it("keeps the column's weight, so clearing an alignment never drops the widths a resize set", () => {
    const state = stateFor(T);
    const resized = apply(state, computeSetColumnWidths(state, tableOf(state), [20, 10, 8]));
    const sized = stateFor(resized);
    const before = statedWidths(sized, tableOf(sized));
    expect(before).not.toBeNull();
    // Clear the centre and right alignments: the colons go and the weights stay.
    let next = apply(sized, computeSetColumnAlign(sized, cellAt(sized, resized.indexOf("B")), null));
    const nextState = stateFor(next);
    next = apply(nextState, computeSetColumnAlign(nextState, cellAt(nextState, next.indexOf("C")), null));
    expect(widthsOf(next)).toEqual(before);
  });
});

describe("computeMoveColumn", () => {
  it("moves a column in every row, the delimiter row included, so its alignment goes with it", () => {
    const state = stateFor(T);
    expect(apply(state, computeMoveColumn(state, tableOf(state), 2, 0))).toBe("| C | A | B |\n| ---: | --- | :---: |\n| 3 | 1 | 2 |\n| <br>z | x \\| y |  |");
  });

  it("moves a column right, keeping escaped pipes, <br> and empty cells as written", () => {
    const state = stateFor(T);
    expect(apply(state, computeMoveColumn(state, tableOf(state), 0, 2))).toBe("| B | C | A |\n| :---: | ---: | --- |\n| 2 | 3 | 1 |\n|  | <br>z | x \\| y |");
  });

  it("leaves a row too short to have the column alone", () => {
    const state = stateFor("| A | B | C |\n| --- | --- | --- |\n| 1 |");
    expect(apply(state, computeMoveColumn(state, tableOf(state), 2, 0))).toBe("| C | A | B |\n| --- | --- | --- |\n| 1 |");
  });

  it("keeps stated widths with their columns", () => {
    const state = stateFor(`| A | B |\n| ${"-".repeat(50)} | ${"-".repeat(25)} |\n| 1 | 2 |`);
    const next = apply(state, computeMoveColumn(state, tableOf(state), 1, 0));
    expect(widthsOf(next)).toEqual([25, 50]);
  });

  it("answers null for a move that moves nothing", () => {
    const state = stateFor(T);
    expect(computeMoveColumn(state, tableOf(state), 1, 1)).toBeNull();
  });
});

describe("computeMoveRow", () => {
  it("reorders data rows, and the header never moves", () => {
    const doc = "| H |\n| --- |\n| 1 |\n| 2 |\n| 3 |";
    const state = stateFor(doc);
    expect(apply(state, computeMoveRow(state, tableOf(state), 3, 1))).toBe("| H |\n| --- |\n| 3 |\n| 1 |\n| 2 |");
    expect(apply(state, computeMoveRow(state, tableOf(state), 1, 3))).toBe("| H |\n| --- |\n| 2 |\n| 3 |\n| 1 |");
    expect(computeMoveRow(state, tableOf(state), 1, 0)).toBeNull();
    expect(computeMoveRow(state, tableOf(state), 0, 2)).toBeNull();
  });

  it("touches nothing outside the data rows", () => {
    const doc = "Intro\n\n| H |\n| --- |\n| 1 |\n| 2 |\n\nOutro";
    const state = stateFor(doc);
    expect(apply(state, computeMoveRow(state, tableOf(state), 2, 1))).toBe("Intro\n\n| H |\n| --- |\n| 2 |\n| 1 |\n\nOutro");
  });
});

describe("inserting and deleting columns keep the other columns' widths", () => {
  const sized = `| A | B |\n| ${"-".repeat(50)} | ${"-".repeat(25)} |\n| 1 | 2 |`;

  it("gives a new column in a table that states widths the average width, not a bare ---", () => {
    const state = stateFor(sized);
    const next = apply(state, computeInsertColumn(state, cellAt(state, sized.indexOf("A")), "right"));
    expect(widthsOf(next)).toEqual([50, 38, 25]);
  });

  it("gives a new column in a table that states none a plain ---, and the table still states none", () => {
    const state = stateFor(T);
    const next = apply(state, computeInsertColumn(state, cellAt(state, T.indexOf("A")), "right"));
    expect(next.split("\n")[1]).toBe("| --- | --- | :---: | ---: |");
  });

  it("keeps the others' shares when a column is deleted, so the table goes on stating widths", () => {
    const doc = `| A | B | C |\n| ${"-".repeat(40)} | ${"-".repeat(20)} | ${"-".repeat(15)} |\n| 1 | 2 | 3 |`;
    const state = stateFor(doc);
    const next = apply(state, computeDeleteColumn(state, cellAt(state, doc.indexOf("B"))));
    expect(widthsOf(next)).toEqual([51, 19]);
  });

  it("goes on stating widths when a deleted column leaves the rest with equal dashes", () => {
    const doc = `| A | B | C |\n| ${"-".repeat(40)} | ${"-".repeat(40)} | ${"-".repeat(10)} |\n| 1 | 2 | 3 |`;
    const state = stateFor(doc);
    const next = apply(state, computeDeleteColumn(state, cellAt(state, doc.indexOf("C"))));
    expect(widthsOf(next)).not.toBeNull();
  });

  it("leaves the delimiter row's other cells alone when a column of a table that states no widths is deleted", () => {
    const state = stateFor(T);
    const next = apply(state, computeDeleteColumn(state, cellAt(state, T.indexOf("B"))));
    expect(next.split("\n")[1]).toBe("| --- | ---: |");
  });
});

describe("the renderer reads the widths these edits write", () => {
  it("sizes a table that states widths: each column's share, as a class and a colgroup", () => {
    const html = renderMarkdownToHtml(`| A | B |\n| ${"-".repeat(48)} | ${"-".repeat(24)} |\n| 1 | 2 |`, { tableWidths: true });
    expect(html).toContain('<table class="md-col-widths"><colgroup><col style="width:66.667%"><col style="width:33.333%"></colgroup>');
  });

  it("leaves a table that states none, and every render without the option, as it was", () => {
    expect(renderMarkdownToHtml("| A | B |\n| --- | ---: |\n| 1 | 2 |", { tableWidths: true })).not.toContain("md-col-widths");
    expect(renderMarkdownToHtml("| A | B |\n| --- | ----------- |\n| 1 | 2 |", { tableWidths: true })).not.toContain("md-col-widths");
    expect(renderMarkdownToHtml("| A | B |\n| ---------- | --- |\n| 1 | 2 |")).not.toContain("md-col-widths");
  });

  it("wraps a table in a scroller that carries its source lines", () => {
    const html = renderMarkdownToHtml("| A |\n| --- |\n| 1 |", { tableScroll: true, lineAttribute: true });
    expect(html).toMatch(/^<div class="md-table-scroll" data-md-line="1" data-md-line-end="3"><table>/);
  });
});
