// SPDX-License-Identifier: MIT
// @vitest-environment jsdom
/** The review layer as one extension, mounted in a view and wired to a host. */
import { Annotation, EditorState, type Extension, type StateEffect, type Transaction } from "@codemirror/state";
import { EditorView, runScopeHandlers } from "@codemirror/view";
import { markers } from "@micadocs/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { micaEditor, setEditable } from "../../src/editor.js";
import { selectionMenuItems } from "../../src/extensions/copyTextMenuItem.js";
import { applyBulkAccept, revertBulkAccept } from "../../src/review/bulkDecisions.js";
import { insertComment, reanchorComment } from "../../src/review/commands.js";
import { commentOwnershipFacet, commentsVisibilityFacet } from "../../src/review/commentAnchorDecorations.js";
import { isCommentRefusal } from "../../src/review/commentInsert.js";
import { commentMenuItem } from "../../src/review/commentMenuItem.js";
import { commentTagMarkers, commentTagsFacet } from "../../src/review/commentTagsLayer.js";
import { removeAnchor } from "../../src/review/decisions.js";
import { reviewHostFacet, type CommentTagInfo, type ReviewHost, type ThreadActivation } from "../../src/review/host.js";
import { refreshCommentOwnership, reviewLayer, setCommentTags, setCommentsVisibility, setSuggesting, type ReviewLayerOptions } from "../../src/review/reviewLayer.js";
import { suggestingFacet, suggestionRefused, suggestionTokenMinted } from "../../src/review/suggestMode.js";
import { must } from "../support/at.js";
import { testHost } from "../support/host.js";
import "../support/layout.js";

const MINE = "mineTokenA";
const THEIRS = "theirTokenB";
const c = (token: string, text: string) => `<!--mica:c:${token}-->${text}<!--/mica:c:${token}-->`;
const ins = (token: string, text: string) => `<!--mica:s+:${token}-->${text}<!--/mica:s:${token}-->`;
const del = (token: string, text: string) => `<!--mica:s-:${token}-->${text}<!--/mica:s:${token}-->`;

const views: EditorView[] = [];

afterEach(() => {
  for (const view of views.splice(0)) {
    view.dom.parentElement?.remove();
    view.destroy();
  }
});

interface TestHost extends ReviewHost {
  onThreadActivated: ReturnType<typeof vi.fn<(token: string, from: ThreadActivation) => void>>;
  requestComment: ReturnType<typeof vi.fn<() => void>>;
}

function testReviewHost(extra: Partial<ReviewHost> = {}): TestHost {
  return {
    isOwnThread: (token) => token !== THEIRS,
    onThreadActivated: vi.fn<(token: string, from: ThreadActivation) => void>(),
    requestComment: vi.fn<() => void>(),
    ...extra,
  } as TestHost;
}

/** What the transactions of a view reported through effects. */
interface Heard {
  minted: string[];
  refused: string[];
}

function open<H extends ReviewHost = TestHost>(doc: string, options: Partial<ReviewLayerOptions> & { host?: H } = {}, extra: Extension = []) {
  const host = options.host ?? (testReviewHost() as ReviewHost as H);
  const heard: Heard = { minted: [], refused: [] };
  const listen = EditorView.updateListener.of((update) => {
    for (const tr of update.transactions) {
      for (const effect of tr.effects as readonly StateEffect<unknown>[]) {
        if (effect.is(suggestionTokenMinted)) {
          heard.minted.push(effect.value.token);
        }
        if (effect.is(suggestionRefused)) {
          heard.refused.push(effect.value);
        }
      }
    }
  });
  const parent = document.createElement("div");
  document.body.appendChild(parent);
  const view = new EditorView({ state: EditorState.create({ doc, extensions: [reviewLayer({ ...options, host }), listen, extra] }), parent });
  views.push(view);
  return { view, host, heard };
}

function type(view: EditorView, pos: number, text: string) {
  view.dispatch({ changes: { from: pos, insert: text }, selection: { anchor: pos + text.length }, userEvent: "input.type" });
}

