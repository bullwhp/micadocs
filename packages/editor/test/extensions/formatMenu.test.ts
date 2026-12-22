// SPDX-License-Identifier: MIT
// @vitest-environment jsdom
/** The format menu: the pure changes behind its actions, and the menu itself in a mounted view. */
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { EditorSelection, EditorState, type SelectionRange, type TransactionSpec } from "@codemirror/state";
import { EditorView, runScopeHandlers } from "@codemirror/view";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  FORMAT_TEXT_MENU,
  INSERT_CALLOUT_MENU,
  computeCodeChange,
  computeHeadingChange,
  computeWrapChange,
  formatMenuExtension,
  formatShortcutsExtension,
  openFormatMenu,
  shortcutHint,
  shouldPreserveSelection,
} from "../../src/extensions/formatMenu.js";
import { menuRowLabel } from "../../src/extensions/menuRow.js";
import type { EditorHost } from "../../src/host.js";
import { must } from "../support/at.js";
import { testHost } from "../support/host.js";
import "../support/layout.js";

function stateFor(doc: string, selection: EditorSelection | SelectionRange): EditorState {
  return EditorState.create({ doc, selection, extensions: [markdown({ base: markdownLanguage })] });
}

function apply(state: EditorState, spec: TransactionSpec): EditorState {
  return state.update(spec).state;
}

describe("computeHeadingChange", () => {
  it("sets a heading level on a plain line", () => {
    const state = stateFor("Some text", EditorSelection.single(4));
    const next = apply(state, computeHeadingChange(state, 2));
    expect(next.doc.toString()).toBe("## Some text");
    expect(next.selection.main.head).toBe(12);
  });

  it("replaces a heading's level and does not pile up # marks", () => {
    const state = stateFor("# Some text", EditorSelection.single(4));
    expect(apply(state, computeHeadingChange(state, 3)).doc.toString()).toBe("### Some text");
  });

  it("makes a heading a plain line again with level null", () => {
    const state = stateFor("### Some text", EditorSelection.single(4));
    expect(apply(state, computeHeadingChange(state, null)).doc.toString()).toBe("Some text");
  });

  it("touches only the line the cursor is on", () => {
    const state = stateFor("first line\nsecond line", EditorSelection.single(15));
    expect(apply(state, computeHeadingChange(state, 1)).doc.toString()).toBe("first line\n# second line");
  });
});

