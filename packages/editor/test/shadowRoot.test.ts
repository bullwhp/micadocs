// SPDX-License-Identifier: MIT
// @vitest-environment jsdom
/**
 * The editor mounted inside a shadow root.
 *
 * A listener on the page hears an event from inside a shadow root as if it
 * happened to the root's host, and the page's focused element is that host
 * too. So each thing the editor asks the page ("was this press outside the
 * menu?", "what has the focus?") is asked here again from inside a root,
 * open and closed.
 */
import { history } from "@codemirror/commands";
import { ensureSyntaxTree } from "@codemirror/language";
import { EditorSelection, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, describe, expect, it, vi } from "vitest";
import { micaEditor } from "../src/editor.js";
import { openFormatMenu } from "../src/extensions/formatMenu.js";
import { openLinkEditor } from "../src/extensions/linkEditor.js";
import { menuRowLabel } from "../src/extensions/menuRow.js";
import { tableCellSync, tableStateField } from "../src/extensions/tableState.js";
import { eventBeganIn, listenOutside } from "../src/helpers/outsideEvents.js";
import { tableEditing } from "../src/tables/install.js";
import { at, must } from "./support/at.js";
import { testHost } from "./support/host.js";
import "./support/layout.js";

const DOC = "Intro text\n\n| Name | Role |\n| --- | --- |\n| Mira | Engineer |\n| Tomas | Gardener |\n\nOutro";

interface Mounted {
  view: EditorView;
  shadow: ShadowRoot;
  /** Something else inside the same root: a search field beside the editor. */
  sibling: HTMLInputElement;
}

// The editor library takes the test page for a browser whose selection it
// must read another way inside a shadow root, through a command the test
// page does not have. Answering "nothing" leaves it with the page's own.
(document as unknown as { execCommand?: () => boolean }).execCommand ??= () => false;

const hosts: HTMLElement[] = [];
const views: EditorView[] = [];
afterEach(() => {
  for (const view of views.splice(0)) {
    view.destroy();
  }
  for (const el of hosts.splice(0)) {
    el.remove();
  }
  vi.restoreAllMocks();
});

function mountInShadow(mode: ShadowRootMode, doc = DOC, selection?: EditorSelection): Mounted {
  const hostEl = document.body.appendChild(document.createElement("div"));
  hosts.push(hostEl);
  const shadow = hostEl.attachShadow({ mode });
  const sibling = shadow.appendChild(document.createElement("input"));
  const parent = shadow.appendChild(document.createElement("div"));
  const host = testHost();
  const view = new EditorView({
    root: shadow,
    parent,
    state: EditorState.create({ doc, selection, extensions: [history(), micaEditor({ host, tables: tableEditing({ host }) })] }),
  });
  ensureSyntaxTree(view.state, view.state.doc.length, 5000);
  view.dispatch({});
  views.push(view);
  return { view, shadow, sibling };
}

/** A press as a browser sends one: it crosses shadow roots on its way to the page. */
function press(type: "mousedown" | "pointerdown" | "click" = "mousedown"): MouseEvent {
  return new MouseEvent(type, { bubbles: true, composed: true, cancelable: true, button: 0 });
}

function rowNamed(menu: Element, label: string): HTMLButtonElement {
  return must(
    Array.from(menu.querySelectorAll("button")).find((button) => menuRowLabel(button) === label),
    `the row "${label}"`,
  );
}

function cellView(view: EditorView): EditorView | null {
  const dom = view.dom.querySelector<HTMLElement>(".cm-table-cell-editor");
  return dom ? EditorView.findFromDOM(dom) : null;
}

/** Open a cell the way a click does, with the cursor at the end of its text. */
function clickCell(view: EditorView, row: number, col: number): EditorView {
  const cell = at(at(at(view.state.field(tableStateField).tables, 0).rows, row), col);
  view.dispatch({ selection: { anchor: cell.innerTo }, userEvent: "select.pointer" });
  return must(cellView(view), "an open cell");
}

const MODES: ShadowRootMode[] = ["open", "closed"];

