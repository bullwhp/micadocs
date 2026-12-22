// SPDX-License-Identifier: MIT
// @vitest-environment jsdom
/**
 * The three block previews mounted together on one document: each block is
 * replaced by its widget while the caret is elsewhere, and is shown as its
 * source when the caret enters it.
 *
 * The wireframe is drawn by the real library. The diagram's raw drawing is
 * replaced, because the real library needs layout the test page does not
 * have, and still passes the sanitizer. The chart is left to the real path:
 * the test page has no worker, so it is refused, and it is never compiled on
 * the page instead.
 */
import { ensureSyntaxTree } from "@codemirror/language";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { EditorSelection, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { clearDiagramCache, loadDiagramRenderer } from "@micadocs/diagrams";
import { loadKatex } from "@micadocs/render";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  blockHostFacet,
  blockPreviews,
  diagramDecorationsField,
  diagramSourceField,
  mathBlockDecorationsField,
  mathSourceField,
  recipeDecorationsField,
  recipeSourceField,
} from "../../src/blocks/index.js";
import { browserHost } from "../../src/browserHost.js";
import { MICA_MARKDOWN_EXTENSIONS } from "../../src/markdown/parser.js";
import { must } from "../support/at.js";

const SVG_NS = "http://www.w3.org/2000/svg";

const CHART = '{"data": {"values": [{"month": "May", "sold": 12}]}, "mark": "bar", "encoding": {"x": {"field": "month", "type": "nominal"}, "y": {"field": "sold", "type": "quantitative"}}}';

const DOC = [
  "# Launch plan",
  "",
  "The area is $x^2$ in all.",
  "",
  "$$",
  "\\frac{a}{b}",
  "$$",
  "",
  "```mermaid",
  "flowchart LR",
  "  A --> B",
  "```",
  "",
  "```vega-lite",
  CHART,
  "```",
  "",
  "```wirelith",
  'screen "Sign in"',
  '  h1 "Welcome back"',
  '  button "Continue" primary',
  "```",
  "",
  "```mica-recipe",
  "every: mon",
  "by: 08:45",
  "---",
  "Update the open items.",
  "```",
  "",
  "The end.",
  "",
].join("\n");

const views: EditorView[] = [];

function mount(doc: string, cursor = doc.length): EditorView {
  const parent = document.createElement("div");
  document.body.appendChild(parent);
  const state = EditorState.create({
    doc,
    selection: EditorSelection.cursor(cursor),
    extensions: [markdown({ base: markdownLanguage, extensions: MICA_MARKDOWN_EXTENSIONS }), blockPreviews()],
  });
  ensureSyntaxTree(state, state.doc.length, 5000);
  const view = new EditorView({ parent, state });
  views.push(view);
  return view;
}

/** Move the caret, then let the widgets follow. */
function caretTo(view: EditorView, pos: number): void {
  view.dispatch({ selection: EditorSelection.cursor(pos) });
}

/** The text of each line as the editor shows it, with every widget's own text left out. */
function shownLines(view: EditorView): string[] {
  return Array.from(view.contentDOM.querySelectorAll(".cm-line")).map((line) => {
    const copy = line.cloneNode(true) as Element;
    for (const widget of Array.from(copy.querySelectorAll(".cm-math, .cm-diagram-block, .cm-recipe-block"))) widget.remove();
    return copy.textContent ?? "";
  });
}

const one = (view: EditorView, selector: string) => must(view.dom.querySelector<HTMLElement>(selector), selector);

beforeAll(async () => {
  await loadKatex();
});

beforeEach(async () => {
  clearDiagramCache();
  const renderer = await loadDiagramRenderer("mermaid");
  vi.spyOn(renderer, "renderSvg").mockImplementation((_source, _theme, id) =>
    Promise.resolve(`<svg xmlns="${SVG_NS}" id="${id}" width="160" height="40" viewBox="0 0 160 40"><rect width="160" height="40"/><text x="4" y="24">A to B</text></svg>`),
  );
});