describe("computeWrapChange", () => {
  it("wraps a selection in the given markers", () => {
    const state = stateFor("hello world", EditorSelection.range(0, 5));
    const next = apply(state, computeWrapChange(state, "**", "**"));
    expect(next.doc.toString()).toBe("**hello** world");
    expect(next.selection.main).toMatchObject({ from: 2, to: 7 });
  });

  it("writes empty markers with the cursor between them when nothing is selected", () => {
    const state = stateFor("hello", EditorSelection.single(5));
    const next = apply(state, computeWrapChange(state, "~~", "~~"));
    expect(next.doc.toString()).toBe("hello~~~~");
    expect(next.selection.main.head).toBe(7);
  });

  it("takes markers that differ at each end, such as a tag pair", () => {
    const state = stateFor("hello world", EditorSelection.range(6, 11));
    expect(apply(state, computeWrapChange(state, "<u>", "</u>")).doc.toString()).toBe("hello <u>world</u>");
  });

  it("wraps a selection in single asterisks for italic", () => {
    const state = stateFor("hello world", EditorSelection.range(0, 5));
    expect(apply(state, computeWrapChange(state, "*", "*")).doc.toString()).toBe("*hello* world");
  });

  it("wraps a selection in backticks for inline code", () => {
    const state = stateFor("hello world", EditorSelection.range(0, 5));
    expect(apply(state, computeWrapChange(state, "`", "`")).doc.toString()).toBe("`hello` world");
  });

  it("unwraps a selection that already has the markers right outside it, and does not wrap it twice", () => {
    // The live preview hides a span's markers while the selection is off
    // them, so selecting italic text selects the inner text alone, with the
    // markers right outside. Italic again must take the italics off. A
    // second pair of asterisks would read as bold.
    const state = stateFor("*already italic*", EditorSelection.range(1, 15));
    const next = apply(state, computeWrapChange(state, "*", "*"));
    expect(next.doc.toString()).toBe("already italic");
    expect(next.selection.main).toMatchObject({ from: 0, to: 14 });
  });

  it("unwraps bold the same way", () => {
    const state = stateFor("**already bold**", EditorSelection.range(2, 14));
    expect(apply(state, computeWrapChange(state, "**", "**")).doc.toString()).toBe("already bold");
  });

  it("unwraps markers that differ at each end", () => {
    const state = stateFor("hello <u>world</u>", EditorSelection.range(9, 14));
    expect(apply(state, computeWrapChange(state, "<u>", "</u>")).doc.toString()).toBe("hello world");
  });

  it("removes empty markers around a cursor", () => {
    const state = stateFor("hello****", EditorSelection.single(7));
    expect(apply(state, computeWrapChange(state, "**", "**")).doc.toString()).toBe("hello");
  });

  it("does not unwrap when only one side has the marker", () => {
    const state = stateFor("*half italic", EditorSelection.range(1, 12));
    expect(apply(state, computeWrapChange(state, "*", "*")).doc.toString()).toBe("**half italic*");
  });

  it("makes bold text italic as well, since the * inside ** is not a pair of its own", () => {
    const state = stateFor("**bold**", EditorSelection.range(2, 6));
    expect(apply(state, computeWrapChange(state, "*", "*")).doc.toString()).toBe("***bold***");
  });

  it("takes the italics off the end of a longer italic span whose closing mark is pushed away by bold inside it", () => {
    // "also sweet." is italic and "also" is bold as well, so the italic's
    // closing mark is two words from "sweet.". The characters beside the
    // selection cannot show this; the syntax tree can.
    const state = stateFor("This is ***also** sweet.*", EditorSelection.range(18, 24));
    const next = apply(state, computeWrapChange(state, "*", "*"));
    expect(next.doc.toString()).toBe("This is ***also*** sweet.");
    expect(next.selection.main).toMatchObject({ from: 19, to: 25 });
  });

  it("takes the italics off the end of a longer plain italic span", () => {
    const state = stateFor("This is *also sweet.*", EditorSelection.range(14, 20));
    const next = apply(state, computeWrapChange(state, "*", "*"));
    expect(next.doc.toString()).toBe("This is *also* sweet.");
    expect(next.selection.main).toMatchObject({ from: 15, to: 21 });
  });

  it("takes the italics off the start of a longer plain italic span", () => {
    const state = stateFor("This is *sweet also.*", EditorSelection.range(9, 14));
    const next = apply(state, computeWrapChange(state, "*", "*"));
    expect(next.doc.toString()).toBe("This is sweet *also.*");
    expect(next.selection.main).toMatchObject({ from: 8, to: 13 });
  });

  it("leaves an enclosing span written with underscores alone", () => {
    // `_` makes the same kind of node as `*`, with marks of the same
    // length. Going by length alone would delete the real `_` and write a
    // `*` in its place.
    const state = stateFor("This is _also sweet._", EditorSelection.range(14, 20));
    expect(apply(state, computeWrapChange(state, "*", "*")).doc.toString()).toBe("This is _also *sweet.*_");
  });

  it("takes the bold off the end of a longer bold span the same way", () => {
    const state = stateFor("This is **also sweet.**", EditorSelection.range(15, 21));
    expect(apply(state, computeWrapChange(state, "**", "**")).doc.toString()).toBe("This is **also** sweet.");
  });
});

