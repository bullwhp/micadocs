// SPDX-License-Identifier: MIT
// @vitest-environment jsdom
/**
 * `micaEditor` with `tableEditing` in its `tables` slot, beside the block
 * previews and the review layer: two tables drawn as grids, a cell edited
 * in place, the keys that move between cells, rows and columns added and
 * removed, and a read-only editor that refuses all of it.
 */
import { history } from "@codemirror/commands";
import { ensureSyntaxTree } from "@codemirror/language";
import { EditorState, type Extension } from "@codemirror/state";
import { EditorView, runScopeHandlers } from "@codemirror/view";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  blockPreviews,
  micaEditor,
  reviewLayer,
  setEditable,
  setTablesDrawn,
  setTablesEditable,
  tableEditing,
  tableStateField,
  type MicaEditorOptions,
  type TableEditingOptions,
} from "../../src/index.js";
import { menuRowLabel } from "../../src/extensions/menuRow.js";
import { at, must } from "../support/at.js";
import { testHost, type TestHost } from "../support/host.js";
import "../support/layout.js";

const FIRST = "| Name | Role | Site |\n| --- | :---: | ---: |\n| Mira | Engineer | North |\n| Tomas | Gardener | South |";
const SECOND = "| Item | Count |\n|---|---|\n| Chairs | 40 |\n| Tables | |";
const DOC = `# Plan\n\nWho is where:\n\n${FIRST}\n\nWhat to bring, $n = 2$ of each:\n\n${SECOND}\n\nThe end.\n`;

const views: EditorView[] = [];
afterEach(() => {
  for (const view of views.splice(0)) {
    view.destroy();
    view.dom.parentElement?.remove();
  }
  vi.restoreAllMocks();
});

interface MountOptions {
  doc?: string;
  host?: TestHost;
  editor?: Partial<MicaEditorOptions>;
  tables?: Partial<TableEditingOptions>;
  extra?: Extension;
}

function mount(options: MountOptions = {}): EditorView {
  const host = options.host ?? testHost();
  const parent = document.body.appendChild(document.createElement("div"));
  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc: options.doc ?? DOC,
      extensions: [
        history(),
        micaEditor({
          host,
          blocks: blockPreviews({ host }),
          tables: tableEditing({ host, ...options.tables }),
          review: reviewLayer({ host: { isOwnThread: () => true } }),
          ...options.editor,
        }),
        options.extra ?? [],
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

function tablesOf(view: EditorView) {
  return view.state.field(tableStateField).tables;
}

/** The view of the open cell's editor. */
function cellView(view: EditorView): EditorView | null {
  const dom = view.dom.querySelector<HTMLElement>(".cm-table-cell-editor");
  return dom ? EditorView.findFromDOM(dom) : null;
}

/** Open the cell that holds `needle`, with the cursor `offset` characters into the needle. */
function open(view: EditorView, needle: string, offset = 0): EditorView {
  view.dispatch({ selection: { anchor: text(view).indexOf(needle) + offset } });
  return must(cellView(view), "an open cell");
}

/** The text of the open cell, read from the document. */
function activeText(view: EditorView): string {
  const active = must(view.state.field(tableStateField).active, "an open cell");
  return view.state.sliceDoc(active.from, active.to);
}

function press(view: EditorView, key: string, init: KeyboardEventInit = {}): boolean {
  return runScopeHandlers(view, new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }), "editor");
}

/** Type into a view the way an editor does: input handlers first, then a plain insertion. */
function type(view: EditorView, typed: string): void {
  for (const ch of typed) {
    const { from, to } = view.state.selection.main;
    const insert = () => view.state.update({ changes: { from, to, insert: ch }, selection: { anchor: from + ch.length }, userEvent: "input.type" });
    if (!view.state.facet(EditorView.inputHandler).some((handler) => handler(view, from, to, ch, insert))) {
      view.dispatch(insert());
    }
  }
}

function grids(view: EditorView): HTMLTableElement[] {
  return Array.from(view.dom.querySelectorAll<HTMLTableElement>("table.cm-table"));
}

function rowsOf(table: HTMLTableElement): string[][] {
  return Array.from(table.querySelectorAll("tr")).map((tr) => Array.from(tr.children).map((cell) => cell.textContent ?? ""));
}

/** The table menu a cell's editor opened, found in the page. */
function tableMenu(): HTMLElement {
  return must(document.querySelector<HTMLElement>(".cm-live-table-menu"), "the table menu");
}

