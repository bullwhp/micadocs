// SPDX-License-Identifier: MIT
// @vitest-environment jsdom
/**
 * Hostile input leaves the page inert. A document is text someone else
 * wrote, and so is whatever a host passes on from one. Nothing in a marker,
 * a token or a tag may become an element, an event handler or an address
 * the page loads.
 */
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { markers } from "@micadocs/core";
import { afterEach, describe, expect, it } from "vitest";
import { MICA_MARKDOWN_EXTENSIONS } from "../../src/markdown/parser.js";
import { applyBulkAccept } from "../../src/review/bulkDecisions.js";
import { insertComment } from "../../src/review/commands.js";
import { anchorScanField, scrollToAnchor, setActiveAnchor } from "../../src/review/commentAnchorDecorations.js";
import { commentMenuItem } from "../../src/review/commentMenuItem.js";
import { commentTagMarkers } from "../../src/review/commentTagsLayer.js";
import { acceptSuggestion, rejectSuggestion, removeAnchor } from "../../src/review/decisions.js";
import type { CommentTagInfo, ReviewHost } from "../../src/review/host.js";
import { reviewLayer, setCommentTags } from "../../src/review/reviewLayer.js";
import "../support/layout.js";

const T = "tokenAAAAA";
const U = "tokenBBBBB";
const MARKUP = '"><img src=x onerror=alert(1)><script>alert(2)</script>';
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

function open(doc: string, host: Partial<ReviewHost> = {}): EditorView {
  const parent = document.createElement("div");
  document.body.appendChild(parent);
  const view = new EditorView({
    state: EditorState.create({
      doc,
      extensions: [
        markdown({ base: markdownLanguage, extensions: MICA_MARKDOWN_EXTENSIONS }),
        reviewLayer({ host: { isOwnThread: () => false, requestComment: () => {}, ...host }, suggesting: true, visibility: "minimized" }),
      ],
    }),
    parent,
  });
  views.push(view);
  return view;
}

const TOKEN_VALUE = /^[A-Za-z0-9_-]{6,32}$/;

/**
 * Everything under `root` is checked: no element that loads or runs
 * anything, no handler attribute, no address, and only tokens where a token
 * goes. The editor library pads a widget at a line's edge with an empty
 * image of its own, which has no address; the attribute check covers it.
 */
