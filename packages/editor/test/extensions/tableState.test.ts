// SPDX-License-Identifier: MIT
/** The table state field: the models it keeps, the one active cell, and when a table falls back to raw text. */
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { ensureSyntaxTree } from "@codemirror/language";
import { EditorSelection, EditorState, type Extension } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import {
  activeCellLocation,
  activeCellRange,
  cellAtPos,
  cellInner,
  cellPosNear,
  cellRecoveryReport,
  insideRenderedTable,
  isWidgetTable,
  printedTablesFacet,
  readingCell,
  selectCell,
  setActiveCell,
  tableCellSync,
  tableEditableFacet,
  tableStateField,
  tablesForAnchoring,
  toggleTableMarkdown,
  widgetTableAt,
} from "../../src/extensions/tableState.js";

const TABLE = "| Name | Role |\n| --- | :---: |\n| Mira | Engineer |\n| Tomas | Gardener |";
const DOC = `Intro\n\n${TABLE}\n\nOutro`;
const tableStart = DOC.indexOf("| Name");

function stateFor(doc: string, anchor = 0, extra: Extension[] = []): EditorState {
  const state = EditorState.create({
    doc,
    selection: EditorSelection.cursor(anchor),
    extensions: [markdown({ base: markdownLanguage }), tableStateField, ...extra],
  });
  ensureSyntaxTree(state, state.doc.length, 5000);
  // The field may have been made from a partial parse. Any transaction works it out again.
  return state.update({}).state;
}

function tables(state: EditorState) {
  return state.field(tableStateField).tables;
}

/** The offset of `text` in the document, plus `offset`. */
function posOf(state: EditorState, text: string, offset = 0): number {
  return state.doc.toString().indexOf(text) + offset;
}

describe("cellInner", () => {
  it("trims the padding around a cell's text", () => {
    expect(cellInner(" Mira ", 10, 16)).toEqual({ innerFrom: 11, innerTo: 15 });
  });
  it("puts a blank cell one pad space in", () => {
    expect(cellInner("  ", 10, 12)).toEqual({ innerFrom: 11, innerTo: 11 });
  });
  it("handles `||`, a cell with no width", () => {
    expect(cellInner("", 10, 10)).toEqual({ innerFrom: 10, innerTo: 10 });
  });
  it("puts the cursor of `| |` on the right pipe", () => {
    expect(cellInner(" ", 10, 11)).toEqual({ innerFrom: 11, innerTo: 11 });
  });
});

