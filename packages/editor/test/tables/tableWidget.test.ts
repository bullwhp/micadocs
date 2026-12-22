// SPDX-License-Identifier: MIT
// @vitest-environment jsdom
/**
 * The table widget in a real editor view. The test page has no layout, so
 * nothing here is about geometry. What is held is how a cell and the
 * document stay one: a cell edit is one transaction of the document, with
 * the cell's offset, its user event and the sync annotation; the document's
 * filters act on it there; the cell is read from the document again
 * afterwards; and a change made to the document reaches an open cell.
 */
import { history, undo } from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { ensureSyntaxTree } from "@codemirror/language";
import { Compartment, EditorSelection, EditorState } from "@codemirror/state";
import type { Extension, Transaction } from "@codemirror/state";
import { EditorView, runScopeHandlers } from "@codemirror/view";
import { markers } from "@micadocs/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { refreshLivePreview } from "../../src/extensions/decorations.js";
import { activeCellRange, tableCellSync, tableEditableFacet, tableStateField, toggleTableMarkdown } from "../../src/extensions/tableState.js";
import { reviewLayer } from "../../src/review/reviewLayer.js";
import { tableHostFacet } from "../../src/tables/host.js";
import { cellResync } from "../../src/tables/tableCellEditor.js";
import { tableEditingExtension } from "../../src/tables/tableEditing.js";
import { tableWidgetExtension } from "../../src/tables/tableWidget.js";
import { at, must } from "../support/at.js";
import { testHost } from "../support/host.js";
import "../support/layout.js";

const DOC = "Intro\n\n| Name | Role |\n| --- | --- |\n| Mira | Engineer |\n| Tomas | Gardener |\n\nOutro";

let views: EditorView[] = [];
afterEach(() => {
  for (const view of views) {
    view.destroy();
    view.dom.parentElement?.remove();
  }
  views = [];
});

function mount(doc = DOC, extra: Extension[] = []): EditorView {
  const parent = document.body.appendChild(document.createElement("div"));
  const view = new EditorView({
    state: EditorState.create({
      doc,
      extensions: [markdown({ base: markdownLanguage }), history(), tableHostFacet.of(testHost()), tableWidgetExtension, ...extra],
    }),
    parent,
  });
  ensureSyntaxTree(view.state, view.state.doc.length, 5000);
  view.dispatch({});
  views.push(view);
  return view;
}

/** The view of the open cell's editor, found through the page like any other. */
function cellView(view: EditorView): EditorView | null {
  const dom = view.dom.querySelector<HTMLElement>(".cm-table-cell-editor");
  return dom ? EditorView.findFromDOM(dom) : null;
}

function open(view: EditorView, text: string, offset = 0): EditorView {
  view.dispatch({ selection: { anchor: view.state.doc.toString().indexOf(text) + offset } });
  return must(cellView(view), "an open cell");
}

function cellEl(view: EditorView, row: number, col: number): HTMLElement {
  return must(view.dom.querySelector<HTMLElement>(`.cm-table [data-row="${row}"][data-col="${col}"]`), `cell ${row}:${col}`);
}

function tablesOf(view: EditorView) {
  return view.state.field(tableStateField).tables;
}

