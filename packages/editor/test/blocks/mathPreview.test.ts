// SPDX-License-Identifier: MIT
// @vitest-environment jsdom
/**
 * Math in the editor: the widgets follow the parser's math rules, show the
 * source under the caret, never change the document, keep markers away from
 * the typesetter, and the block widgets come from a state field.
 */
import { ensureSyntaxTree } from "@codemirror/language";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { Compartment, EditorSelection, EditorState } from "@codemirror/state";
import { EditorView, type DecorationSet } from "@codemirror/view";
import { loadKatex } from "@micadocs/render";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { blockHostFacet } from "../../src/blocks/host.js";
import {
  computeInlineMathDecorations,
  computeMathBlockDecorations,
  mathBlocksOf,
  mathPreview,
  mathSourceField,
  toggleMathSource,
} from "../../src/blocks/mathPreview.js";
import { MICA_MARKDOWN_EXTENSIONS } from "../../src/markdown/parser.js";
import { at, must } from "../support/at.js";

beforeAll(async () => {
  // Load the typesetter once, so that every widget draws in the same turn it is made.
  await loadKatex();
});

const language = () => markdown({ base: markdownLanguage, extensions: MICA_MARKDOWN_EXTENSIONS });

function stateFor(doc: string, selection?: number) {
  const state = EditorState.create({
    doc,
    selection: selection === undefined ? undefined : EditorSelection.cursor(selection),
    extensions: [language(), mathSourceField],
  });
  ensureSyntaxTree(state, state.doc.length, 5000);
  return state;
}

const views: EditorView[] = [];

function mount(doc: string): EditorView {
  const parent = document.createElement("div");
  document.body.appendChild(parent);
  const view = new EditorView({ parent, state: EditorState.create({ doc, extensions: [language(), mathPreview()] }) });
  views.push(view);
  return view;
}

afterEach(() => {
  for (const view of views.splice(0)) {
    view.destroy();
    view.dom.parentElement?.remove();
  }
});

function ranges(state: EditorState, set: DecorationSet) {
  const out: { from: number; to: number; block?: boolean; widget: boolean }[] = [];
  set.between(0, state.doc.length, (from, to, deco) => {
    if (deco.spec.widget) {
      out.push({ from, to, block: deco.spec.block as boolean | undefined, widget: true });
    }
  });
  return out;
}

const inline = (state: EditorState) => ranges(state, computeInlineMathDecorations(state, [{ from: 0, to: state.doc.length }]));

describe("inline math", () => {
  it("replaces $…$ with a widget when the caret is elsewhere", () => {
    const state = stateFor("Solve $x^2$ now", 0);
    expect(inline(state)).toEqual([{ from: 6, to: 11, block: undefined, widget: true }]);
  });

  it("shows the source while the caret touches it", () => {
    expect(inline(stateFor("Solve $x^2$ now", 8))).toEqual([]);
    expect(inline(stateFor("Solve $x^2$ now", 10))).toEqual([]);
  });

  it("leaves prices and escaped dollars alone", () => {
    expect(inline(stateFor("Seeds cost $5 and $10 a month, or $20,000 a year for farms.", 0))).toEqual([]);
    expect(inline(stateFor("The fee is 5\\% of spend, billed in \\$ on the 1st.", 0))).toEqual([]);
  });

  it("never draws inside code", () => {
    expect(inline(stateFor("Use `$x$` here\n\n```\n$y$\n```", 0))).toEqual([]);
  });

  it("draws a widget in a real view, with no comment marker reaching the typesetter", () => {
    const doc = "a $x<!--mica:c:tok001-->y<!--/mica:c:tok001-->$ b";
    const view = mount(doc);
    const widget = must(view.dom.querySelector(".cm-math-inline"), "the inline widget");
    expect(widget.querySelector("annotation")?.textContent).toBe("xy");
    expect(widget.classList.contains("cm-math-commented")).toBe(true);
    expect(view.state.doc.toString()).toBe(doc);
  });

  it("shows a pending suggestion as the whole old expression and the whole new one", () => {
    const doc = "a $x<!--mica:s-:tok002-->+1<!--/mica:s:tok002--><!--mica:s+:tok002-->-1<!--/mica:s:tok002-->$ b";
    const view = mount(doc);
    const widget = must(view.dom.querySelector(".cm-math-inline"), "the inline widget");
    expect(widget.querySelector("del annotation")?.textContent).toBe("x+1");
    expect(widget.querySelector("ins annotation")?.textContent).toBe("x-1");
  });
});