function menuRowNamed(menu: Element, label: string): HTMLButtonElement {
  return must(
    Array.from(menu.querySelectorAll("button")).find((button) => menuRowLabel(button) === label),
    `the row "${label}"`,
  );
}

function contextClick(target: Element, view: EditorView, pos: number | null): MouseEvent {
  vi.spyOn(view, "posAtCoords").mockReturnValue(pos as number);
  const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 1, clientY: 1 });
  target.dispatchEvent(event);
  return event;
}

describe("the grid", () => {
  it("is drawn for each of the two tables, with every cell's text and no pipes", () => {
    const view = mount();
    const [first, second] = grids(view);
    expect(grids(view)).toHaveLength(2);
    expect(rowsOf(must(first))).toEqual([
      ["Name", "Role", "Site"],
      ["Mira", "Engineer", "North"],
      ["Tomas", "Gardener", "South"],
    ]);
    expect(rowsOf(must(second))).toEqual([
      ["Item", "Count"],
      ["Chairs", "40"],
      ["Tables", ""],
    ]);
    expect(view.dom.querySelector(".cm-live-table")).toBeNull();
    expect(view.contentDOM.textContent).not.toContain("| Name |");
  });

  it("has a header row of th cells and data rows of td cells, each with its row and column", () => {
    const view = mount();
    const first = must(grids(view)[0]);
    expect(first.querySelectorAll("thead th")).toHaveLength(3);
    expect(first.querySelectorAll("tbody td")).toHaveLength(6);
    const cell = must(first.querySelector<HTMLElement>("tbody tr:nth-child(2) td:nth-child(3)"));
    expect([cell.dataset.row, cell.dataset.col]).toEqual(["2", "2"]);
  });

  it("puts each column's alignment on its cells as a class from a closed set", () => {
    const view = mount();
    const first = must(grids(view)[0]);
    const classes = Array.from(first.querySelectorAll("tbody tr:first-child td")).map((cell) => cell.className);
    expect(classes).toEqual(["", "cm-table-align-center", "cm-table-align-right"]);
  });

  it("leaves the rest of the document to the live preview and the block previews", () => {
    const view = mount();
    expect(view.dom.querySelector("[class*='cm-live-h']")).not.toBeNull();
    expect(view.dom.querySelector(".cm-math")).not.toBeNull();
  });

  it("is pipe text again while drawing is switched off, and a grid again when it is switched on", () => {
    const view = mount();
    expect(setTablesDrawn(view, false)).toBe(true);
    expect(grids(view)).toHaveLength(0);
    expect(view.dom.querySelectorAll(".cm-live-table").length).toBeGreaterThan(0);
    expect(setTablesDrawn(view, true)).toBe(true);
    expect(grids(view)).toHaveLength(2);
  });

  it("starts as pipe text when the option says so", () => {
    const view = mount({ tables: { drawn: false } });
    expect(grids(view)).toHaveLength(0);
    expect(view.contentDOM.textContent).toContain("| Name | Role | Site |");
  });
});