describe("computeCodeChange", () => {
  it("wraps a selection on one line in backticks", () => {
    const state = stateFor("hello world", EditorSelection.range(0, 5));
    expect(apply(state, computeCodeChange(state)).doc.toString()).toBe("`hello` world");
  });

  it("writes empty backticks at a cursor", () => {
    const state = stateFor("hello", EditorSelection.single(5));
    expect(apply(state, computeCodeChange(state)).doc.toString()).toBe("hello``");
  });

  it("puts a selection over several lines in a fenced block", () => {
    const state = stateFor("first line\nsecond line\nthird line", EditorSelection.range(3, 16));
    expect(apply(state, computeCodeChange(state)).doc.toString()).toBe("```\nfirst line\nsecond line\n```\nthird line");
  });

  it("puts a selection over two paragraphs in a fenced block", () => {
    // An inline span cannot cross the blank line.
    const state = stateFor("first paragraph\n\nsecond paragraph", EditorSelection.range(0, 33));
    expect(apply(state, computeCodeChange(state)).doc.toString()).toBe("```\nfirst paragraph\n\nsecond paragraph\n```");
  });

  it("snaps a selection of parts of lines to whole lines, so the fence starts a line of its own", () => {
    const state = stateFor("abcdefgh\nijklmnop", EditorSelection.range(3, 12));
    expect(apply(state, computeCodeChange(state)).doc.toString()).toBe("```\nabcdefgh\nijklmnop\n```");
  });

  it("unwraps a selection on one line that is already code", () => {
    const state = stateFor("`already coded`", EditorSelection.range(1, 14));
    expect(apply(state, computeCodeChange(state)).doc.toString()).toBe("already coded");
  });
});

const views: EditorView[] = [];

afterEach(() => {
  for (const view of views.splice(0)) {
    view.destroy();
  }
});

function openMenu(
  doc: string,
  sel: SelectionRange,
  options: { copyText?: boolean; host?: EditorHost; readOnly?: boolean } = {},
): { view: EditorView; menu: HTMLElement } {
  const host = options.host ?? testHost();
  const view = new EditorView({
    state: EditorState.create({
      doc,
      selection: sel,
      extensions: [markdown({ base: markdownLanguage }), formatMenuExtension(host), EditorState.readOnly.of(options.readOnly === true)],
    }),
    parent: document.body,
  });
  views.push(view);
  openFormatMenu(view, 0, options.copyText);
  const menu = must(document.querySelector<HTMLElement>(".cm-live-format-menu"), "the menu");
  return { view, menu };
}

/** A panel's own rows, without those of a submenu inside it. */
function rowsOf(panel: Element): HTMLButtonElement[] {
  return Array.from(panel.children).filter((el): el is HTMLButtonElement => el.tagName === "BUTTON");
}

function rowNamed(panel: Element, label: string): HTMLButtonElement {
  const row = rowsOf(panel).find((b) => menuRowLabel(b) === label);
  if (!row) {
    throw new Error(`no row "${label}" in [${rowsOf(panel).map(menuRowLabel).join(", ")}]`);
  }
  return row;
}

function hover(row: Element): void {
  row.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
}

/** The submenu panel a branch row opened: a direct child of the row's own panel. */
function submenuOf(row: Element): HTMLElement | null {
  return (Array.from(row.parentElement!.children).find((el) => el.classList.contains("mica-doc-submenu")) as HTMLElement | undefined) ?? null;
}

