// SPDX-License-Identifier: MIT
// @vitest-environment jsdom
/** The table context menu: which rows it offers where, what a row does, and which clicks it leaves to the next handler. */
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { ensureSyntaxTree } from "@codemirror/language";
import { EditorSelection, EditorState, type Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, describe, expect, it, vi } from "vitest";
import { menuRowLabel } from "../../src/extensions/menuRow.js";
import { printedTablesFacet, tableEditableFacet, tableStateField, toggleTableMarkdown } from "../../src/extensions/tableState.js";
import { tableHostFacet } from "../../src/tables/host.js";
import { buildTableMenuDom, tableContextMenuExtension } from "../../src/tables/tableContextMenu.js";
import { locateCell } from "../../src/tables/tableEditing.js";
import { must } from "../support/at.js";
import { testHost, type TestHost } from "../support/host.js";
import "../support/layout.js";

const TABLE = "| Name | Role |\n| --- | --- |\n| Mira | Engineer |\n| Tomas | Gardener |";
const DOC = `Intro\n\n${TABLE}\n\nOutro`;

const views: EditorView[] = [];
afterEach(() => {
  for (const view of views.splice(0)) {
    view.destroy();
    view.dom.parentElement?.remove();
  }
  vi.restoreAllMocks();
});

/** An editor whose tables are raw pipe text, which is where the document's own editor opens this menu. */
function mount(options: { doc?: string; host?: TestHost | null; extra?: Extension; selection?: EditorSelection } = {}): EditorView {
  const parent = document.body.appendChild(document.createElement("div"));
  const host = options.host === undefined ? testHost() : options.host;
  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc: options.doc ?? DOC,
      selection: options.selection,
      extensions: [
        markdown({ base: markdownLanguage }),
        tableStateField,
        printedTablesFacet.of(false),
        tableContextMenuExtension,
        host ? tableHostFacet.of(host) : [],
        options.extra ?? [],
      ],
    }),
  });
  ensureSyntaxTree(view.state, view.state.doc.length, 5000);
  view.dispatch({});
  views.push(view);
  return view;
}

/** A context click that the view places at `pos`. */
function contextClick(view: EditorView, pos: number | null): MouseEvent {
  vi.spyOn(view, "posAtCoords").mockReturnValue(pos as number);
  const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 1, clientY: 1 });
  view.contentDOM.dispatchEvent(event);
  return event;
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

function menuFor(view: EditorView, text: string, options: { copyText?: boolean; toggle?: () => void } = {}) {
  const loc = must(locateCell(view.state, view.state.doc.toString().indexOf(text)), "a cell");
  const close = vi.fn();
  const focusAfter = vi.fn();
  const dom = buildTableMenuDom(view, loc, {
    copyText: options.copyText ?? false,
    close,
    focusAfter,
    extras: options.toggle ? { toggleMarkdown: { label: "Edit as markdown", run: options.toggle } } : undefined,
  });
  return { dom, close, focusAfter };
}