function expectInert(root: Element): void {
  expect(root.querySelector("script, img:not(.cm-widgetBuffer), iframe, object, embed, link, style, form, input, a[href], svg image, svg use, foreignObject")).toBeNull();
  for (const el of [root, ...root.querySelectorAll("*")]) {
    for (const attr of el.attributes) {
      expect(attr.name.toLowerCase().startsWith("on"), `${el.tagName} has ${attr.name}`).toBe(false);
      expect(["href", "src", "srcdoc", "action", "formaction", "xlink:href"]).not.toContain(attr.name.toLowerCase());
      if (attr.name === "data-anchor-token") {
        expect(attr.value).toMatch(TOKEN_VALUE);
      }
      if (attr.name === "style") {
        expect(attr.value).not.toMatch(/url\s*\(|expression|javascript:|@import/i);
      }
    }
  }
}

/** Select everything, so every hidden marker is drawn as written, then put the cursor back. */
function reveal(view: EditorView): void {
  view.dispatch({ selection: { anchor: 0, head: view.state.doc.length } });
  expectInert(view.dom);
  view.dispatch({ selection: { anchor: 0 } });
}

describe("hostile markers", () => {
  const hostileToken = `<!--mica:c:${MARKUP}-->text<!--/mica:c:${MARKUP}-->`;
  const docs: [string, string][] = [
    ["a marker whose token holds markup", `Before ${hostileToken} after.`],
    ["a token with a quote and an event handler", '<!--mica:c:abc" onmouseover="alert(1)-->text<!--/mica:c:abc" onmouseover="alert(1)-->'],
    ["a token longer than the format allows", c("a".repeat(40), "text")],
    ["markup between a comment's markers", c(T, "<img src=x onerror=alert(1)> and <script>alert(1)</script>")],
    ["markup inside a suggestion", `${ins(T, "<iframe src=//evil.example></iframe>")} ${del(U, "<svg onload=alert(1)>")}`],
    ["a marker inside a marker", `<!--mica:c:${T}<!--mica:c:${U}-->-->text<!--/mica:c:${T}-->`],
    ["the same token nested in itself", c(T, `outer ${c(T, "inner")} outer`)],
    ["pairs that cross", `<!--mica:c:${T}-->one <!--mica:s+:${U}-->two<!--/mica:c:${T}--> three<!--/mica:s:${U}-->`],
    ["an open marker with no close", `<!--mica:c:${T}-->never closed <img src=x onerror=alert(1)>`],
    ["a close marker with no open", `text<!--/mica:s:${T}--> more<!--/mica:c:${U}-->`],
    ["an open marker of each kind, none closed", `<!--mica:c:${T}--><!--mica:s+:${T}--><!--mica:s-:${T}--><!--mica:s:${T}-->`],
    ["a close marker before its open marker", `<!--/mica:c:${T}-->text<!--mica:c:${T}-->`],
    ["a suggestion closed as a comment", `<!--mica:s+:${T}-->text<!--/mica:c:${T}-->`],
    ["a guard with nothing after it, and guards in a row", `&#8288;&#8288;⁠${c(T, "x")}&#8288;`],
    ["a point comment and an empty suggestion", `${c(T, "")}${ins(U, "")}`],
    ["a marker in a link's address and in an image", `[x](javascript:alert(1)${c(T, "y")}) ![z](${c(U, "data:text/html,<script>alert(1)</script>")})`],
    ["hundreds of unclosed markers", Array.from({ length: 300 }, (_, i) => `<!--mica:c:tok${String(i).padStart(6, "0")}-->`).join("x")],
  ];

  for (const [name, doc] of docs) {
    it(`${name} draws nothing that runs or loads`, () => {
      const view = open(doc);
      expectInert(view.dom);
      // What the page shows is the document's own characters, never an element made from them.
      expect(view.state.doc.toString()).toBe(doc);
      reveal(view);
      // Every way the layer acts on a thread, pointed at whatever the scan found.
      const tokens = [...new Set([...view.state.field(anchorScanField).tokens, T, U, MARKUP])];
      for (const token of tokens) {
        view.dispatch({ effects: setActiveAnchor.of(token) });
        scrollToAnchor(view, token);
        expectInert(view.dom);
      }
      view.dispatch({ changes: { from: 0, insert: "typed " }, userEvent: "input.type" });
      view.dispatch({ changes: { from: 0, to: Math.min(3, view.state.doc.length) }, userEvent: "delete.backward" });
      expectInert(view.dom);
      for (const token of tokens) {
        acceptSuggestion(view, token);
        rejectSuggestion(view, token);
        removeAnchor(view, token);
      }
      applyBulkAccept(view, tokens, { canWrite: () => true });
      expectInert(view.dom);
      reveal(view);
    });
  }

  it("a token that is not a token is not a marker: it is shown as the text it is", () => {
    const view = open(`Before ${hostileToken} after.`);
    expect(view.state.field(anchorScanField)).toMatchObject({ segments: [], orphans: [] });
    expect(view.contentDOM.querySelector(".cm-comment-anchor, .cm-anchor-marker, [data-anchor-token]")).toBeNull();
    expect(view.contentDOM.textContent).toContain(MARKUP);
  });

  it("refuses to write a marker with a token that is not a token", () => {
    const view = open("say hello world", { mintToken: () => MARKUP });
    expect(insertComment(view, { from: 4, to: 9 })).toEqual({ refused: "invalid_token" });
    view.dispatch({ changes: { from: 4, insert: "x" }, userEvent: "input.type" });
    expect(view.state.doc.toString()).toBe("say hello world");
    expect(markers.hasMarkerShape(view.state.doc.toString())).toBe(false);
    expectInert(view.dom);
  });
});

describe("hostile tags", () => {
  const doc = `${c(T, "one")} and ${c(U, "two")}`;
  const hostile: CommentTagInfo[] = [
    { token: T, label: "<img src=x onerror=alert(1)>", title: '"><script>alert(1)</script>', color: "red; background-image: url(https://evil.example/x.png)" },
    { token: U, label: "<b>B</b>", title: "<svg onload=alert(1)>", color: "url(https://evil.example/y.png)" },
  ];

  function drawn(view: EditorView): HTMLElement[] {
    const layer = view.dom.querySelector(".cm-comment-tags") ?? view.dom;
    return commentTagMarkers(view).map((tag) => layer.appendChild(tag.draw()));
  }

  it("a label and a title with markup are text, and a colour that is not a colour is dropped", () => {
    const view = open(doc, { threadTags: () => hostile });
    const tags = drawn(view);
    expect(tags.length).toBeGreaterThan(0);
    for (const [index, tag] of tags.entries()) {
      expect(tag.children).toHaveLength(0);
      expect(tag.textContent).toBe(hostile[index]?.label);
      expect(tag.title).toBe(hostile[index]?.title);
      expect(tag.getAttribute("aria-label")).toBe(hostile[index]?.title);
      expect(tag.getAttribute("style") ?? "").not.toContain("evil.example");
      expect(tag.style.backgroundImage).toBe("");
    }
    expectInert(view.dom);
  });

  it("a tag for a token that is not in the document, or is not a token, is never drawn", () => {
    const view = open(doc, { threadTags: () => [{ token: MARKUP, label: "X", title: "X", color: "#fff" }] });
    expect(commentTagMarkers(view)).toEqual([]);
    setCommentTags(view, [...hostile, { token: "missing000", label: "M", title: "M", color: "#000" }]);
    expect(commentTagMarkers(view).map((tag) => tag.token)).toEqual([T, U]);
    drawn(view);
    expectInert(view.dom);
  });

  it("the names folded into a +N tag are text too", () => {
    const tokens = ["threadAAA1", "threadAAA2", "threadAAA3", "threadAAA4"];
    const tags = tokens.map((token) => ({ token, label: "<i>", title: `<img src=x onerror=alert(1)> ${token}`, color: "#30a46c" }));
    const view = open(tokens.map((token) => c(token, "x")).join(" "), { threadTags: () => tags });
    const more = drawn(view).find((tag) => tag.classList.contains("cm-comment-tag-more"));
    expect(more?.textContent).toBe("+2");
    expect(more?.children).toHaveLength(0);
    expect(more?.title).toContain("<img src=x onerror=alert(1)> threadAAA3");
    expectInert(view.dom);
  });
});

describe("a hostile host icon", () => {
  it("is path data on a path, whatever it holds", () => {
    const view = open("alpha", { commentIcon: MARKUP });
    const row = commentMenuItem(view, () => {});
    expect(row?.querySelector("path")?.getAttribute("d")).toBe(MARKUP);
    // The lead, the icon and its one path, and the label: nothing else was made.
    expect(row?.querySelectorAll("*").length).toBe(4);
    if (row) {
      expectInert(row);
    }
  });
});
