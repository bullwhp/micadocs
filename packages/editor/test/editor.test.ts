// SPDX-License-Identifier: MIT
// @vitest-environment jsdom
/** `micaEditor` mounted in a view: what it draws, what a read-only editor refuses, and where a click on a link goes. */
import { history, undo } from "@codemirror/commands";
import { EditorSelection, EditorState, Facet, Transaction, type Extension } from "@codemirror/state";
import { EditorView, runScopeHandlers } from "@codemirror/view";
import type { LinkResolution } from "@micadocs/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { micaEditor, setEditable, type MicaEditorOptions } from "../src/editor.js";
import { editorBaseTheme } from "../src/index.js";
import { menuRowLabel } from "../src/extensions/menuRow.js";
import { at, must } from "./support/at.js";
import { testHost, type TestHost } from "./support/host.js";
import "./support/layout.js";

const DOC = [
  "# Launch plan",
  "",
  "## Venue",
  "",
  "Book the *riverside* hall with **daylight**, see [the site](HTTPS://Example.COM/halls/../riverside) or [this](javascript:alert(1)).",
  "",
  "- Send invitations",
  "- [ ] Order lunch",
  "",
  "1. First",
  "2. Second",
  "",
  "```js",
  "const guests = 40;",
  "```",
  "",
  "| Item | Cost |",
  "| --- | --- |",
  "| Hall | 300 |",
  "",
  "> [!WARNING]",
  "> The hall closes at ten.",
  "",
  "\\pagebreak",
  "",
  "Some ==marked== text.",
  "",
  "The end.",
].join("\n");

const views: EditorView[] = [];

function mount(options: Partial<MicaEditorOptions> & { doc?: string; extra?: Extension } = {}): { view: EditorView; host: TestHost } {
  const host = (options.host as TestHost | undefined) ?? testHost();
  const doc = options.doc ?? DOC;
  const parent = document.createElement("div");
  document.body.appendChild(parent);
  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc,
      selection: EditorSelection.cursor(doc.length),
      extensions: [options.extra ?? [], micaEditor({ ...options, host })],
    }),
  });
  views.push(view);
  return { view, host };
}

afterEach(() => {
  for (const view of views.splice(0)) {
    view.destroy();
    view.dom.parentElement?.remove();
  }
});

function press(view: EditorView, init: KeyboardEventInit): boolean {
  return runScopeHandlers(view, new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }), "editor");
}

/** Type `text` at the cursor the way the editor does: input handlers first, then a plain insertion. */
function type(view: EditorView, text: string): void {
  const { from, to } = view.state.selection.main;
  const insert = () => view.state.update({ changes: { from, to, insert: text }, selection: { anchor: from + text.length }, userEvent: "input.type" });
  if (!view.state.facet(EditorView.inputHandler).some((handler) => handler(view, from, to, text, insert))) {
    view.dispatch(insert());
  }
}

function mousedown(target: Element, init: MouseEventInit = {}): void {
  target.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0, ...init }));
}

const linkNamed = (view: EditorView, text: string): Element =>
  must(
    [...view.contentDOM.querySelectorAll(".cm-live-link")].find((element) => element.textContent === text),
    `the link "${text}"`,
  );

