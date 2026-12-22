// SPDX-License-Identifier: MIT
// @vitest-environment jsdom
/**
 * The editor on a page that enforces Trusted Types. The one string the
 * package parses as markup is the renderer's HTML for a table cell, and it
 * goes in through one policy of the package's own, which passes nothing
 * else. The editor library itself asks for nothing.
 *
 * The test DOM has no Trusted Types, so the page is a stand-in
 * (`support/trustedTypesPage.ts`). Each case loads the package anew, because
 * the policy is made once for the life of a page.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { at, must } from "./support/at.js";
import { testHost } from "./support/host.js";
import "./support/layout.js";
import { enforceTrustedTypes, type EnforcedPage } from "./support/trustedTypesPage.js";

const NAME = "micadocs-editor";
/** The renderer's policy: a cell's math goes through the renderer's sanitizer. */
const RENDER = "micadocs-render";

const DOC = [
  "# Plan",
  "",
  "Some **bold** text, a [link](https://example.com/a) and `code`.",
  "",
  "| Name | Note |",
  "| --- | --- |",
  "| **Mira** | a [link](https://example.com/b) and `code` |",
  "| <b onclick=alert(1)>Tomas</b> | $a^2$ and <img src=x onerror=alert(2)> |",
  "",
  "- [ ] a task",
  "",
  "```js",
  "const x = 1;",
  "```",
  "",
].join("\n");

type Editor = typeof import("../src/index.js");

interface Mounted {
  editor: Editor;
  view: import("@codemirror/view").EditorView;
}

let page: EnforcedPage | null = null;
const cleanup: (() => void)[] = [];

afterEach(() => {
  for (const step of cleanup.splice(0)) step();
  page?.restore();
  page = null;
  document.body.replaceChildren();
});

/** The whole editor, loaded as a page that has just opened loads it, with every slot filled. */
async function mount(doc = DOC): Promise<Mounted> {
  vi.resetModules();
  const editor = await import("../src/index.js");
  const { EditorState } = await import("@codemirror/state");
  const { EditorView } = await import("@codemirror/view");
  const { ensureSyntaxTree } = await import("@codemirror/language");
  const host = testHost();
  const view = new EditorView({
    parent: document.body.appendChild(document.createElement("div")),
    state: EditorState.create({
      doc,
      extensions: [
        editor.micaEditor({
          host,
          blocks: editor.blockPreviews({ host }),
          tables: editor.tableEditing({ host }),
          review: editor.reviewLayer({ host: { isOwnThread: () => true } }),
        }),
      ],
    }),
  });
  ensureSyntaxTree(view.state, view.state.doc.length, 5000);
  view.dispatch({});
  cleanup.push(() => view.destroy());
  return { editor, view };
}

function cellEl(view: Mounted["view"], row: number, col: number): HTMLElement {
  return must(view.dom.querySelector<HTMLElement>(`.cm-table [data-row="${row}"][data-col="${col}"]`), `cell ${row}:${col}`);
}

/** What the cells of the drawn table hold, as markup. */
function cells(view: Mounted["view"]): string[] {
  return Array.from(view.dom.querySelectorAll<HTMLElement>(".cm-table th, .cm-table td")).map((cell) => cell.innerHTML);
}

