// SPDX-License-Identifier: MIT
/** Where a new comment's markers go: wrapping, attaching a thread again, a selection made in a rendered view, tables and code. */
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { syntaxTree } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { markers, placement } from "@micadocs/core";
import { describe, expect, it } from "vitest";
import { tablesForAnchoring } from "../../src/extensions/tableState.js";
import { MICA_MARKDOWN_EXTENSIONS } from "../../src/markdown/parser.js";
import { anchorScanField } from "../../src/review/commentAnchorDecorations.js";
import {
  commentInsertAt,
  commentWrapChange,
  isCommentRefusal,
  locateReadingSelection,
  reanchorInsertAt,
  reanchorWrapChange,
  safeAnchorRange,
  splitsAnchorPair,
  type CommentInsert,
  type CommentRefusal,
  type SourceSpan,
} from "../../src/review/commentInsert.js";
import { at, must } from "../support/at.js";

const T = "tokenAAAAA";
const N = "newTokenZZ";
const c = (token: string, text: string) => `<!--mica:c:${token}-->${text}<!--/mica:c:${token}-->`;
const segmentsOf = (text: string) => markers.scan(text).segments;

function stateWith(doc: string, anchor: number, head = anchor) {
  return EditorState.create({ doc, selection: { anchor, head }, extensions: [anchorScanField] });
}

/** The editor's own parser: footnotes and math on top of tables, task lists and the rest. */
function mdState(doc: string, anchor = 0, head = anchor) {
  return EditorState.create({ doc, selection: { anchor, head }, extensions: [markdown({ base: markdownLanguage, extensions: MICA_MARKDOWN_EXTENSIONS }), anchorScanField] });
}

function placed(result: CommentInsert | CommentRefusal): CommentInsert {
  if (isCommentRefusal(result)) {
    throw new Error(`expected a comment, but it was refused: ${result.refused}`);
  }
  return result;
}

function applied(state: EditorState, result: CommentInsert): string {
  return state.update({ changes: result.changes }).newDoc.toString();
}

describe("commentInsert: wrapping", () => {
  it("wraps a selection and puts the cursor before the close marker", () => {
    const state = stateWith("say hello world", 4, 9);
    const result = placed(commentWrapChange(state, N));
    const text = applied(state, result);
    expect(text).toBe(`say ${c(N, "hello")} world`);
    expect(result).toMatchObject({ token: N, from: 4, to: 9, wrapped: true });
    expect(result.selection.anchor).toBe(text.indexOf(`<!--/mica:c:${N}-->`));
  });

  it("writes a guard before a marker that begins a line, and still reports the text it wrapped", () => {
    const state = stateWith("hello world", 0, 5);
    const result = placed(commentWrapChange(state, N));
    const text = applied(state, result);
    expect(text).toBe(`&#8288;${c(N, "hello")} world`);
    expect(state.sliceDoc(result.from, result.to)).toBe("hello");
    expect(result.selection.anchor).toBe(text.indexOf(`<!--/mica:c:${N}-->`));
  });

  it("falls back to a point comment when the range would split a pair", () => {
    const doc = `ab ${c(T, "cd ef")} gh`;
    const from = doc.indexOf("b ");
    const to = doc.indexOf("ef");
    const state = stateWith(doc, from, to);
    const result = placed(commentWrapChange(state, N));
    expect(result.wrapped).toBe(false);
    const text = applied(state, result);
    expect(text).toBe(`a${c(N, "")}b ${c(T, "cd ef")} gh`);
    expect(segmentsOf(text)).toHaveLength(2);
  });

  it("nests cleanly inside, or around, an existing anchor", () => {
    const doc = `ab ${c(T, "cd ef")} gh`;
    expect(splitsAnchorPair(segmentsOf(doc), doc.indexOf("cd"), doc.indexOf("ef") + 2)).toBe(false);
    expect(splitsAnchorPair(segmentsOf(doc), 0, doc.length)).toBe(false);
    expect(splitsAnchorPair(segmentsOf(doc), 0, doc.indexOf("ef"))).toBe(true);
    expect(splitsAnchorPair(segmentsOf(doc), doc.indexOf("ef"), doc.length)).toBe(true);
    expect(splitsAnchorPair(segmentsOf(doc), 5, 6)).toBe(true);
  });

  it("inserts a point comment for an empty selection", () => {
    const state = stateWith("hello", 2);
    const result = placed(commentWrapChange(state, N));
    expect(result.wrapped).toBe(false);
    expect(result.changes).toHaveLength(1);
    expect(applied(state, result)).toBe(`he${c(N, "")}llo`);
  });

  it("writes what the format library writes, as two insertions that leave the text between them alone", () => {
    const doc = "- Rolls with seeds\n\nOrders close at noon.\nLate orders ship on Monday.\n";
    for (const select of ["- Rolls", "Late orders", "noon.\nLate", "seeds"]) {
      const from = doc.indexOf(select);
      const result = placed(commentInsertAt(doc, from, from + select.length, N));
      expect(result.changes).toHaveLength(2);
      const text = applied(stateWith(doc, 0), result);
      expect(text).toBe(textFromCore(doc, from, from + select.length));
    }
  });

  it("refuses with the format's reason where the format does", () => {
    const fence = "Intro\n\n```py\ncatalogue = load()\n```\n";
    const inFence = fence.indexOf("load");
    expect(commentInsertAt(fence, inFence, inFence + 4, N)).toEqual({ refused: "inside_code_block" });
    const front = "---\ntitle: Plan\n---\n\nBody text.\n";
    expect(commentInsertAt(front, 4, 9, N)).toEqual({ refused: "inside_front_matter" });
    expect(commentInsertAt("x <Card title=\n", 5, 9, N)).toEqual({ refused: "inside_tag" });
    expect(commentInsertAt("hello", 0, 5, "bad token")).toEqual({ refused: "invalid_token" });
    expect(commentInsertAt(c(N, "hello"), 0, 0, N)).toEqual({ refused: "token_in_use" });
  });
});

