// SPDX-License-Identifier: MIT
// @vitest-environment jsdom
/** The controls around a drawn table: the bars that add, the handles and their menus, moving, resizing, and a table that may not be edited. */
import { history } from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { ensureSyntaxTree } from "@codemirror/language";
import { EditorState, type Extension, type Transaction } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, describe, expect, it, vi } from "vitest";
import { menuRowLabel } from "../../src/extensions/menuRow.js";
import { tableEditableFacet, tableStateField } from "../../src/extensions/tableState.js";
import { reviewLayer } from "../../src/review/reviewLayer.js";
import { tableHostFacet } from "../../src/tables/host.js";
import { tableWidgetExtension } from "../../src/tables/tableWidget.js";
import { at, must } from "../support/at.js";
import { testHost } from "../support/host.js";
import "../support/layout.js";

const DOC = "Intro\n\n| Name | Role |\n| --- | --- |\n| Mira | Engineer |\n| Tomas | Gardener |\n\nOutro";

const views: EditorView[] = [];
afterEach(() => {
  for (const view of views.splice(0)) {
    view.destroy();
    view.dom.parentElement?.remove();
  }
  vi.restoreAllMocks();
});

function mount(doc = DOC, extra: Extension[] = []): { view: EditorView; changes: Transaction[] } {
  const parent = document.body.appendChild(document.createElement("div"));
  const changes: Transaction[] = [];
  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc,
      extensions: [
        markdown({ base: markdownLanguage }),
        history(),
        tableHostFacet.of(testHost()),
        tableWidgetExtension,
        EditorState.transactionExtender.of((tr) => {
          if (tr.docChanged) {
            changes.push(tr);
          }
          return null;
        }),
        ...extra,
      ],
    }),
  });
  ensureSyntaxTree(view.state, view.state.doc.length, 5000);
  view.dispatch({});
  views.push(view);
  return { view, changes };
}

function control(view: EditorView, selector: string): HTMLButtonElement {
  return must(view.dom.querySelector<HTMLButtonElement>(`.cm-table-widget ${selector}`), selector);
}

function cellEl(view: EditorView, row: number, col: number): HTMLElement {
  return must(view.dom.querySelector<HTMLElement>(`.cm-table [data-row="${row}"][data-col="${col}"]`), `cell ${row}:${col}`);
}

/** A pointer event. The test page may not have the pointer event class, so a mouse event is given a pointer id. */
function pointer(type: string, init: MouseEventInit = {}): MouseEvent {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, ...init });
  Object.defineProperty(event, "pointerId", { value: 1 });
  return event;
}

/** The test page has no pointer capture. The controls only need the calls not to throw. */
function stubPointerCapture(): void {
  const proto = Element.prototype as unknown as Record<string, unknown>;
  proto.setPointerCapture ??= () => {};
  proto.releasePointerCapture ??= () => {};
  proto.hasPointerCapture ??= () => false;
}

/**
 * Move the pointer over a cell, which is what the handles follow. With the
 * columns laid out (`layOutColumns`), the point given is clear of every
 * column border, so it does not also reach for a resize.
 */
function hover(view: EditorView, row: number, col: number): void {
  cellEl(view, row, col).dispatchEvent(pointer("pointermove", { clientX: 50, clientY: 40 }));
}

function chromeMenu(view: EditorView): HTMLElement {
  return must(view.dom.querySelector<HTMLElement>(".cm-table-chrome-menu"), "the menu");
}

function labels(menu: Element): string[] {
  return Array.from(menu.children).map((el) => (el.tagName === "BUTTON" ? menuRowLabel(el) : "—"));
}

function row(menu: Element, label: string): HTMLButtonElement {
  return must(
    Array.from(menu.querySelectorAll("button")).find((button) => menuRowLabel(button) === label),
    `the row "${label}"`,
  );
}

