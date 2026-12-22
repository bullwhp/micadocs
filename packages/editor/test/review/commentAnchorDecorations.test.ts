// SPDX-License-Identifier: MIT
// @vitest-environment jsdom
/** Comment anchors and suggestion segments in a mounted view: what is drawn, the pair rule, and activation. */
import { Annotation, Compartment, EditorState } from "@codemirror/state";
import type { Transaction } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ANCHOR_FLASH_DURATION_MS,
  activeAnchorField,
  anchorScanField,
  anchorSegmentsIn,
  commentAnchorAnnotation,
  commentAnchorDecorationsExtension,
  commentAnchorDisplayExtension,
  commentOwnershipFacet,
  commentsVisibilityFacet,
  firstSegmentFor,
  flashAnchor,
  pairPreservingChanges,
  scrollToAnchor,
  segmentAt,
  setActiveAnchor,
  suggestBypass,
  type AnchorVisibility,
} from "../../src/review/commentAnchorDecorations.js";
import { must } from "../support/at.js";
import "../support/layout.js";

const T = "tokenAAAAA";
const U = "tokenBBBBB";

const c = (token: string, text: string) => `<!--mica:c:${token}-->${text}<!--/mica:c:${token}-->`;
const ins = (token: string, text: string) => `<!--mica:s+:${token}-->${text}<!--/mica:s:${token}-->`;
const del = (token: string, text: string) => `<!--mica:s-:${token}-->${text}<!--/mica:s:${token}-->`;

/** Stands for whatever a host that syncs the text marks a transaction with that is not this editor's own user's. */
const fromElsewhere = Annotation.define<boolean>();

const options = {
  isRemote: (tr: Transaction) => tr.annotation(fromElsewhere) === true,
  isOwnToken: (token: string) => token !== U,
  onActivate: vi.fn<(token: string, from: "anchor" | "suggestion") => void>(),
};

const views: EditorView[] = [];

function open(doc: string, visibility: AnchorVisibility = "minimized"): EditorView {
  const parent = document.createElement("div");
  document.body.appendChild(parent);
  const view = new EditorView({
    state: EditorState.create({ doc, extensions: [commentsVisibilityFacet.of(visibility), commentAnchorDecorationsExtension(options)] }),
    parent,
  });
  views.push(view);
  return view;
}

afterEach(() => {
  for (const view of views.splice(0)) {
    view.dom.parentElement?.remove();
    view.destroy();
  }
  options.onActivate.mockClear();
});

describe("commentAnchorDecorations: what is drawn", () => {
  it("hides a paired marker and shows it as written when the selection touches it", () => {
    const view = open(`a ${c(T, "b")} c`);
    expect(view.contentDOM.querySelectorAll(".cm-anchor-marker")).toHaveLength(2);
    expect(view.contentDOM.textContent).toBe("a b c");
    view.dispatch({ selection: { anchor: 0, head: view.state.doc.length } });
    expect(view.contentDOM.querySelectorAll(".cm-anchor-marker-raw")).toHaveLength(2);
    expect(view.contentDOM.textContent).toContain("<!--mica:c:");
  });

  it("shows an orphan marker as written", () => {
    const view = open(`a <!--mica:c:${T}--> b`);
    expect(view.contentDOM.querySelectorAll(".cm-anchor-marker")).toHaveLength(0);
    expect(view.contentDOM.querySelector(".cm-anchor-marker-raw")?.textContent).toBe(`<!--mica:c:${T}-->`);
  });

  it("draws s+ as cm-suggest-ins, s- as cm-suggest-del and c as cm-comment-anchor", () => {
    const view = open(`${ins(T, "add")} ${del(U, "cut")} ${c(T, "note")}`);
    expect(view.contentDOM.querySelector(".cm-suggest-ins")?.textContent).toBe("add");
    expect(view.contentDOM.querySelector(".cm-suggest-ins")?.classList.contains("cm-suggest-own")).toBe(true);
    expect(view.contentDOM.querySelector(".cm-suggest-del")?.textContent).toBe("cut");
    expect(view.contentDOM.querySelector(".cm-suggest-del")?.classList.contains("cm-suggest-own")).toBe(false);
    expect(view.contentDOM.querySelector(".cm-comment-anchor")?.getAttribute("data-anchor-token")).toBe(T);
  });

  it("draws no comment anchor when comments are hidden, while suggestions stay", () => {
    const view = open(`${ins(T, "add")} ${c(T, "note")}`, "hidden");
    expect(view.contentDOM.querySelector(".cm-comment-anchor")).toBeNull();
    expect(view.contentDOM.querySelector(".cm-suggest-ins")).not.toBeNull();
    // The markers are still hidden.
    expect(view.contentDOM.textContent).toBe("add note");
  });

  it("draws a tick for a comment with nothing between its markers", () => {
    const view = open(`ab${c(T, "")}cd`);
    const point = must(view.contentDOM.querySelector(".cm-comment-point"), "the point");
    expect(point.getAttribute("data-anchor-token")).toBe(T);
    expect(point.getAttribute("role")).toBe("button");
    expect(point.getAttribute("aria-label")).toBe("Comment");
  });

  it("draws the active thread stronger, and draws again when ownership is said to have changed", () => {
    const view = open(`${c(T, "note")} and ${c(U, "more")}`);
    view.dispatch({ effects: setActiveAnchor.of(U) });
    expect(view.state.field(activeAnchorField)).toBe(U);
    expect(view.contentDOM.querySelector(".cm-comment-anchor-active")?.textContent).toBe("more");

    let own = false;
    const ownership = new Compartment();
    const parent = document.createElement("div");
    document.body.appendChild(parent);
    const flipping = new EditorView({
      state: EditorState.create({
        doc: ins(T, "add"),
        extensions: [ownership.of(commentOwnershipFacet.of(0)), commentAnchorDisplayExtension({ isOwnToken: () => own, onActivate: () => {} })],
      }),
      parent,
    });
    views.push(flipping);
    expect(flipping.contentDOM.querySelector(".cm-suggest-own")).toBeNull();
    own = true;
    flipping.dispatch({ effects: ownership.reconfigure(commentOwnershipFacet.of(1)) });
    expect(flipping.contentDOM.querySelector(".cm-suggest-own")).not.toBeNull();
  });
});