/** The text `placement.addComment` writes for the same request. */
function textFromCore(doc: string, from: number, to: number): string {
  return placement.addComment(doc, { start: from, end: to }, N).text;
}

describe("commentInsert: attaching a thread to the selection again", () => {
  it("wraps the selection with the given token, exactly as a new comment would", () => {
    const state = stateWith("hello world", 6, 11);
    const result = must(reanchorWrapChange(state, T), "the change");
    expect(result.wrapped).toBe(true);
    const text = applied(state, result);
    expect(text).toBe(`hello ${c(T, "world")}`);
    expect(at(segmentsOf(text), 0).token).toBe(T);
  });

  it("refuses an empty selection", () => {
    expect(reanchorWrapChange(stateWith("hello world", 3), T)).toBeNull();
    expect(reanchorInsertAt("hello world", 3, 3, T, [])).toBeNull();
  });

  it("refuses a selection that would split an existing pair", () => {
    const doc = `ab ${c(N, "cd ef")} gh`;
    expect(reanchorWrapChange(stateWith(doc, doc.indexOf("b "), doc.indexOf("ef")), T)).toBeNull();
    expect(reanchorInsertAt(doc, doc.indexOf("b "), doc.indexOf("ef"), T)).toBeNull();
  });

  it("nests inside, or around, an existing pair", () => {
    const doc = `ab ${c(N, "cd ef")} gh`;
    const inside = reanchorWrapChange(stateWith(doc, doc.indexOf("cd"), doc.indexOf("ef") + 2), T);
    expect(inside?.wrapped).toBe(true);
    const around = reanchorWrapChange(stateWith(doc, 0, doc.length), T);
    expect(around?.wrapped).toBe(true);
  });

  it("refuses a place the format refuses, and a token whose markers are still in the document", () => {
    const fence = "```py\ncatalogue = load()\n```\n";
    expect(reanchorInsertAt(fence, 6, 15, T)).toBeNull();
    const doc = `<!--mica:c:${T}--> left behind, and more text`;
    expect(reanchorInsertAt(doc, doc.indexOf("more"), doc.length, T)).toBeNull();
  });
});