/** Give each header cell a place on the page: columns 100 pixels wide, side by side from the left. */
function layOutColumns(view: EditorView, widths: number[]): void {
  let left = 0;
  widths.forEach((width, col) => {
    const from = left;
    vi.spyOn(cellEl(view, 0, col), "getBoundingClientRect").mockReturnValue({ left: from, right: from + width, top: 0, bottom: 30, width, height: 30, x: from, y: 0, toJSON: () => ({}) });
    left += width;
  });
  const table = must(view.dom.querySelector<HTMLElement>(".cm-table"));
  vi.spyOn(table, "getBoundingClientRect").mockReturnValue({ left: 0, right: left, top: 0, bottom: 90, width: left, height: 90, x: 0, y: 0, toJSON: () => ({}) });
}

describe("the controls", () => {
  it("are buttons with names, drawn from elements only", () => {
    const { view } = mount();
    expect(control(view, ".cm-table-handle-col").getAttribute("aria-label")).toBe("Column options (drag to move)");
    expect(control(view, ".cm-table-handle-row").getAttribute("aria-label")).toBe("Row options (drag to move)");
    expect(control(view, ".cm-table-add-row").getAttribute("aria-label")).toBe("Add a row");
    expect(control(view, ".cm-table-add-col").getAttribute("aria-label")).toBe("Add a column");
    expect(control(view, ".cm-table-more").getAttribute("aria-label")).toBe("Table options");
    for (const button of view.dom.querySelectorAll(".cm-table-widget > button")) {
      expect(button.getAttribute("type")).toBe("button");
      expect(button.querySelectorAll("svg.cm-table-chrome-icon path")).toHaveLength(1);
    }
    expect(view.dom.querySelector(".cm-table-edge-zone")?.getAttribute("aria-hidden")).toBe("true");
  });

  it("add a row under the table", () => {
    const { view } = mount();
    control(view, ".cm-table-add-row").click();
    expect(view.state.doc.toString()).toBe(DOC.replace("| Tomas | Gardener |", "| Tomas | Gardener |\n|  |  |"));
    expect(view.dom.querySelectorAll(".cm-table tbody tr")).toHaveLength(3);
  });

  it("add a column at the right and open its header cell", () => {
    const { view } = mount();
    control(view, ".cm-table-add-col").click();
    expect(view.state.doc.toString()).toBe("Intro\n\n| Name | Role | |\n| --- | --- | --- |\n| Mira | Engineer | |\n| Tomas | Gardener | |\n\nOutro");
    const active = must(view.state.field(tableStateField).active, "an open cell");
    expect(active.from).toBe(at(at(at(view.state.field(tableStateField).tables, 0).rows, 0), 2).innerFrom);
    expect(cellEl(view, 0, 2).classList.contains("cm-table-cell-active")).toBe(true);
  });

  it("do not take the focus on a press", () => {
    const { view } = mount();
    const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    control(view, ".cm-table-add-row").dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true);
  });

  it("mark the table while the pointer is over it, and follow the pointer's cell", () => {
    const { view } = mount();
    const widget = must(view.dom.querySelector(".cm-table-widget"));
    widget.dispatchEvent(pointer("pointerenter", { bubbles: false }));
    expect(widget.classList.contains("cm-table-hover")).toBe(true);
    hover(view, 1, 1);
    expect(control(view, ".cm-table-handle-row").hidden).toBe(false);
    widget.dispatchEvent(pointer("pointerleave", { bubbles: false }));
    expect(widget.classList.contains("cm-table-hover")).toBe(false);
  });
});