describe("tableStateField: models", () => {
  it("models every top-level table: rows, cell spans, inner text, alignments", () => {
    const state = stateFor(DOC);
    const [table] = tables(state);
    expect(table).toBeDefined();
    expect(table!.raw).toBeNull();
    expect(table!.rows).toHaveLength(3);
    expect(table!.columns).toBe(2);
    expect(table!.aligns).toEqual([null, "center"]);
    const first = table!.rows[1]![0]!;
    expect(state.sliceDoc(first.innerFrom, first.innerTo)).toBe("Mira");
    expect(state.sliceDoc(table!.lineFrom, table!.lineTo)).toBe(TABLE);
  });

  it("keeps an untouched table's model, and its id, across an edit elsewhere", () => {
    const state = stateFor(DOC);
    const before = tables(state)[0]!;
    const next = state.update({ changes: { from: 0, insert: "More " } }).state;
    const after = tables(next)[0]!;
    expect(after.id).toBe(before.id);
    expect(after.from).toBe(before.from + 5);
    expect(next.sliceDoc(after.rows[1]![0]!.innerFrom, after.rows[1]![0]!.innerTo)).toBe("Mira");
  });

  it("keeps the id of a table whose cells change", () => {
    const state = stateFor(DOC);
    const before = tables(state)[0]!;
    const next = state.update({ changes: { from: posOf(state, "Mira", 3), insert: "!" } }).state;
    expect(tables(next)[0]!.id).toBe(before.id);
  });

  it("gives the halves of a table split by a blank line different ids", () => {
    const state = stateFor(DOC);
    const before = tables(state)[0]!;
    const split = state.update({ changes: { from: posOf(state, "| Tomas"), insert: "\n| x | y |\n| --- | --- |\n" } }).state;
    const ids = tables(split).map((table) => table.id);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
    expect(ids).toContain(before.id);
  });

  it("shows raw text with the preference off, for a table switched to raw text, and for a table inside a list", () => {
    expect(tables(stateFor(DOC, 0, [printedTablesFacet.of(false)]))[0]!.raw).toBe("preference");
    const state = stateFor(DOC);
    const switched = state.update({ effects: toggleTableMarkdown.of(tableStart), selection: { anchor: tableStart + 3 } }).state;
    expect(tables(switched)[0]!.raw).toBe("markdown");
    // Leaving the table ends it.
    expect(tables(switched.update({ selection: { anchor: 0 } }).state)[0]!.raw).toBeNull();
    const nested = stateFor("- item\n\n  | a | b |\n  | --- | --- |\n  | 1 | 2 |\n");
    expect(tables(nested).map((table) => table.raw)).toEqual(["nested"]);
  });

  it("goes raw for a selection that covers only part of the table, and tints one that covers all of it", () => {
    const state = stateFor(DOC);
    const partial = state.update({ selection: EditorSelection.range(0, posOf(state, "Mira")) }).state;
    expect(tables(partial)[0]!.raw).toBe("selection");
    const all = state.update({ selection: EditorSelection.range(0, state.doc.length) }).state;
    expect(tables(all)[0]!.raw).toBeNull();
    expect(tables(all)[0]!.selected).toBe(true);
  });

  it("goes raw when a comment marker pair crosses two cells, and not for one inside a cell", () => {
    const inside = DOC.replace("Mira", "<!--mica:c:abcdef12-->Mira<!--/mica:c:abcdef12-->");
    expect(tables(stateFor(inside))[0]!.raw).toBeNull();
    const crossing = DOC.replace("Mira | Engineer", "<!--mica:c:abcdef12-->Mira | Engineer<!--/mica:c:abcdef12-->");
    expect(tables(stateFor(crossing))[0]!.raw).toBe("markers");
  });

  it("goes raw for a pair that opens above the table and closes inside it, and for a marker with no partner", () => {
    const reaching = DOC.replace("Intro", "<!--mica:c:abcdef12-->Intro").replace("Mira", "Mira<!--/mica:c:abcdef12-->");
    expect(tables(stateFor(reaching))[0]!.raw).toBe("markers");
    const orphan = DOC.replace("Mira", "<!--mica:s+:abcdef12-->Mira");
    expect(tables(stateFor(orphan))[0]!.raw).toBe("markers");
    // A pair that is wholly outside the table does not concern it.
    const outside = DOC.replace("Intro", "<!--mica:c:abcdef12-->Intro<!--/mica:c:abcdef12-->");
    expect(tables(stateFor(outside))[0]!.raw).toBeNull();
  });
});

