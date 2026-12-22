// SPDX-License-Identifier: MIT
// @vitest-environment jsdom
/** The page break divider and the action that inserts one. */
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { ensureSyntaxTree } from "@codemirror/language";
import { EditorSelection, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { describe, expect, it } from "vitest";
import { computePageBreakDecorations, computePageBreakInsert, insertPageBreak, pageBreakField } from "../../src/extensions/pageBreak.js";
import "../support/layout.js";

function stateFor(doc: string, selection = 0): EditorState {
  const state = EditorState.create({ doc, selection: EditorSelection.cursor(selection), extensions: [markdown({ base: markdownLanguage })] });
  ensureSyntaxTree(state, state.doc.length, 5000);
  return state;
}

function breaks(state: EditorState): { from: number; to: number; block: boolean }[] {
  const out: { from: number; to: number; block: boolean }[] = [];
  computePageBreakDecorations(state).between(0, state.doc.length, (from, to, deco) => {
    out.push({ from, to, block: deco.spec.block === true });
  });
  return out;
}

describe("computePageBreakDecorations", () => {
  it("draws a top-level \\pagebreak line as one block divider", () => {
    expect(breaks(stateFor("Before\n\n\\pagebreak\n\nAfter"))).toEqual([{ from: 8, to: 18, block: true }]);
  });

  it("shows the token while the cursor touches it", () => {
    expect(breaks(stateFor("Before\n\n\\pagebreak\n\nAfter", 12))).toEqual([]);
  });

  it("shows it with the cursor on either edge, where a click or an arrow key lands", () => {
    expect(breaks(stateFor("Before\n\n\\pagebreak\n\nAfter", 8))).toEqual([]);
    expect(breaks(stateFor("Before\n\n\\pagebreak\n\nAfter", 18))).toEqual([]);
    // The blank lines beside it are not the break.
    expect(breaks(stateFor("Before\n\n\\pagebreak\n\nAfter", 7))).toHaveLength(1);
    expect(breaks(stateFor("Before\n\n\\pagebreak\n\nAfter", 19))).toHaveLength(1);
  });

  it("covers its line inclusively, so the editor draws no empty cursor stop above and below it", () => {
    const specs: unknown[] = [];
    computePageBreakDecorations(stateFor("Before\n\n\\pagebreak\n\nAfter")).between(0, 30, (_from, _to, deco) => {
      specs.push(deco.spec.inclusive);
    });
    expect(specs).toEqual([undefined]);
  });

  it("leaves code, lists, quotes and running text alone", () => {
    expect(breaks(stateFor("```\n\\pagebreak\n```\n\n- \\pagebreak\n\n> \\pagebreak\n\nSee \\pagebreak here"))).toEqual([]);
  });
});

describe("computePageBreakInsert", () => {
  const apply = (doc: string, at: number) => {
    const state = EditorState.create({ doc, selection: EditorSelection.cursor(at) });
    const next = state.update(computePageBreakInsert(state)).state;
    return { doc: next.doc.toString(), caret: next.selection.main.head };
  };

  it("puts the token on a line of its own, apart from the text around it", () => {
    expect(apply("One two", 3).doc).toBe("One\n\n\\pagebreak\n\n two");
    expect(apply("Para\n", 5)).toEqual({ doc: "Para\n\n\\pagebreak\n\n", caret: 18 });
    expect(apply("", 0).doc).toBe("\\pagebreak\n\n");
  });
});

describe("the page break field in a view", () => {
  function mount(doc: string, readOnly = false): { view: EditorView; done(): void } {
    const parent = document.createElement("div");
    document.body.appendChild(parent);
    const view = new EditorView({
      state: EditorState.create({ doc, extensions: [markdown({ base: markdownLanguage }), pageBreakField, EditorState.readOnly.of(readOnly)] }),
      parent,
    });
    return {
      view,
      done() {
        view.destroy();
        parent.remove();
      },
    };
  }

  it("draws its divider, which the editor accepts as a block decoration", () => {
    const { view, done } = mount("Before\n\n\\pagebreak\n\nAfter");
    try {
      ensureSyntaxTree(view.state, view.state.doc.length, 5000);
      view.dispatch({ selection: { anchor: 1 } });
      const divider = view.dom.querySelector(".cm-live-pagebreak");
      expect(divider?.textContent).toBe("Page break");
      expect(divider?.getAttribute("aria-label")).toBe("Page break");
      expect(divider?.querySelector(".cm-live-pagebreak-rule span")).not.toBeNull();
    } finally {
      done();
    }
  });

  it("inserts a break at the cursor, and leaves a read-only editor as it is", () => {
    const editable = mount("One");
    try {
      editable.view.dispatch({ selection: { anchor: 3 } });
      insertPageBreak(editable.view);
      expect(editable.view.state.doc.toString()).toBe("One\n\n\\pagebreak\n\n");
      expect(editable.view.state.selection.main.head).toBe(editable.view.state.doc.length);
    } finally {
      editable.done();
    }
    const readOnly = mount("One", true);
    try {
      insertPageBreak(readOnly.view);
      expect(readOnly.view.state.doc.toString()).toBe("One");
    } finally {
      readOnly.done();
    }
  });
});
