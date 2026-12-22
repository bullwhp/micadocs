// SPDX-License-Identifier: MIT
// @vitest-environment jsdom
/** The context menu's "Comment" row: where it stands, when it is offered, and what a click on it does. */
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { EditorSelection, EditorState, type Extension, type SelectionRange } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, describe, expect, it, vi } from "vitest";
import { appendCopyTextGroup, selectionMenuItems } from "../../src/extensions/copyTextMenuItem.js";
import { formatMenuExtension, openFormatMenu } from "../../src/extensions/formatMenu.js";
import { menuRowLabel } from "../../src/extensions/menuRow.js";
import { COMMENT_ICON, appendCommentItem, commentMenuItem, commentRowAvailable } from "../../src/review/commentMenuItem.js";
import { reviewHostFacet, type ReviewHost } from "../../src/review/host.js";
import { at, must } from "../support/at.js";
import { testHost } from "../support/host.js";
import "../support/layout.js";

const views: EditorView[] = [];

afterEach(() => {
  for (const view of views.splice(0)) {
    view.destroy();
  }
  document.body.replaceChildren();
});

function reviewHost(extra: Partial<ReviewHost> = {}): ReviewHost & { requestComment: ReturnType<typeof vi.fn<() => void>> } {
  return { isOwnThread: () => true, requestComment: vi.fn<() => void>(), ...extra } as ReviewHost & { requestComment: ReturnType<typeof vi.fn<() => void>> };
}

function makeView(doc: string, sel: SelectionRange, extra: Extension = []) {
  const view = new EditorView({
    state: EditorState.create({ doc, selection: sel, extensions: [markdown({ base: markdownLanguage }), formatMenuExtension(testHost()), selectionMenuItems.of(commentMenuItem), extra] }),
    parent: document.body,
  });
  views.push(view);
  return view;
}

function menuOf(view: EditorView): HTMLElement {
  openFormatMenu(view, 2, true);
  return must(document.querySelector<HTMLElement>(".cm-live-format-menu"), "the menu");
}

const rowLabels = (menu: HTMLElement) => Array.from(menu.querySelectorAll(":scope > button")).map(menuRowLabel);

describe("the context menu's Comment row", () => {
  it("stands in the selection group, after Copy text and above the divider", () => {
    const view = makeView("alpha beta", EditorSelection.range(0, 5), reviewHostFacet.of(reviewHost()));
    const menu = menuOf(view);
    expect(rowLabels(menu)).toEqual(["Copy text", "Comment", "Format Text", "Insert callout"]);
    expect(at(menu.children, 2).className).toBe("mica-doc-menu-divider");
  });

  it("is not offered where the person may not write: a comment's markers change the document", () => {
    const host = reviewHost({ canComment: () => false });
    const view = makeView("alpha beta", EditorSelection.range(0, 5), reviewHostFacet.of(host));
    expect(commentRowAvailable(view.state)).toBe(false);
    const menu = menuOf(view);
    expect(rowLabels(menu)).toEqual(["Copy text", "Format Text", "Insert callout"]);
    expect(at(menu.children, 1).className).toBe("mica-doc-menu-divider");
  });

  it("is offered only with a host that takes the request, in a document that can be changed", () => {
    const selection = EditorSelection.range(0, 5);
    expect(commentRowAvailable(makeView("alpha", selection).state)).toBe(false);
    expect(commentRowAvailable(makeView("alpha", selection, reviewHostFacet.of({ isOwnThread: () => true })).state)).toBe(false);
    expect(commentRowAvailable(makeView("alpha", selection, reviewHostFacet.of(reviewHost())).state)).toBe(true);
    expect(commentRowAvailable(makeView("alpha", selection, reviewHostFacet.of(reviewHost({ canComment: () => true }))).state)).toBe(true);
    expect(commentRowAvailable(makeView("alpha", selection, [reviewHostFacet.of(reviewHost()), EditorState.readOnly.of(true)]).state)).toBe(false);
    const throwing = reviewHost({
      canComment: () => {
        throw new Error("not ready");
      },
    });
    expect(commentRowAvailable(makeView("alpha", selection, reviewHostFacet.of(throwing)).state)).toBe(false);
  });

  it("closes the menu, then passes the request to the host", () => {
    const order: string[] = [];
    const host = reviewHost();
    host.requestComment.mockImplementation(() => order.push("request"));
    const view = makeView("alpha", EditorSelection.range(0, 5), reviewHostFacet.of(host));
    const dom = document.createElement("div");
    const close = vi.fn(() => order.push("close"));
    appendCopyTextGroup(testHost(), dom, view, close);
    expect(Array.from(dom.children).map(menuRowLabel)).toEqual(["Copy text", "Comment", ""]);

    (at(dom.children, 1) as HTMLButtonElement).click();
    expect(order).toEqual(["close", "request"]);
  });

  it("draws the package's icon, or the host's, as path data only", () => {
    const pathOf = (row: Element | null) => row?.querySelector("svg path")?.getAttribute("d");
    const plain = makeView("alpha", EditorSelection.range(0, 5), reviewHostFacet.of(reviewHost()));
    expect(pathOf(commentMenuItem(plain, () => {}))).toBe(COMMENT_ICON);
    const hostile = '"><img src=x onerror=alert(1)>';
    const own = makeView("alpha", EditorSelection.range(0, 5), reviewHostFacet.of(reviewHost({ commentIcon: hostile })));
    const row = must(commentMenuItem(own, () => {}), "the row");
    expect(pathOf(row)).toBe(hostile);
    expect(row.querySelector("img")).toBeNull();
  });

  it("appendCommentItem adds the row to a menu, or nothing when it is not offered", () => {
    const dom = document.createElement("div");
    appendCommentItem(dom, makeView("alpha", EditorSelection.range(0, 5)), () => {});
    expect(dom.children).toHaveLength(0);
    appendCommentItem(dom, makeView("alpha", EditorSelection.range(0, 5), reviewHostFacet.of(reviewHost())), () => {});
    expect(Array.from(dom.children).map(menuRowLabel)).toEqual(["Comment"]);
  });
});