describe("tableStateField: the active cell", () => {
  it("opens the cell a selection lands in, with its inner text as the range", () => {
    const state = stateFor(DOC);
    const next = state.update({ selection: { anchor: posOf(state, "Mira", 1) } }).state;
    const range = activeCellRange(next);
    expect(range && next.sliceDoc(range.from, range.to)).toBe("Mira");
  });

  it("ignores its own mirror and keeps padding typed at either end", () => {
    const state = stateFor(DOC);
    let next = state.update({ selection: { anchor: posOf(state, "Mira", 3) } }).state;
    const range = activeCellRange(next)!;
    // A space typed at the end of the cell, as the cell editor forwards it.
    next = next.update({
      changes: { from: range.to, insert: " " },
      selection: { anchor: range.to + 1 },
      annotations: tableCellSync.of(true),
    }).state;
    const after = activeCellRange(next)!;
    expect(next.sliceDoc(after.from, after.to)).toBe("Mira ");
  });

  it("follows its cell when a row is inserted above it", () => {
    const state = stateFor(DOC);
    let next = state.update({ selection: { anchor: posOf(state, "Gardener", 2) } }).state;
    const key = next.field(tableStateField).active!.key;
    const rowStart = next.doc.lineAt(posOf(next, "| Mira")).from;
    next = next.update({ changes: { from: rowStart, insert: "|  |  |\n" } }).state;
    const location = activeCellLocation(next.field(tableStateField));
    expect(location).not.toBeNull();
    expect(location!.row).toBe(3);
    expect(location!.col).toBe(1);
    expect(next.field(tableStateField).active!.key).toBe(key);
    const range = activeCellRange(next)!;
    expect(next.sliceDoc(range.from, range.to)).toBe("Gardener");
  });

  it("follows its cell when a column is inserted to its left", () => {
    const state = stateFor(DOC);
    let next = state.update({ selection: { anchor: posOf(state, "Engineer", 2) } }).state;
    const doc = next.doc.toString();
    // A column insertion: " |" at the start of each row's target span.
    const inserts = [
      { from: doc.indexOf(" Role"), insert: " |" },
      { from: doc.indexOf(" :---:"), insert: " --- |" },
      { from: doc.indexOf(" Engineer"), insert: " |" },
      { from: doc.indexOf(" Gardener"), insert: " |" },
    ];
    next = next.update({ changes: inserts }).state;
    const range = activeCellRange(next)!;
    expect(range).not.toBeNull();
    expect(next.sliceDoc(range.from, range.to)).toBe("Engineer");
  });

  it("closes when its row is deleted", () => {
    const state = stateFor(DOC);
    let next = state.update({ selection: { anchor: posOf(state, "Gardener", 2) } }).state;
    const line = next.doc.lineAt(posOf(next, "Gardener"));
    next = next.update({ changes: { from: line.from - 1, to: line.to } }).state;
    expect(activeCellRange(next)).toBeNull();
  });

  it("never opens for someone who may not edit, or in a read-only editor", () => {
    const viewer = stateFor(DOC, 0, [tableEditableFacet.of(false)]);
    expect(activeCellRange(viewer.update({ selection: { anchor: posOf(viewer, "Mira", 1) } }).state)).toBeNull();
    const readOnly = stateFor(DOC, 0, [EditorState.readOnly.of(true)]);
    expect(activeCellRange(readOnly.update({ selection: { anchor: posOf(readOnly, "Mira", 1) } }).state)).toBeNull();
  });

  it("closes when the selection leaves the table", () => {
    const state = stateFor(DOC);
    const inCell = state.update({ selection: { anchor: posOf(state, "Mira", 1) } }).state;
    expect(activeCellRange(inCell.update({ selection: { anchor: 0 } }).state)).toBeNull();
  });

  it("opens and closes on the effect", () => {
    const state = stateFor(DOC);
    const opened = state.update({ effects: setActiveCell.of(posOf(state, "Tomas", 1)) }).state;
    const range = activeCellRange(opened)!;
    expect(opened.sliceDoc(range.from, range.to)).toBe("Tomas");
    expect(activeCellRange(opened.update({ effects: setActiveCell.of(null) }).state)).toBeNull();
  });
});

describe("the cell helpers", () => {
  it("find the cell at a position, and the nearest cell text for a position between cells", () => {
    const state = stateFor(DOC);
    const table = tables(state)[0]!;
    expect(cellAtPos(table, posOf(state, "Engineer", 2))).toMatchObject({ row: 1, col: 1 });
    expect(cellAtPos(table, posOf(state, "| --- |", 3))).toBeNull();
    // On the delimiter row: the nearest end of the nearest cell's text.
    const near = cellPosNear(table, posOf(state, "| --- |", 1))!;
    expect(cellAtPos(table, near)).not.toBeNull();
    expect(cellPosNear({ rows: [] }, 4)).toBeNull();
  });

  it("select a cell's text, or put a cursor at either end of it", () => {
    const state = stateFor(DOC);
    const table = tables(state)[0]!;
    const all = selectCell(table, 2, 0)!;
    expect(state.sliceDoc(all.from, all.to)).toBe("Tomas");
    expect(selectCell(table, 2, 0, "start")!.head).toBe(all.from);
    expect(selectCell(table, 2, 0, "end")!.head).toBe(all.to);
    expect(selectCell(table, 9, 0)).toBeNull();
  });

  it("say whether the table at a position is drawn as a table", () => {
    const state = stateFor(DOC);
    expect(isWidgetTable(state, tableStart)).toBe(true);
    expect(isWidgetTable(state, 0)).toBe(false);
    expect(isWidgetTable(stateFor(DOC, 0, [printedTablesFacet.of(false)]), tableStart)).toBe(false);
  });

  it("lay out every table for placing a marker, nested ones included, and find a cell by its line and column", () => {
    const doc = `${DOC}\n\n- item\n\n  | a | b |\n  | --- | --- |\n  | 1 | 2 |\n`;
    const state = EditorState.create({ doc, extensions: [markdown({ base: markdownLanguage })] });
    const layouts = tablesForAnchoring(state);
    expect(layouts).toHaveLength(2);
    expect(layouts[0]!.rows).toHaveLength(3);
    const cell = readingCell(layouts, state.doc, { line: 5, index: 1 })!;
    expect(state.sliceDoc(cell.innerFrom, cell.innerTo)).toBe("Engineer");
    expect(readingCell(layouts, state.doc, { line: 1, index: 0 })).toBeNull();
    expect(readingCell(layouts, state.doc, { line: 99, index: 0 })).toBeNull();
  });
});

