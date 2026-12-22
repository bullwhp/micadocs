// SPDX-License-Identifier: MIT
// @vitest-environment jsdom
/**
 * Comments and suggestions inside table cells, with the review layer
 * installed beside table editing: they are drawn in a cell that is not
 * being edited and in the one that is, and editing a cell leaves every
 * marker pair whole.
 */
import { history } from "@codemirror/commands";
import { ensureSyntaxTree } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { EditorView, runScopeHandlers } from "@codemirror/view";
import { markers } from "@micadocs/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { micaEditor, reviewLayer, setCommentsVisibility, setSuggesting, tableEditing, tableStateField, type ReviewHost } from "../../src/index.js";
import { menuRowLabel } from "../../src/extensions/menuRow.js";
import { at, must } from "../support/at.js";
import { testHost } from "../support/host.js";
import "../support/layout.js";

const COMMENT = "q7Lw2RtY9pXa";
const SUGGESTION = "Zk41mNb8Qe";
const POINT = "Hd93kLmW0z";

const comment = (inner: string, token = COMMENT) => `<!--mica:c:${token}-->${inner}<!--/mica:c:${token}-->`;
const swap = (from: string, to: string, token = SUGGESTION) => `<!--mica:s-:${token}-->${from}<!--/mica:s:${token}--><!--mica:s+:${token}-->${to}<!--/mica:s:${token}-->`;

const TABLE = [
  "| Who | When | Where |",
  "| --- | --- | --- |",
  `| ${comment("Mira")} leads | ${swap("Tuesday", "Thursday")} | The hall |`,
  `| Tomas | Noon${comment("", POINT)} | The garden |`,
].join("\n");
const DOC = `Intro\n\n${TABLE}\n\nOutro\n`;

const views: EditorView[] = [];
afterEach(() => {
  for (const view of views.splice(0)) {
    view.destroy();
    view.dom.parentElement?.remove();
  }
});

function mount(review: Partial<ReviewHost> = {}, options: { doc?: string; suggesting?: boolean } = {}): EditorView {
  const host = testHost();
  let minted = 0;
  const reviewHost: ReviewHost = { isOwnThread: () => true, mintToken: () => `mint${String(++minted).padStart(4, "0")}`, ...review };
  const parent = document.body.appendChild(document.createElement("div"));
  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc: options.doc ?? DOC,
      extensions: [
        history(),
        micaEditor({
          host,
          tables: tableEditing({ host }),
          review: reviewLayer({ host: reviewHost, suggesting: options.suggesting ?? false, visibility: "expanded" }),
        }),
      ],
    }),
  });
  ensureSyntaxTree(view.state, view.state.doc.length, 5000);
  view.dispatch({});
  views.push(view);
  return view;
}

function text(view: EditorView): string {
  return view.state.doc.toString();
}

function cellEl(view: EditorView, row: number, col: number): HTMLElement {
  return must(view.dom.querySelector<HTMLElement>(`.cm-table [data-row="${row}"][data-col="${col}"]`), `cell ${row}:${col}`);
}

function cellView(view: EditorView): EditorView | null {
  const dom = view.dom.querySelector<HTMLElement>(".cm-table-cell-editor");
  return dom ? EditorView.findFromDOM(dom) : null;
}

/** Open a cell of the table by a press on it. */
function openCell(view: EditorView, row: number, col: number): EditorView {
  cellEl(view, row, col).dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }));
  return must(cellView(view), "an open cell");
}

function typeInto(cell: EditorView, typed: string): void {
  for (const ch of typed) {
    const { from, to } = cell.state.selection.main;
    cell.dispatch({ changes: { from, to, insert: ch }, selection: { anchor: from + 1 }, userEvent: "input.type" });
  }
}

function press(view: EditorView, key: string, init: KeyboardEventInit = {}): boolean {
  return runScopeHandlers(view, new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }), "editor");
}

/** Every marker pair of the document, as kind, token and the text it holds. */
function pairs(doc: string): string[] {
  const scan = markers.scan(doc);
  expect(scan.orphans, "no marker is left without its partner").toEqual([]);
  return scan.segments.map((segment) => `${segment.kind}:${segment.token}:${doc.slice(segment.innerStart, segment.innerEnd)}`);
}

const ORIGINAL_PAIRS = [`c:${COMMENT}:Mira`, `s-:${SUGGESTION}:Tuesday`, `s+:${SUGGESTION}:Thursday`, `c:${POINT}:`];

