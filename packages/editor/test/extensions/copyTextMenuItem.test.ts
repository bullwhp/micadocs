// SPDX-License-Identifier: MIT
// @vitest-environment jsdom
/** The selection group of the context menus, and the copy shortcut's two clipboard entries. */
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { EditorSelection, EditorState, type Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, describe, expect, it, vi } from "vitest";
import { clipboardExportExtension } from "../../src/extensions/clipboardExport.js";
import { appendCopyTextGroup, selectionCoversPos, selectionMenuItems } from "../../src/extensions/copyTextMenuItem.js";
import { menuRow, menuRowLabel } from "../../src/extensions/menuRow.js";
import { at } from "../support/at.js";
import { testHost } from "../support/host.js";

const selection = { from: 10, to: 20, empty: false };

describe("selectionCoversPos", () => {
  it("is true for a position inside the selection", () => {
    expect(selectionCoversPos(selection, 15)).toBe(true);
  });

  it("is true at both edges: a right-click on the first or last selected character", () => {
    expect(selectionCoversPos(selection, 10)).toBe(true);
    expect(selectionCoversPos(selection, 20)).toBe(true);
  });

  it("is false outside the selection, on either side", () => {
    // An editor moves the selection only on the primary button, so a
    // right-click elsewhere leaves it standing. This check is all that
    // keeps "Copy text" from offering it.
    expect(selectionCoversPos(selection, 9)).toBe(false);
    expect(selectionCoversPos(selection, 21)).toBe(false);
  });

  it("is false for an empty selection, even at the cursor itself", () => {
    expect(selectionCoversPos({ from: 10, to: 10, empty: true }, 10)).toBe(false);
  });

  it("is false for no position at all", () => {
    expect(selectionCoversPos(selection, null)).toBe(false);
    // A selection that starts at offset 0 is the one to pin: null compares
    // as 0, so a check that let null through would say a click outside the
    // content landed on a selection at the top of the document.
    expect(selectionCoversPos({ from: 0, to: 5, empty: false }, null)).toBe(false);
  });
});

const views: EditorView[] = [];

function mount(doc: string, selected: { anchor: number; head: number }, ...extensions: Extension[]): EditorView {
  const parent = document.createElement("div");
  document.body.appendChild(parent);
  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc,
      selection: EditorSelection.range(selected.anchor, selected.head),
      extensions: [markdown({ base: markdownLanguage }), ...extensions],
    }),
  });
  views.push(view);
  return view;
}

afterEach(() => {
  for (const view of views.splice(0)) {
    view.destroy();
    view.dom.parentElement?.remove();
  }
});