describe("buildTableMenuDom", () => {
  it("offers a data cell every row that would do something, in groups", () => {
    const view = mount();
    const { dom } = menuFor(view, "Mira");
    expect(labels(dom)).toEqual([
      "Insert row above",
      "Insert row below",
      "Insert column left",
      "Insert column right",
      "—",
      "Move row down",
      "Move column right",
      "Align column left",
      "Align column center",
      "Align column right",
      "—",
      "Delete row",
      "Delete column",
      "—",
      "Delete table",
    ]);
    expect(dom.className).toBe("cm-live-table-menu mica-doc-menu");
    expect(dom.getAttribute("role")).toBe("menu");
  });

  it("offers the header no row above, no move of the row and no delete of the row", () => {
    const view = mount();
    const { dom } = menuFor(view, "Role");
    const offered = labels(dom);
    expect(offered).not.toContain("Insert row above");
    expect(offered).not.toContain("Move row up");
    expect(offered).not.toContain("Move row down");
    expect(offered).not.toContain("Delete row");
    expect(offered).toContain("Move column left");
    expect(offered).not.toContain("Move column right");
  });

  it("leaves out the alignment a column already has", () => {
    const view = mount({ doc: "| A | B |\n| :--- | --- |\n| 1 | 2 |" });
    const { dom } = menuFor(view, "1");
    expect(labels(dom)).not.toContain("Align column left");
    expect(labels(dom)).toContain("Align column center");
  });

  it("runs a row's edit on the document, closes, and gives the focus back", () => {
    const view = mount();
    const { dom, close, focusAfter } = menuFor(view, "Mira");
    row(dom, "Insert row below").click();
    expect(view.state.doc.toString()).toBe(DOC.replace("| Mira | Engineer |", "| Mira | Engineer |\n|  |  |"));
    expect(close).toHaveBeenCalledTimes(1);
    expect(focusAfter).toHaveBeenCalledTimes(1);
  });

  it("moves, aligns and deletes", () => {
    const view = mount();
    row(menuFor(view, "Mira").dom, "Move row down").click();
    expect(view.state.doc.toString()).toBe(DOC.replace("| Mira | Engineer |\n| Tomas | Gardener |", "| Tomas | Gardener |\n| Mira | Engineer |"));
    row(menuFor(view, "Mira").dom, "Align column right").click();
    expect(view.state.doc.toString()).toContain("| ---: | --- |");
    row(menuFor(view, "Mira").dom, "Delete column").click();
    expect(view.state.doc.toString()).toBe("Intro\n\n| Role |\n| --- |\n| Gardener |\n| Engineer |\n\nOutro");
    row(menuFor(view, "Role").dom, "Delete table").click();
    expect(view.state.doc.toString()).toBe("Intro\n\n\nOutro");
  });

  it("puts the row that switches to and from pipe text in a group of its own, above the rows that delete", () => {
    const view = mount();
    const toggle = vi.fn();
    const { dom, close } = menuFor(view, "Mira", { toggle });
    const offered = labels(dom);
    expect(offered.slice(4, 7)).toEqual(["—", "Edit as markdown", "—"]);
    row(dom, "Edit as markdown").click();
    expect(toggle).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("leads with Copy text, which copies the selection through the host", async () => {
    const host = testHost();
    const from = DOC.indexOf("Mira");
    const view = mount({ host, selection: EditorSelection.single(from, from + 4) });
    const { dom } = menuFor(view, "Mira", { copyText: true });
    expect(labels(dom).slice(0, 2)).toEqual(["Copy text", "—"]);
    row(dom, "Copy text").click();
    await Promise.resolve();
    await Promise.resolve();
    expect(host.writeClipboard).toHaveBeenCalledWith("Mira", "<p>Mira</p>");
  });

  it("has no Copy text in an editor that was given no table host", () => {
    const view = mount({ host: null });
    const { dom } = menuFor(view, "Mira", { copyText: true });
    expect(labels(dom)).not.toContain("Copy text");
  });

  it("does nothing when the document has become read-only since the menu was built", () => {
    const view = mount({ extra: tableEditableFacet.of(false) });
    const { dom, close } = menuFor(view, "Mira");
    row(dom, "Delete table").click();
    expect(view.state.doc.toString()).toBe(DOC);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("draws each row from elements and text, so a label is never markup", () => {
    const view = mount();
    const { dom } = menuFor(view, "Mira");
    for (const button of dom.querySelectorAll("button")) {
      expect(button.getAttribute("role")).toBe("menuitem");
      expect(button.querySelectorAll("svg path")).toHaveLength(1);
    }
  });
});

describe("tableContextMenuExtension", () => {
  it("opens on a context click in a cell of a raw table, in place of the browser's menu", () => {
    const view = mount();
    const event = contextClick(view, DOC.indexOf("Mira") + 1);
    expect(event.defaultPrevented).toBe(true);
    const menu = must(document.querySelector(".cm-live-table-menu"), "the menu");
    expect(labels(menu)).toContain("Delete table");
    expect(labels(menu)).not.toContain("Copy text");
  });

  it("answers false, and prevents nothing, for a click outside any table", () => {
    const view = mount();
    const event = contextClick(view, 2);
    expect(event.defaultPrevented).toBe(false);
    expect(document.querySelector(".cm-live-table-menu")).toBeNull();
  });

  it("answers false for a click with no position, and for one on the delimiter row", () => {
    const view = mount();
    expect(contextClick(view, null).defaultPrevented).toBe(false);
    expect(contextClick(view, DOC.indexOf("---") + 1).defaultPrevented).toBe(false);
    expect(document.querySelector(".cm-live-table-menu")).toBeNull();
  });

  it("answers false in a read-only editor and where tables may not be edited", () => {
    const readOnly = mount({ extra: EditorState.readOnly.of(true) });
    expect(contextClick(readOnly, DOC.indexOf("Mira") + 1).defaultPrevented).toBe(false);
    const viewer = mount({ extra: tableEditableFacet.of(false) });
    expect(contextClick(viewer, DOC.indexOf("Mira") + 1).defaultPrevented).toBe(false);
    expect(document.querySelector(".cm-live-table-menu")).toBeNull();
  });

  it("leads with Copy text when the click lands inside the selection", () => {
    const from = DOC.indexOf("Mira");
    const view = mount({ selection: EditorSelection.single(from, from + 4) });
    contextClick(view, from + 2);
    const menu = must(document.querySelector(".cm-live-table-menu"), "the menu");
    expect(labels(menu)[0]).toBe("Copy text");
  });

  it("closes when the document changes, on Escape, and on a mousedown outside it", () => {
    const view = mount();
    contextClick(view, DOC.indexOf("Mira") + 1);
    expect(document.querySelector(".cm-live-table-menu")).not.toBeNull();
    view.dispatch({ changes: { from: 0, insert: "x" } });
    expect(document.querySelector(".cm-live-table-menu")).toBeNull();

    contextClick(view, view.state.doc.toString().indexOf("Mira") + 1);
    expect(document.querySelector(".cm-live-table-menu")).not.toBeNull();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    expect(document.querySelector(".cm-live-table-menu")).toBeNull();

    contextClick(view, view.state.doc.toString().indexOf("Mira") + 1);
    document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    expect(document.querySelector(".cm-live-table-menu")).toBeNull();
  });

  it("offers the way back for a table that was switched to pipe text by hand", () => {
    const parent = document.body.appendChild(document.createElement("div"));
    const view = new EditorView({
      parent,
      state: EditorState.create({
        doc: DOC,
        extensions: [markdown({ base: markdownLanguage }), tableStateField, tableContextMenuExtension, tableHostFacet.of(testHost())],
      }),
    });
    views.push(view);
    ensureSyntaxTree(view.state, view.state.doc.length, 5000);
    const from = DOC.indexOf("| Name");
    const pos = DOC.indexOf("Mira") + 1;
    view.dispatch({ effects: toggleTableMarkdown.of(from), selection: { anchor: pos } });
    expect(must(view.state.field(tableStateField).tables[0]).raw).toBe("markdown");
    contextClick(view, pos);
    const menu = must(document.querySelector(".cm-live-table-menu"), "the menu");
    expect(labels(menu)).toContain("Edit as table");
    row(menu, "Edit as table").click();
    expect(must(view.state.field(tableStateField).tables[0]).raw).toBeNull();
  });
});
