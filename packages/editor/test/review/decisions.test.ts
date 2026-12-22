// SPDX-License-Identifier: MIT
// @vitest-environment jsdom
/** Accepting, rejecting and removing: the editor's document always ends up what the format library says. */
import { history, undo } from "@codemirror/commands";
import { EditorState, type Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { markers } from "@micadocs/core";
import { afterEach, describe, expect, it } from "vitest";
import { anchorScanField, commentAnchorDecorationsExtension } from "../../src/review/commentAnchorDecorations.js";
import { acceptSuggestion, markerDecisionChanges, rejectSuggestion, removeAnchor, type MarkerDecision } from "../../src/review/decisions.js";
import { suggestModeExtension, suggestingFacet } from "../../src/review/suggestMode.js";
import "../support/layout.js";

const A = "aaaaaaa1";
const B = "bbbbbbb2";
const ins = (token: string, text: string) => `<!--mica:s+:${token}-->${text}<!--/mica:s:${token}-->`;
const del = (token: string, text: string) => `<!--mica:s-:${token}-->${text}<!--/mica:s:${token}-->`;
const c = (token: string, text: string) => `<!--mica:c:${token}-->${text}<!--/mica:c:${token}-->`;

const views: EditorView[] = [];
afterEach(() => {
  for (const view of views.splice(0)) {
    view.destroy();
  }
});

function open(doc: string, extra: Extension = []) {
  const view = new EditorView({ state: EditorState.create({ doc, extensions: [history(), anchorScanField, extra] }) });
  views.push(view);
  return view;
}

const DOCS = [
  `One ${ins(A, "new")} two.`,
  `One ${del(A, "old")} two.`,
  `One ${del(A, "old")}${ins(A, "new")} two.`,
  `- &#8288;${del(A, "Rolls")}${ins(A, "Buns")} with seeds\n⁠${ins(B, "Late")} orders`,
  `${ins(A, `keep ${c(B, "this")}`)} and ${c("cmtAAAA1", `wrap ${del(A, "x")}`)}`,
  `${c(A, "a comment, not a suggestion")}`,
  `${ins(A, "one")} and ${ins(A, "two with the same token")}`,
  `<!--mica:s+:${A}-->an orphan and ${c(B, "")}`,
  "no markers at all",
];

function apply(text: string, changes: readonly { from: number; to: number; insert: string }[]): string {
  return EditorState.create({ doc: text }).update({ changes: [...changes] }).newDoc.toString();
}

describe("markerDecisionChanges", () => {
  const core: Record<MarkerDecision, (text: string, token: string) => string | null> = { accept: markers.accept, reject: markers.reject, remove: markers.remove };

  for (const decision of ["accept", "reject", "remove"] as const) {
    it(`${decision} gives exactly the format library's text, or null where it gives null`, () => {
      for (const doc of DOCS) {
        for (const token of [A, B, "missing000"]) {
          const expected = core[decision](doc, token);
          const changes = markerDecisionChanges(doc, token, decision);
          if (expected === null) {
            expect(changes).toBeNull();
          } else {
            expect(apply(doc, changes ?? [])).toBe(expected);
          }
        }
      }
    });
  }

  it("cuts the markers and leaves the kept text in place, so positions in it stay", () => {
    const doc = `One ${ins(A, "new text")} two.`;
    const changes = markerDecisionChanges(doc, A, "accept") ?? [];
    expect(changes).toHaveLength(2);
    expect(changes.every((change) => change.insert === "")).toBe(true);
    const inKept = doc.indexOf("text");
    const mapped = EditorState.create({ doc }).changes(changes).mapPos(inKept);
    expect(apply(doc, changes).slice(mapped, mapped + 4)).toBe("text");
  });
});

describe("acceptSuggestion, rejectSuggestion and removeAnchor", () => {
  it("accept and reject leave what the format library leaves, as one undo step", () => {
    const doc = `- &#8288;${del(A, "Rolls")}${ins(A, "Buns")} with seeds`;
    const accepting = open(doc);
    expect(acceptSuggestion(accepting, A)).toBe(true);
    expect(accepting.state.doc.toString()).toBe(markers.accept(doc, A));
    expect(accepting.state.doc.toString()).toBe("- Buns with seeds");
    undo(accepting);
    expect(accepting.state.doc.toString()).toBe(doc);

    const rejecting = open(doc);
    expect(rejectSuggestion(rejecting, A)).toBe(true);
    expect(rejecting.state.doc.toString()).toBe(markers.reject(doc, A));
    expect(rejecting.state.doc.toString()).toBe("- Rolls with seeds");
  });

  it("returns false, and changes nothing, for a comment, a missing token and a read-only document", () => {
    const doc = `${c(A, "note")} and ${ins(B, "more")}`;
    const view = open(doc);
    expect(acceptSuggestion(view, A)).toBe(false);
    expect(rejectSuggestion(view, "missing000")).toBe(false);
    expect(view.state.doc.toString()).toBe(doc);
    const readOnly = open(doc, EditorState.readOnly.of(true));
    expect(acceptSuggestion(readOnly, B)).toBe(false);
    expect(removeAnchor(readOnly, A)).toBe(false);
    expect(readOnly.state.doc.toString()).toBe(doc);
  });

  it("removeAnchor takes a token's markers, orphans and guards included, and keeps the text", () => {
    const doc = `&#8288;${c(A, "note")} and <!--mica:c:${A}--> a stray one, ${c(B, "other")}`;
    const view = open(doc);
    expect(removeAnchor(view, A)).toBe(true);
    expect(view.state.doc.toString()).toBe(markers.remove(doc, A));
    expect(view.state.doc.toString()).toBe(`note and  a stray one, ${c(B, "other")}`);
    expect(removeAnchor(view, A)).toBe(false);
  });

  it("passes suggest mode and the pair filter untouched", () => {
    const filters = [
      suggestingFacet.of(true),
      suggestModeExtension({ isRemote: () => false, isOwnToken: () => false, mintToken: () => "minted0001" }),
      commentAnchorDecorationsExtension({ isRemote: () => false, isOwnToken: () => false, onActivate: () => {} }),
    ];
    const doc = `a ${del(A, "old")}${ins(A, "new")} b ${c(B, "note")}`;
    const view = open(doc, filters);
    expect(rejectSuggestion(view, A)).toBe(true);
    expect(view.state.doc.toString()).toBe(`a old b ${c(B, "note")}`);
    expect(removeAnchor(view, B)).toBe(true);
    expect(view.state.doc.toString()).toBe("a old b note");
  });
});