describe("the format menu: Format Text and its submenus", () => {
  it("opens Insert callout with the five types, and wraps the cursor's line in the one clicked", () => {
    const { view, menu } = openMenu("risk", EditorSelection.cursor(2));
    hover(rowNamed(menu, "Insert callout"));
    const callouts = submenuOf(rowNamed(menu, "Insert callout"))!;
    expect(rowsOf(callouts).map(menuRowLabel)).toEqual(["Note", "Tip", "Important", "Warning", "Caution"]);
    rowNamed(callouts, "Warning").click();
    expect(view.state.doc.toString()).toBe("> [!WARNING]\n> risk");
    expect(document.querySelector(".cm-live-format-menu")).toBeNull();
  });

  it('is a "Format Text" row and an "Insert callout" row when the click was not on a selection', () => {
    const { menu } = openMenu("a", EditorSelection.cursor(0));
    expect(rowsOf(menu).map(menuRowLabel)).toEqual(["Format Text", "Insert callout"]);
    const row = rowNamed(menu, "Format Text");
    expect(row.getAttribute("aria-haspopup")).toBe("menu");
    expect(row.getAttribute("aria-expanded")).toBe("false");
    expect(submenuOf(row)).toBeNull();
    expect(menu.getAttribute("role")).toBe("menu");
  });

  it("leads with Copy text and a divider when the click was on a selection, and copies through the host", async () => {
    const host = testHost();
    const { view, menu } = openMenu("Some **bold** text", EditorSelection.range(5, 13), { copyText: true, host });
    expect(Array.from(menu.children).map((el) => (el.tagName === "BUTTON" ? menuRowLabel(el) : el.className))).toEqual([
      "Copy text",
      "mica-doc-menu-divider",
      "Format Text",
      "Insert callout",
    ]);
    rowNamed(menu, "Copy text").click();
    await Promise.resolve();
    await Promise.resolve();
    expect(host.writeClipboard).toHaveBeenCalledWith("**bold**", "<p><strong>bold</strong></p>");
    expect(document.querySelector(".cm-live-format-menu")).toBeNull();
    expect(view.state.doc.toString()).toBe("Some **bold** text");
  });

  it("draws the rows' icons from the host's own, as path data only", () => {
    const host = testHost({ icons: { formatText: "M1 1h2v2H1z", chevronRight: "M3 3h4v4H3z" } });
    const { menu } = openMenu("a", EditorSelection.cursor(0), { host });
    const row = rowNamed(menu, "Format Text");
    expect(row.querySelector(".mica-doc-menu-icon path")?.getAttribute("d")).toBe("M1 1h2v2H1z");
    expect(row.querySelector(".mica-doc-menu-chevron path")?.getAttribute("d")).toBe("M3 3h4v4H3z");
  });

  it("opens Format Text on hover with the everyday formatting", () => {
    const { menu } = openMenu("a", EditorSelection.cursor(0));
    const row = rowNamed(menu, "Format Text");
    hover(row);
    const sub = submenuOf(row)!;
    expect(row.getAttribute("aria-expanded")).toBe("true");
    expect(rowsOf(sub).map(menuRowLabel)).toEqual(["Normal text", "Heading", "Bold", "Italic", "Code", "Highlight", "Strikethrough", "List"]);
  });

  it("shows the shortcut hint on the three rows that have one", () => {
    const { menu } = openMenu("a", EditorSelection.cursor(0));
    hover(rowNamed(menu, "Format Text"));
    const sub = submenuOf(rowNamed(menu, "Format Text"))!;
    const hints = rowsOf(sub).map((b) => b.querySelector(".mica-doc-menu-hint")?.textContent ?? null);
    // The test page is not on a Mac, so the hint is the Ctrl form.
    expect(hints).toEqual([null, null, "Ctrl+B", "Ctrl+I", "Ctrl+E", null, null, null]);
  });

  it("opens Heading with Heading 1 to 5 and applies the level clicked", () => {
    const { view, menu } = openMenu("title", EditorSelection.cursor(2));
    hover(rowNamed(menu, "Format Text"));
    const sub = submenuOf(rowNamed(menu, "Format Text"))!;
    hover(rowNamed(sub, "Heading"));
    const headings = submenuOf(rowNamed(sub, "Heading"))!;
    expect(rowsOf(headings).map(menuRowLabel)).toEqual(["Heading 1", "Heading 2", "Heading 3", "Heading 4", "Heading 5"]);
    rowNamed(headings, "Heading 4").click();
    expect(view.state.doc.toString()).toBe("#### title");
    // A row that runs something closes the whole menu.
    expect(document.querySelector(".cm-live-format-menu")).toBeNull();
  });

  it("opens List and applies the kind clicked to the selected lines", () => {
    const { view, menu } = openMenu("a\nb", EditorSelection.range(0, 3));
    hover(rowNamed(menu, "Format Text"));
    const sub = submenuOf(rowNamed(menu, "Format Text"))!;
    hover(rowNamed(sub, "List"));
    const lists = submenuOf(rowNamed(sub, "List"))!;
    expect(rowsOf(lists).map(menuRowLabel)).toEqual(["Bulleted", "Numbered"]);
    rowNamed(lists, "Numbered").click();
    expect(view.state.doc.toString()).toBe("1. a\n2. b");
  });

  it("runs a plain action from the submenu and closes", () => {
    const { view, menu } = openMenu("alpha", EditorSelection.range(0, 5));
    hover(rowNamed(menu, "Format Text"));
    rowNamed(submenuOf(rowNamed(menu, "Format Text"))!, "Bold").click();
    expect(view.state.doc.toString()).toBe("**alpha**");
    expect(document.querySelector(".cm-live-format-menu")).toBeNull();
  });

  it("swaps one branch's submenu for another's on hover, and closes them over an ordinary row", () => {
    const { menu } = openMenu("a", EditorSelection.cursor(0));
    hover(rowNamed(menu, "Format Text"));
    const sub = submenuOf(rowNamed(menu, "Format Text"))!;
    hover(rowNamed(sub, "Heading"));
    expect(submenuOf(rowNamed(sub, "Heading"))).not.toBeNull();
    hover(rowNamed(sub, "List"));
    // One open submenu for each panel: List's took the place of Heading's.
    expect(sub.querySelectorAll(":scope > .mica-doc-submenu")).toHaveLength(1);
    expect(rowNamed(sub, "Heading").getAttribute("aria-expanded")).toBe("false");
    expect(rowNamed(sub, "List").getAttribute("aria-expanded")).toBe("true");
    hover(rowNamed(sub, "Bold"));
    expect(sub.querySelectorAll(":scope > .mica-doc-submenu")).toHaveLength(0);
    // Pointing inside a nested panel never closes its parent.
    expect(submenuOf(rowNamed(menu, "Format Text"))).toBe(sub);
  });

  it("keeps a submenu open when the hover that opened it is followed by a click", () => {
    // A pointer sends its hover and then its click. A click that toggled
    // would shut the submenu the hover had just opened.
    const { menu } = openMenu("a", EditorSelection.cursor(0));
    const row = rowNamed(menu, "Format Text");
    hover(row);
    row.click();
    expect(submenuOf(row)).not.toBeNull();
    expect(row.getAttribute("aria-expanded")).toBe("true");
    const sub = submenuOf(row)!;
    const heading = rowNamed(sub, "Heading");
    hover(heading);
    heading.click();
    expect(submenuOf(heading)).not.toBeNull();
    // A branch row runs nothing and leaves the menu open.
    expect(document.querySelector(".cm-live-format-menu")).not.toBeNull();
  });

  it("opens a submenu on a click alone, for a pointer that never hovers, and a second click keeps it open", () => {
    const { menu } = openMenu("a", EditorSelection.cursor(0));
    const row = rowNamed(menu, "Format Text");
    row.click();
    expect(submenuOf(row)).not.toBeNull();
    row.click();
    expect(submenuOf(row)).not.toBeNull();
  });

  it("closes every level on Escape", () => {
    const { menu } = openMenu("a", EditorSelection.cursor(0));
    hover(rowNamed(menu, "Format Text"));
    hover(rowNamed(submenuOf(rowNamed(menu, "Format Text"))!, "Heading"));
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(document.querySelector(".cm-live-format-menu")).toBeNull();
    expect(document.querySelector(".mica-doc-submenu")).toBeNull();
  });

  it("does not count a click inside a submenu as a click outside the menu", () => {
    const { menu } = openMenu("a", EditorSelection.cursor(0));
    hover(rowNamed(menu, "Format Text"));
    const sub = submenuOf(rowNamed(menu, "Format Text"))!;
    rowNamed(sub, "Heading").dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    expect(document.querySelector(".cm-live-format-menu")).not.toBeNull();
    document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    expect(document.querySelector(".cm-live-format-menu")).toBeNull();
  });

  it("closes when the document changes under it", () => {
    const { view } = openMenu("a", EditorSelection.cursor(0));
    view.dispatch({ changes: { from: 0, insert: "x" } });
    expect(document.querySelector(".cm-live-format-menu")).toBeNull();
  });

  it("opens in place of the browser's menu on a context click", () => {
    const view = new EditorView({
      state: EditorState.create({ doc: "alpha", extensions: [markdown({ base: markdownLanguage }), formatMenuExtension(testHost())] }),
      parent: document.body,
    });
    views.push(view);
    const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 1, clientY: 1 });
    view.contentDOM.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    const menu = must(document.querySelector(".cm-live-format-menu"), "the menu");
    // Nothing is selected, so there is no selection group.
    expect(rowsOf(menu).map(menuRowLabel)).toEqual(["Format Text", "Insert callout"]);
  });
});