describe("editing a cell", () => {
  it("opens one editor in the cell the selection lands in, showing that cell's text", () => {
    const view = mount();
    const cell = open(view, "Engineer", 3);
    expect(cell.state.doc.toString()).toBe("Engineer");
    expect(cell.state.selection.main.head).toBe(3);
    expect(view.dom.querySelectorAll(".cm-table-cell-editor")).toHaveLength(1);
    expect(must(cell.dom.closest("td")).classList.contains("cm-table-cell-active")).toBe(true);
    expect(view.dom.classList.contains("cm-table-cell-editing")).toBe(true);
  });

  it("changes exactly that cell's text in the document, and nothing else", () => {
    const view = mount();
    const cell = open(view, "Engineer", 8);
    type(cell, " in chief");
    expect(text(view)).toBe(DOC.replace("| Mira | Engineer | North |", "| Mira | Engineer in chief | North |"));
    expect(cell.state.doc.toString()).toBe("Engineer in chief");
    expect(cellView(view)).toBe(cell);
  });

  it("deletes with Backspace inside the cell and never eats a pipe", () => {
    const view = mount();
    const cell = open(view, "40", 2);
    press(cell, "Backspace");
    press(cell, "Backspace");
    press(cell, "Backspace");
    expect(text(view)).toBe(DOC.replace("| Chairs | 40 |", "| Chairs |  |"));
    expect(tablesOf(view).map((table) => table.rows.map((row) => row.length))).toEqual([
      [3, 3, 3],
      [2, 2, 2],
    ]);
  });

  it("writes Return as <br> and a typed pipe as an escaped one, so the row stays one line", () => {
    const view = mount();
    const cell = open(view, "North", 5);
    press(cell, "Enter");
    type(cell, "a|b");
    expect(text(view)).toBe(DOC.replace("| Mira | Engineer | North |", "| Mira | Engineer | North<br>a\\|b |"));
    expect(text(view).split("\n")).toHaveLength(DOC.split("\n").length);
  });

  it("types into a blank cell", () => {
    const view = mount();
    const blank = at(at(at(tablesOf(view), 1).rows, 2), 1);
    view.dispatch({ selection: { anchor: blank.innerTo }, userEvent: "select.pointer" });
    const cell = must(cellView(view));
    expect(cell.state.doc.toString()).toBe("");
    type(cell, "12");
    expect(text(view)).toBe(DOC.replace("| Tables | |", "| Tables | 12|"));
    expect(cellView(view)).toBe(cell);
  });

  it("opens the pressed cell on a mousedown, and takes the press", () => {
    const view = mount();
    const target = must(grids(view)[1]?.querySelector<HTMLElement>('[data-row="1"][data-col="0"]'));
    const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 });
    target.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true);
    expect(activeText(view)).toBe("Chairs");
  });

  it("undoes a cell edit on the document's history", () => {
    const view = mount();
    const cell = open(view, "Engineer", 8);
    type(cell, "!");
    expect(text(view)).toContain("| Engineer! |");
    press(cell, "z", { ctrlKey: true });
    expect(text(view)).toBe(DOC);
    expect(cellView(view)?.state.doc.toString()).toBe("Engineer");
  });
});

describe("moving between cells", () => {
  it("goes to the next cell on Tab with its text selected, and back on Shift-Tab", () => {
    const view = mount();
    const cell = open(view, "Mira", 2);
    expect(press(cell, "Tab")).toBe(true);
    expect(activeText(view)).toBe("Engineer");
    const next = must(cellView(view));
    expect(next).not.toBe(cell);
    expect(next.state.sliceDoc(next.state.selection.main.from, next.state.selection.main.to)).toBe("Engineer");
    // What is typed next replaces the selected text.
    type(next, "Pilot");
    expect(text(view)).toBe(DOC.replace("| Mira | Engineer |", "| Mira | Pilot |"));
    expect(press(must(cellView(view)), "Tab", { shiftKey: true })).toBe(true);
    expect(activeText(view)).toBe("Mira");
  });

  it("goes from a row's last cell to the next row's first on Tab, and from the header past the delimiter row", () => {
    const view = mount();
    press(open(view, "North"), "Tab");
    expect(activeText(view)).toBe("Tomas");
    press(open(view, "Site"), "Tab");
    expect(activeText(view)).toBe("Mira");
  });

  it("adds a row on Tab in the last cell, and moves into it", () => {
    const view = mount();
    press(open(view, "South"), "Tab");
    expect(text(view)).toBe(DOC.replace("| Tomas | Gardener | South |", "| Tomas | Gardener | South |\n|  |  |  |"));
    expect(activeText(view)).toBe("");
    expect(must(grids(view)[0]).querySelectorAll("tbody tr")).toHaveLength(3);
  });

  it("goes to the next cell on ArrowRight at the end of a cell, and to the previous on ArrowLeft at its start", () => {
    const view = mount();
    const cell = open(view, "Mira", 4);
    expect(press(cell, "ArrowRight")).toBe(true);
    expect(activeText(view)).toBe("Engineer");
    expect(must(cellView(view)).state.selection.main.head).toBe(0);
    expect(press(must(cellView(view)), "ArrowLeft")).toBe(true);
    expect(activeText(view)).toBe("Mira");
    expect(must(cellView(view)).state.selection.main.head).toBe(4);
  });

  it("goes to the cell below on ArrowDown and the cell above on ArrowUp, in the same column", () => {
    const view = mount();
    const cell = open(view, "Engineer", 2);
    expect(press(cell, "ArrowDown")).toBe(true);
    expect(activeText(view)).toBe("Gardener");
    expect(press(must(cellView(view)), "ArrowUp")).toBe(true);
    expect(activeText(view)).toBe("Engineer");
    expect(press(must(cellView(view)), "ArrowUp")).toBe(true);
    expect(activeText(view)).toBe("Role");
  });

  it("leaves the table at its edges: up from the header, down from the last row, and on Escape", () => {
    const view = mount();
    press(open(view, "Role", 1), "ArrowUp");
    expect(view.state.field(tableStateField).active).toBeNull();
    expect(view.state.selection.main.head).toBe(at(tablesOf(view), 0).lineFrom - 1);
    press(open(view, "Gardener", 1), "ArrowDown");
    expect(view.state.field(tableStateField).active).toBeNull();
    expect(view.state.selection.main.head).toBe(at(tablesOf(view), 0).lineTo + 1);
    press(open(view, "Mira", 1), "Escape");
    expect(cellView(view)).toBeNull();
    expect(view.state.selection.main.head).toBe(at(tablesOf(view), 0).lineTo + 1);
    expect(text(view)).toBe(DOC);
  });

  it("selects the cell on select-all, and the whole document on a second one", () => {
    const view = mount();
    const cell = open(view, "Engineer", 2);
    press(cell, "a", { ctrlKey: true });
    expect(cell.state.selection.main.to - cell.state.selection.main.from).toBe("Engineer".length);
    press(cell, "a", { ctrlKey: true });
    expect(view.state.selection.main.from).toBe(0);
    expect(view.state.selection.main.to).toBe(view.state.doc.length);
    expect(cellView(view)).toBeNull();
    expect(must(view.dom.querySelector(".cm-table-widget")).classList.contains("cm-table-selected")).toBe(true);
  });

  it("enters a table from the main editor: forward from the end of the line above, backward from the start of the line below", () => {
    const view = mount();
    const table = at(tablesOf(view), 0);
    view.dispatch({ selection: { anchor: table.lineFrom - 1 } });
    expect(press(view, "ArrowRight")).toBe(true);
    expect(activeText(view)).toBe("Name");
    view.dispatch({ selection: { anchor: table.lineTo + 1 } });
    expect(press(view, "ArrowLeft")).toBe(true);
    expect(activeText(view)).toBe("South");
    // Backspace there steps into the last cell and never joins the line onto the table.
    view.dispatch({ selection: { anchor: table.lineTo + 1 } });
    expect(press(view, "Backspace")).toBe(true);
    expect(activeText(view)).toBe("South");
    view.dispatch({ selection: { anchor: table.lineFrom - 1 } });
    expect(press(view, "Delete")).toBe(true);
    expect(activeText(view)).toBe("Name");
    expect(text(view)).toBe(DOC);
  });
});