function press(view: EditorView, init: KeyboardEventInit): boolean {
  return runScopeHandlers(view, new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }), "editor");
}

describe("reviewLayer: what it installs", () => {
  it("starts with suggest mode off and comments minimized, or as the options say", () => {
    const plain = open("text").view;
    expect(plain.state.facet(suggestingFacet)).toBe(false);
    expect(plain.state.facet(commentsVisibilityFacet)).toBe("minimized");
    const set = open("text", { suggesting: true, visibility: "expanded" }).view;
    expect(set.state.facet(suggestingFacet)).toBe(true);
    expect(set.state.facet(commentsVisibilityFacet)).toBe("expanded");
  });

  it("gives the state its host, the Comment row and the record of bulk accepts", () => {
    const { view, host } = open(`a ${ins(MINE, "b")}`);
    expect(view.state.facet(reviewHostFacet)).toBe(host);
    expect(view.state.facet(selectionMenuItems)).toContain(commentMenuItem);
    const accepted = applyBulkAccept(view, [MINE], { canWrite: () => true });
    expect(accepted).toMatchObject({ ok: true, applied: [MINE] });
    expect(view.state.doc.toString()).toBe("a b");
    expect(revertBulkAccept(view, (accepted as { recordId: string }).recordId, null, { canWrite: () => true })).toMatchObject({ ok: true, restored: [MINE] });
  });

  it("runs suggest mode ahead of the pair filter", () => {
    // Backspace at the close marker of an own insertion: suggest mode takes
    // one character of it. The pair filter alone would delete both markers.
    const doc = `x${ins(MINE, "ab")}y`;
    const closeFrom = doc.indexOf(`<!--/mica:s:${MINE}-->`);
    const suggesting = open(doc, { suggesting: true }).view;
    suggesting.dispatch({ changes: { from: closeFrom, to: doc.indexOf("y") }, userEvent: "delete.backward" });
    expect(suggesting.state.doc.toString()).toBe(`x${ins(MINE, "a")}y`);
    const editing = open(doc).view;
    editing.dispatch({ changes: { from: closeFrom, to: doc.indexOf("y") }, userEvent: "delete.backward" });
    expect(editing.state.doc.toString()).toBe("xaby");
  });

  it("leaves a transaction the host calls remote alone, in both filters", () => {
    const fromElsewhere = Annotation.define<boolean>();
    const isRemote = (tr: Transaction) => tr.annotation(fromElsewhere) === true;
    const doc = `a ${c(MINE, "b")} c`;
    const { view } = open(doc, { suggesting: true, isRemote });
    view.dispatch({ changes: { from: doc.indexOf("<!--mica:c:"), to: doc.indexOf("b") }, annotations: fromElsewhere.of(true) });
    expect(view.state.doc.toString()).toBe(`a b<!--/mica:c:${MINE}--> c`);
  });
});

