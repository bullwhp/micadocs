// SPDX-License-Identifier: MIT
// @vitest-environment jsdom
/** The editor of one table cell: what it flattens, how it passes its changes on, and what it takes back from the document. */
import { history } from "@codemirror/commands";
import { EditorState, StateField, type Extension, type Transaction } from "@codemirror/state";
import { EditorView, runScopeHandlers } from "@codemirror/view";
import { afterEach, describe, expect, it, vi } from "vitest";
import { tableCellSync } from "../../src/extensions/tableState.js";
import { tableHostFacet, type TableHost } from "../../src/tables/host.js";
import { CellEditor, cellResync, diffChange, flattenCellText, type CellExit } from "../../src/tables/tableCellEditor.js";
import { must } from "../support/at.js";
import { testHost } from "../support/host.js";
import "../support/layout.js";

describe("flattenCellText", () => {
  it("turns line breaks into <br> and escapes pipes, leaving an escaped pipe as it is", () => {
    expect(flattenCellText("a|b\nc\\|d\r\ne")).toBe("a\\|b<br>c\\|d<br>e");
  });

  it("turns a lone carriage return into one <br>", () => {
    expect(flattenCellText("a\rb")).toBe("a<br>b");
  });

  it("leaves text with neither alone", () => {
    expect(flattenCellText("plain **text**")).toBe("plain **text**");
  });
});

describe("diffChange", () => {
  it("finds the smallest change between two texts", () => {
    expect(diffChange("abc", "abc")).toBeNull();
    expect(diffChange("Engineer", "Chief Engineer")).toEqual({ from: 0, to: 0, insert: "Chief " });
    expect(diffChange("MiraXYZ", "Mira")).toEqual({ from: 4, to: 7, insert: "" });
  });

  it("keeps what the two share at both ends", () => {
    expect(diffChange("a-b-c", "a+b-c")).toEqual({ from: 1, to: 2, insert: "+" });
  });
});

// A cell editor mounted over the bracketed range of an ordinary document,
// with no table around it. The range is kept by a small field the way the
// table state keeps the active cell's, taking in text typed at either end.
const DOC = "Before [Mira] after";
const FROM = DOC.indexOf("Mira");

const rangeField = StateField.define<{ from: number; to: number }>({
  create: (state) => ({ from: state.doc.toString().indexOf("[") + 1, to: state.doc.toString().indexOf("]") }),
  update: (value, tr) => (tr.docChanged ? { from: tr.changes.mapPos(value.from, -1), to: tr.changes.mapPos(value.to, 1) } : value),
});

interface Mounted {
  outer: EditorView;
  cell: EditorView;
  editor: CellEditor;
  exits: CellExit[];
  menus: number[];
  forwarded: Transaction[];
}

let mounted: Mounted[] = [];
afterEach(() => {
  for (const { outer, editor } of mounted) {
    editor.destroy();
    outer.destroy();
    outer.dom.parentElement?.remove();
  }
  mounted = [];
});

function mount(options: { doc?: string; host?: TableHost; extra?: Extension } = {}): Mounted {
  const parent = document.body.appendChild(document.createElement("div"));
  const forwarded: Transaction[] = [];
  const outer = new EditorView({
    parent,
    state: EditorState.create({
      doc: options.doc ?? DOC,
      extensions: [
        rangeField,
        history(),
        options.host ? tableHostFacet.of(options.host) : [],
        EditorState.transactionExtender.of((tr) => {
          if (tr.annotation(tableCellSync)) {
            forwarded.push(tr);
          }
          return null;
        }),
        options.extra ?? [],
      ],
    }),
  });
  const exits: CellExit[] = [];
  const menus: number[] = [];
  const cellParent = parent.appendChild(document.createElement("div"));
  const range = outer.state.field(rangeField);
  const editor = new CellEditor(
    cellParent,
    outer,
    outer.state.sliceDoc(range.from, range.to),
    { anchor: 0, head: 0 },
    {
      range: () => outer.state.field(rangeField),
      exit: (direction) => {
        exits.push(direction);
        return true;
      },
      openMenu: (pos) => menus.push(pos),
    },
    [],
  );
  const result = { outer, cell: editor.view, editor, exits, menus, forwarded };
  mounted.push(result);
  return result;
}

/** The cell's text in the document. */
function outerCell(outer: EditorView): string {
  const range = outer.state.field(rangeField);
  return outer.state.sliceDoc(range.from, range.to);
}

function press(view: EditorView, init: KeyboardEventInit): boolean {
  return runScopeHandlers(view, new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }), "editor");
}

/** Type `text` the way an editor does: input handlers first, then a plain insertion. */
function type(view: EditorView, text: string): void {
  const { from, to } = view.state.selection.main;
  const insert = () => view.state.update({ changes: { from, to, insert: text }, selection: { anchor: from + text.length }, userEvent: "input.type" });
  if (!view.state.facet(EditorView.inputHandler).some((handler) => handler(view, from, to, text, insert))) {
    view.dispatch(insert());
  }
}

