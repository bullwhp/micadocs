// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";
import { EditorSelection, EditorState } from "@codemirror/state";
import type { DecorationSet } from "@codemirror/view";
import { computeTextPatternDecorations } from "../../src/extensions/textPatterns.js";

function stateFor(doc: string, selection?: number) {
  return EditorState.create({
    doc,
    selection: selection === undefined ? undefined : EditorSelection.cursor(selection),
  });
}

function decorate(state: EditorState, set: DecorationSet = computeTextPatternDecorations(state, [{ from: 0, to: state.doc.length }])) {
  const ranges: {
    from: number;
    to: number;
    class?: string;
    hidden: boolean;
    block?: boolean;
  }[] = [];
  set.between(0, state.doc.length, (from, to, deco) => {
    ranges.push({
      from,
      to,
      class: deco.spec.class,
      hidden: !deco.spec.class && !deco.spec.widget,
      block: deco.spec.block,
    });
  });
  return ranges;
}

describe("computeTextPatternDecorations: highlight", () => {
  it("hides == markers and styles the content when inactive", () => {
    const state = stateFor("Some ==highlighted== text", 0);
    const ranges = decorate(state);
    expect(ranges).toContainEqual({ from: 5, to: 7, class: undefined, hidden: true, block: undefined });
    expect(ranges).toContainEqual({ from: 18, to: 20, class: undefined, hidden: true, block: undefined });
    expect(ranges.some((r) => r.class === "cm-live-highlight" && r.from === 7 && r.to === 18)).toBe(true);
  });

  it("reveals both == markers when the cursor is inside", () => {
    const state = stateFor("Some ==highlighted== text", 10);
    const ranges = decorate(state);
    expect(ranges).toContainEqual({ from: 5, to: 7, class: "cm-live-mark", hidden: false, block: undefined });
    expect(ranges).toContainEqual({ from: 18, to: 20, class: "cm-live-mark", hidden: false, block: undefined });
  });

  it("does not treat a triple-equals run as a highlight span", () => {
    const state = stateFor("This is ===odd=== text", 0);
    const ranges = decorate(state);
    expect(ranges.some((r) => r.class === "cm-live-highlight")).toBe(false);
  });
});

describe("computeTextPatternDecorations: comment", () => {
  it("always styles the content and marks, never hiding them, regardless of the cursor", () => {
    for (const cursor of [0, 12]) {
      const state = stateFor("This is %%a secret%% comment.", cursor);
      const ranges = decorate(state);
      expect(ranges.some((r) => r.class === "cm-live-comment" && r.from === 10 && r.to === 18)).toBe(true);
      expect(ranges.filter((r) => r.class === "cm-live-comment-mark")).toHaveLength(2);
      expect(ranges.some((r) => r.hidden)).toBe(false);
    }
  });
});

describe("computeTextPatternDecorations: math", () => {
  it("leaves math alone: math has syntax nodes and is not a text pattern", () => {
    const state = stateFor("Solve $x$ and\n$$\ny\n$$", 0);
    expect(decorate(state)).toEqual([]);
  });
});