describe("the widget", () => {
  it("draws a real table with the cells' text, and no pipes", () => {
    const view = mount();
    const table = must(view.dom.querySelector(".cm-table"), "a table");
    expect(Array.from(table.querySelectorAll("th")).map((th) => th.textContent)).toEqual(["Name", "Role"]);
    expect(Array.from(table.querySelectorAll("tbody tr")).map((tr) => tr.textContent)).toEqual(["MiraEngineer", "TomasGardener"]);
    expect(view.dom.querySelector(".cm-live-table")).toBeNull();
  });

  it("draws a cell through the renderer, which escapes: raw HTML in a cell is text", () => {
    const view = mount(DOC.replace("Mira", "<img src=x onerror=alert(1)> **Mira**"));
    const cell = cellEl(view, 1, 0);
    expect(cell.querySelector("img")).toBeNull();
    expect(cell.querySelector("strong")?.textContent).toBe("Mira");
    expect(cell.textContent).toContain("<img src=x onerror=alert(1)>");
  });

  describe("a checkbox at the start of a cell", () => {
    const TASKS = "Intro\n\n| # | Done |\n| --- | --- |\n| 1 | [ ] |\n| 2 | [x] Shipped |\n\nOutro";
    const box = (view: EditorView, row: number) => view.dom.querySelector<HTMLInputElement>(`.cm-table [data-row="${row}"][data-col="1"] input.cm-table-cell-task`);
    const press = (el: Element) => {
      const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 });
      el.dispatchEvent(down);
      return down;
    };
    const click = (el: Element, detail: number) => {
      const event = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, detail });
      el.dispatchEvent(event);
      return event;
    };

    it("is drawn enabled in a cell that is not being edited, checked as the text says", () => {
      const view = mount(TASKS);
      expect(box(view, 1)?.checked).toBe(false);
      expect(box(view, 1)?.disabled).toBe(false);
      expect(box(view, 2)?.checked).toBe(true);
      expect(cellEl(view, 2, 1).textContent).toBe(" Shipped");
    });

    it("writes the one character between the brackets on a press, and opens no cell", () => {
      const view = mount(TASKS);
      expect(press(must(box(view, 1))).defaultPrevented).toBe(true);
      expect(view.state.doc.toString()).toBe(TASKS.replace("| 1 | [ ] |", "| 1 | [x] |"));
      expect(cellView(view)).toBeNull();
      expect(box(view, 1)?.checked).toBe(true);
      press(must(box(view, 2)));
      expect(view.state.doc.toString()).toBe(TASKS.replace("| 1 | [ ] |", "| 1 | [x] |").replace("[x] Shipped", "[ ] Shipped"));
    });

    it("is never flipped by the browser: a click with no pointer ticks it, and a pointer's click does not tick it twice", () => {
      const view = mount(TASKS);
      const pointer = click(must(box(view, 1)), 1);
      expect(pointer.defaultPrevented).toBe(true);
      expect(view.state.doc.toString()).toBe(TASKS);
      const keyboard = click(must(box(view, 1)), 0);
      expect(keyboard.defaultPrevented).toBe(true);
      expect(view.state.doc.toString()).toBe(TASKS.replace("| 1 | [ ] |", "| 1 | [x] |"));
    });

    it("is drawn disabled in a table that cannot be edited, where neither a press nor Space writes", () => {
      const view = mount(TASKS, [tableEditableFacet.of(false)]);
      expect(box(view, 1)?.disabled).toBe(true);
      press(must(box(view, 1)));
      click(must(box(view, 1)), 0);
      expect(view.state.doc.toString()).toBe(TASKS);
    });

    it("is disabled and enabled again, the same element, as the right to edit comes and goes", () => {
      const access = new Compartment();
      const view = mount(TASKS, [access.of(tableEditableFacet.of(true))]);
      const first = must(box(view, 1));
      expect(first.disabled).toBe(false);
      view.dispatch({ effects: access.reconfigure(tableEditableFacet.of(false)) });
      expect(box(view, 1)).toBe(first);
      expect(first.disabled).toBe(true);
      view.dispatch({ effects: access.reconfigure(tableEditableFacet.of(true)) });
      expect(first.disabled).toBe(false);
    });

    it("is a checkbox in the open cell's editor until the cursor touches it, and a click ticks it", () => {
      const view = mount(TASKS);
      const cell = open(view, "[x] Shipped", 11);
      const widget = must(cell.dom.querySelector<HTMLInputElement>("input.cm-live-task-checkbox"));
      expect(widget.checked).toBe(true);
      widget.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
      expect(view.state.doc.toString()).toBe(TASKS.replace("[x] Shipped", "[ ] Shipped"));
      cell.dispatch({ selection: { anchor: 1 } });
      expect(cell.dom.querySelector("input.cm-live-task-checkbox")).toBeNull();
    });
  });

  it("opens one cell editor where the selection lands, showing that cell's text", () => {
    const view = mount();
    const cell = open(view, "Engineer", 2);
    expect(cell.state.doc.toString()).toBe("Engineer");
    expect(cell.state.selection.main.head).toBe(2);
    open(view, "Gardener", 1);
    expect(view.dom.querySelectorAll(".cm-table-cell-editor")).toHaveLength(1);
  });

  it("goes back to pipe text when the table is switched to it", () => {
    const view = mount();
    const from = view.state.doc.toString().indexOf("| Name");
    view.dispatch({ effects: toggleTableMarkdown.of(from), selection: { anchor: from + 3 } });
    expect(view.dom.querySelector(".cm-table-widget")).toBeNull();
    expect(view.contentDOM.textContent).toContain("| Name | Role |");
  });

  it("never opens a cell editor where tables may not be edited", () => {
    const view = mount(DOC, [tableEditableFacet.of(false)]);
    view.dispatch({ selection: { anchor: view.state.doc.toString().indexOf("Mira") + 1 } });
    expect(cellView(view)).toBeNull();
    expect(view.dom.querySelector(".cm-table-widget")?.classList.contains("cm-table-readonly")).toBe(true);
  });
});