describe("display blocks and math fences", () => {
  const doc = "Intro\n\n$$\n\\frac{a}{b}\n$$\n\n```math\nx^2\n```\n\n> $$\n> y\n> $$\n\n- $$\n  z\n  $$\n\nEnd";

  it("finds $$ blocks and math fences, in quotes and list items too", () => {
    const blocks = mathBlocksOf(stateFor(doc, 0));
    expect(blocks.map((b) => b.drawing.tex)).toEqual(["\\frac{a}{b}", "x^2", "y", "z"]);
    expect(at(blocks, 2).quoteDepth).toBe(1);
    expect(at(blocks, 3).indent).toBe(2);
  });

  it("replaces each whole block with one block widget while the caret is elsewhere", () => {
    const state = stateFor(doc, 0);
    const set = ranges(state, computeMathBlockDecorations(state));
    expect(set).toHaveLength(4);
    expect(set.every((r) => r.block)).toBe(true);
  });

  it("shows the source, with a live preview under it, while the caret is inside", () => {
    const state = stateFor(doc, doc.indexOf("\\frac") + 2);
    const set = ranges(state, computeMathBlockDecorations(state));
    // The first block is now a preview widget at the end of its last line.
    expect(at(set, 0).from).toBe(at(set, 0).to);
  });

  it("opens the source for a caret on either edge of the block", () => {
    const first = at(mathBlocksOf(stateFor(doc, 0)), 0);
    for (const edge of [first.lineFrom, first.lineTo]) {
      const state = stateFor(doc, edge);
      const set = ranges(state, computeMathBlockDecorations(state));
      expect(at(set, 0).from).toBe(at(set, 0).to);
    }
  });

  it("the Source toggle shows the source without moving the caret", () => {
    let state = stateFor(doc, 0);
    const first = at(mathBlocksOf(state), 0);
    state = state.update({ effects: toggleMathSource.of(first.from) }).state;
    const set = ranges(state, computeMathBlockDecorations(state));
    expect(at(set, 0).from).toBe(at(set, 0).to);
    expect(state.selection.main.head).toBe(0);
  });

  it("an unterminated $$ is not a block", () => {
    expect(mathBlocksOf(stateFor("$$\nx\n\nmore", 0))).toEqual([]);
  });

  it("draws in a real view without the editor refusing the block decorations, and never edits the text", () => {
    const view = mount(doc);
    expect(view.dom.querySelectorAll(".cm-math-block").length).toBe(4);
    expect(view.dom.querySelector(".cm-math-block annotation")?.textContent).toBe("\\frac{a}{b}");
    expect(view.state.doc.toString()).toBe(doc);
  });

  it("an error shows the source with the message", () => {
    const view = mount("$$\n\\frac{a}{\n$$");
    const block = must(view.dom.querySelector<HTMLElement>(".cm-math-block"), "the block widget");
    expect(block.dataset.state).toBe("error");
    expect(block.querySelector(".md-math-source")?.textContent).toContain("\\frac{a}{");
    expect(block.querySelector(".cm-diagram-error")?.textContent).toMatch(/expected/i);
  });

  it("the Source button opens the source and Hide source closes it, leaving the text alone", () => {
    const view = mount(doc);
    const shown = () => view.state.field(mathSourceField);
    must(view.dom.querySelector<HTMLButtonElement>(".cm-math-block .cm-diagram-action"), "the Source button").click();
    expect(shown()).toEqual([at(mathBlocksOf(view.state), 0).from]);
    const preview = must(view.dom.querySelector<HTMLElement>(".cm-math-block.cm-diagram-block--preview"), "the preview");
    expect(preview.querySelector("annotation")?.textContent).toBe("\\frac{a}{b}");
    must(preview.querySelector<HTMLButtonElement>(".cm-diagram-action"), "the Hide source button").click();
    expect(shown()).toEqual([]);
    expect(view.state.doc.toString()).toBe(doc);
  });

  it("draws a host's icon on the Source button, as path data only", () => {
    const parent = document.createElement("div");
    document.body.appendChild(parent);
    const view = new EditorView({ parent, state: EditorState.create({ doc, extensions: [language(), mathPreview({ icons: { source: "M1 1h2v2H1z" } })] }) });
    views.push(view);
    expect(view.dom.querySelector(".cm-math-block .cm-diagram-action path")?.getAttribute("d")).toBe("M1 1h2v2H1z");
  });

  it("draws the new host's icon once the host is replaced", () => {
    const hosts = new Compartment();
    const parent = document.createElement("div");
    document.body.appendChild(parent);
    const first = blockHostFacet.of({ icons: { source: "M1 1h2v2H1z" } });
    const view = new EditorView({ parent, state: EditorState.create({ doc, extensions: [language(), hosts.of(first), mathPreview()] }) });
    views.push(view);
    const icon = () => view.dom.querySelector(".cm-math-block .cm-diagram-action path")?.getAttribute("d");
    expect(icon()).toBe("M1 1h2v2H1z");
    const blocks = view.dom.querySelectorAll(".cm-math-block").length;
    view.dispatch({ effects: hosts.reconfigure(blockHostFacet.of({ icons: { source: "M5 5h2v2H5z" } })) });
    expect(icon()).toBe("M5 5h2v2H5z");
    // Each block was made again, and the ones made for the first host are gone.
    expect(view.dom.querySelectorAll(".cm-math-block")).toHaveLength(blocks);
  });
});
