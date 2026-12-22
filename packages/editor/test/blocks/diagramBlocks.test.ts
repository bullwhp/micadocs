// SPDX-License-Identifier: MIT
// @vitest-environment jsdom
/**
 * Diagram fences in the editor: which fences are drawn, over which range,
 * when the source shows instead, and that nothing here changes the document.
 * The mounted cases draw through the diagrams package, with one renderer's
 * raw output replaced where a real one needs layout.
 */
import { ensureSyntaxTree } from "@codemirror/language";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { Compartment, EditorSelection, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { DARK_DIAGRAM_THEME, LIGHT_DIAGRAM_THEME, clearDiagramCache, loadDiagramRenderer, type DiagramTheme } from "@micadocs/diagrams";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  computeDiagramDecorations,
  diagramBlocks,
  diagramFenceBlocks,
  diagramSourceField,
  indentColumns,
  setDiagramTheme,
  toggleDiagramSource,
} from "../../src/blocks/diagramBlocks.js";
import { blockHostFacet, type BlockHost } from "../../src/blocks/host.js";
import { at, must } from "../support/at.js";

const FENCE = "```mermaid\nflowchart LR\n  A --> B\n```";
const SVG_NS = "http://www.w3.org/2000/svg";

function stateFor(doc: string, selection = 0) {
  const state = EditorState.create({
    doc,
    selection: EditorSelection.cursor(selection),
    extensions: [markdown({ base: markdownLanguage }), diagramBlocks()],
  });
  ensureSyntaxTree(state, state.doc.length, 5000);
  return state;
}

function widgets(state: EditorState) {
  const out: Array<{ from: number; to: number; kind: string }> = [];
  computeDiagramDecorations(state).between(0, state.doc.length, (from, to, deco) => {
    if (deco.spec.widget) {
      out.push({ from, to, kind: (deco.spec.widget as { kind: string }).kind });
    }
  });
  return out;
}