describe("listenOutside", () => {
  function nested(outer: ShadowRootMode, inner: ShadowRootMode) {
    const outerHost = document.body.appendChild(document.createElement("div"));
    hosts.push(outerHost);
    const outerRoot = outerHost.attachShadow({ mode: outer });
    const beside = outerRoot.appendChild(document.createElement("p"));
    const innerHost = outerRoot.appendChild(document.createElement("div"));
    const innerRoot = innerHost.attachShadow({ mode: inner });
    const el = innerRoot.appendChild(document.createElement("div"));
    const child = el.appendChild(document.createElement("button"));
    const near = innerRoot.appendChild(document.createElement("span"));
    return { outerHost, beside, innerHost, el, child, near };
  }

  it("hears a press anywhere else in a plain page, and not one on the element or inside it", () => {
    const el = document.body.appendChild(document.createElement("div"));
    hosts.push(el);
    const child = el.appendChild(document.createElement("button"));
    const outside = vi.fn();
    const stop = listenOutside(el, "mousedown", outside);
    child.dispatchEvent(press());
    el.dispatchEvent(press());
    expect(outside).not.toHaveBeenCalled();
    document.body.dispatchEvent(press());
    expect(outside).toHaveBeenCalledTimes(1);
    stop();
    document.body.dispatchEvent(press());
    expect(outside).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["open", "open"],
    ["open", "closed"],
    ["closed", "open"],
    ["closed", "closed"],
  ] as const)("tells inside from outside through a %s root holding a %s root", (outer, inner) => {
    const { outerHost, beside, innerHost, el, child, near } = nested(outer, inner);
    const outside = vi.fn();
    const stop = listenOutside(el, "mousedown", outside);
    child.dispatchEvent(press());
    el.dispatchEvent(press());
    expect(outside, "a press inside the element").not.toHaveBeenCalled();
    for (const [name, target] of [
      ["beside the element in its own root", near],
      ["on the inner root's host", innerHost],
      ["in the outer root", beside],
      ["on the outer root's host", outerHost],
      ["on the page", document.body],
    ] as const) {
      outside.mockClear();
      target.dispatchEvent(press());
      expect(outside, `a press ${name}`).toHaveBeenCalledTimes(1);
    }
    stop();
    outside.mockClear();
    near.dispatchEvent(press());
    document.body.dispatchEvent(press());
    expect(outside).not.toHaveBeenCalled();
  });

  it("hears an outside press even when something further in stops it", () => {
    const { el, near } = nested("closed", "closed");
    near.addEventListener("mousedown", (event) => event.stopPropagation());
    const outside = vi.fn();
    listenOutside(el, "mousedown", outside);
    near.dispatchEvent(press());
    expect(outside).toHaveBeenCalledTimes(1);
  });

  describe("when something stops a press before a closed root can answer for it", () => {
    const stopIt = (event: Event) => event.stopPropagation();
    /** Long enough for whatever was put off until the press had been delivered. */
    const delivered = () => new Promise((resolve) => setTimeout(resolve, 5));

    it("still hears a press on the root's own host that a handler on the host stops on its way back up", async () => {
      const { innerHost, el } = nested("open", "closed");
      // What a panel does to keep its presses from the page around it.
      innerHost.addEventListener("mousedown", stopIt);
      const outside = vi.fn();
      listenOutside(el, "mousedown", outside);
      innerHost.dispatchEvent(press());
      await delivered();
      expect(outside).toHaveBeenCalledTimes(1);
    });

    it("still hears a press beside the element that a handler around the root stops on its way down", async () => {
      const { outerHost, innerHost, el, near } = nested("closed", "closed");
      const outside = vi.fn();
      listenOutside(el, "mousedown", outside);
      // Stopped at the inner root's host, so the inner root never hears it.
      innerHost.addEventListener("mousedown", stopIt, true);
      near.dispatchEvent(press());
      await delivered();
      expect(outside).toHaveBeenCalledTimes(1);
      // Stopped at the outer root's host, so neither root hears it.
      innerHost.removeEventListener("mousedown", stopIt, true);
      outerHost.addEventListener("mousedown", stopIt, true);
      near.dispatchEvent(press());
      await delivered();
      expect(outside).toHaveBeenCalledTimes(2);
    });

    it("answers once for a press nothing stopped, and at once", async () => {
      const { innerHost, el, near } = nested("open", "closed");
      const outside = vi.fn();
      listenOutside(el, "mousedown", outside);
      innerHost.dispatchEvent(press());
      near.dispatchEvent(press());
      expect(outside).toHaveBeenCalledTimes(2);
      await delivered();
      expect(outside).toHaveBeenCalledTimes(2);
    });

    it("never counts a press inside the element as outside, with a handler inside the root stopping it or not", async () => {
      const { el, child } = nested("closed", "closed");
      const outside = vi.fn();
      listenOutside(el, "mousedown", outside);
      child.dispatchEvent(press());
      child.addEventListener("mousedown", stopIt);
      el.addEventListener("mousedown", stopIt, true);
      child.dispatchEvent(press());
      await delivered();
      expect(outside).not.toHaveBeenCalled();
    });

    it("says nothing about a stopped press once it has stopped listening", async () => {
      const { innerHost, el } = nested("open", "closed");
      innerHost.addEventListener("mousedown", stopIt);
      const outside = vi.fn();
      const stop = listenOutside(el, "mousedown", outside);
      innerHost.dispatchEvent(press());
      stop();
      await delivered();
      expect(outside).not.toHaveBeenCalled();
    });
  });

  it("reads an event's path, not its target", () => {
    const { el, child } = nested("open", "open");
    let seen: { target: EventTarget | null; inside: boolean } | null = null;
    const onPage = (event: Event) => {
      seen = { target: event.target, inside: eventBeganIn(event, el) };
    };
    document.addEventListener("mousedown", onPage, true);
    child.dispatchEvent(press());
    document.removeEventListener("mousedown", onPage, true);
    // The page is told the press happened to the outer host, which the element does not contain.
    expect(must(seen as { target: EventTarget | null; inside: boolean } | null).target).not.toBe(child);
    expect(must(seen as { target: EventTarget | null; inside: boolean } | null).inside).toBe(true);
  });
});