describe("commentAnchorDecorations: the scan", () => {
  it("reads segments from the field, or scans on the spot without it", () => {
    const doc = `a ${c(T, "b")} ${ins(U, "c")}`;
    const withField = EditorState.create({ doc, extensions: [anchorScanField] });
    const bare = EditorState.create({ doc });
    expect(anchorSegmentsIn(withField).map((segment) => segment.token)).toEqual([T, U]);
    expect(anchorSegmentsIn(bare)).toEqual(anchorSegmentsIn(withField));
    expect(firstSegmentFor(bare, U)?.kind).toBe("s+");
    expect(firstSegmentFor(bare, "missing000")).toBeNull();
  });

  it("keeps one empty scan through edits that cannot add a marker, and scans again for one that can", () => {
    const state = EditorState.create({ doc: "plain", extensions: [anchorScanField] });
    const empty = state.field(anchorScanField);
    const typed = state.update({ changes: { from: 5, insert: " text" } }).state;
    expect(typed.field(anchorScanField)).toBe(empty);
    const pasted = typed.update({ changes: { from: 0, insert: c(T, "x") } }).state;
    expect(pasted.field(anchorScanField).segments).toHaveLength(1);
    const cleared = pasted.update({ changes: { from: 0, to: pasted.doc.length } }).state;
    expect(cleared.field(anchorScanField)).toBe(empty);
  });

  it("scans again when one typed character completes a marker that was already there but for that character", () => {
    // Without its last character the open marker is not a marker, and a close marker with nothing to close is not one either.
    const doc = `a <!--mica:c:${T}--b<!--/mica:c:${T}--> c`;
    const state = EditorState.create({ doc, extensions: [anchorScanField] });
    expect(state.field(anchorScanField)).toMatchObject({ segments: [], orphans: [] });
    const completed = state.update({ changes: { from: doc.indexOf("--b") + 2, insert: ">" } }).state;
    expect(completed.doc.toString()).toBe(`a ${c(T, "b")} c`);
    expect(completed.field(anchorScanField).segments.map((segment) => segment.token)).toEqual([T]);
  });

  it("scans again when a deletion joins two pieces into a marker", () => {
    const doc = `a <!--mica:c:${T.slice(0, 5)} ${T.slice(5)}-->b<!--/mica:c:${T}--> c`;
    const state = EditorState.create({ doc, extensions: [anchorScanField] });
    expect(state.field(anchorScanField)).toMatchObject({ segments: [], orphans: [] });
    const gap = doc.indexOf(" ", 3);
    const joined = state.update({ changes: { from: gap, to: gap + 1 } }).state;
    expect(joined.doc.toString()).toBe(`a ${c(T, "b")} c`);
    expect(joined.field(anchorScanField).segments.map((segment) => segment.token)).toEqual([T]);
  });

  it("hides a marker completed by typing, and keeps its pair whole from then on", () => {
    const doc = `a <!--mica:c:${T}--b<!--/mica:c:${T}--> c`;
    const view = open(doc);
    expect(view.contentDOM.querySelectorAll(".cm-anchor-marker")).toHaveLength(0);
    view.dispatch({ changes: { from: doc.indexOf("--b") + 2, insert: ">" }, selection: { anchor: 0 }, userEvent: "input.type" });
    expect(view.contentDOM.querySelectorAll(".cm-anchor-marker")).toHaveLength(2);
    expect(view.contentDOM.textContent).toBe("a b c");
    // Deleting the open marker takes the close marker with it.
    const segment = must(firstSegmentFor(view.state, T), "the segment");
    view.dispatch({ changes: { from: segment.start, to: segment.innerStart }, userEvent: "delete.backward" });
    expect(view.state.doc.toString()).toBe("a b c");
  });

  it("finds the innermost segment at a position, by family when asked", () => {
    const doc = c(T, `a ${ins(U, "b")} c`);
    const segments = anchorSegmentsIn(EditorState.create({ doc }));
    const inB = doc.indexOf("b");
    expect(segmentAt(segments, inB)?.token).toBe(U);
    expect(segmentAt(segments, inB, "c")?.token).toBe(T);
    expect(segmentAt(segments, inB, "s")?.token).toBe(U);
    expect(segmentAt(segments, doc.indexOf("a "), "s")).toBeNull();
    expect(segmentAt(segments, 0)).toBeNull();
  });
});