describe("from a cell to the document", () => {
  it("passes a cell edit on as one transaction, and only that cell changes", () => {
    const view = mount();
    const cell = open(view, "Mira", 4);
    const before = view.state.doc.toString();
    cell.dispatch({ changes: { from: 4, insert: " Vale" }, selection: { anchor: 9 }, userEvent: "input.type" });
    const after = view.state.doc.toString();
    expect(after).toBe(before.replace("| Mira |", "| Mira Vale |"));
    expect(cell.state.doc.toString()).toBe("Mira Vale");
    const range = must(activeCellRange(view.state));
    expect(view.state.sliceDoc(range.from, range.to)).toBe("Mira Vale");
    expect(view.state.selection.main.head).toBe(range.from + 9);
  });

  it("carries the user event and the sync annotation", () => {
    const seen: Transaction[] = [];
    const view = mount(DOC, [
      EditorState.transactionFilter.of((tr) => {
        if (tr.docChanged) {
          seen.push(tr);
        }
        return tr;
      }),
    ]);
    const cell = open(view, "Mira", 4);
    cell.dispatch({ changes: { from: 4, insert: "!" }, userEvent: "input.type" });
    const last = must(seen[seen.length - 1], "a change");
    expect(seen).toHaveLength(1);
    expect(last.isUserEvent("input.type")).toBe(true);
    expect(last.annotation(tableCellSync)).toBe(true);
  });

  it("flattens pasted line breaks to <br> and escapes pipes, so a row stays one line", () => {
    const view = mount();
    const cell = open(view, "Mira", 4);
    cell.dispatch({ changes: { from: 4, insert: " x|y\nz" }, userEvent: "input.paste" });
    expect(view.state.doc.toString()).toContain("| Mira x\\|y<br>z | Engineer |");
    expect(cell.state.doc.toString()).toBe("Mira x\\|y<br>z");
  });

  it("has a cell edit rewritten as a suggestion by suggest mode, and the cell shows the rewritten text", () => {
    let n = 0;
    const view = mount(DOC, [
      reviewLayer({
        host: { isOwnThread: () => true, mintToken: () => `tok${String(++n).padStart(4, "0")}` },
        suggesting: true,
      }),
    ]);
    const cell = open(view, "Mira", 4);
    cell.dispatch({ changes: { from: 4, insert: "!" }, selection: { anchor: 5 }, userEvent: "input.type" });
    const doc = view.state.doc.toString();
    const segment = must(
      markers.scan(doc).segments.find((s) => s.kind === "s+"),
      "an insertion",
    );
    expect(doc.slice(segment.innerStart, segment.innerEnd)).toBe("!");
    // The cell was read from the document again: markers included, the row whole.
    expect(cell.state.doc.toString()).toBe(`Mira<!--mica:s+:${segment.token}-->!<!--/mica:s:${segment.token}-->`);
    expect(doc).toContain("| Engineer |");
    // And it draws the insertion as the main editor does.
    expect(cell.dom.querySelector(".cm-suggest-ins")?.textContent).toBe("!");
  });

  it("undoes on the document's history from inside a cell, and the cell follows", () => {
    const view = mount();
    const cell = open(view, "Mira", 4);
    cell.dispatch({ changes: { from: 4, insert: "XYZ" }, selection: { anchor: 7 }, userEvent: "input.type" });
    expect(view.state.doc.toString()).toContain("| MiraXYZ |");
    expect(runScopeHandlers(cell, new KeyboardEvent("keydown", { key: "z", ctrlKey: true }), "editor")).toBe(true);
    expect(view.state.doc.toString()).toBe(DOC);
    expect(cellView(view)?.state.doc.toString()).toBe("Mira");
  });
});

describe("from the document to a cell", () => {
  it("brings a change to the open cell from elsewhere into its editor, and keeps the cursor", () => {
    const view = mount();
    const cell = open(view, "Engineer", 8);
    const start = view.state.doc.toString().indexOf("Engineer");
    view.dispatch({ changes: { from: start, insert: "Chief " } });
    expect(cell.state.doc.toString()).toBe("Chief Engineer");
    expect(cell.state.selection.main.head).toBe("Chief Engineer".length);
  });

  it("draws another cell again after a change to it, in the same element", () => {
    const view = mount();
    open(view, "Engineer", 2);
    const tomas = cellEl(view, 2, 0);
    const start = view.state.doc.toString().indexOf("Tomas");
    view.dispatch({ changes: { from: start + 5, insert: " Reed" } });
    expect(cellEl(view, 2, 0).textContent).toBe("Tomas Reed");
    expect(cellEl(view, 2, 0)).toBe(tomas);
  });

  it("closes the open cell when its row is deleted from elsewhere", () => {
    const view = mount();
    open(view, "Gardener", 2);
    const line = view.state.doc.lineAt(view.state.doc.toString().indexOf("Gardener"));
    view.dispatch({ changes: { from: line.from - 1, to: line.to } });
    expect(cellView(view)).toBeNull();
    expect(activeCellRange(view.state)).toBeNull();
  });

  it("never passes a resync back", () => {
    let forwarded = 0;
    const view = mount(DOC, [
      EditorState.transactionFilter.of((tr) => {
        if (tr.annotation(tableCellSync) && tr.docChanged) {
          forwarded++;
        }
        return tr;
      }),
    ]);
    const cell = open(view, "Engineer", 2);
    const start = view.state.doc.toString().indexOf("Engineer");
    view.dispatch({ changes: { from: start, insert: "Chief " } });
    expect(cell.state.doc.toString()).toBe("Chief Engineer");
    expect(forwarded).toBe(0);
    cell.dispatch({ changes: { from: 0, insert: "x" }, annotations: cellResync.of(true) });
    expect(forwarded).toBe(0);
  });
});

describe("comment anchors inside a cell", () => {
  const ANCHORED = DOC.replace("Engineer", "<!--mica:c:abcdef12-->Engineer<!--/mica:c:abcdef12-->");
  const review = () => reviewLayer({ host: { isOwnThread: () => true } });

  it("are drawn in a cell that is not being edited as a rendered view draws them: a highlight and no marker text", () => {
    const view = mount(ANCHORED, [review()]);
    const cell = cellEl(view, 1, 1);
    expect(cell.querySelector("mark.comment-anchor-reading")?.textContent).toBe("Engineer");
    expect(cell.textContent).not.toContain("mica");
  });

  it("are highlighted in the cell's editor, with the markers hidden", () => {
    const view = mount(ANCHORED, [review()]);
    const cell = open(view, "Engineer", 2);
    expect(cell.dom.querySelector(".cm-comment-anchor")?.textContent).toBe("Engineer");
    expect(cell.contentDOM.textContent).not.toContain("mica:");
  });
});

