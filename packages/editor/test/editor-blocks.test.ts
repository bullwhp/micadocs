// SPDX-License-Identifier: MIT
// @vitest-environment jsdom
/** `micaEditor` with the block previews in its `blocks` slot: each kind of block is drawn in place, and shown as source at the caret. */
import { EditorSelection, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, describe, expect, it } from "vitest";
import { blockPreviews, micaEditor } from "../src/index.js";
import { testHost } from "./support/host.js";
import "./support/layout.js";

const DOC = [
  "# Budget",
  "",
  "The total is $a^2 + b^2$ for the hall.",
  "",
  "```mica-recipe",
  "Every weekday at 09:00 Europe/Lisbon",
  "---",
  "Update the totals from the list below.",
  "```",
  "",
  "The end.",
].join("\n");

let view: EditorView | null = null;
afterEach(() => {
  view?.destroy();
  view = null;
});

function mount(): EditorView {
  const host = testHost();
  const parent = document.body.appendChild(document.createElement("div"));
  view = new EditorView({
    parent,
    state: EditorState.create({
      doc: DOC,
      selection: EditorSelection.cursor(DOC.length),
      extensions: [micaEditor({ host, blocks: blockPreviews({ host }) })],
    }),
  });
  return view;
}

describe("micaEditor with the block previews", () => {
  it("draws inline math and the recipe card away from the caret", () => {
    const v = mount();
    expect(v.dom.querySelector(".cm-math")).not.toBeNull();
    expect(v.dom.querySelector(".mica-recipe-card")).not.toBeNull();
    // The live preview still draws the rest of the document around them.
    expect(v.dom.querySelector(".cm-live-h1, .cm-live-heading, [class*='cm-live-h']")).not.toBeNull();
  });

  it("shows the math source when the caret enters it", () => {
    const v = mount();
    const inside = DOC.indexOf("a^2") + 1;
    v.dispatch({ selection: EditorSelection.cursor(inside) });
    const line = v.state.doc.lineAt(inside);
    expect(v.dom.textContent).toContain(line.text);
  });
});