describe("commentInsert: a selection made in a rendered view", () => {
  const state = mdState(["# Title", "", "Some **bold** words here.", "Second line of the paragraph."].join("\n"));
  const { doc } = state;

  it("anchors to the exact words when they occur once in the selected lines", () => {
    const range = locateReadingSelection(state, { fromLine: 3, toLine: 3, text: "words here" });
    expect(range).toEqual({ from: doc.line(3).from + 14, to: doc.line(3).from + 24 });
  });

  it("ignores markers already in the source when matching", () => {
    const marked = mdState(`Some ${c(T, "bold")} words here.`);
    const range = must(locateReadingSelection(marked, { fromLine: 1, toLine: 1, text: "bold words" }), "the range");
    expect(marked.sliceDoc(range.from, range.to)).toBe(`bold<!--/mica:c:${T}--> words`);
  });

  it("ends at the last word chosen: a comment that begins right after it is left out, so the words are wrapped", () => {
    const marked = mdState(`Read some words${c(T, " here")}.`);
    const range = must(locateReadingSelection(marked, { fromLine: 1, toLine: 1, text: "some words" }), "the range");
    expect(marked.sliceDoc(range.from, range.to)).toBe("some words");
    const insert = placed(commentInsertAt(marked.doc, range.from, range.to, N));
    expect(insert.wrapped).toBe(true);
    expect(applied(marked, insert)).toBe(`Read ${c(N, "some words")}${c(T, " here")}.`);
  });

  it("anchors words that are exactly a commented phrase inside that comment, without its close marker", () => {
    const marked = mdState(`Some ${c(T, "bold")} words here.`);
    const range = must(locateReadingSelection(marked, { fromLine: 1, toLine: 1, text: "bold" }), "the range");
    expect(marked.sliceDoc(range.from, range.to)).toBe("bold");
    const insert = placed(commentInsertAt(marked.doc, range.from, range.to, N));
    expect(insert.wrapped).toBe(true);
    expect(applied(marked, insert)).toBe(`Some ${c(T, c(N, "bold"))} words here.`);
  });

  it("takes in the close marker of a comment that began inside the words, so its pair stays whole", () => {
    const marked = mdState(`Some ${c(T, "bold")} words here.`);
    const range = must(locateReadingSelection(marked, { fromLine: 1, toLine: 1, text: "Some bold" }), "the range");
    expect(marked.sliceDoc(range.from, range.to)).toBe(`Some ${c(T, "bold")}`);
    expect(placed(commentInsertAt(marked.doc, range.from, range.to, N)).wrapped).toBe(true);
  });

  it("falls back to the block after its opening syntax when the words cannot be placed", () => {
    const range = locateReadingSelection(state, { fromLine: 1, toLine: 1, text: "Title text that is not there" });
    expect(range).toEqual({ from: doc.line(1).from + 2, to: doc.line(1).to });
  });

  it("covers all the lines of a selection that does not match word for word", () => {
    const range = locateReadingSelection(state, { fromLine: 3, toLine: 4, text: "bold words here. Second line" });
    expect(range).toEqual({ from: doc.line(3).from, to: doc.line(4).to });
  });

  it("returns null for an empty selection or a line the document does not have", () => {
    expect(locateReadingSelection(state, { fromLine: 3, toLine: 3, text: "  " })).toBeNull();
    expect(locateReadingSelection(state, { fromLine: 9, toLine: 9, text: "x" })).toBeNull();
  });
});

// A table whose cells hold bold text and code: words selected in a rendered
// view do not match the source word for word, and a comment written before a
// row's first pipe would make the row an HTML block and unmake the table.
const TABLE_DOC = [
  "Fill in the Notes column.", // 1
  "", // 2
  "| # | Plant | Advice | Notes |", // 3
  "|---|---|---|---|", // 4
  "| 1 | Tomato seeds | From the packet: **$2 a packet, $4 for three**. Swaps cost $0. | |", // 5
  "| 3 | Where the seed tray goes | **By the door** (`shelf-2`), away from the heater. | |", // 6
  "| 4 | Old compost | **Spread** it once the frost has passed. | |", // 7
  "", // 8
  "After the table.", // 9
].join("\n");

/** How many tables the document has once a comment is written around `range`. */
function tablesAfterInsert(doc: string, range: SourceSpan): number {
  const text = doc.slice(0, range.from) + c(N, doc.slice(range.from, range.to)) + doc.slice(range.to);
  let tables = 0;
  syntaxTree(mdState(text)).iterate({
    enter: (node) => {
      if (node.name === "Table") {
        tables++;
      }
    },
  });
  return tables;
}