describe("on a page that enforces Trusted Types and lists the package's policy", () => {
  it("draws a table's cells through one policy of its own, and hands no plain string to a parser", async () => {
    page = enforceTrustedTypes({ allow: [NAME, RENDER] });
    const { view } = await mount();
    expect(cellEl(view, 1, 0).querySelector("strong")?.textContent).toBe("Mira");
    expect(cellEl(view, 1, 1).querySelector("a")?.textContent).toBe("link");
    // A tag typed in a cell is text: the renderer escaped it, and the policy passed what the renderer wrote.
    expect(cellEl(view, 2, 0).querySelector("b")).toBeNull();
    expect(cellEl(view, 2, 0).textContent).toBe("<b onclick=alert(1)>Tomas</b>");
    expect(cellEl(view, 2, 1).querySelector("img")).toBeNull();
    expect(page.created.filter((name) => name === NAME)).toEqual([NAME]);
    expect(page.refusedNames).toEqual([]);
    expect(page.plain).toEqual([]);
  });

  it("draws the cells a page without Trusted Types draws", async () => {
    const plain = cells((await mount()).view);
    expect(plain.length).toBe(6);
    for (const step of cleanup.splice(0)) step();
    page = enforceTrustedTypes({ allow: [NAME, RENDER] });
    expect(cells((await mount()).view)).toEqual(plain);
  });

  it("passes only the renderer's HTML for a cell, and refuses everything else", async () => {
    page = enforceTrustedTypes({ allow: [NAME, RENDER] });
    const { editor, view } = await mount();
    const mine = page.passed.filter((entry) => entry.policy === NAME);
    expect(mine.length).toBe(6);
    // Each is a rendered table of one cell, as the renderer writes it for that cell's text.
    const texts = view.state.field(editor.tableStateField).tables.flatMap((table) => table.rows.flat().map((cell) => view.state.sliceDoc(cell.innerFrom, cell.innerTo)));
    const { renderMarkdown } = await import("@micadocs/render");
    const expected = texts.map((text) => renderMarkdown(`| ${text} |\n| --- |`, { markers: "placeholder", math: true }).html.replace(/[0-9a-f]{32}/g, "KEY"));
    expect(mine.map((entry) => entry.input.replace(/[0-9a-f]{32}/g, "KEY"))).toEqual(expected);

    const rules = must(page.rules.get(NAME), "the policy's rules");
    expect(() => rules.createHTML!(at(mine, 0).input)).toThrow(TypeError);
    expect(() => rules.createHTML!("<img src=x onerror=alert(1)>")).toThrow(TypeError);
    expect(() => rules.createHTML!("")).toThrow(TypeError);
    expect(rules.createScript).toBeUndefined();
    expect(rules.createScriptURL).toBeUndefined();
  });

  it("needs nothing for the rest of the editor: typing, a cell's editor, the menus, the link editor and the block previews", async () => {
    page = enforceTrustedTypes({ allow: [NAME, RENDER] });
    const { editor, view } = await mount();
    // Typing in the text, then in a cell.
    view.dispatch({ changes: { from: view.state.doc.toString().indexOf("Some"), insert: "New words. " }, userEvent: "input.type" });
    const cell = at(at(at(view.state.field(editor.tableStateField).tables, 0).rows, 1), 0);
    view.dispatch({ selection: { anchor: cell.innerTo }, userEvent: "select.pointer" });
    const cellDom = must(view.dom.querySelector<HTMLElement>(".cm-table-cell-editor"), "the cell's editor");
    const { EditorView } = await import("@codemirror/view");
    const cellView = must(EditorView.findFromDOM(cellDom));
    cellView.dispatch({ changes: { from: cellView.state.doc.length, insert: " X" }, userEvent: "input.type" });
    expect(view.state.doc.toString()).toContain("| **Mira** X |");
    // Leaving the cell draws it again, through the policy.
    view.dispatch({ selection: { anchor: 0 } });
    expect(cellEl(view, 1, 0).textContent).toBe("Mira X");
    // The menus and the link editor.
    expect(editor.openFormatMenu(view, 2, true)).toBe(true);
    must(view.dom.querySelector(".cm-live-format-menu"), "the format menu");
    view.dispatch({ selection: { anchor: 2, head: 6 } });
    expect(editor.openLinkEditor(view)).toBe(true);
    must(view.dom.querySelector(".cm-live-link-tooltip"), "the link editor");
    editor.insertTable(view);
    // The math in a cell is typeset once the typesetter has loaded, through the renderer's sanitizer and its policy.
    const { loadKatex } = await import("@micadocs/render");
    await loadKatex();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(cellEl(view, 2, 1).querySelector(".katex")).not.toBeNull();
    expect(page.plain).toEqual([]);
    expect(page.refusedNames).toEqual([]);
    expect([...page.created].sort()).toEqual([NAME, RENDER]);
  });
});

describe("on a page that enforces Trusted Types and does not list the package's policy", () => {
  it("asks for its policy once, then hands the page's default policy the plain string", async () => {
    page = enforceTrustedTypes({ allow: [RENDER, "default"] });
    const seen: string[] = [];
    (window as unknown as { trustedTypes: { createPolicy(name: string, rules: object): unknown } }).trustedTypes.createPolicy("default", {
      createHTML: (input: string, _type: string, sink: string) => {
        seen.push(sink);
        return input;
      },
    });
    const { view } = await mount();
    expect(cellEl(view, 1, 0).querySelector("strong")?.textContent).toBe("Mira");
    expect(page.refusedNames).toEqual([NAME]);
    expect(new Set(seen)).toEqual(new Set(["Element innerHTML"]));
    expect(page.plain.length).toBe(6);
  });
});