describe("commentAnchorDecorations: the pair rule", () => {
  it("deleting one marker deletes its pair and keeps the text", () => {
    const doc = `a ${c(T, "b")} c`;
    const view = open(doc);
    const openFrom = doc.indexOf("<!--mica:c:");
    const openTo = doc.indexOf("b");
    view.dispatch({ changes: { from: openFrom, to: openTo }, userEvent: "delete.backward" });
    expect(view.state.doc.toString()).toBe("a b c");
  });

  it("a deletion that cuts into one marker takes the rest of it and its partner", () => {
    const doc = `a ${c(T, "b")} c`;
    const view = open(doc);
    const closeFrom = doc.indexOf("<!--/mica:c:");
    view.dispatch({ changes: { from: closeFrom - 1, to: closeFrom + 5 }, userEvent: "delete.selection" });
    expect(view.state.doc.toString()).toBe("a  c");
  });

  it("leaves alone a deletion from elsewhere, the layer's own changes, and undo", () => {
    const doc = `a ${c(T, "b")} c`;
    const openFrom = doc.indexOf("<!--mica:c:");
    const openTo = doc.indexOf("b");
    const half = `a b<!--/mica:c:${T}--> c`;
    const remote = open(doc);
    remote.dispatch({ changes: { from: openFrom, to: openTo }, annotations: fromElsewhere.of(true) });
    expect(remote.state.doc.toString()).toBe(half);
    const bypass = open(doc);
    bypass.dispatch({ changes: { from: openFrom, to: openTo }, annotations: suggestBypass.of(true) });
    expect(bypass.state.doc.toString()).toBe(half);
    const anchoring = open(doc);
    anchoring.dispatch({ changes: { from: openFrom, to: openTo }, annotations: commentAnchorAnnotation.of(true) });
    expect(anchoring.state.doc.toString()).toBe(half);
    const undone = open(doc);
    undone.dispatch({ changes: { from: openFrom, to: openTo }, userEvent: "undo" });
    expect(undone.state.doc.toString()).toBe(half);
  });

  it("a guard is hidden with its marker and goes with the pair", () => {
    const doc = `- &#8288;<!--mica:c:${T}-->Rolls⁠<!--/mica:c:${T}--> with seeds`;
    const view = open(doc);
    expect(view.contentDOM.querySelectorAll(".cm-anchor-marker")).toHaveLength(2);
    expect(view.contentDOM.textContent).toBe("- Rolls with seeds");
    // Deleting the close marker alone, guard and all, takes the open marker and its guard too.
    const closeFrom = doc.indexOf("⁠");
    view.dispatch({ changes: { from: closeFrom, to: doc.indexOf(" with") }, userEvent: "delete.backward" });
    expect(view.state.doc.toString()).toBe("- Rolls with seeds");
  });

  it("pairPreservingChanges is empty when both markers are already covered", () => {
    const doc = `a ${c(T, "b")} c`;
    const state = EditorState.create({ doc, extensions: [anchorScanField] });
    const tr = state.update({ changes: { from: 0, to: doc.length } });
    expect(pairPreservingChanges(tr)).toEqual([]);
  });

  it("the cursor steps over a hidden marker as one unit", () => {
    const doc = `a${c(T, "b")}c`;
    const view = open(doc);
    const ranges = view.state.facet(EditorView.atomicRanges).map((source) => source(view));
    const spans: [number, number][] = [];
    for (const set of ranges) {
      set.between(0, doc.length, (from, to) => {
        spans.push([from, to]);
      });
    }
    expect(spans).toEqual([
      [1, doc.indexOf("b")],
      [doc.indexOf("b") + 1, doc.length - 1],
    ]);
  });
});