describe("micaEditor: what it draws", () => {
  it("sets the font and line spacing of the document's text from the page's custom properties", () => {
    const { view } = mount();
    const css = [...document.querySelectorAll("style")].map((style) => style.textContent ?? "").join("\n");
    const own = must(/\.(\S+) \.cm-scroller \{[^}]*font-family: var\(--font-editing\);[^}]*line-height: var\(--line-height-editing\);/.exec(css), "the theme's rule");
    // The rule is scoped to this editor.
    expect(view.dom.classList.contains(own[1] ?? "")).toBe(true);
    // The editor library's monospace default has a selector of the same weight, and this rule comes after it, so this one applies.
    const library = css.search(/\.cm-scroller \{[^}]*font-family: monospace;/);
    expect(library).toBeGreaterThan(-1);
    expect(own.index).toBeGreaterThan(library);
    expect(css).toMatch(/\{[^}]*font-size: var\(--text-base\);/);
  });

  it("exports its theme, so an editor put together without micaEditor sets the same font, size and column", () => {
    const parent = document.body.appendChild(document.createElement("div"));
    const bare = new EditorView({ parent, state: EditorState.create({ doc: DOC }) });
    const themed = new EditorView({ parent, state: EditorState.create({ doc: DOC, extensions: [editorBaseTheme] }) });
    views.push(bare, themed);
    const css = [...document.querySelectorAll("style")].map((style) => style.textContent ?? "").join("\n");
    const own = must(/\.(\S+) \.cm-scroller \{[^}]*font-family: var\(--font-editing\);[^}]*line-height: var\(--line-height-editing\);/.exec(css), "the theme's rule");
    const scope = own[1] ?? "";
    expect(themed.dom.classList.contains(scope)).toBe(true);
    // Without the theme, nothing sets the editing font: the library's monospace default stands.
    expect(bare.dom.classList.contains(scope)).toBe(false);
    // It is the theme `micaEditor` installs, not a copy of it.
    expect(mount().view.dom.classList.contains(scope)).toBe(true);
    expect(css).toMatch(new RegExp(`\\.${scope} \\.cm-content \\{[^}]*min-width: 0;[^}]*max-width: var\\(--editing-measure, 820px\\);`));
    expect(css).toMatch(new RegExp(`\\.${scope} \\{[^}]*font-size: var\\(--text-base\\);`));
  });

  it("lets the text column be narrower than the widest thing in it, so a wide drawing scrolls in its own box", () => {
    const { view } = mount();
    const css = [...document.querySelectorAll("style")].map((style) => style.textContent ?? "").join("\n");
    // The column is a flex item, and a flex item is by default never narrower
    // than its content. This rule is what lets it take the pane's width.
    const own = must(/\.(\S+) \.cm-content \{[^}]*min-width: 0;[^}]*\}/.exec(css), "the theme's rule");
    expect(view.dom.classList.contains(own[1] ?? "")).toBe(true);
    expect(own[0]).toMatch(/max-width: var\(--editing-measure, 820px\);/);
    // Nothing later of the same weight sets a minimum width again.
    expect(css.slice(own.index + own[0].length)).not.toMatch(/\.cm-content \{[^}]*min-width:/);
    expect(getComputedStyle(view.contentDOM).minWidth).toBe("0px");
  });

  it("draws the live preview over headings, emphasis, a link, lists, a code block, a table and a callout", () => {
    const { view } = mount();
    const content = view.contentDOM;
    expect(content.querySelector(".cm-live-h1")?.textContent).toBe("Launch plan");
    expect(content.querySelector(".cm-live-h2")?.textContent).toBe("Venue");
    expect(content.querySelector(".cm-live-em")?.textContent).toBe("riverside");
    expect(content.querySelector(".cm-live-strong")?.textContent).toBe("daylight");
    expect(linkNamed(view, "the site").getAttribute("data-href")).toBe("HTTPS://Example.COM/halls/../riverside");
    expect(content.querySelectorAll(".cm-live-bullet")).toHaveLength(1);
    expect(content.querySelector<HTMLInputElement>("input.cm-live-task-checkbox")?.checked).toBe(false);
    expect([...content.querySelectorAll(".cm-live-list-mark")].map((mark) => mark.textContent)).toEqual(["1.", "2."]);
    expect(content.querySelectorAll(".cm-live-codeblock")).toHaveLength(3);
    expect(content.querySelector(".cm-live-codeblock-lang")?.textContent).toBe("js");
    expect(content.querySelector("button.cm-code-copy")).not.toBeNull();
    // No table widget is installed, so the table is styled as the pipe text it is.
    expect(content.querySelectorAll(".cm-live-table")).toHaveLength(3);
    expect(content.querySelector(".cm-live-table-header")?.textContent).toBe("| Item | Cost |");
    expect(content.querySelectorAll(".cm-live-callout.cm-live-callout-warning")).toHaveLength(2);
    expect(content.querySelector(".cm-live-callout-header")?.textContent).toBe("Warning");
    expect(content.querySelector(".cm-live-pagebreak")?.textContent).toBe("Page break");
    expect(content.querySelector(".cm-live-highlight")?.textContent).toBe("marked");
    // The markers themselves are hidden.
    expect(content.textContent).not.toContain("**daylight**");
    expect(content.textContent).not.toContain("# Launch plan");
    expect(content.textContent).not.toContain("[!WARNING]");
  });

  it("reads the package's syntax extensions: a footnote reference is one, and math is not emphasis", () => {
    const { view } = mount({ doc: "Claim[^1] and $a*b*c$.\n\n[^1]: Source.\n\nend" });
    expect(view.contentDOM.querySelector(".cm-live-footnote-ref")?.textContent).toBe("[^1]");
    expect(view.contentDOM.querySelector(".cm-live-footnote-label")?.textContent).toBe("[^1]:");
    expect(view.contentDOM.querySelector(".cm-live-em")).toBeNull();
  });

  it("wraps long lines", () => {
    const { view } = mount();
    expect(view.contentDOM.classList.contains("cm-lineWrapping")).toBe(true);
  });

  it("draws a document chip from the host's answer and opens it through the host", () => {
    const openDocument = vi.fn();
    const links = new Map<string, LinkResolution>([["notes/venue.md", { status: "resolved", docId: "notes/venue.md", fragment: null }]]);
    const { view, host } = mount({ host: testHost({ links, openDocument }), doc: "See [the venue](notes/venue.md).\n\nend" });
    mousedown(must(view.contentDOM.querySelector(".cm-doc-chip"), "the chip"));
    expect(openDocument).toHaveBeenCalledWith("notes/venue.md", null, { newTab: false });
    expect(host.openLink).not.toHaveBeenCalled();
  });
});