describe("insideRenderedTable", () => {
  it("is true for a cursor or a partial range in a drawn table, false outside it or for the whole table", () => {
    const state = stateFor(DOC);
    const table = state.field(tableStateField).tables[0]!;
    expect(insideRenderedTable(state, posOf(state, "Mira", 1))).toBe(true);
    expect(insideRenderedTable(state, 0)).toBe(false);
    expect(insideRenderedTable(state, table.lineTo)).toBe(false);
    expect(insideRenderedTable(state, 0, state.doc.length)).toBe(false);
  });

  it("is false for a raw table", () => {
    const state = stateFor(DOC, 0, [printedTablesFacet.of(false)]);
    expect(insideRenderedTable(state, posOf(state, "Mira", 1))).toBe(false);
  });

  it("is false for a range that only ends where the table starts, or starts where it ends", () => {
    const state = stateFor(DOC);
    const table = state.field(tableStateField).tables[0]!;
    expect(insideRenderedTable(state, 0, table.lineFrom)).toBe(false);
    expect(insideRenderedTable(state, table.lineTo, state.doc.length)).toBe(false);
  });

  it("is true for a cursor at the table's start, which would type into the header row", () => {
    const state = stateFor(DOC);
    const table = state.field(tableStateField).tables[0]!;
    expect(insideRenderedTable(state, table.lineFrom)).toBe(true);
  });
});