describe("links in a cell that is not being edited", () => {
  const LINKS = DOC.replace("Engineer", "[site](https://example.org/team) [bad](javascript:alert(1))").replace("Gardener", "[[Plan]]");
  const click = (el: Element, init: MouseEventInit = {}) => {
    const event = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, ...init });
    el.dispatchEvent(event);
    return event;
  };

  function mountWith(host: ReturnType<typeof testHost>, extra: Extension[] = []): EditorView {
    const parent = document.body.appendChild(document.createElement("div"));
    const view = new EditorView({
      state: EditorState.create({ doc: LINKS, extensions: [markdown({ base: markdownLanguage }), tableHostFacet.of(host), tableWidgetExtension, ...extra] }),
      parent,
    });
    ensureSyntaxTree(view.state, view.state.doc.length, 5000);
    view.dispatch({});
    views.push(view);
    return view;
  }

  it("are followed through the host in a table that may not be edited, and never by the page itself", () => {
    const host = testHost();
    const view = mountWith(host, [tableEditableFacet.of(false)]);
    const link = must(cellEl(view, 1, 1).querySelector('a[href^="https:"]'), "a link");
    expect(click(link).defaultPrevented).toBe(true);
    expect(host.openLink).toHaveBeenCalledTimes(1);
    expect(host.openLink).toHaveBeenCalledWith("https://example.org/team");
  });

  it("go nowhere when the address is not one the navigation policy allows", () => {
    const host = testHost();
    const view = mountWith(host, [tableEditableFacet.of(false)]);
    const anchors = Array.from(cellEl(view, 1, 1).querySelectorAll("a"));
    const bad = must(
      anchors.find((a) => a.textContent === "bad"),
      "the second link",
    );
    expect(bad.getAttribute("href")).toBe("#");
    expect(click(bad).defaultPrevented).toBe(true);
    expect(host.openLink).not.toHaveBeenCalled();
  });

  it("open another document by the id in the host's own answer", () => {
    const openDocument = vi.fn();
    const host = testHost({ links: () => ({ status: "resolved", docId: "doc-plan", fragment: null }), openDocument });
    const view = mountWith(host, [tableEditableFacet.of(false)]);
    const chip = must(cellEl(view, 2, 1).querySelector(".doc-chip-reading"), "a document link");
    expect(click(chip).defaultPrevented).toBe(true);
    expect(openDocument).toHaveBeenCalledWith("doc-plan", null, { newTab: false });
    click(chip, { ctrlKey: true });
    expect(openDocument).toHaveBeenLastCalledWith("doc-plan", null, { newTab: true });
    expect(host.openLink).not.toHaveBeenCalled();
  });

  it("are drawn again from the host's new answers when the preview is refreshed", () => {
    let known = false;
    const host = testHost({ links: () => (known ? { status: "resolved", docId: "doc-plan", fragment: null } : { status: "broken" }) });
    const view = mountWith(host);
    expect(cellEl(view, 2, 1).querySelector(".doc-chip-reading")).toBeNull();
    expect(cellEl(view, 2, 1).querySelector(".link-unresolved")?.textContent).toBe("Plan");
    known = true;
    refreshLivePreview(view);
    expect(cellEl(view, 2, 1).querySelector(".doc-chip-reading")?.textContent).toBe("Plan");
  });

  it("give way to the cell's editor on a press in a table that can be edited", () => {
    const host = testHost();
    const view = mountWith(host);
    const link = must(cellEl(view, 1, 1).querySelector('a[href^="https:"]'), "a link");
    const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 });
    link.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true);
    expect(cellView(view)?.state.doc.toString()).toBe("[site](https://example.org/team) [bad](javascript:alert(1))");
    expect(link.isConnected).toBe(false);
    expect(host.openLink).not.toHaveBeenCalled();
  });
});

