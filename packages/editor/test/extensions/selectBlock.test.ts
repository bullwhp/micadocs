// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";
import { EditorSelection, EditorState } from "@codemirror/state";
import type { SelectionRange } from "@codemirror/state";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { blockRangeAt, computeSelectBlockChange } from "../../src/extensions/selectBlock.js";

function stateFor(doc: string, selection: EditorSelection | SelectionRange) {
  return EditorState.create({ doc, selection, extensions: [markdown({ base: markdownLanguage })] });
}

function apply(state: EditorState) {
  return state.update(computeSelectBlockChange(state)).state;
}

describe("blockRangeAt", () => {
  it("finds the paragraph containing the cursor", () => {
    const state = stateFor("First paragraph.\n\nSecond paragraph.", EditorSelection.single(20));
    expect(blockRangeAt(state, 20)).toEqual({ from: 18, to: 35 });
  });

  it("finds the whole heading line", () => {
    const state = stateFor("# A heading here", EditorSelection.single(5));
    expect(blockRangeAt(state, 5)).toEqual({ from: 0, to: 16 });
  });

  it("finds just the current list item's text, not the whole list", () => {
    const state = stateFor("- first item\n- second item\n- third item", EditorSelection.single(20));
    const range = blockRangeAt(state, 20);
    expect(state.doc.sliceString(range.from, range.to)).toBe("second item");
  });

  it("finds a fenced code block as one unit", () => {
    const state = stateFor("```\ncode line one\ncode line two\n```", EditorSelection.single(10));
    const range = blockRangeAt(state, 10);
    expect(state.doc.sliceString(range.from, range.to)).toBe("```\ncode line one\ncode line two\n```");
  });

  it("falls back to the current line when no block node matches (e.g. blank line)", () => {
    const state = stateFor("First.\n\nSecond.", EditorSelection.single(7));
    expect(blockRangeAt(state, 7)).toEqual({ from: 7, to: 7 });
  });
});

describe("computeSelectBlockChange", () => {
  it("selects the current block on the first press", () => {
    const state = stateFor("First paragraph.\n\nSecond paragraph.", EditorSelection.single(20));
    const next = apply(state);
    expect(next.selection.main.from).toBe(18);
    expect(next.selection.main.to).toBe(35);
  });

  it("expands to select the whole document on a second press with the block already selected", () => {
    const state = stateFor("First paragraph.\n\nSecond paragraph.", EditorSelection.range(18, 35));
    const next = apply(state);
    expect(next.selection.main.from).toBe(0);
    expect(next.selection.main.to).toBe(state.doc.length);
  });

  it("selects the cursor's own block rather than expanding, when the selection is a plain caret", () => {
    const state = stateFor("One.\n\nTwo.", EditorSelection.single(8));
    const next = apply(state);
    expect(next.doc.sliceString(next.selection.main.from, next.selection.main.to)).toBe("Two.");
  });
});