describe("adding and removing rows and columns", () => {
  it("adds and removes a row from the cell's menu", () => {
    const view = mount();
    press(open(view, "Mira", 1), "F10", { shiftKey: true });
    menuRowNamed(tableMenu(), "Insert row below").click();
    const added = DOC.replace("| Mira | Engineer | North |", "| Mira | Engineer | North |\n|  |  |  |");
    expect(text(view)).toBe(added);
    expect(must(grids(view)[0]).querySelectorAll("tbody tr")).toHaveLength(3);
    // The new row's first cell is open. Its menu deletes the row again.
    expect(activeText(view)).toBe("");
    press(must(cellView(view)), "ContextMenu");
    menuRowNamed(tableMenu(), "Delete row").click();
    expect(text(view)).toBe(DOC);
    expect(must(grids(view)[0]).querySelectorAll("tbody tr")).toHaveLength(2);
  });

  it("adds and removes a column from the cell's menu, in every row", () => {
    const view = mount();
    press(open(view, "Chairs", 1), "F10", { shiftKey: true });
    menuRowNamed(tableMenu(), "Insert column right").click();
    expect(text(view)).toBe(DOC.replace(SECOND, "| Item | | Count |\n|---| --- |---|\n| Chairs | | 40 |\n| Tables | | |"));
    expect(rowsOf(must(grids(view)[1])).map((row) => row.length)).toEqual([3, 3, 3]);
    const blank = at(at(at(tablesOf(view), 1).rows, 1), 1);
    view.dispatch({ selection: { anchor: blank.innerTo }, userEvent: "select.pointer" });
    press(must(cellView(view)), "F10", { shiftKey: true });
    menuRowNamed(tableMenu(), "Delete column").click();
    expect(text(view)).toBe(DOC);
    expect(rowsOf(must(grids(view)[1])).map((row) => row.length)).toEqual([2, 2, 2]);
  });

  it("adds a row and a column from the bars beside the table", () => {
    const view = mount();
    const widget = must(view.dom.querySelectorAll(".cm-table-widget")[1]);
    must(widget.querySelector<HTMLButtonElement>(".cm-table-add-row")).click();
    expect(text(view)).toBe(DOC.replace("| Tables | |", "| Tables | |\n|  |  |"));
    must(widget.querySelector<HTMLButtonElement>(".cm-table-add-col")).click();
    expect(text(view)).toContain("| Item | Count | |\n|---|---| --- |\n| Chairs | 40 | |\n| Tables | | |\n|  |  | |");
    // The first table is as it was.
    expect(text(view)).toContain(FIRST);
  });

  it("deletes a table from its menu and leaves the other one", () => {
    const view = mount();
    press(open(view, "Chairs", 1), "F10", { shiftKey: true });
    menuRowNamed(tableMenu(), "Delete table").click();
    expect(text(view)).toBe(DOC.replace(`${SECOND}\n`, ""));
    expect(grids(view)).toHaveLength(1);
  });

  it("opens the cell's menu on a context click in a cell, and the format menu on one outside any table", () => {
    const view = mount();
    const target = must(grids(view)[0]?.querySelector<HTMLElement>('[data-row="1"][data-col="1"]'));
    const inTable = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 1, clientY: 1 });
    target.dispatchEvent(inTable);
    expect(inTable.defaultPrevented).toBe(true);
    expect(activeText(view)).toBe("Engineer");
    expect(document.querySelector(".cm-live-table-menu")).not.toBeNull();
    expect(document.querySelector(".cm-live-format-menu")).toBeNull();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    expect(document.querySelector(".cm-live-table-menu")).toBeNull();

    // Outside a table the table's handler answers false, and the format menu has the click.
    press(must(cellView(view)), "Escape");
    const outside = contextClick(view.contentDOM, view, 3);
    expect(outside.defaultPrevented).toBe(true);
    expect(document.querySelector(".cm-live-format-menu")).not.toBeNull();
    expect(document.querySelector(".cm-live-table-menu")).toBeNull();
  });

  it("opens the table menu from the main editor over a table shown as pipe text", () => {
    const view = mount({ tables: { drawn: false } });
    const event = contextClick(view.contentDOM, view, DOC.indexOf("Mira") + 1);
    expect(event.defaultPrevented).toBe(true);
    expect(document.querySelector(".cm-live-table-menu")).not.toBeNull();
    expect(document.querySelector(".cm-live-format-menu")).toBeNull();
    menuRowNamed(tableMenu(), "Delete row").click();
    expect(text(view)).toBe(DOC.replace("| Mira | Engineer | North |\n", ""));
  });
});