afterEach(() => {
  for (const view of views.splice(0)) {
    view.destroy();
    view.dom.parentElement?.remove();
  }
  vi.restoreAllMocks();
});

describe("the block previews on one document, away from the caret", () => {
  it("replaces every block with its widget and shows none of the sources", async () => {
    const view = mount(DOC);

    const inline = one(view, ".cm-math-inline");
    expect(inline.querySelector("annotation")?.textContent).toBe("x^2");
    expect(one(view, ".cm-math-block.cm-diagram-block--block").querySelector("annotation")?.textContent).toBe("\\frac{a}{b}");

    const diagram = one(view, '.cm-diagram-block--block[data-diagram="mermaid"]');
    const chart = one(view, '.cm-diagram-block--block[data-diagram="vega-lite"]');
    const wireframe = one(view, '.cm-diagram-block--block[data-diagram="wirelith"]');
    await vi.waitFor(() => expect(diagram.dataset.state).toBe("rendered"));
    expect(diagram.querySelector(".cm-diagram-view > svg text")?.textContent).toBe("A to B");
    await vi.waitFor(() => expect(wireframe.dataset.state).toBe("rendered"), { timeout: 10_000 });
    const drawn = must(wireframe.querySelector(".cm-diagram-view > svg"), "the wireframe");
    expect(drawn.namespaceURI).toBe(SVG_NS);
    expect(drawn.textContent).toContain("Welcome back");
    // No worker here, so the chart is refused, and is not compiled on the page instead.
    await vi.waitFor(() => expect(chart.dataset.state).toBe("error"), { timeout: 10_000 });
    expect(chart.querySelector(".cm-diagram-view svg")).toBeNull();
    expect(chart.querySelector(".cm-diagram-source code")?.textContent).toBe(CHART);
    expect(chart.querySelector(".cm-diagram-error")?.textContent).toMatch(/worker/i);

    const recipe = one(view, ".cm-recipe-block--block .mica-recipe-card");
    expect(recipe.querySelector(".mica-recipe-card__instructions-text")?.textContent).toBe("Update the open items.");

    expect(view.dom.querySelectorAll(".cm-diagram-block--preview, .cm-recipe-block--preview")).toHaveLength(0);
    const lines = shownLines(view).join("\n");
    for (const source of ["$x^2$", "$$", "```", "flowchart LR", '"mark"', 'screen "Sign in"', "every: mon"]) {
      expect(lines, source).not.toContain(source);
    }
    expect(lines).toContain("The area is  in all.");
    expect(lines).toContain("The end.");
    expect(view.state.doc.toString()).toBe(DOC);
  });

  it("returns the math preview, then the diagram blocks, then the recipe blocks", () => {
    const flat = (extension: unknown): unknown[] => (Array.isArray(extension) ? extension.flatMap(flat) : [extension]);
    const parts = flat(blockPreviews());
    const places = [mathSourceField, mathBlockDecorationsField, diagramSourceField, diagramDecorationsField, recipeSourceField, recipeDecorationsField].map((field) => parts.indexOf(field));
    expect(places.every((place) => place >= 0)).toBe(true);
    expect([...places].sort((x, y) => x - y)).toEqual(places);
    // With a host, the host comes first and the order is the same.
    const hosted = flat(blockPreviews({ host: {} }));
    expect(hosted).toHaveLength(parts.length + 1);
    expect(hosted.slice(1)).toEqual(parts);
    // Mounted, each extension's own state is there.
    const view = mount(DOC);
    expect(view.state.field(mathSourceField)).toEqual([]);
    expect(view.state.field(diagramSourceField)).toEqual([]);
    expect(view.state.field(recipeSourceField)).toEqual([]);
  });

  it("takes an editor host as it is", () => {
    const parent = document.createElement("div");
    document.body.appendChild(parent);
    const state = EditorState.create({ doc: DOC, extensions: [markdown({ base: markdownLanguage, extensions: MICA_MARKDOWN_EXTENSIONS }), blockPreviews({ host: browserHost })] });
    const view = new EditorView({ parent, state });
    views.push(view);
    expect(view.state.facet(blockHostFacet)).toBe(browserHost);
  });
});