describe("diagram fences in the editor", () => {
  it("draws a closed mermaid fence over its whole lines", () => {
    const doc = `Intro\n\n${FENCE}\n\nAfter`;
    const from = doc.indexOf("```mermaid");
    // Through the closing line's break, so no empty line is left under the drawing.
    expect(widgets(stateFor(doc))).toEqual([{ from, to: from + FENCE.length + 1, kind: "block" }]);
  });

  it("draws a chart fence, by either spelling, and a wireframe fence", () => {
    const doc = '```vega-lite\n{"mark": "bar"}\n```\n\n```vegalite\n{"mark": "line"}\n```\n\n```wirelith\nscreen "Sign in"\n```\n';
    expect(diagramFenceBlocks(stateFor(doc, doc.length)).map((block) => block.lang)).toEqual(["vega-lite", "vega-lite", "wirelith"]);
    expect(widgets(stateFor(doc, doc.length)).map((widget) => widget.kind)).toEqual(["block", "block", "block"]);
  });

  it("shows the source, with a preview after it, while the caret is inside", () => {
    const doc = `Intro\n\n${FENCE}\n\nAfter`;
    const inside = doc.indexOf("A --> B");
    const end = doc.indexOf("```", inside);
    expect(widgets(stateFor(doc, inside))).toEqual([{ from: end + 3, to: end + 3, kind: "preview" }]);
  });

  it("the Source toggle shows the source until toggled back, and follows the fence as text moves", () => {
    let state = stateFor(`Intro\n\n${FENCE}\n`);
    const from = state.doc.toString().indexOf("```mermaid");
    state = state.update({ effects: toggleDiagramSource.of(from) }).state;
    expect(widgets(state).map((w) => w.kind)).toEqual(["preview"]);
    state = state.update({ changes: { from: 0, insert: "More text\n\n" } }).state;
    ensureSyntaxTree(state, state.doc.length, 5000);
    const moved = state.doc.toString().indexOf("```mermaid");
    expect(state.field(diagramSourceField)).toEqual([moved]);
    expect(widgets(state).map((w) => w.kind)).toEqual(["preview"]);
    state = state.update({ effects: toggleDiagramSource.of(moved) }).state;
    expect(widgets(state).map((w) => w.kind)).toEqual(["block"]);
  });

  it("leaves every other fence alone: other languages and unterminated fences", () => {
    expect(widgets(stateFor("```js\nconst x = 1\n```\n"))).toEqual([]);
    expect(widgets(stateFor("```vega\n{}\n```\n"))).toEqual([]);
    expect(widgets(stateFor("```mermaid\nflowchart LR\n  A --> B\n"))).toEqual([]);
  });

  it("draws a fence that opens on a list marker's line from the fence's own start, so the bullet stays", () => {
    const doc = "- ```mermaid\n  flowchart LR\n  ```\n";
    const state = stateFor(doc);
    expect(widgets(state)).toEqual([{ from: 2, to: doc.length, kind: "block" }]);
    expect(diagramFenceBlocks(state)).toMatchObject([{ replaceFrom: 2, lineFrom: 0, indent: 2, quoteDepth: 0 }]);
    const ordered = stateFor("1. ```mermaid\n   flowchart LR\n   ```\n");
    expect(diagramFenceBlocks(ordered)).toMatchObject([{ replaceFrom: 3, indent: 3 }]);
  });

  it("draws a quoted fence from the fence's own start, keeping the quote line, with the quote's depth", () => {
    const doc = "> ```mermaid\n> flowchart LR\n> ```\n";
    const state = stateFor(doc);
    expect(widgets(state)).toEqual([{ from: 2, to: doc.length, kind: "block" }]);
    expect(diagramFenceBlocks(state)).toMatchObject([{ replaceFrom: 2, indent: 0, quoteDepth: 1, source: "flowchart LR" }]);
    expect(diagramFenceBlocks(stateFor("> > ```mermaid\n> > graph TD\n> > ```\n"))).toMatchObject([{ quoteDepth: 2 }]);
    expect(diagramFenceBlocks(stateFor("> - ```mermaid\n>   graph TD\n>   ```\n"))).toMatchObject([{ indent: 2, quoteDepth: 1 }]);
  });

  it("a nested fence still shows its source for a caret inside, and toggles like any other", () => {
    const doc = "- ```mermaid\n  flowchart LR\n  ```\n";
    expect(widgets(stateFor(doc, doc.indexOf("flowchart") + 3)).map((w) => w.kind)).toEqual(["preview"]);
    const toggled = stateFor(doc).update({ effects: toggleDiagramSource.of(2) }).state;
    expect(widgets(toggled).map((w) => w.kind)).toEqual(["preview"]);
  });

  it("the kept marker line drops the code block's look; a fence ending the document stops at its end", () => {
    const state = stateFor("- ```mermaid\n  flowchart LR\n  ```");
    const lines: string[] = [];
    computeDiagramDecorations(state).between(0, state.doc.length, (from, _to, deco) => {
      if (!deco.spec.widget) {
        lines.push(`${from}:${deco.spec.class}`);
      }
    });
    expect(lines).toEqual(["0:cm-diagram-marker-line"]);
    expect(widgets(state)).toEqual([{ from: 2, to: state.doc.length, kind: "block" }]);
  });

  it("indentColumns counts a list item's text column, not quote marks", () => {
    expect(indentColumns("- ")).toBe(2);
    expect(indentColumns("10. ")).toBe(4);
    expect(indentColumns("> ")).toBe(0);
    expect(indentColumns("> > - ")).toBe(2);
    expect(indentColumns("\t- ")).toBe(6);
  });

  it("draws a fence on its own indented lines inside a list item, from the line's start, indented", () => {
    const doc = "- item\n\n  ```mermaid\n  flowchart LR\n    A --> B\n  ```\n";
    expect(widgets(stateFor(doc)).map((w) => w.kind)).toEqual(["block"]);
    expect(diagramFenceBlocks(stateFor(doc))).toMatchObject([{ replaceFrom: doc.indexOf("  ```mermaid"), indent: 2 }]);
  });

  it("reads the source without comment markers, normalized", () => {
    const doc = "```Mermaid title\nflowchart LR\n  A -->|<!--mica:c:abc12345-->ok<!--/mica:c:abc12345-->| B\n\n```\n";
    expect(diagramFenceBlocks(stateFor(doc))).toMatchObject([{ lang: "mermaid", source: "flowchart LR\n  A -->|ok| B" }]);
  });

  it("never changes the document: toggles and selection moves leave it byte for byte", () => {
    const doc = '# T\n\n```mermaid\n%%{init: {"theme": "forest"}}%%\nflowchart TD   \n\t%% comment\n    A  -->   B\n\n```\n';
    let state = stateFor(doc);
    const from = doc.indexOf("```mermaid");
    for (const tr of [
      { effects: toggleDiagramSource.of(from) },
      { selection: EditorSelection.cursor(doc.indexOf("A  -->")) },
      { effects: toggleDiagramSource.of(from) },
      { selection: EditorSelection.cursor(doc.length) },
    ]) {
      const next = state.update(tr);
      expect(next.docChanged).toBe(false);
      state = next.state;
    }
    expect(state.doc.toString()).toBe(doc);
  });
});