describe("a read-only editor", () => {
  /** Try every way in, and say whether anything opened or changed. */
  function tryEverything(view: EditorView): void {
    const before = text(view);
    // A selection in a cell opens nothing.
    view.dispatch({ selection: { anchor: before.indexOf("Engineer") + 2 } });
    expect(cellView(view)).toBeNull();
    expect(view.state.field(tableStateField).active).toBeNull();
    // Nor does a press on a cell.
    const target = must(grids(view)[0]?.querySelector<HTMLElement>('[data-row="1"][data-col="1"]'));
    target.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }));
    expect(cellView(view)).toBeNull();
    // Keys and typing at a cursor in the table are refused.
    for (const key of ["Enter", "Tab", "Backspace", "Delete"]) {
      press(view, key);
    }
    type(view, "x");
    const paste = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(paste, "clipboardData", { value: { getData: () => "pasted" } });
    view.contentDOM.dispatchEvent(paste);
    // The keys beside the table do not step in.
    const table = at(tablesOf(view), 0);
    view.dispatch({ selection: { anchor: table.lineFrom - 1 } });
    expect(press(view, "ArrowRight")).toBe(false);
    view.dispatch({ selection: { anchor: table.lineTo + 1 } });
    expect(press(view, "ArrowLeft")).toBe(false);
    // The controls do nothing, and no menu opens.
    for (const widget of view.dom.querySelectorAll(".cm-table-widget")) {
      expect(widget.classList.contains("cm-table-readonly")).toBe(true);
      for (const button of widget.querySelectorAll<HTMLButtonElement>(":scope > button")) {
        button.click();
        button.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
      }
    }
    expect(view.dom.querySelector(".cm-table-chrome-menu")).toBeNull();
    const context = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 1, clientY: 1 });
    target.dispatchEvent(context);
    expect(context.defaultPrevented).toBe(false);
    expect(document.querySelector(".cm-live-table-menu")).toBeNull();
    expect(cellView(view)).toBeNull();
    expect(text(view)).toBe(before);
  }

  it("draws the grids and refuses every way of changing a table", () => {
    const view = mount({ editor: { editable: false } });
    expect(grids(view)).toHaveLength(2);
    tryEverything(view);
  });

  it("refuses the same when only the tables may not be edited", () => {
    const view = mount({ tables: { editable: false } });
    expect(grids(view)).toHaveLength(2);
    const before = text(view);
    view.dispatch({ selection: { anchor: before.indexOf("Engineer") + 2 } });
    expect(cellView(view)).toBeNull();
    for (const key of ["Enter", "Tab", "Backspace", "Delete"]) {
      expect(press(view, key)).toBe(true);
    }
    for (const button of view.dom.querySelectorAll<HTMLButtonElement>(".cm-table-widget > button")) {
      button.click();
    }
    expect(view.dom.querySelector(".cm-table-chrome-menu")).toBeNull();
    expect(text(view)).toBe(before);
  });

  it("closes an open cell when the editor becomes read-only, and opens cells again when it is editable", () => {
    const view = mount();
    open(view, "Engineer", 2);
    setEditable(view, false);
    expect(cellView(view)).toBeNull();
    expect(view.dom.classList.contains("cm-table-cell-editing")).toBe(false);
    tryEverything(view);
    setEditable(view, true);
    expect(open(view, "Engineer", 2).state.doc.toString()).toBe("Engineer");
  });

  it("closes an open cell when tables stop being editable, and says so through its helper", () => {
    const view = mount();
    open(view, "Engineer", 2);
    expect(setTablesEditable(view, false)).toBe(true);
    expect(cellView(view)).toBeNull();
    expect(setTablesEditable(view, true)).toBe(true);
    expect(open(view, "Engineer", 2).state.doc.toString()).toBe("Engineer");
  });

  it("refuses the raw table keys too: Tab in the last cell of a table shown as pipe text adds no row", () => {
    const view = mount({ editor: { editable: false }, tables: { drawn: false } });
    view.dispatch({ selection: { anchor: DOC.indexOf("South") + 1 } });
    expect(press(view, "Tab")).toBe(false);
    expect(press(view, "Enter")).toBe(false);
    type(view, "|");
    expect(text(view)).toBe(DOC);
  });
});

