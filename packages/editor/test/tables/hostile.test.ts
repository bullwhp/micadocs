// SPDX-License-Identifier: MIT
// @vitest-environment jsdom
/**
 * Hostile input, through tables edited as tables. A document can come from
 * anyone. Whatever a cell, a link, a marker or a delimiter row says, what
 * the table widget puts in the page is inert: a cell's HTML is the
 * renderer's and nothing else's, and no text an author wrote reaches an
 * attribute or a style by another way.
 */
import { history } from "@codemirror/commands";
import { ensureSyntaxTree } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { anchorPlaceholder, mintAnchorKey } from "@micadocs/render";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { micaEditor, reviewLayer, tableEditing, tableStateField, type TableEditingOptions } from "../../src/index.js";
import { at, must } from "../support/at.js";
import { testHost, type TestHost } from "../support/host.js";
import "../support/layout.js";

const pwned = () => (globalThis as unknown as { __pwned?: unknown }).__pwned;

const SCRIPTED = [
  '<img src=x onerror="globalThis.__pwned=1">',
  "<script>globalThis.__pwned=1</script>",
  '<a href="javascript:globalThis.__pwned=1">go</a>',
  '<iframe srcdoc="<script>parent.__pwned=1</script>"></iframe>',
  '<svg onload="globalThis.__pwned=1"><use href="//evil.example/x.svg#a"/></svg>',
  '<b style="background:url(//evil.example/pixel)" onmouseover="globalThis.__pwned=1">bold</b>',
  "<style>*{background:url(//evil.example/pixel)}</style>",
];
const LINKS = ["[go](javascript:globalThis.__pwned=1)", "[data](data:text/html,<script>globalThis.__pwned=1</script>)", "[v](vbscript:x)", "![pixel](https://evil.example/pixel.png)", "<javascript:globalThis.__pwned=1>"];
/** A key an author could only guess: no render uses it. */
const TYPED_KEY = mintAnchorKey();
const MARKERS = [
  // Shaped like a marker, with markup where the token goes.
  '<!--mica:c:"><img src=x onerror=globalThis.__pwned=1>-->text<!--/mica:c:"><img src=x onerror=globalThis.__pwned=1>-->',
  "<!--mica:c:abc def-->text<!--/mica:c:abc def-->",
  // A placeholder an author typed, as the renderer would write one, and one with markup for a token.
  `${anchorPlaceholder(TYPED_KEY, "c", "open", "abcdef12")}text${anchorPlaceholder(TYPED_KEY, "c", "close", "abcdef12")}`,
  '␞mica-anchor:c:o:"><img src=x onerror=globalThis.__pwned=1>␞text␞mica-anchor:c:x:"><img src=x onerror=globalThis.__pwned=1>␞',
  // A real marker pair beside the rest.
  "<!--mica:c:q7Lw2RtY9pXa-->real<!--/mica:c:q7Lw2RtY9pXa-->",
];

/** One table with a hostile text in each cell of its second column. */
function tableOf(texts: string[]): string {
  // A cell is one line, and a pipe inside it is escaped, as an editor would have written it.
  const rows = texts.map((text, i) => `| ${i + 1} | ${text.replace(/\|/g, "\\|")} |`);
  return ["| # | Text |", "| --- | --- |", ...rows].join("\n");
}

const views: EditorView[] = [];
beforeEach(() => {
  delete (globalThis as unknown as { __pwned?: unknown }).__pwned;
});
afterEach(() => {
  for (const view of views.splice(0)) {
    view.destroy();
    view.dom.parentElement?.remove();
  }
  vi.restoreAllMocks();
});

function mount(doc: string, options: { host?: TestHost; tables?: Partial<TableEditingOptions>; editable?: boolean } = {}): { view: EditorView; host: TestHost } {
  const host = options.host ?? testHost();
  const parent = document.body.appendChild(document.createElement("div"));
  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc,
      extensions: [
        history(),
        micaEditor({
          host,
          editable: options.editable,
          tables: tableEditing({ host, ...options.tables }),
          review: reviewLayer({ host: { isOwnThread: () => true } }),
        }),
      ],
    }),
  });
  ensureSyntaxTree(view.state, view.state.doc.length, 5000);
  view.dispatch({});
  views.push(view);
  return { view, host };
}