describe("a cell's changes go to the document", () => {
  it("passes a change on as one transaction: moved by the cell's start, with its user event and the sync annotation", () => {
    const { outer, cell, forwarded } = mount();
    cell.dispatch({ changes: { from: 4, insert: " Vale" }, selection: { anchor: 9 }, userEvent: "input.type" });
    expect(outer.state.doc.toString()).toBe("Before [Mira Vale] after");
    expect(cell.state.doc.toString()).toBe("Mira Vale");
    expect(forwarded).toHaveLength(1);
    const tr = must(forwarded[0]);
    expect(tr.isUserEvent("input.type")).toBe(true);
    expect(tr.annotation(tableCellSync)).toBe(true);
    expect(outer.state.selection.main.head).toBe(FROM + 9);
  });

  it("passes a selection on by itself", () => {
    const { outer, cell, forwarded } = mount();
    cell.dispatch({ selection: { anchor: 1, head: 3 } });
    expect(forwarded).toHaveLength(1);
    expect(must(forwarded[0]).docChanged).toBe(false);
    expect(outer.state.selection.main.anchor).toBe(FROM + 1);
    expect(outer.state.selection.main.head).toBe(FROM + 3);
  });

  it("flattens a paste: line breaks become <br> and pipes are escaped, so a row stays one line", () => {
    const { outer, cell } = mount();
    cell.dispatch({ changes: { from: 4, insert: " x|y\nz" }, userEvent: "input.paste" });
    expect(cell.state.doc.toString()).toBe("Mira x\\|y<br>z");
    expect(outerCell(outer)).toBe("Mira x\\|y<br>z");
    expect(outer.state.doc.lines).toBe(1);
  });

  it("writes a typed | as \\| and Return as <br>", () => {
    const { outer, cell } = mount();
    cell.dispatch({ selection: { anchor: 4 } });
    type(cell, "|");
    expect(outerCell(outer)).toBe("Mira\\|");
    expect(press(cell, { key: "Enter" })).toBe(true);
    expect(outerCell(outer)).toBe("Mira\\|<br>");
    expect(cell.state.selection.main.head).toBe("Mira\\|<br>".length);
  });

  it("maps a change over text the document gained while the cell had not caught up", () => {
    const { outer, cell } = mount();
    // The document changes under the cell, and the cell is not told.
    outer.dispatch({ changes: { from: FROM, insert: "Dr " } });
    expect(cell.state.doc.toString()).toBe("Mira");
    cell.dispatch({ changes: { from: 4, insert: "!" }, selection: { anchor: 5 }, userEvent: "input.type" });
    expect(outerCell(outer)).toBe("Dr Mira!");
    expect(outer.state.selection.main.head).toBe(FROM + "Dr Mira!".length);
  });
});

describe("the document's changes come back to the cell", () => {
  it("patches the cell from the document and keeps the selection the document names", () => {
    const { cell, editor, forwarded } = mount();
    expect(editor.reconcile("Chief Mira", { anchor: 10, head: 10 })).toBe(true);
    expect(cell.state.doc.toString()).toBe("Chief Mira");
    expect(cell.state.selection.main.head).toBe(10);
    expect(forwarded).toHaveLength(0);
  });

  it("moves only the selection when the text already matches", () => {
    const { cell, editor, forwarded } = mount();
    editor.reconcile("Mira", { anchor: 2, head: 2 });
    expect(cell.state.selection.main.head).toBe(2);
    expect(forwarded).toHaveLength(0);
  });

  it("never passes a resync back", () => {
    const { outer, cell, forwarded } = mount();
    cell.dispatch({ changes: { from: 0, insert: "x" }, annotations: cellResync.of(true) });
    expect(forwarded).toHaveLength(0);
    expect(outer.state.doc.toString()).toBe(DOC);
  });

  it("does nothing once destroyed", () => {
    const { cell, editor } = mount();
    editor.destroy();
    expect(editor.reconcile("other", null)).toBe(true);
    expect(cell.state.doc.toString()).toBe("Mira");
    expect(editor.hasPending).toBe(false);
  });
});