describe("micaEditor: links", () => {
  it("opens an https link through the host once, with the normalized address", () => {
    const { view, host } = mount();
    mousedown(linkNamed(view, "the site"));
    expect(host.openLink).toHaveBeenCalledTimes(1);
    expect(host.openLink).toHaveBeenCalledWith("https://example.com/riverside");
  });

  it("opens nothing for a javascript: link", () => {
    const { view, host } = mount();
    const link = linkNamed(view, "this");
    expect(link.getAttribute("data-href")).toBe("javascript:alert(1)");
    mousedown(link);
    mousedown(link, { ctrlKey: true });
    mousedown(link, { metaKey: true });
    expect(host.openLink).not.toHaveBeenCalled();
  });

  it("opens the link editor on Ctrl-k and the format menu on a context click", () => {
    const { view } = mount({ doc: "alpha" });
    expect(press(view, { key: "k", code: "KeyK", keyCode: 75, ctrlKey: true })).toBe(true);
    expect(document.querySelector(".cm-live-link-tooltip input")).not.toBeNull();
    view.contentDOM.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 1, clientY: 1 }));
    const menu = must(document.querySelector(".cm-live-format-menu"), "the menu");
    expect([...menu.querySelectorAll(":scope > button")].map(menuRowLabel)).toEqual(["Format Text", "Insert callout"]);
  });
});