const TOKEN_RE = /^[A-Za-z0-9_-]{6,32}$/;
/** The only styles the widget writes: places and sizes in whole pixels. */
const STYLE_RE = /^(?:(?:left|top|width|height|margin-left|padding-left): -?\d+px;\s*)*$/;

/** Every way an element of a table widget could still do something, checked element by element. */
function expectInert(root: Element): void {
  const refused = ["script", "iframe", "image", "object", "embed", "foreignobject", "use", "form", "link", "meta", "base", "video", "audio", "style", "animate", "set"];
  for (const el of [root, ...Array.from(root.querySelectorAll("*"))]) {
    const name = el.localName.toLowerCase();
    // The editor of a cell puts an empty, addressless image beside an inline widget, for the cursor.
    if (name === "img" && el.className === "cm-widgetBuffer" && !el.hasAttribute("src")) continue;
    expect(refused, `<${name}>`).not.toContain(name);
    expect(name, "an image never loads from an address a document names").not.toBe("img");
    if (name === "input") {
      // The one input is a cell's checkbox.
      expect(el.getAttribute("type")).toBe("checkbox");
    }
    for (const attr of Array.from(el.attributes)) {
      const attrName = attr.name.toLowerCase();
      const value = attr.value;
      expect(attrName.startsWith("on"), `${name} keeps ${attr.name}`).toBe(false);
      expect(["src", "srcdoc", "srcset", "action", "formaction", "xlink:href", "background", "poster"], `${name} keeps ${attr.name}`).not.toContain(attrName);
      // The live preview in the editor of a cell keeps a link's address as
      // written in a data attribute and the tooltip of a span. Neither does
      // anything by itself: a click on the span goes through the navigation
      // policy, and the tests below hold that the host is never called for
      // such an address.
      const previewAddress = (attrName === "data-href" || attrName === "title") && name === "span" && !!el.closest(".cm-table-cell-editor");
      if (!previewAddress) {
        expect(value.toLowerCase(), `${name} ${attr.name}`).not.toMatch(/javascript:|vbscript:|data:text|evil\.example|expression\(|url\(/);
      }
      if (attrName === "href") expect(value).toMatch(/^(#|https:\/\/[a-z.]+\/[\w/.-]*)$/);
      // Outside the editor of a cell, which styles its own cursor and content, the widget's styles are a closed set.
      if (attrName === "style" && !el.closest(".cm-table-cell-editor")) expect(value, `${name} style`).toMatch(STYLE_RE);
      if (attrName === "data-anchor-token") expect(value).toMatch(TOKEN_RE);
      if (attrName === "data-row" || attrName === "data-col") expect(value).toMatch(/^\d+$/);
    }
  }
}

function widgets(view: EditorView): HTMLElement[] {
  return Array.from(view.dom.querySelectorAll<HTMLElement>(".cm-table-widget"));
}

/** Press, click and context-click everything in every table, as a person poking at a hostile document might. */
function pokeEverything(view: EditorView): void {
  for (const widget of widgets(view)) {
    for (const el of Array.from(widget.querySelectorAll<HTMLElement>("a, button, input, mark, th, td"))) {
      if (!el.isConnected) continue;
      for (const type of ["mousedown", "mouseup", "click", "contextmenu"]) {
        el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, button: type === "contextmenu" ? 2 : 0 }));
      }
    }
  }
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
}

describe("raw HTML in a cell", () => {
  const doc = `Intro\n\n${tableOf(SCRIPTED)}\n\nOutro\n`;

  it("is drawn as the text it is: no element an author wrote exists in the table", () => {
    const { view } = mount(doc);
    expect(widgets(view)).toHaveLength(1);
    expectInert(must(widgets(view)[0]));
    const cells = Array.from(view.dom.querySelectorAll<HTMLElement>('.cm-table td[data-col="1"]'));
    expect(cells).toHaveLength(SCRIPTED.length);
    cells.forEach((cell, i) => {
      // Nothing but text, and all of the source's text.
      expect(cell.children).toHaveLength(0);
      expect(cell.textContent).toBe(at(SCRIPTED, i));
    });
    expect(pwned()).toBeUndefined();
  });

  it("stays inert in the editor of a cell, and through every press and click", () => {
    const { view, host } = mount(doc);
    SCRIPTED.forEach((_, i) => {
      const cell = must(view.dom.querySelector<HTMLElement>(`.cm-table [data-row="${i + 1}"][data-col="1"]`));
      cell.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }));
      expect(must(view.dom.querySelector(".cm-table-cell-editor")).textContent).toContain(at(SCRIPTED, i));
      expectInert(must(widgets(view)[0]));
    });
    pokeEverything(view);
    expectInert(must(widgets(view)[0]));
    expect(pwned()).toBeUndefined();
    expect(host.openLink).not.toHaveBeenCalled();
  });

  it("stays inert in a read-only editor", () => {
    const { view, host } = mount(doc, { editable: false });
    pokeEverything(view);
    expectInert(must(widgets(view)[0]));
    expect(view.dom.querySelector(".cm-table-cell-editor")).toBeNull();
    expect(pwned()).toBeUndefined();
    expect(host.openLink).not.toHaveBeenCalled();
  });
});