describe("in cells that are not being edited", () => {
  it("draws the table, since every pair sits inside one cell", () => {
    const view = mount();
    expect(at(view.state.field(tableStateField).tables, 0).raw).toBeNull();
    expect(view.dom.querySelectorAll("table.cm-table")).toHaveLength(1);
    expect(pairs(text(view))).toEqual(ORIGINAL_PAIRS);
  });

  it("draws commented text as a highlight that carries its thread, with no marker text", () => {
    const view = mount();
    const mark = must(cellEl(view, 1, 0).querySelector("mark.comment-anchor-reading"), "a highlight");
    expect(mark.textContent).toBe("Mira");
    expect(mark.getAttribute("data-anchor-token")).toBe(COMMENT);
    expect(cellEl(view, 1, 0).textContent).toBe("Mira leads");
  });

  it("draws a suggestion as a deletion and an insertion", () => {
    const view = mount();
    const cell = cellEl(view, 1, 1);
    expect(cell.querySelector("del.suggest-del-reading")?.textContent).toBe("Tuesday");
    expect(cell.querySelector("ins.suggest-ins-reading")?.textContent).toBe("Thursday");
    expect(cell.querySelector("del")?.getAttribute("data-anchor-token")).toBe(SUGGESTION);
    expect(cell.textContent).toBe("TuesdayThursday");
  });

  it("draws a comment on a point", () => {
    const view = mount();
    const point = must(cellEl(view, 2, 1).querySelector(".comment-point-reading"), "a point");
    expect(point.getAttribute("data-anchor-token")).toBe(POINT);
    expect(cellEl(view, 2, 1).textContent).toBe("Noon");
  });

  it("shows no marker anywhere in the table", () => {
    const view = mount();
    const table = must(view.dom.querySelector("table.cm-table"));
    expect(table.textContent).not.toContain("mica");
    expect(table.textContent).not.toContain("<!--");
    expect(table.textContent).not.toContain("␞");
  });

  it("shows a table as pipe text when a pair crosses from one cell into another", () => {
    const crossing = `Intro\n\n| A | B |\n| --- | --- |\n| <!--mica:c:${COMMENT}-->one | two<!--/mica:c:${COMMENT}--> |\n\nOutro\n`;
    const view = mount({}, { doc: crossing });
    expect(at(view.state.field(tableStateField).tables, 0).raw).toBe("markers");
    expect(view.dom.querySelector("table.cm-table")).toBeNull();
  });
});

describe("in the cell being edited", () => {
  it("hides the markers and highlights the commented text", () => {
    const view = mount();
    const cell = openCell(view, 1, 0);
    expect(cell.state.doc.toString()).toBe(`${comment("Mira")} leads`);
    expect(cell.dom.querySelector(".cm-comment-anchor")?.textContent).toBe("Mira");
    expect(cell.contentDOM.textContent).toBe("Mira leads");
  });

  it("draws a suggestion as the main editor does", () => {
    const view = mount();
    const cell = openCell(view, 1, 1);
    expect(cell.dom.querySelector(".cm-suggest-del")?.textContent).toBe("Tuesday");
    expect(cell.dom.querySelector(".cm-suggest-ins")?.textContent).toBe("Thursday");
    expect(cell.contentDOM.textContent).not.toContain("mica:");
  });

  it("tells the host when a comment in the cell is pointed at", () => {
    const onThreadActivated = vi.fn();
    const view = mount({ onThreadActivated });
    const cell = openCell(view, 1, 0);
    const anchor = must(cell.dom.querySelector(".cm-comment-anchor"), "a highlight");
    anchor.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }));
    expect(onThreadActivated).toHaveBeenCalledWith(COMMENT, "anchor");
  });

  it("follows the document's setting for how much of the comments is shown", () => {
    const view = mount();
    const cell = openCell(view, 1, 0);
    expect(cell.dom.querySelector(".cm-comment-anchor")).not.toBeNull();
    setCommentsVisibility(view, "hidden");
    expect(cellView(view)).toBe(cell);
    expect(cell.dom.querySelector(".cm-comment-anchor")).toBeNull();
    expect(cell.contentDOM.textContent).toBe("Mira leads");
  });

  it("offers the comment row for a selection in the cell, which asks the host", () => {
    const requestComment = vi.fn();
    const view = mount({ requestComment });
    const cell = openCell(view, 1, 2);
    cell.dispatch({ selection: { anchor: 4, head: 8 } });
    press(cell, "F10", { shiftKey: true });
    const menu = must(document.querySelector(".cm-live-table-menu"), "the table menu");
    const labels = Array.from(menu.querySelectorAll("button")).map(menuRowLabel);
    expect(labels.slice(0, 2)).toEqual(["Copy text", "Comment"]);
    must(
      Array.from(menu.querySelectorAll("button")).find((button) => menuRowLabel(button) === "Comment"),
      "the comment row",
    ).click();
    expect(requestComment).toHaveBeenCalledTimes(1);
    // The document's selection is the cell's, so the comment lands on the selected text.
    expect(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to)).toBe("hall");
  });
});