describe.each(MODES)("the editor's menus inside a %s shadow root", (mode) => {
  it("keeps the format menu open through a press on one of its rows, so the row's click runs", () => {
    const { view, shadow } = mountInShadow(mode, "plain words", EditorSelection.single(0, 5));
    expect(openFormatMenu(view, 2, true)).toBe(true);
    const menu = must(shadow.querySelector<HTMLElement>(".cm-live-format-menu"), "the menu");
    const branch = rowNamed(menu, "Format Text");
    branch.dispatchEvent(press());
    expect(shadow.querySelector(".cm-live-format-menu"), "a press on a row").not.toBeNull();
    branch.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, composed: true }));
    const bold = rowNamed(must(menu.querySelector(".mica-doc-submenu"), "the submenu"), "Bold");
    bold.dispatchEvent(press());
    expect(shadow.querySelector(".cm-live-format-menu"), "a press on a submenu's row").not.toBeNull();
    bold.click();
    expect(view.state.doc.toString()).toBe("**plain** words");
    expect(shadow.querySelector(".cm-live-format-menu")).toBeNull();
  });

  it("closes the format menu on a press beside it in the root, on the page, and on Escape", () => {
    const { view, shadow, sibling } = mountInShadow(mode, "plain words", EditorSelection.single(0, 5));
    for (const outside of [() => sibling.dispatchEvent(press()), () => view.contentDOM.dispatchEvent(press()), () => document.body.dispatchEvent(press())]) {
      openFormatMenu(view, 2, true);
      expect(shadow.querySelector(".cm-live-format-menu")).not.toBeNull();
      outside();
      expect(shadow.querySelector(".cm-live-format-menu")).toBeNull();
    }
    openFormatMenu(view, 2, true);
    view.contentDOM.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, composed: true }));
    expect(shadow.querySelector(".cm-live-format-menu")).toBeNull();
  });

  it("closes the format menu on a press on the root's own host, even when the host keeps its presses from the page", async () => {
    const { view, shadow } = mountInShadow(mode, "plain words", EditorSelection.single(0, 5));
    shadow.host.addEventListener("mousedown", (event) => event.stopPropagation());
    openFormatMenu(view, 2, true);
    expect(shadow.querySelector(".cm-live-format-menu")).not.toBeNull();
    shadow.host.dispatchEvent(press());
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(shadow.querySelector(".cm-live-format-menu")).toBeNull();
    // A press on a row is still the menu's own, with that handler in place.
    openFormatMenu(view, 2, true);
    rowNamed(must(shadow.querySelector<HTMLElement>(".cm-live-format-menu"), "the menu"), "Format Text").dispatchEvent(press());
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(shadow.querySelector(".cm-live-format-menu")).not.toBeNull();
  });

  it("keeps the menu of a table shown as pipe text open through a press on a row", () => {
    const quoted = "> | Name | Role |\n> | --- | --- |\n> | Mira | Engineer |\n";
    const { view, shadow } = mountInShadow(mode, quoted);
    vi.spyOn(view, "posAtCoords").mockImplementation(() => view.state.doc.toString().indexOf("Mira") + 1);
    view.contentDOM.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, composed: true, cancelable: true, clientX: 1, clientY: 1 }));
    const menu = must(shadow.querySelector<HTMLElement>(".cm-live-table-menu"), "the menu");
    const row = rowNamed(menu, "Insert column right");
    row.dispatchEvent(press());
    expect(shadow.querySelector(".cm-live-table-menu"), "a press on a row").not.toBeNull();
    row.click();
    expect(view.state.doc.line(1).text, "the row's click ran").toMatch(/^> \| Name \|\s+\| Role \|$/);
    expect(shadow.querySelector(".cm-live-table-menu")).toBeNull();

    view.contentDOM.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, composed: true, cancelable: true, clientX: 1, clientY: 1 }));
    expect(shadow.querySelector(".cm-live-table-menu")).not.toBeNull();
    document.body.dispatchEvent(press());
    expect(shadow.querySelector(".cm-live-table-menu"), "a press on the page").toBeNull();
  });

  it("keeps the menu of a drawn table's controls open through a press on a row", () => {
    const { view, shadow, sibling } = mountInShadow(mode);
    const more = must(shadow.querySelector<HTMLButtonElement>(".cm-table-widget .cm-table-more"), "the table's menu button");
    more.click();
    const menu = must(shadow.querySelector<HTMLElement>(".cm-table-chrome-menu"), "the menu");
    const row = rowNamed(menu, "Delete table");
    row.dispatchEvent(press("pointerdown"));
    expect(shadow.querySelector(".cm-table-chrome-menu"), "a press on a row").not.toBeNull();
    row.click();
    expect(view.state.doc.toString()).toBe("Intro text\n\n\nOutro");

    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: DOC } });
    ensureSyntaxTree(view.state, view.state.doc.length, 5000);
    view.dispatch({});
    must(shadow.querySelector<HTMLButtonElement>(".cm-table-widget .cm-table-more")).click();
    expect(shadow.querySelector(".cm-table-chrome-menu")).not.toBeNull();
    sibling.dispatchEvent(press("pointerdown"));
    expect(shadow.querySelector(".cm-table-chrome-menu"), "a press beside the editor").toBeNull();
  });

  it("keeps the menu opened from inside a cell open through a press on a row", () => {
    const { view, shadow } = mountInShadow(mode);
    const cell = clickCell(view, 1, 0);
    vi.spyOn(cell, "posAtCoords").mockReturnValue(1);
    cell.contentDOM.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, composed: true, cancelable: true, clientX: 1, clientY: 1 }));
    const menu = must(shadow.querySelector<HTMLElement>(".cm-live-table-menu"), "the menu");
    const row = rowNamed(menu, "Insert row below");
    row.dispatchEvent(press());
    expect(shadow.querySelector(".cm-live-table-menu"), "a press on a row").not.toBeNull();
    row.click();
    expect(view.state.doc.toString()).toContain("| Mira | Engineer |\n|  |  |\n| Tomas");
  });

  it("keeps the link editor's field working: Return writes the link, and leaving the field keeps it", () => {
    const { view, shadow, sibling } = mountInShadow(mode, "see here", EditorSelection.single(4, 8));
    expect(openLinkEditor(view)).toBe(true);
    const input = must(shadow.querySelector<HTMLInputElement>(".cm-live-link-tooltip input"), "the field");
    expect(shadow.activeElement).toBe(input);
    input.value = "https://example.com/a";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, composed: true, cancelable: true }));
    expect(view.state.doc.toString()).toBe("see [here](https://example.com/a)");
    expect(view.hasFocus).toBe(true);

    view.dispatch({ selection: EditorSelection.single(5, 9) });
    expect(openLinkEditor(view)).toBe(true);
    const again = must(shadow.querySelector<HTMLInputElement>(".cm-live-link-tooltip input"), "the field");
    again.value = "https://example.com/b";
    sibling.focus();
    expect(view.state.doc.toString()).toBe("see [here](https://example.com/b)");
  });
});