describe("a drawing in a mounted editor", () => {
  const views: EditorView[] = [];

  function mount(doc: string, host?: BlockHost, cursor = doc.length): EditorView {
    const parent = document.createElement("div");
    document.body.appendChild(parent);
    const state = EditorState.create({
      doc,
      selection: EditorSelection.cursor(cursor),
      extensions: [markdown({ base: markdownLanguage }), diagramBlocks(host)],
    });
    ensureSyntaxTree(state, state.doc.length, 5000);
    const view = new EditorView({ parent, state });
    views.push(view);
    return view;
  }

  /** Replace the Mermaid renderer's raw output. What it gives still passes the diagrams package's sanitizer. */
  async function stubMermaid(draw: (source: string, id: string) => string) {
    const renderer = await loadDiagramRenderer("mermaid");
    return vi.spyOn(renderer, "renderSvg").mockImplementation((source, _theme, id) => Promise.resolve(draw(source, id)));
  }

  const drawing = (id: string, label: string) => `<svg xmlns="${SVG_NS}" id="${id}" width="120" height="40" viewBox="0 0 120 40"><rect width="120" height="40"/><text x="4" y="20">${label}</text></svg>`;
  const block = (view: EditorView) => must(view.dom.querySelector<HTMLElement>(".cm-diagram-block"), "the diagram widget");

  beforeEach(() => clearDiagramCache());
  afterEach(() => {
    for (const view of views.splice(0)) {
      view.destroy();
      view.dom.parentElement?.remove();
    }
    vi.restoreAllMocks();
  });

  it("draws the fence as a sanitized drawing, labelled, with its toolbar", async () => {
    await stubMermaid((_source, id) => drawing(id, "ok"));
    const doc = `${FENCE}\n\nAfter`;
    const view = mount(doc);
    const dom = block(view);
    expect(dom.dataset.diagram).toBe("mermaid");
    expect(dom.classList.contains("cm-diagram-block--block")).toBe(true);
    await vi.waitFor(() => expect(dom.dataset.state).toBe("rendered"));
    const svg = must(dom.querySelector(".cm-diagram-view > svg"), "the drawing");
    expect(svg.namespaceURI).toBe(SVG_NS);
    expect(svg.querySelector("text")?.textContent).toBe("ok");
    expect(dom.querySelector(".cm-diagram-view")?.getAttribute("aria-label")).toBe("Mermaid diagram");
    const bar = must(dom.querySelector(".cm-diagram-actions"), "the toolbar");
    expect(bar.getAttribute("role")).toBe("toolbar");
    expect(Array.from(bar.querySelectorAll("button")).map((button) => button.getAttribute("aria-label"))).toEqual([
      "Show diagram source",
      "Copy diagram source",
      "Download diagram as SVG",
      "Download diagram as PNG",
    ]);
    expect(view.state.doc.toString()).toBe(doc);
  });

  it("the Source button opens the source with a preview under it, and Hide source closes it", async () => {
    await stubMermaid((_source, id) => drawing(id, "ok"));
    const doc = `${FENCE}\n\nAfter`;
    const view = mount(doc);
    must(block(view).querySelector<HTMLButtonElement>('button[aria-label="Show diagram source"]'), "Source").click();
    expect(view.state.field(diagramSourceField)).toEqual([0]);
    const preview = block(view);
    expect(preview.classList.contains("cm-diagram-block--preview")).toBe(true);
    expect(view.contentDOM.textContent).toContain("flowchart LR");
    must(preview.querySelector<HTMLButtonElement>('button[aria-label="Hide diagram source"]'), "Hide source").click();
    expect(view.state.field(diagramSourceField)).toEqual([]);
    expect(block(view).classList.contains("cm-diagram-block--block")).toBe(true);
    expect(view.state.doc.toString()).toBe(doc);
  });

  it("Hide source moves a caret out of the fence, so the drawing comes back", async () => {
    await stubMermaid((_source, id) => drawing(id, "ok"));
    const doc = `${FENCE}\n\nAfter`;
    const view = mount(doc, undefined, doc.indexOf("A --> B"));
    const preview = block(view);
    expect(preview.classList.contains("cm-diagram-block--preview")).toBe(true);
    must(preview.querySelector<HTMLButtonElement>('button[aria-label="Hide diagram source"]'), "Hide source").click();
    expect(view.state.selection.main.head).toBe(FENCE.length + 1);
    expect(block(view).classList.contains("cm-diagram-block--block")).toBe(true);
  });

  it("a double click on a drawing opens its source", async () => {
    await stubMermaid((_source, id) => drawing(id, "ok"));
    const view = mount(`${FENCE}\n\nAfter`);
    block(view).dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true }));
    expect(view.state.field(diagramSourceField)).toEqual([0]);
  });

  it("a source that fails with no good drawing shows the source as text, with the message", async () => {
    const renderer = await loadDiagramRenderer("mermaid");
    const { DiagramSyntaxError } = await import("@micadocs/diagrams");
    vi.spyOn(renderer, "renderSvg").mockRejectedValue(new DiagramSyntaxError("Unexpected <b>token</b>", 2));
    const view = mount("```mermaid\nflowchart LR\n  A --> <i>B</i>\n```\n\nAfter");
    const dom = block(view);
    await vi.waitFor(() => expect(dom.dataset.state).toBe("error"));
    const note = must(dom.querySelector<HTMLElement>(".cm-diagram-error"), "the note");
    expect(note.hidden).toBe(false);
    expect(note.textContent).toBe("Mermaid: Unexpected <b>token</b> (line 2)");
    expect(note.childElementCount).toBe(0);
    const code = must(dom.querySelector(".cm-diagram-source code"), "the source");
    expect(code.textContent).toBe("flowchart LR\n  A --> <i>B</i>");
    expect(code.childElementCount).toBe(0);
  });

  it("keeps the last good drawing, marked stale, when an edit breaks the source", async () => {
    vi.useFakeTimers();
    try {
      const { DiagramSyntaxError } = await import("@micadocs/diagrams");
      const renderer = await loadDiagramRenderer("mermaid");
      vi.spyOn(renderer, "renderSvg").mockImplementation((source, _theme, id) =>
        source.includes("broken") ? Promise.reject(new DiagramSyntaxError("No such thing", null)) : Promise.resolve(drawing(id, "good")),
      );
      const doc = `${FENCE}\n\nAfter`;
      const view = mount(doc);
      const dom = block(view);
      await vi.waitFor(() => expect(dom.dataset.state).toBe("rendered"));
      // An edit from elsewhere, with the caret outside the fence: the same widget draws the new source.
      view.dispatch({ changes: { from: doc.indexOf("A --> B"), insert: "broken " } });
      ensureSyntaxTree(view.state, view.state.doc.length, 5000);
      view.dispatch({});
      expect(block(view)).toBe(dom);
      // Not before typing has settled.
      expect(renderer.renderSvg).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(300);
      await vi.waitFor(() => expect(dom.dataset.state).toBe("stale"));
      expect(dom.querySelector(".cm-diagram-view text")?.textContent).toBe("good");
      expect(dom.querySelector(".cm-diagram-error")?.textContent).toBe("Mermaid: No such thing");
    } finally {
      vi.useRealTimers();
    }
  });

  it("draws again in the new colours when the theme changes", async () => {
    const themes: DiagramTheme[] = [];
    const renderer = await loadDiagramRenderer("mermaid");
    vi.spyOn(renderer, "renderSvg").mockImplementation((_source, theme, id) => {
      themes.push(theme);
      return Promise.resolve(drawing(id, theme.dark ? "dark" : "light"));
    });
    let theme = LIGHT_DIAGRAM_THEME;
    const view = mount(`${FENCE}\n\nAfter`, { diagramTheme: () => theme });
    const dom = block(view);
    await vi.waitFor(() => expect(dom.querySelector("text")?.textContent).toBe("light"));
    theme = DARK_DIAGRAM_THEME;
    view.dispatch({ effects: setDiagramTheme.of(theme) });
    await vi.waitFor(() => expect(block(view).querySelector("text")?.textContent).toBe("dark"));
    expect(themes.map((used) => used.dark)).toEqual([false, true]);
  });

  it("notices a theme change on the page's root element", async () => {
    await stubMermaid((_source, id) => drawing(id, "ok"));
    let theme = LIGHT_DIAGRAM_THEME;
    const view = mount(`${FENCE}\n\nAfter`, { diagramTheme: () => theme });
    const dispatched = vi.spyOn(view, "dispatch");
    theme = DARK_DIAGRAM_THEME;
    document.documentElement.setAttribute("data-theme", "dark");
    try {
      await vi.waitFor(() => expect(dispatched).toHaveBeenCalled());
      const effects = dispatched.mock.calls.flatMap((call) => {
        const spec = call[0] as { effects?: unknown };
        return Array.isArray(spec.effects) ? spec.effects : [spec.effects];
      });
      expect(effects.some((effect) => (effect as { is?(type: unknown): boolean }).is?.(setDiagramTheme))).toBe(true);
    } finally {
      document.documentElement.removeAttribute("data-theme");
    }
  });

  it("copies through the host's clipboard, and offers full screen only where the host has such a view", async () => {
    await stubMermaid((_source, id) => drawing(id, "ok"));
    const writeClipboard = vi.fn(() => Promise.resolve(true));
    const expandDiagram = vi.fn();
    const plain = mount(`${FENCE}\n\nAfter`, { writeClipboard });
    expect(block(plain).querySelector('button[data-action="expand"]')).toBeNull();
    must(block(plain).querySelector<HTMLButtonElement>('button[data-action="copy"]'), "Copy").click();
    expect(writeClipboard).toHaveBeenCalledWith("flowchart LR\n  A --> B");

    const view = mount(`${FENCE}\n\nAfter`, { expandDiagram });
    const dom = block(view);
    await vi.waitFor(() => expect(dom.dataset.state).toBe("rendered"));
    must(dom.querySelector<HTMLButtonElement>('button[data-action="expand"]'), "Expand").click();
    expect(expandDiagram).toHaveBeenCalledTimes(1);
    const [svg, result, label] = at(expandDiagram.mock.calls, 0) as [SVGSVGElement, { ok: boolean }, string];
    expect(svg.namespaceURI).toBe(SVG_NS);
    expect(svg).not.toBe(dom.querySelector("svg"));
    expect(result.ok).toBe(true);
    expect(label).toBe("Mermaid diagram");
  });

  it("draws every toolbar button as an icon, from the host's path data where it gives one", async () => {
    await stubMermaid((_source, id) => drawing(id, "ok"));
    const view = mount(`${FENCE}\n\nAfter`, { icons: { source: "M2 2h4v4H2z", downloadSvg: "M3 3h5v5H3z" }, expandDiagram: () => {} });
    const dom = block(view);
    const path = (selector: string) => dom.querySelector(`${selector} path`)?.getAttribute("d");
    expect(path('button[aria-label="Show diagram source"]')).toBe("M2 2h4v4H2z");
    expect(path('button[data-action="svg"]')).toBe("M3 3h5v5H3z");
    for (const button of Array.from(dom.querySelectorAll(".cm-diagram-actions button"))) {
      expect(button.querySelector("svg path")?.getAttribute("d"), button.getAttribute("aria-label") ?? "").toMatch(/^M/);
      expect(button.textContent).toBe("");
    }
  });

  it("hands the toolbar to a host that replaces the first: its clipboard, its icons, its full-screen view and its colours", async () => {
    await stubMermaid((_source, id) => drawing(id, "ok"));
    const first = { writeClipboard: vi.fn(() => Promise.resolve(true)), icons: { source: "M2 2h4v4H2z" } };
    const second = {
      writeClipboard: vi.fn(() => Promise.resolve(true)),
      icons: { source: "M7 7h4v4H7z" },
      expandDiagram: vi.fn(),
      diagramTheme: () => DARK_DIAGRAM_THEME,
    };
    const hosts = new Compartment();
    const parent = document.createElement("div");
    document.body.appendChild(parent);
    const doc = `${FENCE}\n\nAfter`;
    const state = EditorState.create({ doc, selection: EditorSelection.cursor(doc.length), extensions: [markdown({ base: markdownLanguage }), hosts.of(blockHostFacet.of(first)), diagramBlocks()] });
    ensureSyntaxTree(state, state.doc.length, 5000);
    const view = new EditorView({ parent, state });
    views.push(view);
    const copy = () => must(block(view).querySelector<HTMLButtonElement>('button[data-action="copy"]'), "Copy");
    const sourceIcon = () => block(view).querySelector('button[aria-label="Show diagram source"] path')?.getAttribute("d");
    await vi.waitFor(() => expect(block(view).dataset.state).toBe("rendered"));
    copy().click();
    expect(first.writeClipboard).toHaveBeenCalledTimes(1);
    expect(sourceIcon()).toBe("M2 2h4v4H2z");
    const old = block(view);

    view.dispatch({ effects: hosts.reconfigure(blockHostFacet.of(second)) });
    expect(view.dom.querySelectorAll(".cm-diagram-block")).toHaveLength(1);
    expect(block(view)).not.toBe(old);
    expect(old.isConnected).toBe(false);
    copy().click();
    expect(second.writeClipboard).toHaveBeenCalledWith("flowchart LR\n  A --> B");
    expect(first.writeClipboard).toHaveBeenCalledTimes(1);
    expect(sourceIcon()).toBe("M7 7h4v4H7z");
    await vi.waitFor(() => expect(block(view).dataset.state).toBe("rendered"));
    must(block(view).querySelector<HTMLButtonElement>('button[data-action="expand"]'), "Expand").click();
    expect(second.expandDiagram).toHaveBeenCalledTimes(1);
    // The drawing was made again in the second host's colours.
    const themes = (await loadDiagramRenderer("mermaid")).renderSvg as unknown as { mock: { calls: [string, DiagramTheme, string][] } };
    expect(at(themes.mock.calls, themes.mock.calls.length - 1)[1]).toEqual(DARK_DIAGRAM_THEME);
  });

  it("drops a render that finishes after its widget is gone", async () => {
    let finish!: () => void;
    const renderer = await loadDiagramRenderer("mermaid");
    vi.spyOn(renderer, "renderSvg").mockImplementation((_source, _theme, id) => new Promise((resolve) => (finish = () => resolve(drawing(id, "late")))));
    const view = mount(`${FENCE}\n\nAfter`);
    const dom = block(view);
    await vi.waitFor(() => expect(renderer.renderSvg).toHaveBeenCalled());
    views.splice(views.indexOf(view), 1);
    view.destroy();
    finish();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(dom.dataset.state).toBe("pending");
    expect(dom.querySelector(".cm-diagram-view svg")).toBeNull();
  });
});