describe("the end of a drawn table", () => {
  // The last row has no closing pipe, so its last cell's text runs to the end of the table.
  const OPEN = "Intro\n\nName | Role\n--- | ---\nMira | Engineer\n\nOutro";
  const lastCell = (state: EditorState) => {
    const rows = tables(state)[0]!.rows;
    const row = rows[rows.length - 1]!;
    return row[row.length - 1]!;
  };

  it("is inside the last cell when the last row has no closing pipe", () => {
    const state = stateFor(OPEN);
    const table = tables(state)[0]!;
    const cell = lastCell(state);
    expect(state.sliceDoc(cell.innerFrom, cell.innerTo)).toBe("Engineer");
    expect(cell.innerTo).toBe(table.lineTo);
    expect(widgetTableAt(state.field(tableStateField), table.lineTo)).toBe(table);
    expect(insideRenderedTable(state, table.lineTo)).toBe(true);
    // One past it is the line break, which is after the table.
    expect(widgetTableAt(state.field(tableStateField), table.lineTo + 1)).toBeNull();
    expect(insideRenderedTable(state, table.lineTo + 1)).toBe(false);
  });

  it("opens the last cell for a cursor there, and for a selection of the cell's whole text", () => {
    const state = stateFor(OPEN);
    const cell = lastCell(state);
    const cursor = state.update({ selection: { anchor: cell.innerTo } }).state;
    expect(activeCellRange(cursor)).toEqual({ from: cell.innerFrom, to: cell.innerTo });
    expect(activeCellLocation(cursor.field(tableStateField))).toMatchObject({ row: 1, col: 1 });
    const whole = state.update({ selection: EditorSelection.range(cell.innerFrom, cell.innerTo) }).state;
    expect(activeCellRange(whole)).toEqual({ from: cell.innerFrom, to: cell.innerTo });
    expect(tables(whole)[0]!.raw).toBeNull();
  });

  it("is inside the last cell when spaces follow its text, and when the table ends the document", () => {
    const spaced = stateFor(OPEN.replace("Engineer", "Engineer  "));
    const table = tables(spaced)[0]!;
    expect(lastCell(spaced).spanTo).toBe(table.lineTo);
    expect(insideRenderedTable(spaced, table.lineTo)).toBe(true);
    expect(activeCellLocation(spaced.update({ selection: { anchor: table.lineTo } }).state.field(tableStateField))).toMatchObject({ row: 1, col: 1 });

    const last = stateFor(OPEN.slice(0, OPEN.indexOf("\n\nOutro")));
    expect(tables(last)[0]!.lineTo).toBe(last.doc.length);
    expect(insideRenderedTable(last, last.doc.length)).toBe(true);
    expect(activeCellLocation(last.update({ selection: { anchor: last.doc.length } }).state.field(tableStateField))).toMatchObject({ row: 1, col: 1 });
  });

  it("is inside the last cell of a row that is shorter than the header", () => {
    const short = stateFor(OPEN.replace("Mira | Engineer", "Mira"));
    const table = tables(short)[0]!;
    expect(insideRenderedTable(short, table.lineTo)).toBe(true);
    expect(activeCellLocation(short.update({ selection: { anchor: table.lineTo } }).state.field(tableStateField))).toMatchObject({ row: 1, col: 0 });
  });

  it.each([
    ["a closing pipe", "| Mira | Engineer |"],
    ["a closing pipe and spaces after it", "| Mira | Engineer |  "],
    ["no leading pipe and a closing pipe", "Mira | Engineer |"],
    ["a pipe that closes a short row", "Mira |"],
  ])("is after the table when the last row has %s", (_name, row) => {
    const state = stateFor(OPEN.replace("Mira | Engineer", row));
    const table = tables(state)[0]!;
    expect(state.sliceDoc(table.lineTo - row.length, table.lineTo)).toBe(row);
    expect(widgetTableAt(state.field(tableStateField), table.lineTo)).toBeNull();
    expect(insideRenderedTable(state, table.lineTo)).toBe(false);
    expect(widgetTableAt(state.field(tableStateField), table.lineTo - 1)).toBe(table);
    const there = state.update({ selection: { anchor: table.lineTo } }).state;
    expect(there.field(tableStateField).active).toBeNull();
  });

  it("closes an open cell for a cursor after a closing pipe, and keeps it for one at the end of an open row", () => {
    const closed = stateFor(DOC, posOf(stateFor(DOC), "Tomas", 1));
    const opened = closed.update({ selection: { anchor: posOf(closed, "Gardener", 2) } }).state;
    expect(opened.field(tableStateField).active).not.toBeNull();
    expect(opened.update({ selection: { anchor: tables(opened)[0]!.lineTo } }).state.field(tableStateField).active).toBeNull();

    const open = stateFor(OPEN);
    const inCell = open.update({ selection: { anchor: posOf(open, "Engineer", 2) } }).state;
    const key = inCell.field(tableStateField).active?.key;
    expect(key).toBeDefined();
    expect(inCell.update({ selection: { anchor: tables(inCell)[0]!.lineTo } }).state.field(tableStateField).active?.key).toBe(key);
  });

  it("leaves a range that starts at the table's end outside it, with or without a closing pipe", () => {
    for (const doc of [DOC, OPEN]) {
      const state = stateFor(doc);
      const table = tables(state)[0]!;
      expect(insideRenderedTable(state, table.lineTo, table.lineTo + 1)).toBe(false);
      expect(insideRenderedTable(state, table.lineTo, state.doc.length)).toBe(false);
    }
  });

  it("opens no cell through setActiveCell at the end of a table with closing pipes, and the last one at the end of an open row", () => {
    const closed = stateFor(DOC);
    expect(closed.update({ effects: setActiveCell.of(tables(closed)[0]!.lineTo) }).state.field(tableStateField).active).toBeNull();
    const open = stateFor(OPEN);
    expect(activeCellLocation(open.update({ effects: setActiveCell.of(tables(open)[0]!.lineTo) }).state.field(tableStateField))).toMatchObject({ row: 1, col: 1 });
  });
});