describe("a cell's keys", () => {
  it("hands Tab, Shift-Tab, Escape and the arrow keys at an edge to the table", () => {
    const { cell, exits } = mount();
    press(cell, { key: "Tab" });
    press(cell, { key: "Tab", shiftKey: true });
    press(cell, { key: "Escape" });
    press(cell, { key: "ArrowLeft" });
    cell.dispatch({ selection: { anchor: 4 } });
    press(cell, { key: "ArrowRight" });
    expect(exits).toEqual(["next", "prev", "escape", "left", "right"]);
  });

  it("keeps an arrow key that still has text to cross", () => {
    const { cell, exits } = mount();
    cell.dispatch({ selection: { anchor: 2 } });
    press(cell, { key: "ArrowLeft" });
    press(cell, { key: "ArrowRight" });
    expect(exits).toEqual([]);
  });

  it("selects the cell on select-all, and hands a second one to the table", () => {
    const { cell, exits } = mount();
    expect(press(cell, { key: "a", ctrlKey: true })).toBe(true);
    expect(cell.state.selection.main.from).toBe(0);
    expect(cell.state.selection.main.to).toBe(4);
    expect(exits).toEqual([]);
    press(cell, { key: "a", ctrlKey: true });
    expect(exits).toEqual(["select-all"]);
  });

  it("opens the table menu at the cursor for the menu keys", () => {
    const { cell, menus } = mount();
    cell.dispatch({ selection: { anchor: 3 } });
    press(cell, { key: "F10", shiftKey: true });
    press(cell, { key: "ContextMenu" });
    expect(menus).toEqual([3, 3]);
  });

  it("undoes and redoes on the document's history, and the cell keeps none", () => {
    const { outer, cell, editor } = mount();
    cell.dispatch({ changes: { from: 4, insert: "XYZ" }, selection: { anchor: 7 }, userEvent: "input.type" });
    expect(outerCell(outer)).toBe("MiraXYZ");
    expect(press(cell, { key: "z", ctrlKey: true })).toBe(true);
    expect(outer.state.doc.toString()).toBe(DOC);
    // The table widget reconciles after each update of the document. Here the test does.
    editor.reconcile(outerCell(outer), null);
    expect(cell.state.doc.toString()).toBe("Mira");
    expect(press(cell, { key: "y", ctrlKey: true })).toBe(true);
    expect(outerCell(outer)).toBe("MiraXYZ");
  });

  it("asks the host to undo and redo when it has its own stack", () => {
    const undo = vi.fn(() => true);
    const redo = vi.fn(() => true);
    const { outer, cell } = mount({ host: { ...testHost(), undo, redo } });
    press(cell, { key: "z", ctrlKey: true });
    // The key is found through its key code, as a shifted letter is in a browser.
    press(cell, { key: "Z", ctrlKey: true, shiftKey: true, keyCode: 90 });
    press(cell, { key: "y", ctrlKey: true });
    expect(undo).toHaveBeenCalledTimes(1);
    expect(undo).toHaveBeenCalledWith(outer);
    expect(redo).toHaveBeenCalledTimes(2);
  });

  it("installs what the host adds for a cell, given the document's editor", () => {
    const seen: EditorView[] = [];
    const { outer, cell } = mount({
      host: {
        ...testHost(),
        cellExtensions: (view) => {
          seen.push(view);
          return EditorView.contentAttributes.of({ "data-from-host": "yes" });
        },
      },
    });
    expect(seen).toEqual([outer]);
    expect(cell.contentDOM.getAttribute("data-from-host")).toBe("yes");
  });
});

describe("what a cell draws", () => {
  it("is inline Markdown only: a leading # is text, and emphasis is styled", () => {
    const { cell } = mount({ doc: "Before [# **Mira**] after" });
    expect(cell.state.doc.toString()).toBe("# **Mira**");
    expect(cell.dom.querySelector(".cm-live-h1")).toBeNull();
    expect(cell.dom.querySelector(".cm-live-strong")?.textContent).toBe("Mira");
  });

  it("draws <br> as a line break and hides the backslash of an escaped pipe until the cursor touches them", () => {
    const { cell } = mount({ doc: "Before [a<br>b\\|c] after" });
    expect(cell.contentDOM.querySelector("br")).not.toBeNull();
    expect(cell.contentDOM.textContent).toBe("ab|c");
    cell.dispatch({ selection: { anchor: 3 }, annotations: cellResync.of(true) });
    expect(cell.contentDOM.textContent).toContain("<br>");
  });

  it("draws a box at the start of the cell as a checkbox, and a click on it writes the one character", () => {
    const { outer, cell } = mount();
    cell.dispatch({ changes: { from: 0, to: 4, insert: "[x] Sent" }, selection: { anchor: 8 }, userEvent: "input.type" });
    const box = must(cell.dom.querySelector<HTMLInputElement>("input.cm-live-task-checkbox"), "a checkbox");
    expect(box.checked).toBe(true);
    box.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
    expect(outerCell(outer)).toBe("[ ] Sent");
    cell.dispatch({ selection: { anchor: 1 } });
    expect(cell.dom.querySelector("input.cm-live-task-checkbox")).toBeNull();
  });

  it("names itself a table cell to assistive technology", () => {
    const { cell } = mount();
    expect(cell.dom.classList.contains("cm-table-cell-editor")).toBe(true);
    expect(cell.contentDOM.getAttribute("aria-label")).toBe("Table cell");
  });
});