describe("commentInsert: a comment never breaks a table", () => {
  const state = mdState(TABLE_DOC);
  const tables = tablesForAnchoring(state);
  const { doc } = state;
  const line = (n: number) => doc.line(n);
  const textOf = (range: SourceSpan) => doc.sliceString(range.from, range.to);

  it("finds the table and its cells", () => {
    expect(tables).toHaveLength(1);
    expect(at(tables, 0).rows).toHaveLength(4);
    expect(at(at(tables, 0).rows, 0)).toHaveLength(4);
  });

  it("anchors a selection across formatting to the cell it is in, not the table", () => {
    const range = must(locateReadingSelection(state, { fromLine: 3, toLine: 7, text: "By the door (shelf-2), away", cell: { line: 6, index: 2 } }));
    expect(textOf(range)).toBe("**By the door** (`shelf-2`), away from the heater.");
    expect(tablesAfterInsert(TABLE_DOC, range)).toBe(1);
  });

  it("anchors the exact words when they occur once in the selected cell", () => {
    const range = must(locateReadingSelection(state, { fromLine: 3, toLine: 7, text: "Spread", cell: { line: 7, index: 2 } }));
    expect(textOf(range)).toBe("Spread");
  });

  it("matches within the cell, so words repeated elsewhere in the table still anchor exactly", () => {
    // "the" occurs in several cells; within column 1 of line 6 it occurs once.
    const range = must(locateReadingSelection(state, { fromLine: 3, toLine: 7, text: "the", cell: { line: 6, index: 1 } }));
    expect(range.from).toBe(line(6).from + line(6).text.indexOf("the seed tray"));
    expect(textOf(range)).toBe("the");
  });

  it("takes the first cell of a selection that crosses cells and rows", () => {
    const range = must(locateReadingSelection(state, { fromLine: 3, toLine: 7, text: "Tomato seeds\tFrom the packet", cell: { line: 5, index: 1 } }));
    expect(textOf(range)).toBe("Tomato seeds");
  });

  it("without the cell, falls back to a cell and does not wrap the whole table", () => {
    const range = must(locateReadingSelection(state, { fromLine: 3, toLine: 7, text: "By the door (shelf-2)" }));
    expect(range.from).toBeGreaterThan(line(3).from);
    expect(range.to).toBeLessThanOrEqual(line(3).to);
    expect(tablesAfterInsert(TABLE_DOC, range)).toBe(1);
    // Wrapping the lines as they are is what breaks the table.
    expect(tablesAfterInsert(TABLE_DOC, { from: line(3).from, to: line(7).to })).toBe(0);
  });

  it("keeps a selection from the table's start into a cell inside the first cell", () => {
    const editing = mdState(TABLE_DOC, line(3).from, line(5).from + 10);
    const result = placed(commentWrapChange(editing, N));
    expect(editing.sliceDoc(result.from, result.to)).toBe("#");
    expect(applied(editing, result)).toContain(`| ${c(N, "#")} | Plant |`);
    expect(tablesAfterInsert(TABLE_DOC, result)).toBe(1);
  });

  it("ends a selection that runs from a paragraph into a table before the table", () => {
    const editing = mdState(TABLE_DOC, line(1).from + 8, line(5).from + 10);
    const result = placed(commentWrapChange(editing, N));
    expect(editing.sliceDoc(result.from, result.to)).toBe("the Notes column.");
    expect(tablesAfterInsert(TABLE_DOC, result)).toBe(1);
  });

  it("a selection from the blank line above a table into it becomes a point on that line", () => {
    const range = safeAnchorRange(doc, line(2).from, line(4).to);
    expect(range).toEqual({ from: line(2).from, to: line(2).from });
    expect(tablesAfterInsert(TABLE_DOC, range)).toBe(1);
  });

  it("shrinks a selection across two cells to the first, from where it starts", () => {
    const from = line(5).from + line(5).text.indexOf("seeds");
    const to = line(5).from + line(5).text.indexOf("packet");
    expect(textOf(safeAnchorRange(doc, from, to))).toBe("seeds");
  });

  it("moves a selection ending at the table's end, or starting on the delimiter row, into a cell", () => {
    expect(textOf(safeAnchorRange(doc, line(7).from + 4, line(7).to))).toBe("Old compost");
    const delimiter = safeAnchorRange(doc, line(4).from + 2, line(4).from + 2);
    expect(delimiter.from).toBe(line(5).from + 2);
    expect(delimiter.to).toBe(delimiter.from);
  });

  it("leaves alone a selection that only encloses a table: its markers are on other lines", () => {
    const range = safeAnchorRange(doc, line(1).from, line(9).to);
    expect(range).toEqual({ from: line(1).from, to: line(9).to });
    expect(tablesAfterInsert(TABLE_DOC, range)).toBe(1);
  });

  it("leaves a selection inside one cell exactly as it was", () => {
    const from = line(7).from + line(7).text.indexOf("once");
    expect(safeAnchorRange(doc, from, from + 4)).toEqual({ from, to: from + 4 });
  });

  it("anchors a point in an empty cell inside the cell", () => {
    const empty = at(at(at(tables, 0).rows, 1), 3);
    const range = safeAnchorRange(doc, empty.spanFrom, empty.spanTo);
    expect(range.from).toBe(range.to);
    expect(range.from).toBeGreaterThanOrEqual(empty.spanFrom);
    expect(range.from).toBeLessThanOrEqual(empty.spanTo);
    expect(tablesAfterInsert(TABLE_DOC, range)).toBe(1);
  });

  it("applies when a thread is attached again too", () => {
    const editing = mdState(TABLE_DOC, line(3).from, line(7).to);
    const result = must(reanchorWrapChange(editing, T));
    expect(editing.sliceDoc(result.from, result.to)).toBe("#");
  });
});