describe("reviewLayer: the host", () => {
  it("mints with the format library unless the host mints its own", () => {
    const first = open("hello", { suggesting: true });
    type(first.view, 5, "!");
    expect(first.heard.minted).toHaveLength(1);
    const token = must(first.heard.minted[0], "the token");
    expect(markers.isToken(token)).toBe(true);
    expect(token).toHaveLength(markers.DEFAULT_TOKEN_LENGTH);
    expect(first.view.state.doc.toString()).toBe(`hello${ins(token, "!")}`);

    const own = open("hello", { suggesting: true, host: testReviewHost({ mintToken: () => "hostToken01" }) });
    type(own.view, 5, "!");
    expect(own.view.state.doc.toString()).toBe(`hello${ins("hostToken01", "!")}`);
  });

  it("asks the host whose thread a suggestion is", () => {
    const { view } = open(`${ins(MINE, "mine")} ${ins(THEIRS, "theirs")}`);
    const drawn = Array.from(view.contentDOM.querySelectorAll(".cm-suggest-ins"));
    expect(drawn.map((el) => [el.textContent, el.classList.contains("cm-suggest-own")])).toEqual([
      ["mine", true],
      ["theirs", false],
    ]);
  });

  it("tells the host when a thread is pointed at: commented text, a margin tag, and someone else's suggestion", () => {
    const doc = `${c(MINE, "note")} and ${ins(THEIRS, "theirs")}`;
    const tags: CommentTagInfo[] = [{ token: MINE, label: "IB", title: "Ines Brask", color: "#6e56cf" }];
    const { view, host } = open(doc, { host: testReviewHost({ threadTags: () => tags }) });
    must(view.contentDOM.querySelector(".cm-comment-anchor")).dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    expect(host.onThreadActivated).toHaveBeenLastCalledWith(MINE, "anchor");

    const tag = must(commentTagMarkers(view)[0], "the tag").draw();
    must(view.dom.querySelector(".cm-comment-tags"), "the layer").appendChild(tag);
    tag.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    expect(host.onThreadActivated).toHaveBeenLastCalledWith(MINE, "tag");
    expect(host.onThreadActivated).toHaveBeenCalledTimes(2);

    view.dispatch({ selection: { anchor: doc.indexOf("theirs") + 2 } });
    expect(host.onThreadActivated).toHaveBeenLastCalledWith(THEIRS, "suggestion");
    expect(host.onThreadActivated).toHaveBeenCalledTimes(3);
  });

  it("passes the comment shortcut to the host, unless the host says the person may not comment", () => {
    const { view, host } = open("Text");
    expect(press(view, { key: "m", code: "KeyM", keyCode: 77, ctrlKey: true, altKey: true })).toBe(true);
    expect(host.requestComment).toHaveBeenCalledTimes(1);
    const closed = open("Text", { host: testReviewHost({ canComment: () => false }) });
    expect(press(closed.view, { key: "m", code: "KeyM", keyCode: 77, ctrlKey: true, altKey: true })).toBe(true);
    expect(closed.host.requestComment).not.toHaveBeenCalled();
  });

  it("starts no comment from the shortcut in a read-only document, where the menu has no Comment row either", () => {
    const chord = { key: "m", code: "KeyM", keyCode: 77, ctrlKey: true, altKey: true };
    const { view, host } = open("Text", {}, EditorState.readOnly.of(true));
    // The key is still the editor's, so nothing else on the page acts on it.
    expect(press(view, chord)).toBe(true);
    expect(host.requestComment).not.toHaveBeenCalled();
    expect(commentMenuItem(view, () => {})).toBeNull();
  });

  it("follows the assembled editor as it is made read-only and writable again", () => {
    const chord = { key: "m", code: "KeyM", keyCode: 77, ctrlKey: true, altKey: true };
    const host = testReviewHost();
    const parent = document.createElement("div");
    document.body.appendChild(parent);
    const view = new EditorView({ parent, state: EditorState.create({ doc: "Text", extensions: [micaEditor({ host: testHost(), editable: false, review: reviewLayer({ host }) })] }) });
    views.push(view);
    press(view, chord);
    expect(host.requestComment).not.toHaveBeenCalled();
    setEditable(view, true);
    press(view, chord);
    expect(host.requestComment).toHaveBeenCalledTimes(1);
    setEditable(view, false);
    press(view, chord);
    expect(host.requestComment).toHaveBeenCalledTimes(1);
  });

  it("works with a host that only answers whose thread is whose", () => {
    const { view } = open(`${c(MINE, "note")} text`, { host: { isOwnThread: () => true } });
    must(view.contentDOM.querySelector(".cm-comment-anchor")).dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    expect(press(view, { key: "m", code: "KeyM", keyCode: 77, ctrlKey: true, altKey: true })).toBe(true);
    expect(view.state.facet(commentTagsFacet)).toEqual([]);
  });
});

