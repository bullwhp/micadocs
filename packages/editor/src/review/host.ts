// SPDX-License-Identifier: MIT
/**
 * What the review layer needs from the application that mounts it.
 *
 * The layer draws comments and suggested changes and keeps their markers
 * whole. It knows nothing about a thread beyond its token: who wrote it,
 * what it says and whether it is resolved live with the host, in a sidecar
 * file or anywhere else. The host answers the few questions below and is
 * told when a person points at a thread or asks to add one.
 */
import { Facet } from "@codemirror/state";

/** What the small tag beside a commented line shows for one thread. */
export interface CommentTagInfo {
  /** The thread's token. */
  token: string;
  /** One or two characters, such as the author's initials. Set as text. */
  label: string;
  /** A longer name, for the tooltip and the accessible name. Set as text. */
  title: string;
  /**
   * The tag's background, as a CSS colour the host chose. It is assigned to
   * the element's `background-color` style property and never written into
   * a stylesheet or markup, so a value that is not a colour is dropped by
   * the browser. A host should still not pass text taken from a document.
   */
  color: string;
}

/** How a thread was pointed at: see `ReviewHost.onThreadActivated`. */
export type ThreadActivation = "anchor" | "tag" | "suggestion";

export interface ReviewHost {
  /**
   * Whether the thread `token` belongs to the person at this editor. In
   * suggest mode a person extends and trims their own suggestions and is
   * refused inside anyone else's. Answer true for a token the host does not
   * know yet: a suggestion typed a moment ago has no record until the host
   * writes one, and it is the person's own.
   */
  isOwnThread(token: string): boolean;

  /**
   * A token for a new thread. Without this member the layer mints one with
   * `markers.mintToken` of `@micadocs/core`. A host's own tokens must match
   * the format's token pattern, or the write is refused.
   */
  mintToken?(): string;

  /**
   * A thread was pointed at in the document. `from` says how: `anchor` for
   * a click on commented text or on a point comment, `tag` for a click on a
   * margin tag, and `suggestion` for the cursor entering a suggestion that
   * is not the person's own. A host usually shows the thread, and after a
   * click on a tag shows the comments in full (`setCommentsVisibility`).
   */
  onThreadActivated?(token: string, from: ThreadActivation): void;

  /**
   * The tag to draw for each comment thread while comments are minimized.
   * A thread with no entry gets no tag. Read when the layer is installed
   * and again on `setCommentTags(view)`.
   */
  threadTags?(): readonly CommentTagInfo[];

  /**
   * The person asked to comment on the selection, with the keyboard
   * shortcut or the context menu's "Comment" row. The host decides what
   * follows; `insertComment(view)` writes the markers and reports the new
   * thread's token. Without this member the shortcut does nothing and the
   * menu row is not offered.
   */
  requestComment?(): void;

  /**
   * Whether the person may add a comment now. A comment's markers are a
   * change to the document, so a host answers false for a document the
   * person cannot write. Without this member the answer is true.
   */
  canComment?(): boolean;

  /** SVG path data, for a 24 by 24 view box, to draw on the "Comment" menu row in place of the package's own icon. */
  commentIcon?: string;
}

/**
 * The host of the review layer an editor state was built with, or null in
 * a state without the layer. `reviewLayer` provides it. An editor nested in
 * another one, such as the editor of one table cell, provides the outer
 * editor's host here to offer the same "Comment" row.
 */
export const reviewHostFacet = Facet.define<ReviewHost, ReviewHost | null>({
  combine: (values) => values[values.length - 1] ?? null,
});