describe("a cell edit leaves the markers whole", () => {
  it("changes another cell and touches no marker", () => {
    const view = mount();
    const cell = openCell(view, 1, 2);
    cell.dispatch({ selection: { anchor: cell.state.doc.length } });
    typeInto(cell, ", upstairs");
    expect(text(view)).toBe(DOC.replace("| The hall |", "| The hall, upstairs |"));
    expect(pairs(text(view))).toEqual(ORIGINAL_PAIRS);
    // The other cells are drawn as before.
    expect(cellEl(view, 1, 0).querySelector("mark.comment-anchor-reading")?.textContent).toBe("Mira");
    expect(cellEl(view, 1, 1).querySelector("ins.suggest-ins-reading")?.textContent).toBe("Thursday");
  });

  it("types after a comment in the same cell, and the comment keeps its text", () => {
    const view = mount();
    const cell = openCell(view, 1, 0);
    cell.dispatch({ selection: { anchor: cell.state.doc.length } });
    typeInto(cell, " today");
    expect(text(view)).toBe(DOC.replace(`${comment("Mira")} leads`, `${comment("Mira")} leads today`));
    expect(pairs(text(view))).toEqual(ORIGINAL_PAIRS);
  });

  it("types inside commented text, which grows the comment and breaks nothing", () => {
    const view = mount();
    const cell = openCell(view, 1, 0);
    const inside = cell.state.doc.toString().indexOf("Mira") + 2;
    cell.dispatch({ selection: { anchor: inside } });
    typeInto(cell, "xx");
    expect(text(view)).toBe(DOC.replace(comment("Mira"), comment("Mixxra")));
    expect(pairs(text(view))).toEqual([`c:${COMMENT}:Mixxra`, ...ORIGINAL_PAIRS.slice(1)]);
    expect(cell.dom.querySelector(".cm-comment-anchor")?.textContent).toBe("Mixxra");
  });

  it("never leaves half a pair behind when the whole cell is deleted", () => {
    const view = mount();
    const cell = openCell(view, 1, 0);
    cell.dispatch({ selection: { anchor: 0, head: cell.state.doc.length } });
    press(cell, "Backspace");
    const after = text(view);
    expect(markers.scan(after).orphans).toEqual([]);
    expect(after).toBe(DOC.replace(`${comment("Mira")} leads`, ""));
    expect(at(view.state.field(tableStateField).tables, 0).rows.map((row) => row.length)).toEqual([3, 3, 3]);
  });

  it("keeps the table a table through every one of these edits", () => {
    const view = mount();
    for (const [row, col] of [
      [1, 0],
      [1, 1],
      [2, 1],
      [0, 2],
    ] as const) {
      const cell = openCell(view, row, col);
      cell.dispatch({ selection: { anchor: cell.state.doc.length } });
      typeInto(cell, "!");
      press(cell, "Escape");
    }
    expect(at(view.state.field(tableStateField).tables, 0).raw).toBeNull();
    expect(at(view.state.field(tableStateField).tables, 0).rows.map((row) => row.length)).toEqual([3, 3, 3]);
    expect(markers.scan(text(view)).orphans).toEqual([]);
    expect(markers.strip(text(view)).split("\n")).toHaveLength(DOC.split("\n").length);
  });
});

describe("suggest mode in a cell", () => {
  it("turns typing into an insertion inside the cell, drawn in its editor, and the table stays drawn", () => {
    const view = mount({}, { suggesting: true });
    const cell = openCell(view, 2, 2);
    cell.dispatch({ selection: { anchor: cell.state.doc.length } });
    typeInto(cell, "s");
    const doc = text(view);
    const added = must(
      markers.scan(doc).segments.find((segment) => segment.token.startsWith("mint")),
      "a new suggestion",
    );
    expect(added.kind).toBe("s+");
    expect(doc.slice(added.innerStart, added.innerEnd)).toBe("s");
    expect(doc).toBe(DOC.replace("| The garden |", `| The garden<!--mica:s+:${added.token}-->s<!--/mica:s:${added.token}--> |`));
    expect(at(view.state.field(tableStateField).tables, 0).raw).toBeNull();
    expect(cellView(view)).toBe(cell);
    expect(cell.dom.querySelector(".cm-suggest-ins")?.textContent).toBe("s");
    // Rejecting it gives back the document exactly as it was.
    expect(markers.reject(doc, added.token)).toBe(DOC);
  });

  it("turns a deletion into a suggested deletion, and nothing is lost", () => {
    const view = mount({}, { suggesting: true });
    const cell = openCell(view, 2, 0);
    cell.dispatch({ selection: { anchor: cell.state.doc.length } });
    press(cell, "Backspace");
    const doc = text(view);
    const removed = must(
      markers.scan(doc).segments.find((segment) => segment.token.startsWith("mint")),
      "a new suggestion",
    );
    expect(removed.kind).toBe("s-");
    expect(doc.slice(removed.innerStart, removed.innerEnd)).toBe("s");
    expect(markers.strip(doc)).toBe(markers.strip(DOC));
    expect(markers.reject(doc, removed.token)).toBe(DOC);
    expect(at(view.state.field(tableStateField).tables, 0).raw).toBeNull();
  });

  it("is switched on and off for an open cell through the document's editor", () => {
    const view = mount();
    const cell = openCell(view, 2, 2);
    cell.dispatch({ selection: { anchor: cell.state.doc.length } });
    typeInto(cell, "a");
    expect(markers.scan(text(view)).segments).toHaveLength(4);
    setSuggesting(view, true);
    typeInto(cell, "b");
    expect(markers.scan(text(view)).segments).toHaveLength(5);
    expect(markers.scan(text(view)).orphans).toEqual([]);
  });
});