describe("reviewLayer: the values an application changes", () => {
  it("setSuggesting turns suggest mode on and off", () => {
    const { view } = open("hello");
    expect(setSuggesting(view, true)).toBe(true);
    type(view, 5, "!");
    expect(view.state.doc.toString()).toContain("<!--mica:s+:");
    expect(setSuggesting(view, false)).toBe(true);
    type(view, 0, "X");
    expect(view.state.doc.toString().startsWith("Xhello")).toBe(true);
  });

  it("setCommentsVisibility hides comment anchors and shows them again", () => {
    const { view } = open(`${c(MINE, "note")} text`);
    expect(view.contentDOM.querySelector(".cm-comment-anchor")).not.toBeNull();
    expect(setCommentsVisibility(view, "hidden")).toBe(true);
    expect(view.contentDOM.querySelector(".cm-comment-anchor")).toBeNull();
    expect(setCommentsVisibility(view, "expanded")).toBe(true);
    expect(view.contentDOM.querySelector(".cm-comment-anchor")).not.toBeNull();
  });

  it("setCommentTags takes the tags given, or asks the host again", () => {
    let tags: CommentTagInfo[] = [];
    const { view } = open(`${c(MINE, "note")} text`, { host: testReviewHost({ threadTags: () => tags }) });
    expect(commentTagMarkers(view)).toEqual([]);
    tags = [{ token: MINE, label: "IB", title: "Ines Brask", color: "#6e56cf" }];
    expect(setCommentTags(view)).toBe(true);
    expect(commentTagMarkers(view).map((tag) => tag.label)).toEqual(["IB"]);
    expect(setCommentTags(view, [{ token: MINE, label: "MO", title: "Mara Oven", color: "#3e63dd" }])).toBe(true);
    expect(commentTagMarkers(view).map((tag) => tag.label)).toEqual(["MO"]);
  });

  it("refreshCommentOwnership draws own and other people's suggestions again", () => {
    let own = false;
    const { view } = open(ins(MINE, "add"), { host: testReviewHost({ isOwnThread: () => own }) });
    expect(view.contentDOM.querySelector(".cm-suggest-own")).toBeNull();
    own = true;
    expect(refreshCommentOwnership(view)).toBe(true);
    expect(view.state.facet(commentOwnershipFacet)).toBe(1);
    expect(view.contentDOM.querySelector(".cm-suggest-own")).not.toBeNull();
  });

  it("each answers false, and does nothing, in an editor without the layer", () => {
    const parent = document.createElement("div");
    document.body.appendChild(parent);
    const bare = new EditorView({ state: EditorState.create({ doc: "text" }), parent });
    views.push(bare);
    expect(setSuggesting(bare, true)).toBe(false);
    expect(setCommentsVisibility(bare, "hidden")).toBe(false);
    expect(setCommentTags(bare, [])).toBe(false);
    expect(refreshCommentOwnership(bare)).toBe(false);
    expect(bare.state.facet(suggestingFacet)).toBe(false);
  });
});

describe("reviewLayer: suggesting over someone else's suggestion", () => {
  const cases: [string, string, (doc: string) => { from: number; to: number; insert: string; userEvent: string }][] = [
    ["typing inside their insertion", `a ${ins(THEIRS, "theirs")} b`, (doc) => ({ from: doc.indexOf("theirs") + 2, to: doc.indexOf("theirs") + 2, insert: "x", userEvent: "input.type" })],
    ["typing inside their deletion", `a ${del(THEIRS, "theirs")} b`, (doc) => ({ from: doc.indexOf("theirs") + 2, to: doc.indexOf("theirs") + 2, insert: "x", userEvent: "input.type" })],
    ["deleting inside their insertion", `a ${ins(THEIRS, "theirs")} b`, (doc) => ({ from: doc.indexOf("theirs"), to: doc.indexOf("theirs") + 3, insert: "", userEvent: "delete.backward" })],
    ["replacing text inside their deletion", `a ${del(THEIRS, "theirs")} b`, (doc) => ({ from: doc.indexOf("theirs"), to: doc.indexOf("theirs") + 6, insert: "ours", userEvent: "input.type" })],
    ["deleting from before it into it", `a ${ins(THEIRS, "theirs")} b`, (doc) => ({ from: 0, to: doc.indexOf("theirs") + 3, insert: "", userEvent: "delete.selection" })],
    ["replacing the whole of it and more", `a ${ins(THEIRS, "theirs")} b`, (doc) => ({ from: 0, to: doc.length, insert: "new", userEvent: "input.paste" })],
    ["typing between the two halves of their replacement", `a ${del(THEIRS, "old")}${ins(THEIRS, "new")} b`, (doc) => ({ from: doc.indexOf("<!--mica:s+:"), to: doc.indexOf("<!--mica:s+:"), insert: "x", userEvent: "input.type" })],
  ];

  for (const [name, doc, edit] of cases) {
    it(`${name} is refused, nothing changes, and an effect says why`, () => {
      const { view, heard } = open(doc, { suggesting: true });
      const { from, to, insert, userEvent } = edit(doc);
      view.dispatch({ changes: { from, to, insert }, userEvent });
      expect(view.state.doc.toString()).toBe(doc);
      expect(heard.refused).toEqual(["nested"]);
      expect(heard.minted).toEqual([]);
    });
  }

  it("the same edits in the person's own suggestion go through", () => {
    const doc = `a ${ins(MINE, "mine")} b`;
    const { view, heard } = open(doc, { suggesting: true });
    // Not `indexOf("mine")`: the token holds those letters too.
    type(view, doc.indexOf(">mine<") + 3, "x");
    expect(view.state.doc.toString()).toBe(`a ${ins(MINE, "mixne")} b`);
    expect(heard.refused).toEqual([]);
  });
});