describe("micaEditor: an editable document", () => {
  it("takes typing and the formatting keys", () => {
    const { view } = mount({ doc: "hello" });
    expect(view.state.readOnly).toBe(false);
    expect(view.contentDOM.getAttribute("contenteditable")).toBe("true");
    type(view, "!");
    expect(view.state.doc.toString()).toBe("hello!");
    view.dispatch({ selection: EditorSelection.range(0, 5) });
    press(view, { key: "b", code: "KeyB", keyCode: 66, ctrlKey: true });
    expect(view.state.doc.toString()).toBe("**hello**!");
  });

  it("selects the block and then the document on Ctrl-a, and closes a fence on its third backtick", () => {
    const { view } = mount({ doc: "One.\n\n``" });
    type(view, "`");
    expect(view.state.doc.toString()).toBe("One.\n\n```\n\n```");
    view.dispatch({ selection: { anchor: 2 } });
    press(view, { key: "a", code: "KeyA", keyCode: 65, ctrlKey: true });
    expect([view.state.selection.main.from, view.state.selection.main.to]).toEqual([0, 4]);
  });

  it("checks a task when its box is clicked", () => {
    const { view } = mount({ doc: "- [ ] Order lunch\n\nend" });
    must(view.contentDOM.querySelector<HTMLInputElement>("input.cm-live-task-checkbox"), "the box").click();
    expect(view.state.doc.toString()).toBe("- [x] Order lunch\n\nend");
  });

  it("renumbers an ordered list when an item is deleted, but not after a remote change", () => {
    const doc = "1. a\n2. b\n3. c\n\nend";
    const local = mount({ doc }).view;
    local.dispatch({ changes: { from: 5, to: 10 }, userEvent: "delete.line" });
    expect(local.state.doc.toString()).toBe("1. a\n2. c\n\nend");

    const isRemote = (tr: Transaction): boolean => tr.annotation(Transaction.remote) === true;
    const synced = mount({ doc, isRemote }).view;
    synced.dispatch({ changes: { from: 5, to: 10 }, annotations: Transaction.remote.of(true) });
    expect(synced.state.doc.toString()).toBe("1. a\n3. c\n\nend");
  });
});

describe("micaEditor: a read-only document", () => {
  it("refuses typing, keys, pasted text, the task box, the link editor and undo", () => {
    const doc = "hello\n\n- [ ] Order lunch\n\n```js";
    const { view } = mount({ doc, editable: false, extra: history() });
    expect(view.state.readOnly).toBe(true);
    expect(view.contentDOM.getAttribute("contenteditable")).toBe("false");

    type(view, "!");
    expect(view.state.doc.toString()).toBe(doc);

    // Return at the end of an opening fence would close it in an editable document.
    press(view, { key: "Enter", code: "Enter", keyCode: 13 });
    expect(view.state.doc.toString()).toBe(doc);

    view.dispatch({ selection: EditorSelection.range(0, 5) });
    press(view, { key: "b", code: "KeyB", keyCode: 66, ctrlKey: true });
    press(view, { key: "i", code: "KeyI", keyCode: 73, ctrlKey: true });
    press(view, { key: "e", code: "KeyE", keyCode: 69, ctrlKey: true });
    expect(view.state.doc.toString()).toBe(doc);

    press(view, { key: "k", code: "KeyK", keyCode: 75, ctrlKey: true });
    expect(document.querySelector(".cm-live-link-tooltip")).toBeNull();

    const paste = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(paste, "clipboardData", { value: { getData: () => "pasted", types: ["text/plain"], files: [] } });
    view.contentDOM.dispatchEvent(paste);
    expect(view.state.doc.toString()).toBe(doc);

    must(view.contentDOM.querySelector<HTMLInputElement>("input.cm-live-task-checkbox"), "the box").click();
    expect(view.state.doc.toString()).toBe(doc);

    view.dispatch({ changes: { from: 0, insert: "x" }, userEvent: "input" });
    view.dispatch({ changes: { from: 0, to: 1 }, userEvent: "delete.backward" });
    view.dispatch({ changes: { from: 0, insert: "x" }, userEvent: "input.paste" });
    view.dispatch({ changes: { from: 0, insert: "x" }, userEvent: "input.drop" });
    expect(undo(view)).toBe(false);
    expect(view.state.doc.toString()).toBe(doc);
  });

  it("offers no formatting from the context menu, and still copies", async () => {
    const { view, host } = mount({ doc: "hello world", editable: false });
    view.dispatch({ selection: EditorSelection.range(0, 5) });
    // No position can be found under a click in a page with no layout, so the menu is asked for directly.
    const { openFormatMenu } = await import("../src/extensions/formatMenu.js");
    expect(openFormatMenu(view, 0)).toBe(false);
    expect(openFormatMenu(view, 0, true)).toBe(true);
    const menu = must(document.querySelector(".cm-live-format-menu"), "the menu");
    expect([...menu.children].map((child) => (child.tagName === "BUTTON" ? menuRowLabel(child) : child.className))).toEqual(["Copy text"]);
    at(menu.querySelectorAll("button"), 0).click();
    await Promise.resolve();
    await Promise.resolve();
    expect(host.writeClipboard).toHaveBeenCalledWith("hello", "<p>hello</p>");
    expect(view.state.doc.toString()).toBe("hello world");
  });

  it("still follows links, and still takes the application's own changes and remote ones", () => {
    const isRemote = (tr: Transaction): boolean => tr.annotation(Transaction.remote) === true;
    const { view, host } = mount({ doc: "[site](https://example.com)\n\nend", editable: false, isRemote });
    mousedown(linkNamed(view, "site"));
    expect(host.openLink).toHaveBeenCalledWith("https://example.com/");

    // A change with no user event is the application's: loading new text, say.
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: "new text" } });
    expect(view.state.doc.toString()).toBe("new text");
    // A remote change is let in whatever user event it carries.
    view.dispatch({ changes: { from: 0, insert: "their " }, userEvent: "input.type", annotations: Transaction.remote.of(true) });
    expect(view.state.doc.toString()).toBe("their new text");
  });

  it("becomes editable, and read-only again, with setEditable", () => {
    const { view } = mount({ doc: "hello", editable: false });
    type(view, "!");
    expect(view.state.doc.toString()).toBe("hello");
    setEditable(view, true);
    expect(view.state.readOnly).toBe(false);
    expect(view.contentDOM.getAttribute("contenteditable")).toBe("true");
    type(view, "!");
    expect(view.state.doc.toString()).toBe("hello!");
    setEditable(view, false);
    type(view, "?");
    expect(view.state.doc.toString()).toBe("hello!");
    expect(view.contentDOM.getAttribute("contenteditable")).toBe("false");
  });
});

