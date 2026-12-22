// SPDX-License-Identifier: MIT
/**
 * Writing a comment's markers into the editor's document.
 *
 * A host calls `insertComment` when the person asks to comment, then shows
 * whatever it uses to write the comment's first words, and keeps the
 * thread's record itself. If the person gives up, `removeAnchor` takes the
 * markers out again.
 */
import type { EditorView } from "@codemirror/view";
import { markers } from "@micadocs/core";
import { anchorSegmentsIn, commentAnchorAnnotation } from "./commentAnchorDecorations.js";
import { commentInsertAt, isCommentRefusal, reanchorInsertAt, type CommentInsert, type CommentRefusal, type SourceSpan } from "./commentInsert.js";
import { reviewHostFacet } from "./host.js";

/** A comment whose markers are now in the document. */
export interface InsertedComment {
  /** The thread's token. */
  token: string;
  /** The text the comment is about, with any markers inside it left out. Empty for a point comment. */
  quote: string;
  /** True when the markers wrap text, false for a point comment. */
  wrapped: boolean;
}

function write(view: EditorView, insert: CommentInsert): InsertedComment {
  const quote = markers.strip(view.state.sliceDoc(insert.from, insert.to));
  view.dispatch({
    changes: insert.changes,
    selection: insert.selection,
    annotations: commentAnchorAnnotation.of(true),
    scrollIntoView: true,
  });
  return { token: insert.token, quote, wrapped: insert.wrapped };
}

/**
 * Start a comment on the main selection, or on `range`: wrap it in a new
 * pair of comment markers, or mark the place with a point comment when it
 * is empty, and put the cursor just inside the close marker. The token
 * comes from the review host when it mints its own, and from the format
 * library otherwise.
 *
 * The format places the markers (`commentInsertAt`). The answer is the
 * new thread, or a refusal with a reason: `read_only` for a document that
 * cannot be changed, or the reason the format gave.
 */
export function insertComment(view: EditorView, range?: SourceSpan): InsertedComment | CommentRefusal {
  const { state } = view;
  if (state.readOnly) {
    return { refused: "read_only" };
  }
  const token = state.facet(reviewHostFacet)?.mintToken?.() ?? markers.mintToken();
  const { from, to } = range ?? state.selection.main;
  const insert = commentInsertAt(state.doc, from, to, token, anchorSegmentsIn(state));
  return isCommentRefusal(insert) ? insert : write(view, insert);
}

/**
 * Attach the thread `token`, whose markers are gone, to the main selection
 * or to `range`. Null when the document is read-only, the range is empty,
 * it would split an existing pair, or the format refuses the place.
 */
export function reanchorComment(view: EditorView, token: string, range?: SourceSpan): InsertedComment | null {
  const { state } = view;
  if (state.readOnly) {
    return null;
  }
  const { from, to } = range ?? state.selection.main;
  const insert = reanchorInsertAt(state.doc, from, to, token, anchorSegmentsIn(state));
  return insert ? write(view, insert) : null;
}