// Inside code an HTML comment is not a comment: a reader that shows the
// code shows the marker with it, and a copied command carries it along. A
// comment that would cut an inline code span takes the whole span.
const CODE_DOC = [
  "Run `tools/report.py` now, then `sync`.", // 1
  "", // 2
  "| Step | Command |", // 3
  "|---|---|", // 4
  "| 1 | Run `make sync` first |", // 5
  "", // 6
  "```py", // 7
  "report = load()", // 8
  "```", // 9
].join("\n");

describe("commentInsert: a comment never puts its markers inside inline code", () => {
  const state = mdState(CODE_DOC);
  const { doc } = state;
  const pos = (n: number, needle: string) => doc.line(n).from + doc.line(n).text.indexOf(needle);
  const textOf = (range: SourceSpan) => doc.sliceString(range.from, range.to);

  it("widens a match inside a code span to the whole span", () => {
    const range = must(locateReadingSelection(state, { fromLine: 1, toLine: 1, text: "report" }));
    expect(textOf(range)).toBe("`tools/report.py`");
  });

  it("widens only the end that cuts a span", () => {
    expect(textOf(safeAnchorRange(doc, pos(1, "now"), pos(1, "ync")))).toBe("now, then `sync`");
  });

  it("widens inside a table cell too, and stays in the cell", () => {
    const range = must(locateReadingSelection(state, { fromLine: 3, toLine: 5, text: "make", cell: { line: 5, index: 1 } }));
    expect(textOf(range)).toBe("`make sync`");
  });

  it("widens a selection in the editor that is inside a code span, and reports what it wrapped", () => {
    const from = pos(1, "report");
    const editing = mdState(CODE_DOC, from, from + "report".length);
    const result = placed(commentWrapChange(editing, N));
    expect(editing.sliceDoc(result.from, result.to)).toBe("`tools/report.py`");
    expect(applied(editing, result)).toContain(`Run ${c(N, "`tools/report.py`")} now`);
  });

  it("moves a point inside a code span to before its backticks", () => {
    const inside = pos(1, "report");
    expect(safeAnchorRange(doc, inside, inside)).toEqual({ from: pos(1, "`tools"), to: pos(1, "`tools") });
  });

  it("leaves a range that holds a whole span, or only touches one, alone", () => {
    const from = pos(1, "`tools");
    const to = pos(1, " now");
    expect(safeAnchorRange(doc, from, to)).toEqual({ from, to });
    expect(safeAnchorRange(doc, pos(1, "Run") + 1, from)).toEqual({ from: pos(1, "Run") + 1, to: from });
  });

  it("leaves a range inside a fenced block where it is, and refuses to write there", () => {
    const range = must(locateReadingSelection(state, { fromLine: 7, toLine: 9, text: "report = load()" }));
    expect(textOf(range)).toBe("report = load()");
    expect(commentInsertAt(doc, range.from, range.to, N)).toEqual({ refused: "inside_code_block" });
  });
});