// Blank and unpadded cells.
//
// A blank `| |` cell's inner range sits on its right pipe, and that of `||`
// or an unpadded `|x|` on a pipe at its left or right. Typing there inserts
// at the very edge of the span. The active cell must survive it: the cell
// editor stays the same (same key), every character lands in that cell, and
// nothing outside it changes.

/** A table from raw cell texts: what is between the pipes, padding included. */
function tableDoc(cells: string[][], { lead = true, trail = true } = {}): string {
  const line = (row: string[]) => `${lead ? "|" : ""}${row.join("|")}${trail ? "|" : ""}`;
  return [line(cells[0]!), line(cells[0]!.map(() => "---")), ...cells.slice(1).map(line)].join("\n");
}

/** Type `text` one character at a time at the cursor, as a cell editor forwards each keystroke. */
function typeInCell(state: EditorState, text: string): EditorState {
  for (const ch of text) {
    const head = state.selection.main.head;
    state = state.update({
      changes: { from: head, insert: ch },
      selection: { anchor: head + ch.length },
      annotations: [tableCellSync.of(true)],
      userEvent: "input.type",
    }).state;
  }
  return state;
}

/** Backspace in the cell, forwarded the same way. */
function backspaceInCell(state: EditorState, times: number): EditorState {
  for (let i = 0; i < times; i++) {
    const head = state.selection.main.head;
    state = state.update({
      changes: { from: head - 1, to: head },
      selection: { anchor: head - 1 },
      annotations: [tableCellSync.of(true)],
      userEvent: "delete.backward",
    }).state;
  }
  return state;
}

function activeRowCol(state: EditorState) {
  const location = activeCellLocation(state.field(tableStateField));
  return location && { row: location.row, col: location.col, key: state.field(tableStateField).active!.key };
}

const BASE = [
  [" A ", " B ", " C "],
  [" 1 ", " x ", " y "],
  [" 2 ", " z ", " w "],
];