describe("the last cell of a table whose rows have no closing pipe", () => {
  // Its text ends where the table ends, so a cursor at the table's end is at the end of that cell's text.
  const OPEN = "Intro\n\nName | Role\n--- | ---\nMira | Engineer\n\nOutro";
  const pressKey = (view: EditorView, name: string) => runScopeHandlers(view, new KeyboardEvent("keydown", { key: name }), "editor");

  it("opens on a press, like any other cell, and takes typing at its end", () => {
    const view = mount(OPEN);
    cellEl(view, 1, 1).dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }));
    const cell = must(cellView(view), "an open cell");
    expect(cell.state.doc.toString()).toBe("Engineer");
    // The test page has no layout, so the press cannot say where in the text it landed.
    cell.dispatch({ selection: { anchor: cell.state.doc.length } });
    typeInto(cell, "s");
    expect(view.state.doc.toString()).toBe(OPEN.replace("Engineer", "Engineers"));
    expect(cellView(view)).toBe(cell);
    expect(tablesOf(view).map((t) => t.rows.length)).toEqual([2]);
  });

  it("opens on Tab from the cell before it, with its text selected", () => {
    const view = mount(OPEN);
    const cell = open(view, "Mira", 1);
    runScopeHandlers(cell, new KeyboardEvent("keydown", { key: "Tab" }), "editor");
    const next = must(cellView(view), "an open cell");
    expect(next.state.doc.toString()).toBe("Engineer");
    expect(next.state.selection.main.from).toBe(0);
    expect(next.state.selection.main.to).toBe("Engineer".length);
    expect(view.state.doc.toString()).toBe(OPEN);
  });

  it("opens from the start of the line after the table", () => {
    const view = mount(OPEN);
    view.dispatch({ selection: { anchor: at(tablesOf(view), 0).lineTo + 1 } });
    expect(runScopeHandlers(view, new KeyboardEvent("keydown", { key: "ArrowLeft" }), "editor")).toBe(true);
    const cell = must(cellView(view), "an open cell");
    expect(cell.state.doc.toString()).toBe("Engineer");
    expect(cell.state.selection.main.head, "the cursor is at the end of the cell's text").toBe("Engineer".length);
  });

  it("opens for a cursor put at the end of its text by anything at all", () => {
    const view = mount(OPEN);
    view.dispatch({ selection: { anchor: at(tablesOf(view), 0).lineTo } });
    const cell = must(cellView(view), "an open cell");
    expect(cell.state.doc.toString()).toBe("Engineer");
    expect(cell.state.selection.main.head).toBe("Engineer".length);
  });

  it("takes text typed with the main cursor at its end, and the hidden line is never written past the cell", () => {
    const view = mount(OPEN);
    const end = at(tablesOf(view), 0).lineTo;
    parkCaret(view, end);
    expect(outerInput(view, end, end, "s")).toBe(true);
    expect(view.state.doc.toString()).toBe(OPEN.replace("Engineer", "Engineers"));
    const cell = must(cellView(view), "an open cell");
    expect(cell.state.doc.toString()).toBe("Engineers");
    // A pipe typed there is a pipe in the cell's text, never a new cell on the hidden line.
    expect(outerInput(view, at(tablesOf(view), 0).lineTo, at(tablesOf(view), 0).lineTo, "|")).toBe(true);
    expect(view.state.doc.toString()).toBe(OPEN.replace("Engineer", "Engineers\\|"));
    expect(tablesOf(view).map((t) => at(t.rows, 1).length)).toEqual([2]);
  });

  it("plays Return and Backspace pressed with the main cursor at its end in the cell", () => {
    const view = mount(OPEN, [tableEditingExtension]);
    parkCaret(view, at(tablesOf(view), 0).lineTo);
    expect(pressKey(view, "Backspace")).toBe(true);
    expect(view.state.doc.toString()).toBe(OPEN.replace("Engineer", "Enginee"));
    expect(pressKey(view, "Enter")).toBe(true);
    expect(view.state.doc.toString()).toBe(OPEN.replace("Engineer", "Enginee<br>"));
    expect(tablesOf(view).map((t) => t.rows.length)).toEqual([2]);
  });

  it("refuses that input where tables may not be edited, and the document is untouched", () => {
    const view = mount(OPEN, [tableEditableFacet.of(false)]);
    const end = at(tablesOf(view), 0).lineTo;
    view.dispatch({ selection: { anchor: end } });
    expect(cellView(view)).toBeNull();
    expect(outerInput(view, end, end, "s")).toBe(true);
    expect(pressKey(view, "Backspace")).toBe(true);
    expect(view.state.doc.toString()).toBe(OPEN);
  });

  it("is left by Escape even when the table ends the document, and nothing is written", () => {
    const doc = OPEN.slice(0, OPEN.indexOf("\n\nOutro"));
    const view = mount(doc);
    view.dispatch({ selection: { anchor: doc.length } });
    const cell = must(cellView(view), "an open cell");
    runScopeHandlers(cell, new KeyboardEvent("keydown", { key: "Escape" }), "editor");
    expect(cellView(view)).toBeNull();
    expect(view.state.field(tableStateField).active).toBeNull();
    expect(view.state.doc.toString()).toBe(doc);
    // Typing goes on in the cell the cursor is still in.
    expect(outerInput(view, doc.length, doc.length, "s")).toBe(true);
    expect(view.state.doc.toString()).toBe(`${doc}s`);
    expect(cellView(view)?.state.doc.toString()).toBe("Engineers");
  });
});

describe("the end of a table whose last row has a closing pipe", () => {
  it("is after the table: a cursor there opens no cell, and typing there is ordinary typing", () => {
    const view = mount(DOC);
    const end = at(tablesOf(view), 0).lineTo;
    view.dispatch({ selection: { anchor: end } });
    expect(cellView(view)).toBeNull();
    expect(view.state.field(tableStateField).active).toBeNull();
    expect(outerInput(view, end, end, "s")).toBe(false);
  });

  it("still opens its last cell on a press, on Tab from the cell before it, and from the line after it", () => {
    const view = mount(DOC);
    cellEl(view, 2, 1).dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }));
    expect(must(cellView(view), "an open cell").state.doc.toString()).toBe("Gardener");
    runScopeHandlers(open(view, "Tomas", 1), new KeyboardEvent("keydown", { key: "Tab" }), "editor");
    expect(must(cellView(view), "an open cell").state.doc.toString()).toBe("Gardener");
    view.dispatch({ selection: { anchor: at(tablesOf(view), 0).lineTo + 1 } });
    expect(cellView(view)).toBeNull();
    expect(runScopeHandlers(view, new KeyboardEvent("keydown", { key: "ArrowLeft" }), "editor")).toBe(true);
    expect(must(cellView(view), "an open cell").state.doc.toString()).toBe("Gardener");
    expect(view.state.doc.toString()).toBe(DOC);
  });
});