describe("the format menu in a read-only editor", () => {
  it("offers Copy text alone on a selection, with no formatting and no divider", async () => {
    const host = testHost();
    const { view, menu } = openMenu("Some text", EditorSelection.range(0, 4), { copyText: true, host, readOnly: true });
    expect(Array.from(menu.children).map((el) => (el.tagName === "BUTTON" ? menuRowLabel(el) : el.className))).toEqual(["Copy text"]);
    rowNamed(menu, "Copy text").click();
    await Promise.resolve();
    await Promise.resolve();
    expect(host.writeClipboard).toHaveBeenCalledWith("Some", "<p>Some</p>");
    expect(view.state.doc.toString()).toBe("Some text");
  });

  it("does not open where the click was not on a selection, and leaves the browser's menu alone", () => {
    const view = new EditorView({
      state: EditorState.create({ doc: "alpha", extensions: [markdown({ base: markdownLanguage }), formatMenuExtension(testHost()), EditorState.readOnly.of(true)] }),
      parent: document.body,
    });
    views.push(view);
    expect(openFormatMenu(view, 0)).toBe(false);
    const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 1, clientY: 1 });
    view.contentDOM.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
    expect(document.querySelector(".cm-live-format-menu")).toBeNull();
  });

  it("ignores the formatting keys", () => {
    const view = new EditorView({
      state: EditorState.create({
        doc: "hello",
        selection: EditorSelection.range(0, 5),
        extensions: [markdown({ base: markdownLanguage }), formatShortcutsExtension, EditorState.readOnly.of(true)],
      }),
      parent: document.body,
    });
    views.push(view);
    for (const [key, keyCode] of [["b", 66], ["i", 73], ["e", 69]] as const) {
      runScopeHandlers(view, new KeyboardEvent("keydown", { key, code: `Key${key.toUpperCase()}`, keyCode, ctrlKey: true, bubbles: true, cancelable: true }), "editor");
    }
    expect(view.state.doc.toString()).toBe("hello");
  });
});