describe("insertComment and reanchorComment", () => {
  it("writes a new comment's markers with the host's token, and reports the thread", () => {
    const { view } = open("say hello world", { host: testReviewHost({ mintToken: () => "hostToken01" }) });
    view.dispatch({ selection: { anchor: 4, head: 9 } });
    const result = insertComment(view);
    expect(result).toEqual({ token: "hostToken01", quote: "hello", wrapped: true });
    const text = view.state.doc.toString();
    expect(text).toBe(`say ${c("hostToken01", "hello")} world`);
    expect(view.state.selection.main.head).toBe(text.indexOf("<!--/mica:c:"));
  });

  it("is not turned into a suggestion in suggest mode, and is one undo-able change of its own", () => {
    const { view, heard } = open("say hello world", { suggesting: true });
    const result = insertComment(view, { from: 4, to: 9 });
    if (isCommentRefusal(result)) {
      throw new Error(`refused: ${result.refused}`);
    }
    expect(view.state.doc.toString()).toBe(`say ${c(result.token, "hello")} world`);
    expect(markers.isToken(result.token)).toBe(true);
    expect(heard.minted).toEqual([]);
    expect(removeAnchor(view, result.token)).toBe(true);
    expect(view.state.doc.toString()).toBe("say hello world");
  });

  it("marks a point for an empty selection, and leaves markers out of what it quotes", () => {
    const doc = `one ${c(THEIRS, "two")} three`;
    const { view } = open(doc);
    const point = insertComment(view, { from: 2, to: 2 });
    expect(point).toMatchObject({ quote: "", wrapped: false });
    const around = insertComment(view, { from: 0, to: view.state.doc.length });
    expect(around).toMatchObject({ quote: "one two three", wrapped: true });
  });

  it("refuses a read-only document and a place the format refuses", () => {
    const fence = "```py\nprices = load()\n```\n";
    const { view } = open(fence);
    expect(insertComment(view, { from: 6, to: 12 })).toEqual({ refused: "inside_code_block" });
    expect(view.state.doc.toString()).toBe(fence);
    const readOnly = open("text", {}, EditorState.readOnly.of(true)).view;
    expect(insertComment(readOnly, { from: 0, to: 4 })).toEqual({ refused: "read_only" });
    expect(reanchorComment(readOnly, MINE, { from: 0, to: 4 })).toBeNull();
  });

  it("attaches a thread again with its own token, and refuses an empty selection", () => {
    const { view } = open("hello world");
    expect(reanchorComment(view, MINE)).toBeNull();
    view.dispatch({ selection: { anchor: 6, head: 11 } });
    expect(reanchorComment(view, MINE)).toEqual({ token: MINE, quote: "world", wrapped: true });
    expect(view.state.doc.toString()).toBe(`hello ${c(MINE, "world")}`);
  });
});