describe("select-all", () => {
  it("keeps a table that is selected whole drawn, with a tint", () => {
    const view = mount();
    view.dispatch({ selection: EditorSelection.single(0, view.state.doc.length) });
    expect(view.dom.querySelector(".cm-table-widget")?.classList.contains("cm-table-selected")).toBe(true);
  });
});

describe("the main editor never edits a drawn table's hidden text", () => {
  const key = (view: EditorView, name: string) => runScopeHandlers(view, new KeyboardEvent("keydown", { key: name }), "editor");

  it("refuses Enter, Tab and Backspace at a cursor inside a drawn table that may not be edited", () => {
    const view = mount(DOC, [tableEditingExtension, tableEditableFacet.of(false)]);
    const pos = view.state.doc.toString().indexOf("Mira") + 1;
    view.dispatch({ selection: { anchor: pos } });
    expect(cellView(view)).toBeNull();
    expect(key(view, "Enter")).toBe(true);
    expect(key(view, "Tab")).toBe(true);
    expect(key(view, "Backspace")).toBe(true);
    expect(view.state.doc.toString()).toBe(DOC);
  });

  it("refuses a paste there", () => {
    const view = mount(DOC, [tableEditableFacet.of(false)]);
    view.dispatch({ selection: { anchor: view.state.doc.toString().indexOf("Mira") + 1 } });
    const event = new Event("paste", { bubbles: true, cancelable: true });
    view.contentDOM.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(view.state.doc.toString()).toBe(DOC);
  });

  it("refuses a cut and a drop there", () => {
    const view = mount(DOC, [tableEditableFacet.of(false)]);
    view.dispatch({ selection: { anchor: view.state.doc.toString().indexOf("Mira") + 1 } });
    for (const type of ["cut", "drop"]) {
      const event = new Event(type, { bubbles: true, cancelable: true });
      view.contentDOM.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(true);
    }
    expect(view.state.doc.toString()).toBe(DOC);
  });

  it("leaves a raw table to the main editor's own table keys: Return still writes <br> there", () => {
    const view = mount(DOC, [tableEditingExtension]);
    const from = view.state.doc.toString().indexOf("| Name");
    view.dispatch({ effects: toggleTableMarkdown.of(from), selection: { anchor: view.state.doc.toString().indexOf("Mira") + 4 } });
    expect(key(view, "Enter")).toBe(true);
    expect(view.state.doc.toString()).toContain("| Mira<br> |");
  });

  it("still lets a selection over the whole table be deleted", () => {
    const view = mount(DOC, [tableEditingExtension]);
    view.dispatch({ selection: EditorSelection.single(0, view.state.doc.length) });
    expect(key(view, "Backspace")).toBe(false);
  });

  it("lets a selection that ends where the table starts be deleted", () => {
    const view = mount(DOC, [tableEditingExtension]);
    const tableStart = view.state.doc.toString().indexOf("| Name");
    view.dispatch({ selection: EditorSelection.single(0, tableStart) });
    expect(key(view, "Backspace")).toBe(false);
  });
});

// ── Blank cells ──────────────────────────────────────────────────────────────

const QUESTIONS = [
  "## Open questions",
  "",
  "**Venue and catering**",
  "",
  "| # | Question | Recommendation | Decision |",
  "|---|---|---|---|",
  "| 1 | Which hall to book | The riverside hall, for its size. | |",
  "| 2 | Lunch on both days | Offer lunch on the first day only. | |",
  "",
  "**Invitations**",
  "",
  "| # | Question | Recommendation | Decision |",
  "|---|---|---|---|",
  "| 6 | When invitations go out | Three weeks ahead. | |",
].join("\n");

/** Type into the open cell one character at a time, as a keyboard would. */
function typeInto(cell: EditorView, text: string): void {
  for (const ch of text) {
    const head = cell.state.selection.main.head;
    cell.dispatch({ changes: { from: head, insert: ch }, selection: { anchor: head + 1 }, userEvent: "input.type" });
  }
}

/** Open a cell of the n-th table the way a click does, with the cursor at the end of its text. */
function clickCell(view: EditorView, table: number, row: number, col: number): EditorView {
  const cell = at(at(at(tablesOf(view), table).rows, row), col);
  view.dispatch({ selection: { anchor: cell.innerTo }, userEvent: "select.pointer" });
  return must(cellView(view), "an open cell");
}

/** Run the main editor's input handlers the way an editor does for text typed at `[from, to]`. */
function outerInput(view: EditorView, from: number, to: number, text: string): boolean {
  const insert = () => view.state.update({ changes: { from, to, insert: text } });
  return view.state.facet(EditorView.inputHandler).some((handler) => handler(view, from, to, text, insert));
}