describe("the table's own menu", () => {
  it("offers pipe text and deletion, and a comment only with a review host that takes one", () => {
    const { view } = mount();
    control(view, ".cm-table-more").click();
    expect(labels(chromeMenu(view))).toEqual(["Edit as markdown", "—", "Delete table"]);
    expect(chromeMenu(view).getAttribute("role")).toBe("menu");
  });

  it("deletes the table", () => {
    const { view } = mount();
    control(view, ".cm-table-more").click();
    row(chromeMenu(view), "Delete table").click();
    expect(view.state.doc.toString()).toBe("Intro\n\n\nOutro");
    expect(view.dom.querySelector(".cm-table-chrome-menu")).toBeNull();
  });

  it("switches the table to pipe text", () => {
    const { view } = mount();
    control(view, ".cm-table-more").click();
    row(chromeMenu(view), "Edit as markdown").click();
    expect(at(view.state.field(tableStateField).tables, 0).raw).toBe("markdown");
    expect(view.dom.querySelector(".cm-table-widget")).toBeNull();
  });

  it("starts a comment on the first header cell, through the review host", () => {
    const requestComment = vi.fn();
    const { view } = mount(DOC, [reviewLayer({ host: { isOwnThread: () => true, requestComment } })]);
    control(view, ".cm-table-more").click();
    expect(labels(chromeMenu(view))[0]).toBe("Comment…");
    row(chromeMenu(view), "Comment…").click();
    expect(requestComment).toHaveBeenCalledTimes(1);
    const { from, to } = view.state.selection.main;
    expect(view.state.sliceDoc(from, to)).toBe("Name");
  });

  it("closes on Escape, on a press outside it, and when the document changes", () => {
    const { view } = mount();
    control(view, ".cm-table-more").click();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    expect(view.dom.querySelector(".cm-table-chrome-menu")).toBeNull();
    control(view, ".cm-table-more").click();
    document.body.dispatchEvent(pointer("pointerdown"));
    expect(view.dom.querySelector(".cm-table-chrome-menu")).toBeNull();
    control(view, ".cm-table-more").click();
    view.dispatch({ changes: { from: 0, insert: "x" } });
    expect(view.dom.querySelector(".cm-table-chrome-menu")).toBeNull();
  });
});

describe("a handle's menu", () => {
  it("opens for the column under the pointer from the keyboard, tints the column, and inserts, aligns and deletes", () => {
    const { view } = mount();
    hover(view, 1, 1);
    const handle = control(view, ".cm-table-handle-col");
    handle.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    expect(labels(chromeMenu(view))).toEqual(["Insert column left", "Insert column right", "—", "Align left", "Align center", "Align right", "—", "Delete column"]);
    expect(cellEl(view, 0, 1).classList.contains("cm-table-cell-selected")).toBe(true);
    expect(cellEl(view, 0, 0).classList.contains("cm-table-cell-selected")).toBe(false);

    row(chromeMenu(view), "Align center").click();
    expect(view.state.doc.toString()).toContain("| --- | :---: |");
    expect(cellEl(view, 1, 1).classList.contains("cm-table-align-center")).toBe(true);
    expect(view.dom.querySelector(".cm-table-cell-selected")).toBeNull();

    // The alignment a column has is ticked, and choosing it again clears it.
    handle.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true }));
    expect(labels(chromeMenu(view))).toContain("Align center ✓");
    row(chromeMenu(view), "Align center ✓").click();
    expect(view.state.doc.toString()).toContain("| --- | --- |");

    handle.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    row(chromeMenu(view), "Delete column").click();
    expect(view.state.doc.toString()).toBe("Intro\n\n| Name |\n| --- |\n| Mira |\n| Tomas |\n\nOutro");
  });

  it("offers a data row a row above, a row below and its deletion, and the header a row below only", () => {
    const { view } = mount();
    hover(view, 2, 0);
    const handle = control(view, ".cm-table-handle-row");
    handle.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    expect(labels(chromeMenu(view))).toEqual(["Insert row above", "Insert row below", "—", "Delete row"]);
    row(chromeMenu(view), "Delete row").click();
    expect(view.state.doc.toString()).toBe(DOC.replace("\n| Tomas | Gardener |", ""));

    hover(view, 0, 0);
    handle.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    expect(labels(chromeMenu(view))).toEqual(["Insert row below"]);
  });

  it("opens on a click of the handle that did not become a drag", () => {
    stubPointerCapture();
    const { view } = mount();
    layOutColumns(view, [100, 100]);
    hover(view, 1, 0);
    const handle = control(view, ".cm-table-handle-row");
    handle.dispatchEvent(pointer("pointerdown", { clientX: 5, clientY: 5 }));
    handle.dispatchEvent(pointer("pointerup", { clientX: 5, clientY: 5 }));
    expect(labels(chromeMenu(view))).toContain("Delete row");
  });
});

