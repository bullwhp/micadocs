// SPDX-License-Identifier: MIT
// @vitest-environment jsdom
/** `micaEditor` with the review layer in its `review` slot: a comment is drawn, its markers are hidden, and suggest mode turns typing into a suggestion. */
import { EditorSelection, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { markers } from "@micadocs/core";
import { afterEach, describe, expect, it } from "vitest";
import { micaEditor, reviewLayer, setSuggesting, type ReviewHost } from "../src/index.js";
import { testHost } from "./support/host.js";
import "./support/layout.js";

const TOKEN = "q7Lw2RtY9pXa";
const DOC = `# Launch\n\nThe launch moves to <!--mica:c:${TOKEN}-->the second week of May<!--/mica:c:${TOKEN}-->.\n\nThe end.\n`;

let view: EditorView | null = null;
afterEach(() => {
  view?.destroy();
  view = null;
});

function mount(): EditorView {
  const reviewHost: ReviewHost = { isOwnThread: () => true };
  const parent = document.body.appendChild(document.createElement("div"));
  view = new EditorView({
    parent,
    state: EditorState.create({
      doc: DOC,
      selection: EditorSelection.cursor(DOC.length),
      extensions: [micaEditor({ host: testHost(), review: reviewLayer({ host: reviewHost }) })],
    }),
  });
  return view;
}

describe("micaEditor with the review layer", () => {
  it("hides a comment's markers and keeps its text", () => {
    const v = mount();
    const shown = v.contentDOM.textContent ?? "";
    expect(shown).toContain("the second week of May");
    expect(shown).not.toContain("mica:c:");
  });

  it("turns typing into a suggestion while suggest mode is on", () => {
    const v = mount();
    expect(setSuggesting(v, true)).toBe(true);
    const at = DOC.indexOf("The end.");
    v.dispatch({ changes: { from: at, insert: "Soon. " }, userEvent: "input.type" });
    const text = v.state.doc.toString();
    expect(markers.strip(text)).toContain("The end.");
    expect(markers.scan(text).tokens.length).toBe(2);
    expect(markers.reject(text, markers.scan(text).tokens.find((t) => t !== TOKEN)!)).toBe(DOC);
  });
});