/** Put the main cursor in a drawn table's hidden text with no cell open. A selection that mirrors a cell never opens one. */
function parkCaret(view: EditorView, pos: number): void {
  view.dispatch({ selection: { anchor: pos }, annotations: tableCellSync.of(true) });
  expect(view.state.field(tableStateField).active).toBeNull();
  expect(cellView(view)).toBeNull();
}

/** The end of the text of the Decision cell in a row of the first table. */
function decisionEnd(view: EditorView, row: number): number {
  return at(at(at(tablesOf(view), 0).rows, row), 3).innerTo;
}

describe("blank cells", () => {
  it("take typing into every blank cell of a column: the same editor throughout, and only that cell changes", () => {
    const view = mount(QUESTIONS);
    for (const [table, rows] of [
      [0, [1, 2]],
      [1, [1]],
    ] as const) {
      for (const row of rows) {
        const cell = clickCell(view, table, row, 3);
        for (const ch of "Yes") {
          typeInto(cell, ch);
          expect(cellView(view), "the same cell editor stays mounted").toBe(cell);
        }
        expect(cell.state.doc.toString()).toBe("Yes");
      }
    }
    expect(view.state.doc.toString()).toBe(QUESTIONS.replace(/\| \|$/gm, "| Yes|"));
    expect(tablesOf(view).map((t) => t.rows.length)).toEqual([3, 2]);
  });

  it("keep their editor in `||` and in an unpadded `|x|` while text is typed at either edge", () => {
    const view = mount("Intro\n\n|A|B|\n|---|---|\n|x||\n\nOutro");
    let cell = clickCell(view, 0, 1, 1);
    typeInto(cell, "abc");
    expect(cellView(view)).toBe(cell);
    expect(view.state.doc.toString()).toContain("|x|abc|");
    cell = clickCell(view, 0, 1, 0);
    cell.dispatch({ selection: { anchor: 0 } });
    typeInto(cell, "yz");
    expect(cellView(view)).toBe(cell);
    expect(view.state.doc.toString()).toBe("Intro\n\n|A|B|\n|---|---|\n|yzx|abc|\n\nOutro");
  });

  it("stay open through Backspace back to empty and typing again", () => {
    const view = mount(QUESTIONS);
    const cell = clickCell(view, 0, 1, 3);
    typeInto(cell, "Yes");
    for (let i = 0; i < 3; i++) {
      runScopeHandlers(cell, new KeyboardEvent("keydown", { key: "Backspace" }), "editor");
    }
    expect(view.state.doc.toString()).toBe(QUESTIONS);
    expect(cellView(view)).toBe(cell);
    typeInto(cell, "No");
    expect(view.state.doc.toString()).toBe(QUESTIONS.replace("size. | |", "size. | No|"));
  });

  it("stay open when text arrives from elsewhere at the edge of the same blank cell, and show it", () => {
    const view = mount(QUESTIONS);
    const cell = clickCell(view, 0, 1, 3);
    const end = must(view.state.field(tableStateField).active).to;
    view.dispatch({ changes: { from: end, insert: "Z" } });
    expect(cellView(view)).toBe(cell);
    expect(cell.state.doc.toString()).toBe("Z");
    // Both land in the cell. This cursor stays before text inserted at it, as a cursor does anywhere.
    typeInto(cell, "Y");
    expect(view.state.doc.toString()).toContain("| YZ|");
    expect(cellView(view)).toBe(cell);
  });

  it("reopen the cell under the cursor when a cell is lost to the person's own edit, and the main editor never takes the focus", async () => {
    const view = mount(QUESTIONS);
    const cell = clickCell(view, 0, 2, 3);
    cell.focus();
    expect(cell.hasFocus).toBe(true);
    // A change passed on from the cell that deleted its own row, which cannot happen: there is no cell to go back to.
    const doc = view.state.doc.toString();
    const line = view.state.doc.lineAt(doc.indexOf("| 2 | Lunch"));
    const caret = doc.indexOf("size. | |") + "size. | ".length;
    view.dispatch({ changes: { from: line.from - 1, to: line.to }, selection: { anchor: caret }, annotations: tableCellSync.of(true) });
    await Promise.resolve();
    await Promise.resolve();
    expect(view.hasFocus, "the main editor never takes the focus with its cursor in the table").toBe(false);
    const reopened = must(cellView(view), "the cell under the cursor");
    expect(reopened.hasFocus).toBe(true);
  });

  it("close when the row is deleted from elsewhere, and the main editor takes the focus", async () => {
    const view = mount(QUESTIONS);
    const cell = clickCell(view, 0, 2, 3);
    cell.focus();
    const line = view.state.doc.lineAt(view.state.doc.toString().indexOf("| 2 | Lunch"));
    view.dispatch({ changes: { from: line.from - 1, to: line.to } });
    await Promise.resolve();
    expect(cellView(view)).toBeNull();
    expect(view.hasFocus).toBe(true);
  });
});