describe("commentAnchorDecorations: activation", () => {
  it("reports the cursor entering someone else's suggestion once, and never an own one", () => {
    const doc = `x ${ins(U, "theirs")} ${ins(T, "mine")} y`;
    const view = open(doc);
    const inTheirs = doc.indexOf("theirs") + 1;
    view.dispatch({ selection: { anchor: inTheirs } });
    view.dispatch({ selection: { anchor: inTheirs + 1 } });
    expect(options.onActivate).toHaveBeenCalledTimes(1);
    expect(options.onActivate).toHaveBeenCalledWith(U, "suggestion");
    view.dispatch({ selection: { anchor: doc.indexOf("mine") + 1 } });
    expect(options.onActivate).toHaveBeenCalledTimes(1);
  });

  it("reports a press on commented text and on a point comment, whoever wrote it", () => {
    const view = open(`${c(T, "note")} ${c(U, "")} plain`);
    const press = (element: Element) => element.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    press(must(view.contentDOM.querySelector(".cm-comment-anchor"), "the anchor"));
    expect(options.onActivate).toHaveBeenLastCalledWith(T, "anchor");
    press(must(view.contentDOM.querySelector(".cm-comment-point"), "the point"));
    expect(options.onActivate).toHaveBeenLastCalledWith(U, "anchor");
    expect(options.onActivate).toHaveBeenCalledTimes(2);
    press(must(view.contentDOM.querySelector(".cm-line"), "the line"));
    expect(options.onActivate).toHaveBeenCalledTimes(2);
  });

  it("scrollToAnchor returns false for a missing token and flashes a present one", () => {
    const view = open(`a ${c(T, "b")} c`);
    expect(scrollToAnchor(view, U)).toBe(false);
    vi.useFakeTimers();
    try {
      expect(scrollToAnchor(view, T)).toBe(true);
      expect(view.contentDOM.querySelector(".cm-comment-anchor-flash")).not.toBeNull();
      expect(view.contentDOM.querySelector(".cm-comment-anchor-active")).not.toBeNull();
      vi.runAllTimers();
      expect(view.contentDOM.querySelector(".cm-comment-anchor-flash")).toBeNull();
      flashAnchor(view, T);
      expect(view.contentDOM.querySelector(".cm-comment-anchor-flash")).not.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("leaves no timer behind when the editor is destroyed during a flash, or in an editor that draws no anchors", () => {
    vi.useFakeTimers();
    const started = vi.spyOn(globalThis, "setTimeout");
    const cleared = vi.spyOn(globalThis, "clearTimeout");
    // The flash timers still waiting. The editor runs timers of its own, which this leaves out.
    const waiting = () => {
      const done = new Set(cleared.mock.calls.map(([id]) => id));
      return started.mock.results.filter((result, index) => started.mock.calls[index]?.[1] === ANCHOR_FLASH_DURATION_MS && !done.has(result.value as never)).length;
    };
    try {
      const view = open(`a ${c(T, "b")} c`);
      flashAnchor(view, T);
      expect(view.contentDOM.querySelector(".cm-comment-anchor-flash")).not.toBeNull();
      expect(waiting()).toBe(1);
      const dispatch = vi.spyOn(view, "dispatch");
      views.splice(views.indexOf(view), 1);
      view.dom.parentElement?.remove();
      view.destroy();
      expect(waiting()).toBe(0);
      vi.advanceTimersByTime(ANCHOR_FLASH_DURATION_MS);
      expect(dispatch).not.toHaveBeenCalled();

      const parent = document.createElement("div");
      document.body.appendChild(parent);
      const bare = new EditorView({ state: EditorState.create({ doc: `a ${c(T, "b")} c` }), parent });
      views.push(bare);
      flashAnchor(bare, T);
      expect(waiting()).toBe(0);
    } finally {
      started.mockRestore();
      cleared.mockRestore();
      vi.useRealTimers();
    }
  });
});