describe("a link or an image with a hostile address", () => {
  const doc = `Intro\n\n${tableOf([...LINKS, "[fine](https://example.org/page)"])}\n\nOutro\n`;

  it("gets no address in the page: a refused link is the inert #, and an image is its alt text", () => {
    const { view } = mount(doc, { editable: false });
    const widget = must(widgets(view)[0]);
    expectInert(widget);
    const hrefs = Array.from(widget.querySelectorAll("a")).map((a) => a.getAttribute("href"));
    expect(hrefs.filter((href) => href !== "#")).toEqual(["https://example.org/page"]);
    expect(widget.querySelector("img")).toBeNull();
    expect(widget.textContent).toContain("pixel");
  });

  it("is never followed: a click reaches the host only for an address the navigation policy allows", () => {
    const { view, host } = mount(doc, { editable: false });
    for (const link of Array.from(view.dom.querySelectorAll<HTMLElement>(".cm-table a"))) {
      const click = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
      link.dispatchEvent(click);
      // The page never follows a link itself.
      expect(click.defaultPrevented).toBe(true);
    }
    expect(host.openLink.mock.calls).toEqual([["https://example.org/page"]]);
    expect(pwned()).toBeUndefined();
  });

  it("is not followed from the editor of a cell either", () => {
    const { view, host } = mount(doc);
    LINKS.forEach((_, i) => {
      const cell = must(view.dom.querySelector<HTMLElement>(`.cm-table [data-row="${i + 1}"][data-col="1"]`));
      cell.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }));
      const editor = must(view.dom.querySelector<HTMLElement>(".cm-table-cell-editor"));
      for (const el of Array.from(editor.querySelectorAll<HTMLElement>("*"))) {
        el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }));
        el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
      }
      expectInert(must(widgets(view)[0]));
    });
    expect(host.openLink).not.toHaveBeenCalled();
    expect(pwned()).toBeUndefined();
  });

  it("is escaped when it is the host's own answer that carries markup", () => {
    const hostile = '"><img src=x onerror=globalThis.__pwned=1>';
    const openDocument = vi.fn();
    const host = testHost({ links: () => ({ status: "resolved", docId: hostile, fragment: hostile }), openDocument });
    const { view } = mount(`Intro\n\n${tableOf(["[[Plan]]", "[notes](notes/plan.md)"])}\n\nOutro\n`, { host, editable: false });
    const widget = must(widgets(view)[0]);
    expect(widget.querySelector("img")).toBeNull();
    for (const el of Array.from(widget.querySelectorAll("*"))) {
      for (const attr of Array.from(el.attributes)) {
        expect(attr.name.startsWith("on")).toBe(false);
      }
    }
    // The answer stays what the host said, as text in one attribute, and a fragment that is not one is dropped.
    const chip = must(widget.querySelector(".doc-chip-reading"), "a document link");
    expect(chip.getAttribute("data-doc-id")).toBe(hostile);
    expect(chip.hasAttribute("data-doc-fragment")).toBe(false);
    expect(chip.getAttribute("href")).toBe("#");
    expect(pwned()).toBeUndefined();
  });
});