describe("micaEditor: the slots", () => {
  it("installs what is passed for blocks, tables and review", () => {
    const marker = Facet.define<string>();
    const { view } = mount({ doc: "x", blocks: marker.of("blocks"), tables: marker.of("tables"), review: marker.of("review") });
    expect(view.state.facet(marker)).toEqual(["blocks", "tables", "review"]);
  });

  it("gives the tables slot a context click before the format menu", () => {
    const seen = vi.fn(() => true);
    const { view } = mount({ doc: "x", tables: EditorView.domEventHandlers({ contextmenu: seen }) });
    view.contentDOM.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    expect(seen).toHaveBeenCalledTimes(1);
    expect(document.querySelector(".cm-live-format-menu")).toBeNull();
  });

  it("passes a context click the tables slot does not take on to the format menu", () => {
    const { view } = mount({ doc: "x", tables: EditorView.domEventHandlers({ contextmenu: () => false }) });
    view.contentDOM.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    expect(document.querySelector(".cm-live-format-menu")).not.toBeNull();
  });

  it("shows a transaction filter in the review slot a person's change before list renumbering is added to it", () => {
    // A filter later in the list of extensions runs earlier.
    const seen: string[] = [];
    const review = EditorState.transactionFilter.of((tr) => {
      if (tr.docChanged) seen.push(tr.newDoc.toString());
      return tr;
    });
    const { view } = mount({ doc: "1. a\n2. b\n3. c", review });
    view.dispatch({ changes: { from: 5, to: 10 }, userEvent: "delete.line" });
    expect(seen).toEqual(["1. a\n3. c"]);
    expect(view.state.doc.toString()).toBe("1. a\n2. c");
  });
});