describe.each(MODES)("a table cell's editor inside a %s shadow root", (mode) => {
  it("lives in the same root as the document's editor, so it can tell that it has the focus", () => {
    const { view, shadow } = mountInShadow(mode);
    const cell = clickCell(view, 1, 0);
    expect(cell.root).toBe(shadow);
    cell.focus();
    expect(cell.hasFocus).toBe(true);
    expect(view.hasFocus).toBe(false);
  });

  it("takes the focus when the document's editor had it", async () => {
    const { view } = mountInShadow(mode);
    view.focus();
    const cell = clickCell(view, 1, 0);
    await Promise.resolve();
    expect(cell.hasFocus).toBe(true);
  });

  it("lives in that root when the cell is open before the table reaches the page", () => {
    const { view, shadow } = mountInShadow(mode, "Intro text\n");
    // One change writes the table and puts the cursor in a cell, so the table is drawn with that cell already open.
    const table = DOC.slice(DOC.indexOf("| Name"));
    view.dispatch({ changes: { from: view.state.doc.length, insert: `\n${table}` }, selection: { anchor: view.state.doc.length + 1 + table.indexOf("Mira") + 2 } });
    ensureSyntaxTree(view.state, view.state.doc.length, 5000);
    view.dispatch({ selection: { anchor: view.state.selection.main.head } });
    const cell = must(cellView(view), "the open cell");
    expect(cell.root).toBe(shadow);
    cell.focus();
    expect(cell.hasFocus).toBe(true);
  });

  it("takes the focus from one of the table's own controls", async () => {
    const { view, shadow } = mountInShadow(mode);
    const more = must(shadow.querySelector<HTMLButtonElement>(".cm-table-widget .cm-table-more"), "the table's menu button");
    more.focus();
    // The page itself names the root's host as what has the focus, which the table does not contain.
    expect(document.activeElement).toBe(shadow.host);
    expect(shadow.activeElement).toBe(more);
    const cell = clickCell(view, 2, 1);
    await Promise.resolve();
    expect(cell.hasFocus).toBe(true);
  });

  it("leaves the focus where it is when a field beside the editor has it", async () => {
    const { view, shadow, sibling } = mountInShadow(mode);
    sibling.focus();
    const cell = clickCell(view, 1, 0);
    await Promise.resolve();
    expect(cell.hasFocus).toBe(false);
    expect(shadow.activeElement).toBe(sibling);
  });

  it("leaves the focus where it is when something outside the root has it", async () => {
    const { view } = mountInShadow(mode);
    const field = document.body.appendChild(document.createElement("input"));
    hosts.push(field);
    field.focus();
    const cell = clickCell(view, 1, 0);
    await Promise.resolve();
    expect(cell.hasFocus).toBe(false);
    expect(document.activeElement).toBe(field);
  });

  it("reopens the cell under the cursor when a cell is lost to the person's own edit, and gives the document's editor the focus when a cell is closed from elsewhere", async () => {
    const { view } = mountInShadow(mode);
    const cell = clickCell(view, 2, 1);
    cell.focus();
    const doc = view.state.doc.toString();
    const line = view.state.doc.lineAt(doc.indexOf("| Tomas"));
    const caret = doc.indexOf("Engineer") + "Engineer".length;
    view.dispatch({ changes: { from: line.from - 1, to: line.to }, selection: { anchor: caret }, annotations: tableCellSync.of(true) });
    await Promise.resolve();
    await Promise.resolve();
    expect(view.hasFocus, "the document's editor, with its cursor in the table").toBe(false);
    const reopened = must(cellView(view), "the cell under the cursor");
    expect(reopened.hasFocus).toBe(true);

    const last = view.state.doc.lineAt(view.state.doc.toString().indexOf("| Mira"));
    view.dispatch({ changes: { from: last.from - 1, to: last.to } });
    await Promise.resolve();
    expect(cellView(view)).toBeNull();
    expect(view.hasFocus).toBe(true);
  });
});