describe("a marker with markup in its token", () => {
  const doc = `Intro\n\n${tableOf(MARKERS)}\n\nOutro\n`;

  it("writes nothing into the page but text, and a token only where it has matched the token pattern", () => {
    const { view } = mount(doc);
    const table = at(view.state.field(tableStateField).tables, 0);
    // Whether such a table is drawn or shown as pipe text, nothing in the editor is live.
    expect(view.dom.querySelector("img:not(.cm-widgetBuffer), script, iframe")).toBeNull();
    for (const widget of widgets(view)) {
      expectInert(widget);
      for (const el of Array.from(widget.querySelectorAll("[data-anchor-token]"))) {
        expect(el.getAttribute("data-anchor-token")).toMatch(TOKEN_RE);
      }
    }
    expect(["markers", null]).toContain(table.raw);
    expect(pwned()).toBeUndefined();
  });

  it("is drawn as text in a cell of its own, with the real comment beside it still a highlight", () => {
    const { view } = mount(`Intro\n\n${tableOf([at(MARKERS, 0), at(MARKERS, 3), at(MARKERS, 4)])}\n\nOutro\n`);
    const widget = must(widgets(view)[0], "a drawn table");
    expectInert(widget);
    const marks = Array.from(widget.querySelectorAll("mark.comment-anchor-reading"));
    expect(marks.map((mark) => mark.textContent)).toEqual(["real"]);
    expect(marks[0]?.getAttribute("data-anchor-token")).toBe("q7Lw2RtY9pXa");
    // The first cell's comment-shaped text is not a marker, so its markup is plain text.
    expect(must(widget.querySelector('[data-row="1"][data-col="1"]')).children).toHaveLength(0);
    pokeEverything(view);
    expectInert(widget);
    expect(pwned()).toBeUndefined();
  });

  it("leaves a placeholder an author typed as text, and draws no anchor for it", () => {
    const { view } = mount(`Intro\n\n${tableOf([at(MARKERS, 2)])}\n\nOutro\n`);
    const widget = must(widgets(view)[0]);
    expectInert(widget);
    const cell = must(widget.querySelector('[data-row="1"][data-col="1"]'));
    expect(cell.textContent).toBe(at(MARKERS, 2));
    expect(cell.querySelector("mark, ins, del")).toBeNull();
  });
});

