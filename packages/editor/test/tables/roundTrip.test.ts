// SPDX-License-Identifier: MIT
// @vitest-environment jsdom
/**
 * A table nobody changed is left exactly as it was written. Opening a
 * document, putting the focus in each cell in turn and leaving it again
 * must not change one byte: no padding added, no row written out again, no
 * marker moved.
 */
import { history } from "@codemirror/commands";
import { ensureSyntaxTree } from "@codemirror/language";
import { EditorState, type Transaction } from "@codemirror/state";
import { EditorView, runScopeHandlers } from "@codemirror/view";
import { afterEach, describe, expect, it } from "vitest";
import { blockPreviews, micaEditor, reviewLayer, tableEditing, tableStateField } from "../../src/index.js";
import { at, must } from "../support/at.js";
import { testHost } from "../support/host.js";
import "../support/layout.js";

const TOKEN = "q7Lw2RtY9pXa";
const OTHER = "Zk41mNb8Qe";

/** Tables written every way a person or a program writes them. */
const TABLES: Record<string, string> = {
  "padded and aligned": "| Name  | Role     |\n| :---- | :------: |\n| Mira  | Engineer |\n| Tomas | Gardener |",
  "tight, with no padding": "|A|B|\n|---|---|\n|x||\n||y|",
  "no outer pipes": "Name | Role\n--- | ---\nMira | Engineer",
  "uneven padding and blank cells": "|  Item   |Count |   |\n|---|:-:|--:|\n|   Chairs|   40   | |\n| | |   |",
  "escaped pipes, breaks and inline syntax": "| Text | Note |\n| --- | --- |\n| a \\| b | one<br>two |\n| **bold** `code` | [link](https://example.org) |",
  "stated widths": `| A | B |\n| ${"-".repeat(50)} | ${"-".repeat(25)} |\n| 1 | 2 |`,
  "a short row and a long row": "| A | B | C |\n| --- | --- | --- |\n| 1 |\n| 1 | 2 | 3 | 4 |",
  "comments and a suggestion inside cells": `| Who | When |\n| --- | --- |\n| <!--mica:c:${TOKEN}-->Mira<!--/mica:c:${TOKEN}--> | <!--mica:s-:${OTHER}-->Tuesday<!--/mica:s:${OTHER}--><!--mica:s+:${OTHER}-->Thursday<!--/mica:s:${OTHER}--> |`,
  // The parser takes spaces after a header or a data row, but not after the delimiter row.
  "math, a checkbox and trailing spaces": "| Sum | Done |  \n| --- | --- |\n| $a^2 + b^2$ | [x] sent |  \n| \\$5 | [ ] |",
  "tabs for padding": "|\tA\t|\tB\t|\n|---|---|\n|\t1\t|\t2\t|",
};

const views: EditorView[] = [];
afterEach(() => {
  for (const view of views.splice(0)) {
    view.destroy();
    view.dom.parentElement?.remove();
  }
});

function mount(doc: string): { view: EditorView; changes: Transaction[] } {
  const host = testHost();
  const changes: Transaction[] = [];
  const parent = document.body.appendChild(document.createElement("div"));
  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc,
      extensions: [
        history(),
        micaEditor({
          host,
          blocks: blockPreviews({ host }),
          tables: tableEditing({ host }),
          review: reviewLayer({ host: { isOwnThread: () => true } }),
        }),
        EditorState.transactionExtender.of((tr) => {
          if (tr.docChanged) {
            changes.push(tr);
          }
          return null;
        }),
      ],
    }),
  });
  ensureSyntaxTree(view.state, view.state.doc.length, 5000);
  view.dispatch({});
  views.push(view);
  return { view, changes };
}

function cellView(view: EditorView): EditorView | null {
  const dom = view.dom.querySelector<HTMLElement>(".cm-table-cell-editor");
  return dom ? EditorView.findFromDOM(dom) : null;
}

function press(view: EditorView, key: string, init: KeyboardEventInit = {}): boolean {
  return runScopeHandlers(view, new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }), "editor");
}