describe("moving and resizing with the pointer", () => {
  it("moves a column to where it is dropped, as one change with its own user event", () => {
    stubPointerCapture();
    const { view, changes } = mount();
    layOutColumns(view, [100, 100]);
    hover(view, 0, 0);
    const handle = control(view, ".cm-table-handle-col");
    handle.dispatchEvent(pointer("pointerdown", { clientX: 50, clientY: 0 }));
    handle.dispatchEvent(pointer("pointermove", { clientX: 190, clientY: 0 }));
    expect(must(view.dom.querySelector(".cm-table-widget")).classList.contains("cm-table-dragging")).toBe(true);
    expect(must(view.dom.querySelector<HTMLElement>(".cm-table-drop-line")).hidden).toBe(false);
    // Nothing moves until the drop.
    expect(view.state.doc.toString()).toBe(DOC);
    handle.dispatchEvent(pointer("pointerup", { clientX: 190, clientY: 0 }));
    expect(view.state.doc.toString()).toBe("Intro\n\n| Role | Name |\n| --- | --- |\n| Engineer | Mira |\n| Gardener | Tomas |\n\nOutro");
    expect(changes).toHaveLength(1);
    expect(at(changes, 0).isUserEvent("move.table")).toBe(true);
    expect(must(view.dom.querySelector(".cm-table-widget")).classList.contains("cm-table-dragging")).toBe(false);
  });

  it("moves a data row to where it is dropped", () => {
    stubPointerCapture();
    const { view, changes } = mount();
    layOutColumns(view, [100, 100]);
    for (const [row, top] of [
      [1, 30],
      [2, 60],
    ] as const) {
      vi.spyOn(cellEl(view, row, 0), "getBoundingClientRect").mockReturnValue({ left: 0, right: 100, top, bottom: top + 30, width: 100, height: 30, x: 0, y: top, toJSON: () => ({}) });
    }
    hover(view, 1, 0);
    const handle = control(view, ".cm-table-handle-row");
    handle.dispatchEvent(pointer("pointerdown", { clientX: 0, clientY: 45 }));
    handle.dispatchEvent(pointer("pointermove", { clientX: 0, clientY: 88 }));
    expect(cellEl(view, 1, 0).classList.contains("cm-table-cell-selected")).toBe(true);
    handle.dispatchEvent(pointer("pointerup", { clientX: 0, clientY: 88 }));
    expect(view.state.doc.toString()).toBe(DOC.replace("| Mira | Engineer |\n| Tomas | Gardener |", "| Tomas | Gardener |\n| Mira | Engineer |"));
    expect(changes).toHaveLength(1);
    expect(at(changes, 0).isUserEvent("move.table")).toBe(true);
  });

  it("never moves the header row", () => {
    stubPointerCapture();
    const { view } = mount();
    layOutColumns(view, [100, 100]);
    hover(view, 0, 0);
    const handle = control(view, ".cm-table-handle-row");
    handle.dispatchEvent(pointer("pointerdown", { clientX: 0, clientY: 10 }));
    handle.dispatchEvent(pointer("pointermove", { clientX: 0, clientY: 80 }));
    expect(must(view.dom.querySelector(".cm-table-widget")).classList.contains("cm-table-dragging")).toBe(false);
    handle.dispatchEvent(pointer("pointerup", { clientX: 0, clientY: 80 }));
    expect(view.state.doc.toString()).toBe(DOC);
    // A press that never became a drag is a click, and opens the row's menu.
    expect(labels(chromeMenu(view))).toEqual(["Insert row below"]);
  });

  it("resizes from a column's border: a preview while dragging, and one change to the delimiter row on the drop", () => {
    stubPointerCapture();
    const { view, changes } = mount();
    layOutColumns(view, [100, 100]);
    const widget = must(view.dom.querySelector<HTMLElement>(".cm-table-widget"));
    const table = must(view.dom.querySelector<HTMLElement>(".cm-table"));
    // The pointer comes within reach of the border between the two columns.
    cellEl(view, 1, 0).dispatchEvent(pointer("pointermove", { clientX: 99, clientY: 10 }));
    expect(widget.classList.contains("cm-table-resizing-hot")).toBe(true);
    widget.dispatchEvent(pointer("pointerdown", { clientX: 99, clientY: 10 }));
    expect(widget.classList.contains("cm-table-resizing")).toBe(true);
    widget.dispatchEvent(pointer("pointermove", { clientX: 149, clientY: 10 }));
    // The preview is a fixed layout with whole pixel widths, and the document is untouched.
    expect(table.classList.contains("cm-table-sized")).toBe(true);
    expect(Array.from(table.querySelectorAll("col")).map((col) => col.style.width)).toEqual(["150px", "50px"]);
    expect(view.state.doc.toString()).toBe(DOC);
    widget.dispatchEvent(pointer("pointerup", { clientX: 149, clientY: 10 }));
    expect(widget.classList.contains("cm-table-resizing")).toBe(false);
    expect(changes).toHaveLength(1);
    expect(at(changes, 0).isUserEvent("resize.table")).toBe(true);
    const lines = view.state.doc.toString().split("\n");
    expect(at(lines, 3)).toMatch(/^\| -+ \| -+ \|$/);
    const [first, second] = at(lines, 3)
      .split("|")
      .slice(1, 3)
      .map((spec) => spec.trim().length);
    expect(must(first) / must(second)).toBeCloseTo(3, 0);
    expect([lines[2], lines[4], lines[5]]).toEqual(["| Name | Role |", "| Mira | Engineer |", "| Tomas | Gardener |"]);
  });

  it("writes nothing for a border that was pressed and let go where it was", () => {
    stubPointerCapture();
    const { view, changes } = mount();
    layOutColumns(view, [100, 100]);
    const widget = must(view.dom.querySelector<HTMLElement>(".cm-table-widget"));
    cellEl(view, 1, 0).dispatchEvent(pointer("pointermove", { clientX: 99, clientY: 10 }));
    widget.dispatchEvent(pointer("pointerdown", { clientX: 99, clientY: 10 }));
    widget.dispatchEvent(pointer("pointerup", { clientX: 99, clientY: 10 }));
    expect(changes).toHaveLength(0);
  });
});