describe("math in a cell", () => {
  const MATH = "Intro\n\n| Sum | Note |\n| --- | --- |\n| $a^2 + b^2$ | plain |\n\nOutro\n";

  it("is typeset in a drawn cell and in the cell's editor when the editor has the block previews", () => {
    const view = mount({ doc: MATH });
    const drawn = must(view.dom.querySelector<HTMLElement>('.cm-table [data-row="1"][data-col="0"]'));
    expect(drawn.querySelector(".md-math")).not.toBeNull();
    // The cursor is put at the end of the expression, outside it, so it is drawn.
    const cell = open(view, "$a^2", 11);
    expect(cell.state.doc.toString()).toBe("$a^2 + b^2$");
    expect(cell.dom.querySelector(".cm-math")).not.toBeNull();
    // Inside the expression its source shows, as it does in a paragraph.
    cell.dispatch({ selection: { anchor: 3 } });
    expect(cell.dom.querySelector(".cm-math")).toBeNull();
    expect(text(view)).toBe(MATH);
  });

  it("reads as its source, in both, when the editor has no block previews", () => {
    const view = mount({ doc: MATH, editor: { blocks: undefined } });
    const drawn = must(view.dom.querySelector<HTMLElement>('.cm-table [data-row="1"][data-col="0"]'));
    expect(drawn.querySelector(".md-math")).toBeNull();
    expect(drawn.textContent).toBe("$a^2 + b^2$");
    const cell = open(view, "$a^2", 11);
    expect(cell.state.doc.toString()).toBe("$a^2 + b^2$");
    expect(cell.dom.querySelector(".cm-math")).toBeNull();
    expect(cell.contentDOM.textContent).toBe("$a^2 + b^2$");
  });
});

describe("the helpers in an editor without table editing", () => {
  it("answer false and change nothing", () => {
    const parent = document.body.appendChild(document.createElement("div"));
    const view = new EditorView({ parent, state: EditorState.create({ doc: DOC, extensions: [micaEditor({ host: testHost() })] }) });
    views.push(view);
    expect(setTablesEditable(view, false)).toBe(false);
    expect(setTablesDrawn(view, false)).toBe(false);
    expect(view.dom.querySelector(".cm-table-widget")).toBeNull();
  });
});