describe("the format menu: submenus at the window's edge", () => {
  it("opens a submenu to the left when it would run off the right edge, and keeps every level under it going left", () => {
    // The test page has no layout, so one is modelled: every panel is 200px
    // wide, the root menu sits at x 800 to 1000 of a window 1024px wide,
    // and a submenu sits at its parent's left plus its own `style.left`.
    // Format Text must open left (998 + 200 runs off the edge). Heading,
    // opened to the right of that panel, would fit, on top of the root
    // menu, so only the rule of keeping left sends it left too.
    function leftOf(el: HTMLElement): number {
      if (el.classList.contains("cm-live-format-menu")) {
        return 800;
      }
      return leftOf(el.parentElement!) + parseFloat(el.style.left || "0");
    }
    const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const left = leftOf(this);
      return { left, right: left + 200, top: 10, bottom: 200, width: 200, height: 190, x: left, y: 10, toJSON: () => ({}) } as DOMRect;
    });
    const clientWidth = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(200);
    const offsetWidth = vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(200);
    const width = vi.spyOn(window, "innerWidth", "get").mockReturnValue(1024);
    try {
      const { menu } = openMenu("a", EditorSelection.cursor(0));
      hover(rowNamed(menu, "Format Text"));
      const sub = must(menu.querySelector<HTMLElement>(":scope > .mica-doc-submenu"), "the submenu");
      expect(sub.dataset.opens).toBe("left");
      hover(rowNamed(sub, "Heading"));
      const headings = must(sub.querySelector<HTMLElement>(":scope > .mica-doc-submenu"), "the headings");
      // Not back to the right, on top of the panel it came from.
      expect(headings.dataset.opens).toBe("left");
    } finally {
      rect.mockRestore();
      clientWidth.mockRestore();
      offsetWidth.mockRestore();
      width.mockRestore();
    }
  });
});