describe("a table that may not be edited", () => {
  it("is marked read-only, and none of its controls changes the document or opens a menu", () => {
    stubPointerCapture();
    const { view, changes } = mount(DOC, [tableEditableFacet.of(false)]);
    layOutColumns(view, [100, 100]);
    const widget = must(view.dom.querySelector<HTMLElement>(".cm-table-widget"));
    expect(widget.classList.contains("cm-table-readonly")).toBe(true);
    control(view, ".cm-table-add-row").click();
    control(view, ".cm-table-add-col").click();
    control(view, ".cm-table-more").click();
    expect(view.dom.querySelector(".cm-table-chrome-menu")).toBeNull();
    hover(view, 1, 0);
    for (const selector of [".cm-table-handle-col", ".cm-table-handle-row"]) {
      const handle = control(view, selector);
      handle.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
      handle.dispatchEvent(pointer("pointerdown", { clientX: 50, clientY: 40 }));
      handle.dispatchEvent(pointer("pointermove", { clientX: 190, clientY: 80 }));
      handle.dispatchEvent(pointer("pointerup", { clientX: 190, clientY: 80 }));
    }
    cellEl(view, 1, 0).dispatchEvent(pointer("pointermove", { clientX: 99, clientY: 10 }));
    widget.dispatchEvent(pointer("pointerdown", { clientX: 99, clientY: 10 }));
    widget.dispatchEvent(pointer("pointermove", { clientX: 149, clientY: 10 }));
    widget.dispatchEvent(pointer("pointerup", { clientX: 149, clientY: 10 }));
    expect(view.dom.querySelector(".cm-table-chrome-menu")).toBeNull();
    expect(changes).toHaveLength(0);
    expect(view.state.doc.toString()).toBe(DOC);
  });

  it("is the same for a read-only editor", () => {
    const { view, changes } = mount(DOC, [EditorState.readOnly.of(true)]);
    expect(must(view.dom.querySelector(".cm-table-widget")).classList.contains("cm-table-readonly")).toBe(true);
    control(view, ".cm-table-add-row").click();
    control(view, ".cm-table-add-col").click();
    control(view, ".cm-table-more").click();
    expect(view.dom.querySelector(".cm-table-chrome-menu")).toBeNull();
    expect(changes).toHaveLength(0);
  });
});
