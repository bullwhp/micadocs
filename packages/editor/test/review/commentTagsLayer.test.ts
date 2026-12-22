// SPDX-License-Identifier: MIT
// @vitest-environment jsdom
/** The margin tags: which threads get one, what a tag is made of, and what a click on one reports. */
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, describe, expect, it, vi } from "vitest";
import { anchorScanField, commentsVisibilityFacet, type AnchorVisibility } from "../../src/review/commentAnchorDecorations.js";
import { TagMarker, commentTagMarkers, commentTagsFacet, commentTagsLayer, type CommentTagInfo } from "../../src/review/commentTagsLayer.js";
import { at, must } from "../support/at.js";
import "../support/layout.js";

const T = "tokenAAAAA";
const U = "tokenBBBBB";
const c = (token: string, text: string) => `<!--mica:c:${token}-->${text}<!--/mica:c:${token}-->`;
const TAGS: CommentTagInfo[] = [
  { token: T, label: "IB", title: "Ines Brask", color: "#6e56cf" },
  { token: U, label: "MO", title: "Mara Oven", color: "#3e63dd" },
];

const views: EditorView[] = [];

function open(doc: string, visibility: AnchorVisibility, tags: readonly CommentTagInfo[] = TAGS, onTagClick: (token: string) => void = () => {}) {
  const parent = document.createElement("div");
  document.body.appendChild(parent);
  const view = new EditorView({
    state: EditorState.create({ doc, extensions: [anchorScanField, commentsVisibilityFacet.of(visibility), commentTagsFacet.of(tags), commentTagsLayer(onTagClick)] }),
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
});

describe("commentTagMarkers", () => {
  it("places one tag per known comment thread, and only while comments are minimized", () => {
    const doc = `${c(T, "one")}\n\n${c(U, "two")}\n\n${c("unknownTok", "three")}`;
    const minimized = commentTagMarkers(open(doc, "minimized"));
    expect(minimized.map((tag) => tag.token).sort()).toEqual([T, U].sort());
    expect(minimized.every((tag) => tag.left >= 0)).toBe(true);
    expect(commentTagMarkers(open(doc, "expanded"))).toEqual([]);
    expect(commentTagMarkers(open(doc, "hidden"))).toEqual([]);
    expect(commentTagMarkers(open(doc, "minimized", []))).toEqual([]);
  });

  it("draws a tag once per token, and none for a suggestion", () => {
    const doc = `${c(T, "a")} ${c(T, "b")} <!--mica:s+:${U}-->x<!--/mica:s:${U}-->`;
    expect(commentTagMarkers(open(doc, "minimized")).map((tag) => tag.token)).toEqual([T]);
  });

  it("a drawn tag is a button with the token and the host's words, and never document text", () => {
    const tag = at(commentTagMarkers(open(c(T, "<img onerror=x>"), "minimized")), 0);
    const el = tag.draw();
    expect(el.tagName).toBe("BUTTON");
    expect(el.className).toBe("cm-comment-tag");
    expect(el.dataset.anchorToken).toBe(T);
    expect(el.textContent).toBe("IB");
    expect(el.title).toBe("Ines Brask");
    expect(el.getAttribute("aria-label")).toBe("Ines Brask");
    expect(el.innerHTML).not.toContain("<img");
  });

  it("folds the threads a line has no room for into one more tag", () => {
    const tokens = ["threadAAA1", "threadAAA2", "threadAAA3", "threadAAA4"];
    const tags = tokens.map((token, index) => ({ token, label: `T${index + 1}`, title: `Person ${index + 1}`, color: "#30a46c" }));
    const drawn = commentTagMarkers(open(tokens.map((token) => c(token, "x")).join(" "), "minimized", tags));
    expect(drawn.map((tag) => tag.label)).toEqual(["T1", "T2", "+2"]);
    const more = at(drawn, 2);
    expect(more.token).toBe("threadAAA3");
    expect(more.title).toBe("Person 3, Person 4");
    expect(more.draw().className).toBe("cm-comment-tag cm-comment-tag-more");
    expect(at(drawn, 1).left).toBeGreaterThan(at(drawn, 0).left);
  });

  it("an updated tag takes the new values in place", () => {
    const before = new TagMarker(T, 10, 20, "IB", "Ines Brask", "#6e56cf");
    const after = new TagMarker(U, 30, 40, "MO", "Mara Oven", "", true);
    const el = before.draw();
    expect(el.style.top).toBe("10px");
    expect(after.update(el, before)).toBe(true);
    expect(el.dataset.anchorToken).toBe(U);
    expect(el.style.top).toBe("30px");
    expect(el.style.left).toBe("40px");
    expect(el.style.backgroundColor).toBe("");
    expect(el.textContent).toBe("MO");
    expect(el.classList.contains("cm-comment-tag-more")).toBe(true);
  });
});

describe("commentTagsLayer", () => {
  it("draws the tags in its own layer and reports a press on one", () => {
    const onTagClick = vi.fn<(token: string) => void>();
    const view = open(`${c(T, "one")} plain`, "minimized", TAGS, onTagClick);
    view.requestMeasure();
    const layer = must(view.dom.querySelector(".cm-comment-tags"), "the layer");
    const tag = at(commentTagMarkers(view), 0).draw();
    layer.appendChild(tag);
    const press = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    tag.dispatchEvent(press);
    expect(onTagClick).toHaveBeenCalledWith(T);
    expect(press.defaultPrevented).toBe(true);

    const elsewhere = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    view.contentDOM.dispatchEvent(elsewhere);
    expect(onTagClick).toHaveBeenCalledTimes(1);
  });
});