describe("tableStateField: typing into blank and unpadded cells", () => {
  const forms = ["", " ", "  ", "   ", " x ", "x"];
  const positions: { name: string; row: number; col: number }[] = [
    { name: "header, first column", row: 0, col: 0 },
    { name: "header, last column", row: 0, col: 2 },
    { name: "first data row, middle column", row: 1, col: 1 },
    { name: "last data row, last column", row: 2, col: 2 },
    { name: "last data row, first column", row: 2, col: 0 },
  ];
  for (const form of forms) {
    for (const { name, row, col } of positions) {
      for (const edge of ["end", "start"] as const) {
        if (edge === "start" && form.trim() === "") {
          continue; // A blank cell has one cursor position.
        }
        it(`${JSON.stringify(form)}: ${name}, typing at the ${edge}`, () => {
          const cells = BASE.map((r) => [...r]);
          cells[row]![col] = form;
          const doc = `Above\n\n${tableDoc(cells)}\n\nBelow`;
          let state = stateFor(doc);
          const cell = tables(state)[0]!.rows[row]![col]!;
          const caret = edge === "end" ? cell.innerTo : cell.innerFrom;
          state = state.update({ selection: { anchor: caret }, userEvent: "select.pointer" }).state;
          const opened = activeRowCol(state);
          expect(opened).toMatchObject({ row, col });
          const lines = state.doc.lines;

          state = typeInCell(state, "Yes");
          expect(activeRowCol(state), "the same cell, the same editor").toEqual(opened);
          expect(state.doc.toString()).toBe(doc.slice(0, caret) + "Yes" + doc.slice(caret));
          const range = activeCellRange(state)!;
          expect(state.sliceDoc(range.from, range.to)).toContain("Yes");
          expect(state.doc.lines).toBe(lines);
          expect(tables(state)).toHaveLength(1);
          expect(tables(state)[0]!.rows).toHaveLength(3);

          state = backspaceInCell(state, 3);
          expect(state.doc.toString()).toBe(doc);
          expect(activeRowCol(state), "still open after Backspace to empty").toEqual(opened);

          state = typeInCell(state, "No");
          expect(state.doc.toString()).toBe(doc.slice(0, caret) + "No" + doc.slice(caret));
          expect(activeRowCol(state)).toEqual(opened);
        });
      }
    }
  }

  for (const pipes of [
    { lead: false, trail: true },
    { lead: true, trail: false },
    { lead: false, trail: false },
  ]) {
    it(`a blank middle cell in a row ${pipes.lead ? "with" : "without"} a leading and ${pipes.trail ? "with" : "without"} a trailing pipe`, () => {
      const cells = BASE.map((r) => [...r]);
      cells[1]![1] = " ";
      const doc = `Above\n\n${tableDoc(cells, pipes)}\n\nBelow`;
      let state = stateFor(doc);
      const cell = tables(state)[0]!.rows[1]![1]!;
      state = state.update({ selection: { anchor: cell.innerTo }, userEvent: "select.pointer" }).state;
      const opened = activeRowCol(state);
      expect(opened).toMatchObject({ row: 1, col: 1 });
      state = typeInCell(state, "Yes");
      expect(activeRowCol(state)).toEqual(opened);
      expect(state.doc.toString()).toBe(doc.slice(0, cell.innerTo) + "Yes" + doc.slice(cell.innerTo));
    });
  }

  it("the last cell of a row with no trailing pipe, typing at its end, where the span ends with the row", () => {
    // There is no blank last cell without a trailing pipe (`| 2 | z | ` is
    // two cells), but an unpadded last cell puts the cursor on the same edge.
    const cells = BASE.map((r) => [...r]);
    cells[2]![2] = " w";
    const doc = `Above\n\n${tableDoc(cells, { lead: true, trail: false })}\n\nBelow`;
    let state = stateFor(doc);
    const cell = tables(state)[0]!.rows[2]![2]!;
    state = state.update({ selection: { anchor: cell.innerTo }, userEvent: "select.pointer" }).state;
    const opened = activeRowCol(state);
    state = typeInCell(state, "Yes");
    expect(activeRowCol(state)).toEqual(opened);
    expect(state.doc.toString()).toBe(doc.slice(0, cell.innerTo) + "Yes" + doc.slice(cell.innerTo));
  });

  it("a change from elsewhere at the edge of the same blank cell keeps it open", () => {
    const cells = BASE.map((r) => [...r]);
    cells[1]![1] = " ";
    const doc = `Above\n\n${tableDoc(cells)}\n\nBelow`;
    let state = stateFor(doc);
    const cell = tables(state)[0]!.rows[1]![1]!;
    state = state.update({ selection: { anchor: cell.innerTo }, userEvent: "select.pointer" }).state;
    const opened = activeRowCol(state);
    // No annotation and no selection: not this editor's own typing.
    state = state.update({ changes: { from: cell.innerTo, insert: "Z" } }).state;
    expect(activeRowCol(state)).toEqual(opened);
    const range = activeCellRange(state)!;
    expect(state.sliceDoc(range.from, range.to)).toBe("Z");
  });

  it("still closes when a change from elsewhere deletes the row", () => {
    const cells = BASE.map((r) => [...r]);
    cells[1]![1] = " ";
    const doc = `Above\n\n${tableDoc(cells)}\n\nBelow`;
    let state = stateFor(doc);
    const cell = tables(state)[0]!.rows[1]![1]!;
    state = state.update({ selection: { anchor: cell.innerTo }, userEvent: "select.pointer" }).state;
    state = typeInCell(state, "Ye");
    const line = state.doc.lineAt(state.selection.main.head);
    state = state.update({ changes: { from: line.from - 1, to: line.to } }).state;
    expect(activeCellRange(state)).toBeNull();
  });
});

