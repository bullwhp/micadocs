// SPDX-License-Identifier: MIT
/**
 * "Comment": a row for the selection group of the editor's context menus,
 * beside "Copy text".
 *
 * The row does not write anything itself. It closes the menu and passes
 * the request to the host (`ReviewHost.requestComment`), the same request
 * the keyboard shortcut makes, so every way of starting a comment goes
 * through one place.
 *
 * A comment's markers are a change to the document, so the row is offered
 * only where the person may write. It is left out when there is no host to
 * ask: an editor state built without the review layer gets no row.
 */
import type { EditorState } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import type { SelectionMenuItem } from "../extensions/copyTextMenuItem.js";
import { menuRow } from "../extensions/menuRow.js";
import { reviewHostFacet } from "./host.js";

/** A speech bubble holding two lines of text, for a 24 by 24 view box. A host may give its own (`ReviewHost.commentIcon`). */
export const COMMENT_ICON = "M4 4h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9l-5 4v-4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zm0 2v10h2v1.8L8.3 16H20V6H4zm3 2.5h10v2H7v-2zm0 3.5h7v2H7v-2z";

/**
 * Whether the "Comment" row is offered: the state has a review host that
 * takes the request, the document is not read-only, and the host does not
 * say the person may not comment. A host whose answer throws counts as
 * saying no. The keyboard shortcut asks the same question before it passes
 * its request on.
 */
export function commentRowAvailable(state: EditorState): boolean {
  const host = state.facet(reviewHostFacet);
  if (!host?.requestComment || state.readOnly) {
    return false;
  }
  try {
    return host.canComment ? host.canComment() === true : true;
  } catch {
    return false;
  }
}

/** The "Comment" row for `view`, or null when it is not offered. `close` closes the menu the row is in. */
export const commentMenuItem: SelectionMenuItem = (view, close) => {
  if (!commentRowAvailable(view.state)) {
    return null;
  }
  const host = view.state.facet(reviewHostFacet);
  const button = menuRow({ label: "Comment", icon: host?.commentIcon || COMMENT_ICON });
  button.addEventListener("click", () => {
    // Close first: what the host does next usually takes the focus, and a
    // menu left open over a document that changes is closed by the change.
    close();
    host?.requestComment?.();
  });
  return button;
};

/** Append the "Comment" row to a menu's element, when it is offered. */
export function appendCommentItem(dom: HTMLElement, view: EditorView, close: () => void): void {
  const row = commentMenuItem(view, close);
  if (row) {
    dom.appendChild(row);
  }
}