describe("shortcutHint", () => {
  it("writes ⌘ on a Mac and Ctrl+ elsewhere", () => {
    expect(shortcutHint("Mod-b", true)).toBe("⌘B");
    expect(shortcutHint("Mod-e", false)).toBe("Ctrl+E");
  });
});

describe("the menus' contents", () => {
  it("has headings to level 5", () => {
    const heading = FORMAT_TEXT_MENU.find((node) => node.label === "Heading");
    expect(heading && "children" in heading && heading.children.map((child) => child.label)).toEqual([
      "Heading 1",
      "Heading 2",
      "Heading 3",
      "Heading 4",
      "Heading 5",
    ]);
  });

  it("has one callout row for each type", () => {
    expect(INSERT_CALLOUT_MENU.map((node) => node.label)).toEqual(["Note", "Tip", "Important", "Warning", "Caution"]);
  });
});

describe("formatShortcutsExtension", () => {
  function press(view: EditorView, key: string, keyCode: number): boolean {
    return runScopeHandlers(view, new KeyboardEvent("keydown", { key, code: `Key${key.toUpperCase()}`, keyCode, ctrlKey: true, bubbles: true, cancelable: true }), "editor");
  }

  it("binds bold, italic and code to their keys", () => {
    const view = new EditorView({
      state: EditorState.create({
        doc: "hello",
        selection: EditorSelection.range(0, 5),
        extensions: [markdown({ base: markdownLanguage }), formatShortcutsExtension],
      }),
      parent: document.body,
    });
    views.push(view);
    expect(press(view, "b", 66)).toBe(true);
    expect(view.state.doc.toString()).toBe("**hello**");
    expect(press(view, "b", 66)).toBe(true);
    expect(view.state.doc.toString()).toBe("hello");
    expect(press(view, "i", 73)).toBe(true);
    expect(view.state.doc.toString()).toBe("*hello*");
    expect(press(view, "i", 73)).toBe(true);
    expect(press(view, "e", 69)).toBe(true);
    expect(view.state.doc.toString()).toBe("`hello`");
    expect(press(view, "u", 85)).toBe(false);
  });
});

describe("shouldPreserveSelection", () => {
  const selection = { from: 5, to: 11, empty: false };

  it("keeps the selection on a right-click that lands inside it", () => {
    expect(shouldPreserveSelection(selection, 8, { button: 2, ctrlKey: false }, false)).toBe(true);
    expect(shouldPreserveSelection(selection, 8, { button: 2, ctrlKey: false }, true)).toBe(true);
  });

  it("keeps the selection on a Ctrl-click on a Mac that lands inside it", () => {
    expect(shouldPreserveSelection(selection, 8, { button: 0, ctrlKey: true }, true)).toBe(true);
  });

  it("does not keep it on a Ctrl-click elsewhere, which adds a cursor", () => {
    expect(shouldPreserveSelection(selection, 8, { button: 0, ctrlKey: true }, false)).toBe(false);
  });

  it("keeps the selection at its very edges", () => {
    expect(shouldPreserveSelection(selection, 5, { button: 2, ctrlKey: false }, false)).toBe(true);
    expect(shouldPreserveSelection(selection, 11, { button: 2, ctrlKey: false }, false)).toBe(true);
  });

  it("does not keep it on a plain click", () => {
    expect(shouldPreserveSelection(selection, 8, { button: 0, ctrlKey: false }, false)).toBe(false);
  });

  it("does not keep it on a context click outside the selection", () => {
    expect(shouldPreserveSelection(selection, 20, { button: 2, ctrlKey: false }, false)).toBe(false);
  });

  it("keeps nothing when there is no selection", () => {
    const empty = { from: 8, to: 8, empty: true };
    expect(shouldPreserveSelection(empty, 8, { button: 2, ctrlKey: false }, false)).toBe(false);
  });
});