const DECISIONS = [
  "## Decisions for the launch",
  "",
  "Fill in the Decision column.",
  "",
  "**Venue and catering**",
  "",
  "| # | Question | Recommendation | Decision |",
  "|---|---|---|---|",
  "| 1 | Which hall to book | The riverside hall, for its daylight. | |",
  "| 2 | Lunch or evening | Lunch, so that families can come. | |",
  "",
  "**Invitations**",
  "",
  "| # | Question | Recommendation | Decision |",
  "|---|---|---|---|",
  "| 6 | When the invitations go out | Three weeks ahead. | |",
].join("\n");

describe("tableStateField: two tables with a blank last column", () => {
  it('"Yes" in every Decision cell stays in its cell, and both tables and the paragraphs between them survive', () => {
    let state = stateFor(DECISIONS);
    const decisionCells = () => tables(state).flatMap((table) => table.rows.slice(1).map((row) => row[3]!));
    expect(tables(state)).toHaveLength(2);
    for (let i = 0; i < decisionCells().length; i++) {
      const cell = decisionCells()[i]!;
      state = state.update({ selection: { anchor: cell.innerTo }, userEvent: "select.pointer" }).state;
      const opened = activeRowCol(state);
      state = typeInCell(state, "Yes");
      expect(activeRowCol(state)).toEqual(opened);
    }
    expect(state.doc.toString()).toBe(DECISIONS.replace(/\| \|$/gm, "| Yes|"));
    expect(tables(state)).toHaveLength(2);
    expect(tables(state).map((table) => table.rows.length)).toEqual([3, 2]);
  });
});

describe("tableStateField: a cell lost to its own edit is opened again", () => {
  it("opens the same row and column under the same key, and reports the row and column only", () => {
    const reports: unknown[] = [];
    const saved = cellRecoveryReport.listener;
    cellRecoveryReport.listener = (where) => reports.push(where);
    try {
      let state = stateFor(DECISIONS);
      const cell = tables(state)[0]!.rows[1]![3]!;
      state = state.update({ selection: { anchor: cell.innerTo }, userEvent: "select.pointer" }).state;
      const opened = activeRowCol(state);
      // A change a cell editor never makes, since it escapes pipes: it
      // splits the cell, so the mapped range no longer fits one cell.
      state = state.update({
        changes: { from: cell.innerTo, insert: "a|b" },
        selection: { anchor: cell.innerTo + 3 },
        annotations: [tableCellSync.of(true)],
        userEvent: "input.type",
      }).state;
      expect(activeRowCol(state)).toEqual(opened);
      expect(reports).toEqual([{ row: 1, col: 3 }]);
    } finally {
      cellRecoveryReport.listener = saved;
    }
  });

  it("does not open again a cell that a change from elsewhere took away", () => {
    const reports: unknown[] = [];
    const saved = cellRecoveryReport.listener;
    cellRecoveryReport.listener = (where) => reports.push(where);
    try {
      let state = stateFor(DECISIONS);
      const cell = tables(state)[0]!.rows[1]![3]!;
      state = state.update({ selection: { anchor: cell.innerTo }, userEvent: "select.pointer" }).state;
      state = state.update({ changes: { from: cell.innerTo, insert: "a|b" } }).state;
      expect(activeCellRange(state)).toBeNull();
      expect(reports).toEqual([]);
    } finally {
      cellRecoveryReport.listener = saved;
    }
  });

  it("reports to no one by default", () => {
    expect(cellRecoveryReport.listener).toBeNull();
  });
});

describe("tableStateField: text that runs on from a table", () => {
  it("marks the first row that is a line written under the table and not a row", () => {
    const state = stateFor("| a | b |\n|---|---|\n| 1 | 2 |\nplain text\n**bold**\n\nafter");
    expect(tables(state)[0]!.strayRow).toBe(2);
  });

  it("marks the header of a second table that the first one swallowed", () => {
    const state = stateFor("| a | b |\n|---|---|\n| 1 | 2 |\n| c | d |\n|---|---|\n| 3 | 4 |");
    expect(tables(state)[0]!.strayRow).toBe(2);
  });

  it("is null for a table whose every row has its pipes", () => {
    expect(tables(stateFor(DOC))[0]!.strayRow).toBeNull();
    expect(tables(stateFor("| a | b |\n|---|---|\n| 1 | 2 |\n3 | 4\n\nafter"))[0]!.strayRow).toBeNull();
  });
});