describe("a column width spec with CSS in it", () => {
  /** Give the editor a text column to measure, and wait for it to measure. */
  async function measured(view: EditorView, width = 720): Promise<void> {
    Object.defineProperty(view.contentDOM, "clientWidth", { configurable: true, value: width });
    view.requestMeasure();
    for (let i = 0; i < 3; i++) {
      await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
    }
  }

  it("is not a delimiter row, so there is no table and nothing of it reaches a style", async () => {
    const hostile = [
      "| A | B |\n| ---;background:url(https://evil.example/pixel) | --- |\n| 1 | 2 |",
      '| A | B |\n| --- " style="position:fixed;inset:0 | --- |\n| 1 | 2 |',
      "| A | B |\n| ---expression(alert(1)) | :--- |\n| 1 | 2 |",
      "| A | B |\n| 100% | 5000px |\n| 1 | 2 |",
    ];
    for (const table of hostile) {
      const { view } = mount(`Intro\n\n${table}\n\nOutro\n`);
      await measured(view);
      expect(view.state.field(tableStateField).tables).toHaveLength(0);
      expect(widgets(view)).toHaveLength(0);
      for (const el of Array.from(view.contentDOM.querySelectorAll("*"))) {
        expect(el.getAttribute("style") ?? "", el.localName).not.toMatch(/url\(|expression|position|inset|evil/);
      }
    }
  });

  it("reaches a style only as whole pixels worked out from the counts of dashes", async () => {
    const sized = `| A | B |\n| ${"-".repeat(48)} | :${"-".repeat(22)}: |\n| ${SCRIPTED[5]} | "; background:url(//evil.example/pixel) |`;
    const { view } = mount(`Intro\n\n${sized}\n\nOutro\n`);
    await measured(view);
    const widget = must(widgets(view)[0]);
    const table = must(widget.querySelector<HTMLElement>("table.cm-table"));
    expect(at(view.state.field(tableStateField).tables, 0).widthUnits).toEqual([48, 24]);
    expect(table.classList.contains("cm-table-sized")).toBe(true);
    const cols = Array.from(table.querySelectorAll<HTMLElement>("colgroup col"));
    const widths = cols.map((col) => Number(must(/^width: (\d+)px;$/.exec(col.getAttribute("style") ?? ""), "a width in whole pixels")[1]));
    // Two thirds and one third of the text column, whatever the editor's own padding left of it.
    expect(widths).toHaveLength(2);
    expect(at(widths, 0) / at(widths, 1)).toBeCloseTo(2, 1);
    const total = Number(must(/^width: (\d+)px;$/.exec(table.getAttribute("style") ?? ""), "a width in whole pixels")[1]);
    expect(Math.abs(total - (at(widths, 0) + at(widths, 1)))).toBeLessThanOrEqual(1);
    expect(total).toBeGreaterThan(600);
    expect(total).toBeLessThanOrEqual(720);
    for (const col of cols) {
      expect(Array.from(col.attributes).map((attr) => attr.name)).toEqual(["style"]);
    }
    expectInert(widget);
    expect(pwned()).toBeUndefined();
  });

  it("puts an alignment on a cell only as one of two fixed classes", () => {
    const { view } = mount("Intro\n\n| A | B | C |\n| :--- | :---: | ---: |\n| 1 | 2 | 3 |\n\nOutro\n");
    const classes = Array.from(view.dom.querySelectorAll(".cm-table tbody td")).map((cell) => cell.className);
    expect(classes).toEqual(["", "cm-table-align-center", "cm-table-align-right"]);
    for (const cell of Array.from(view.dom.querySelectorAll(".cm-table th, .cm-table td"))) {
      expect(cell.hasAttribute("style")).toBe(false);
      expect(cell.hasAttribute("align")).toBe(false);
    }
  });
});

describe("everything at once", () => {
  it("draws two hostile tables, lets every cell be opened and edited, and nothing runs", () => {
    // Both tables are short, so that both are inside what an editor with no layout draws.
    const doc = `Intro\n\n${tableOf([at(SCRIPTED, 0), at(SCRIPTED, 1), at(LINKS, 0)])}\n\nBetween.\n\n${tableOf([at(MARKERS, 0), at(MARKERS, 4), at(SCRIPTED, 2)])}\n\nOutro\n`;
    const { view, host } = mount(doc);
    expect(view.state.field(tableStateField).tables.map((t) => t.raw)).toEqual([null, null]);
    expect(widgets(view)).toHaveLength(2);
    pokeEverything(view);
    for (const cell of Array.from(view.dom.querySelectorAll<HTMLElement>(".cm-table td"))) {
      if (!cell.isConnected) continue;
      cell.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }));
      const dom = view.dom.querySelector<HTMLElement>(".cm-table-cell-editor");
      const editor = dom ? EditorView.findFromDOM(dom) : null;
      if (editor) {
        editor.dispatch({ changes: { from: editor.state.doc.length, insert: " <b onclick=globalThis.__pwned=1>x</b>" }, userEvent: "input.paste" });
      }
    }
    for (const widget of widgets(view)) {
      expectInert(widget);
    }
    expect(view.dom.querySelector("script, iframe, img:not(.cm-widgetBuffer)")).toBeNull();
    expect(pwned()).toBeUndefined();
    for (const [url] of host.openLink.mock.calls) {
      expect(url).toMatch(/^https:\/\/example\.org\//);
    }
  });
});