describe("the main editor's input in a drawn table goes to a cell", () => {
  it("opens the cell under the cursor for typed text and gives it the text", () => {
    const view = mount(QUESTIONS);
    const pos = decisionEnd(view, 1);
    parkCaret(view, pos);
    expect(outerInput(view, pos, pos, "Y")).toBe(true);
    expect(cellView(view)?.state.doc.toString()).toBe("Y");
    expect(view.state.doc.toString()).toBe(QUESTIONS.replace("size. | |", "size. | Y|"));
  });

  it("takes input reported on the line after the table, where the browser parks the caret, into the cell and not that line", () => {
    const view = mount(QUESTIONS);
    const table = at(tablesOf(view), 0);
    parkCaret(view, decisionEnd(view, 2));
    expect(outerInput(view, table.lineTo + 1, table.lineTo + 1, "e")).toBe(true);
    expect(view.state.doc.toString()).toBe(QUESTIONS.replace("only. | |", "only. | e|"));
    expect(tablesOf(view).map((t) => t.rows.length)).toEqual([3, 2]);
  });

  it("leaves typing on the line after a table, with the cursor there, as ordinary typing", () => {
    const view = mount(QUESTIONS);
    const table = at(tablesOf(view), 0);
    view.dispatch({ selection: { anchor: table.lineTo + 1 } });
    expect(outerInput(view, table.lineTo + 1, table.lineTo + 1, "e")).toBe(false);
  });

  it("plays Return, Backspace and a paste with no cell open in the cell under the cursor", () => {
    const view = mount(QUESTIONS);
    parkCaret(view, decisionEnd(view, 1));
    runScopeHandlers(view, new KeyboardEvent("keydown", { key: "Enter" }), "editor");
    expect(view.state.doc.toString()).toBe(QUESTIONS.replace("size. | |", "size. | <br>|"));
    view.dispatch({ selection: { anchor: 0 } });
    parkCaret(view, decisionEnd(view, 1));
    runScopeHandlers(view, new KeyboardEvent("keydown", { key: "Backspace" }), "editor");
    expect(view.state.doc.toString()).toBe(QUESTIONS.replace("size. | |", "size. | <br|"));
    view.dispatch({ selection: { anchor: 0 } });
    parkCaret(view, decisionEnd(view, 1));
    const paste = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(paste, "clipboardData", { value: { getData: () => "a|b\nc" } });
    view.contentDOM.dispatchEvent(paste);
    expect(paste.defaultPrevented).toBe(true);
    expect(view.state.doc.toString()).toBe(QUESTIONS.replace("size. | |", "size. | <bra\\|b<br>c|"));
  });

  it("still refuses input from someone who may not edit tables, and opens nothing", () => {
    const view = mount(QUESTIONS, [tableEditableFacet.of(false)]);
    const pos = decisionEnd(view, 1);
    view.dispatch({ selection: { anchor: pos } });
    expect(outerInput(view, pos, pos, "Y")).toBe(true);
    expect(view.state.doc.toString()).toBe(QUESTIONS);
    expect(cellView(view)).toBeNull();
  });
});

describe("text that runs on from a table", () => {
  const RUN_ON = "Intro\n\n| a | b |\n|---|---|\n| 1 | 2 |\nWritten under it.\n**Next heading**\n\nOutro";

  it("shades the stray rows and says why under the table, in fixed text", () => {
    const view = mount(RUN_ON);
    const rows = Array.from(view.dom.querySelectorAll(".cm-table tbody tr"));
    expect(rows.map((row) => row.classList.contains("cm-table-row-stray"))).toEqual([false, true, true]);
    const hint = must(view.dom.querySelector(".cm-table-stray-hint"), "the note");
    expect(hint.textContent).toContain("written directly under this table");
    expect(hint.querySelector("button")?.hidden).toBe(false);
  });

  it("adds one blank line before the first stray row on 'Move out of the table', and puts the cursor there", () => {
    const view = mount(RUN_ON);
    must(view.dom.querySelector<HTMLButtonElement>(".cm-table-stray-separate")).click();
    expect(view.state.doc.toString()).toBe(RUN_ON.replace("| 1 | 2 |\nWritten", "| 1 | 2 |\n\nWritten"));
    expect(view.state.selection.main.head).toBe(view.state.doc.toString().indexOf("Written under it."));
    expect(view.dom.querySelector(".cm-table-stray-hint")).toBeNull();
    expect(view.dom.querySelectorAll(".cm-table tbody tr")).toHaveLength(1);
  });

  it("is put back as it was by an undo", () => {
    const view = mount(RUN_ON);
    must(view.dom.querySelector<HTMLButtonElement>(".cm-table-stray-separate")).click();
    undo(view);
    expect(view.state.doc.toString()).toBe(RUN_ON);
  });

  it("shows the note without the button where tables may not be edited", () => {
    const view = mount(RUN_ON, [tableEditableFacet.of(false)]);
    expect(view.dom.querySelector(".cm-table-stray-hint")).not.toBeNull();
    expect(view.dom.querySelector<HTMLButtonElement>(".cm-table-stray-separate")?.hidden).toBe(true);
  });

  it("has no note for a table with nothing running on", () => {
    const view = mount();
    expect(view.dom.querySelector(".cm-table-stray-hint")).toBeNull();
    expect(view.dom.querySelector(".cm-table-row-stray")).toBeNull();
  });
});