describe("the block previews at the caret", () => {
  it("shows inline math as its source", () => {
    const view = mount(DOC);
    caretTo(view, DOC.indexOf("x^2") + 1);
    expect(view.dom.querySelector(".cm-math-inline")).toBeNull();
    expect(shownLines(view)).toContain("The area is $x^2$ in all.");
    // Every other block is still its widget.
    expect(view.dom.querySelectorAll(".cm-diagram-block--block")).toHaveLength(4);
    expect(view.dom.querySelector(".cm-recipe-block--block")).not.toBeNull();
  });

  it("shows display math as its source, with the typeset preview under it", () => {
    const view = mount(DOC);
    caretTo(view, DOC.indexOf("\\frac") + 2);
    const lines = shownLines(view);
    expect(lines).toContain("$$");
    expect(lines).toContain("\\frac{a}{b}");
    expect(view.dom.querySelector(".cm-math-block.cm-diagram-block--block")).toBeNull();
    expect(one(view, ".cm-math-block.cm-diagram-block--preview").querySelector("annotation")?.textContent).toBe("\\frac{a}{b}");
    expect(view.dom.querySelector(".cm-math-inline")).not.toBeNull();
  });

  it.each([
    ["mermaid", "A --> B", ["```mermaid", "flowchart LR", "  A --> B"]],
    ["vega-lite", '"mark"', ["```vega-lite", CHART]],
    ["wirelith", "Welcome back", ["```wirelith", 'screen "Sign in"', '  h1 "Welcome back"']],
  ] as const)("shows a %s fence as its source, with the preview under it", (lang, inside, source) => {
    const view = mount(DOC);
    caretTo(view, DOC.indexOf(inside));
    const lines = shownLines(view);
    for (const line of source) expect(lines).toContain(line);
    expect(view.dom.querySelector(`.cm-diagram-block--block[data-diagram="${lang}"]`)).toBeNull();
    expect(view.dom.querySelector(`.cm-diagram-block--preview[data-diagram="${lang}"]`)).not.toBeNull();
    // The two other drawings and the math block are still drawn.
    expect(view.dom.querySelectorAll(".cm-diagram-block--block")).toHaveLength(3);
    expect(view.dom.querySelectorAll(".cm-diagram-block--preview")).toHaveLength(1);
  });

  it("shows the recipe block as its source, with the card under it", () => {
    const view = mount(DOC);
    caretTo(view, DOC.indexOf("Update the open"));
    const lines = shownLines(view);
    for (const line of ["```mica-recipe", "every: mon", "by: 08:45", "---", "Update the open items."]) expect(lines).toContain(line);
    expect(view.dom.querySelector(".cm-recipe-block--block")).toBeNull();
    expect(one(view, ".cm-recipe-block--preview .mica-recipe-card").querySelector(".mica-recipe-card__instructions-text")?.textContent).toBe("Update the open items.");
  });

  it("puts each widget back when the caret leaves, and never changes the text", () => {
    const view = mount(DOC);
    for (const inside of ["x^2", "\\frac", "A --> B", '"mark"', "Welcome back", "Update the open"]) {
      caretTo(view, DOC.indexOf(inside) + 1);
      caretTo(view, DOC.length);
    }
    expect(view.dom.querySelector(".cm-math-inline")).not.toBeNull();
    expect(view.dom.querySelectorAll(".cm-diagram-block--block")).toHaveLength(4);
    expect(view.dom.querySelector(".cm-recipe-block--block")).not.toBeNull();
    expect(view.dom.querySelectorAll(".cm-diagram-block--preview, .cm-recipe-block--preview")).toHaveLength(0);
    expect(view.state.doc.toString()).toBe(DOC);
  });
});