describe("appendCopyTextGroup", () => {
  it("adds a Copy text row and a divider", () => {
    const view = mount("Some **bold** text", { anchor: 5, head: 13 });
    const dom = document.createElement("div");
    appendCopyTextGroup(testHost(), dom, view, () => {});
    expect([...dom.children].map((child) => (child.tagName === "BUTTON" ? menuRowLabel(child) : child.className))).toEqual(["Copy text", "mica-doc-menu-divider"]);
    expect(dom.querySelector("button .mica-doc-menu-icon path")?.getAttribute("d")).toBeTruthy();
  });

  it("copies the selected Markdown as plain text with its rendered HTML beside it, through the host, and closes", async () => {
    const host = testHost();
    const view = mount("Some **bold** text", { anchor: 5, head: 13 });
    const dom = document.createElement("div");
    const close = vi.fn();
    appendCopyTextGroup(host, dom, view, close);
    at(dom.querySelectorAll("button"), 0).click();
    await Promise.resolve();
    await Promise.resolve();
    expect(host.writeClipboard).toHaveBeenCalledTimes(1);
    expect(host.writeClipboard).toHaveBeenCalledWith("**bold**", "<p><strong>bold</strong></p>");
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("reads the selection when the row is clicked, not when the menu was built", async () => {
    const host = testHost();
    const view = mount("alpha beta", { anchor: 0, head: 5 });
    const dom = document.createElement("div");
    appendCopyTextGroup(host, dom, view, () => {});
    view.dispatch({ selection: EditorSelection.range(6, 10) });
    at(dom.querySelectorAll("button"), 0).click();
    await Promise.resolve();
    await Promise.resolve();
    expect(host.writeClipboard).toHaveBeenCalledWith("beta", "<p>beta</p>");
  });

  it("writes nothing for an empty selection, and still closes", async () => {
    const host = testHost();
    const view = mount("alpha", { anchor: 2, head: 2 });
    const dom = document.createElement("div");
    const close = vi.fn();
    appendCopyTextGroup(host, dom, view, close);
    at(dom.querySelectorAll("button"), 0).click();
    await Promise.resolve();
    expect(host.writeClipboard).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalled();
  });

  it("is not troubled by a host whose write rejects or throws", async () => {
    const view = mount("alpha", { anchor: 0, head: 5 });
    for (const writeClipboard of [vi.fn().mockRejectedValue(new Error("refused")), vi.fn(() => { throw new Error("no clipboard"); })]) {
      const dom = document.createElement("div");
      const close = vi.fn();
      appendCopyTextGroup({ writeClipboard }, dom, view, close);
      expect(() => at(dom.querySelectorAll("button"), 0).click()).not.toThrow();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(close).toHaveBeenCalled();
    }
  });

  it("puts the rows other parts add between Copy text and the divider, and skips one that answers null", () => {
    const run = vi.fn();
    const extra = selectionMenuItems.of((_view, close) => {
      const row = menuRow({ label: "Comment", glyph: "+" });
      row.addEventListener("click", () => {
        run();
        close();
      });
      return row;
    });
    const view = mount("alpha", { anchor: 0, head: 5 }, extra, selectionMenuItems.of(() => null));
    const dom = document.createElement("div");
    const close = vi.fn();
    appendCopyTextGroup(testHost(), dom, view, close);
    expect([...dom.querySelectorAll("button")].map(menuRowLabel)).toEqual(["Copy text", "Comment"]);
    expect(dom.lastElementChild?.className).toBe("mica-doc-menu-divider");
    at(dom.querySelectorAll("button"), 1).click();
    expect(run).toHaveBeenCalled();
    expect(close).toHaveBeenCalled();
  });
});

describe("clipboardExportExtension", () => {
  function copyEvent(): { event: Event; data: Map<string, string> } {
    const data = new Map<string, string>();
    const event = new Event("copy", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: { clearData: () => data.clear(), setData: (type: string, value: string) => data.set(type, value) } });
    return { event, data };
  }

  it("puts the Markdown source and its rendered HTML on the clipboard", () => {
    const view = mount("Some **bold** text", { anchor: 0, head: 18 }, clipboardExportExtension);
    const { event, data } = copyEvent();
    view.contentDOM.dispatchEvent(event);
    expect(Object.fromEntries(data)).toEqual({
      "text/plain": "Some **bold** text",
      "text/html": "<p>Some <strong>bold</strong> text</p>",
    });
    expect(event.defaultPrevented).toBe(true);
  });

  it("leaves markers in the source and out of the HTML, and writes no script", () => {
    const doc = "<!--mica:c:abcdef1234-->Hi<!--/mica:c:abcdef1234--> <script>alert(1)</script> [x](javascript:alert(1))";
    const view = mount(doc, { anchor: 0, head: doc.length }, clipboardExportExtension);
    const { event, data } = copyEvent();
    view.contentDOM.dispatchEvent(event);
    expect(data.get("text/plain")).toBe(doc);
    const html = data.get("text/html") ?? "";
    expect(html).not.toContain("mica:c");
    expect(html).not.toContain("<script");
    expect(html).not.toContain("javascript:");
  });

  it("leaves a copy with nothing selected to the editor", () => {
    const view = mount("alpha", { anchor: 2, head: 2 }, clipboardExportExtension);
    const { event, data } = copyEvent();
    view.contentDOM.dispatchEvent(event);
    expect(data.has("text/html")).toBe(false);
  });
});