describe.each(Object.entries(TABLES))("a table with %s", (_name, table) => {
  const doc = `Before the table.\n\n${table}\n\nAfter the table.\n`;

  it("is drawn as a table, and the document is as it was", () => {
    const { view, changes } = mount(doc);
    expect(at(view.state.field(tableStateField).tables, 0).raw).toBeNull();
    expect(view.dom.querySelector("table.cm-table")).not.toBeNull();
    expect(view.state.doc.toString()).toBe(doc);
    expect(changes).toHaveLength(0);
  });

  it("is byte for byte the same after each cell is opened, given the focus and left", async () => {
    const { view, changes } = mount(doc);
    const model = at(view.state.field(tableStateField).tables, 0);
    let opened = 0;
    for (let r = 0; r < model.rows.length; r++) {
      for (let c = 0; c < at(model.rows, r).length; c++) {
        // Read the cell again each time: nothing may have moved, but the test should not assume it.
        const cell = at(at(at(view.state.field(tableStateField).tables, 0).rows, r), c);
        // Opened the way a person opens it: a press on the cell.
        const el = must(view.dom.querySelector<HTMLElement>(`table.cm-table [data-row="${r}"][data-col="${c}"]`), `cell ${r}:${c}`);
        el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }));
        const editor = must(cellView(view), `the editor of cell ${r}:${c}`);
        editor.focus();
        await Promise.resolve();
        expect(editor.state.doc.toString()).toBe(view.state.sliceDoc(cell.innerFrom, cell.innerTo));
        // Move the cursor about inside the cell, then leave with Escape.
        editor.dispatch({ selection: { anchor: 0 } });
        editor.dispatch({ selection: { anchor: editor.state.doc.length } });
        press(editor, "Escape");
        await Promise.resolve();
        expect(cellView(view)).toBeNull();
        expect(view.state.doc.toString()).toBe(doc);
        opened++;
      }
    }
    expect(opened).toBeGreaterThan(0);
    expect(changes).toHaveLength(0);
  });

  it("is the same after walking it with the arrow keys and Tab, short of the last cell", () => {
    const { view, changes } = mount(doc);
    const model = at(view.state.field(tableStateField).tables, 0);
    const cells = model.rows.flat().length;
    view.dispatch({ selection: { anchor: at(at(model.rows, 0), 0).innerFrom }, userEvent: "select" });
    // Tab in the very last cell adds a row, so stop one short of it.
    for (let i = 0; i < cells - 1; i++) {
      press(must(cellView(view), "an open cell"), "Tab");
    }
    for (let i = 0; i < cells - 1; i++) {
      press(must(cellView(view), "an open cell"), "Tab", { shiftKey: true });
    }
    for (let i = 0; i < cells + 2 && cellView(view); i++) {
      const editor = must(cellView(view));
      editor.dispatch({ selection: { anchor: editor.state.doc.length } });
      // Leaves the table from its last cell, which lands on the line after it.
      press(editor, "ArrowRight");
    }
    expect(cellView(view)).toBeNull();
    expect(view.state.doc.toString()).toBe(doc);
    expect(changes).toHaveLength(0);
  });

  it("is the same after select-all in a cell and then in the document", () => {
    const { view, changes } = mount(doc);
    const first = at(at(at(view.state.field(tableStateField).tables, 0).rows, 0), 0);
    view.dispatch({ selection: { anchor: first.innerFrom }, userEvent: "select" });
    const editor = must(cellView(view));
    press(editor, "a", { ctrlKey: true });
    press(editor, "a", { ctrlKey: true });
    expect(view.state.doc.toString()).toBe(doc);
    expect(changes).toHaveLength(0);
  });
});

describe("a document that is one table", () => {
  it("is the same after Escape from a cell: leaving never adds a line", () => {
    const doc = "| A | B |\n| --- | --- |\n| 1 | 2 |";
    const { view, changes } = mount(doc);
    view.dispatch({ selection: { anchor: doc.indexOf("1") } });
    press(must(cellView(view)), "Escape");
    expect(cellView(view)).toBeNull();
    expect(view.state.doc.toString()).toBe(doc);
    expect(changes).toHaveLength(0);
  });

  it("is the same after Escape from the last cell of a table with no closing pipes, whose text ends the document", () => {
    const doc = "A | B\n--- | ---\n1 | 2";
    const { view, changes } = mount(doc);
    // The end of the document is the end of the last cell's text.
    view.dispatch({ selection: { anchor: doc.length } });
    expect(must(cellView(view), "the last cell").state.doc.toString()).toBe("2");
    press(must(cellView(view)), "Escape");
    expect(cellView(view)).toBeNull();
    expect(view.state.doc.toString()).toBe(doc);
    expect(changes).toHaveLength(0);
  });
});
