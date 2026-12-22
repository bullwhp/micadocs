// SPDX-License-Identifier: MIT
/**
 * The review layer as one extension: suggest mode, the drawing of comments
 * and suggestions with the marker pair filter, the margin tags, the
 * comment shortcut, and the four values an application changes while the
 * editor is open, each in a compartment of its own with a function to set
 * it.
 *
 * The order matters. Suggest mode's filter comes before the pair filter:
 * a rewrite is a new transaction spec, which the editor resolves without
 * running the filters again, and an edit suggest mode passes through goes
 * on to the pair filter as it is.
 *
 * Do not install this layer and the extension of `@micadocs/codemirror` in
 * one editor. Both hide markers and both filter edits, by different rules.
 */
import { Compartment, type Extension, type Transaction } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { markers } from "@micadocs/core";
import { commentShortcutExtension } from "../extensions/commentShortcut.js";
import { selectionMenuItems } from "../extensions/copyTextMenuItem.js";
import { bulkDecisionsField } from "./bulkDecisions.js";
import { commentAnchorDecorationsExtension, commentOwnershipFacet, commentsVisibilityFacet, type AnchorVisibility } from "./commentAnchorDecorations.js";
import { commentMenuItem, commentRowAvailable } from "./commentMenuItem.js";
import { commentTagsFacet, commentTagsLayer } from "./commentTagsLayer.js";
import { reviewHostFacet, type CommentTagInfo, type ReviewHost, type ThreadActivation } from "./host.js";
import { suggestModeExtension, suggestingFacet } from "./suggestMode.js";

export interface ReviewLayerOptions {
  /** The application's answers and callbacks. */
  host: ReviewHost;
  /**
   * Whether a transaction came from somewhere other than this editor's own
   * user: a host that syncs the text passes it. Such a transaction is never
   * rewritten as a suggestion and never has a marker's partner deleted with
   * it. The default is that none did.
   */
  isRemote?: (tr: Transaction) => boolean;
  /** Whether suggest mode is on to begin with. Default false. */
  suggesting?: boolean;
  /** How much of the comments is shown to begin with. Default `minimized`. */
  visibility?: AnchorVisibility;
}

const suggestingCompartment = new Compartment();
const visibilityCompartment = new Compartment();
const tagsCompartment = new Compartment();
const ownershipCompartment = new Compartment();

/**
 * Everything the editor installs for comments and suggested changes, wired
 * to `options.host`. It belongs with the extensions a Markdown document
 * gets: a plain text file has no markers and must not be given any.
 */
export function reviewLayer(options: ReviewLayerOptions): Extension {
  const { host } = options;
  const isRemote = options.isRemote ?? (() => false);
  const isOwnToken = (token: string) => host.isOwnThread(token);
  const mintToken = () => host.mintToken?.() ?? markers.mintToken();
  const activate = (token: string, from: ThreadActivation) => host.onThreadActivated?.(token, from);
  // The shortcut asks what the menu's "Comment" row asks, so neither starts a comment in a document that cannot be written.
  const comment = (view: EditorView) => {
    if (commentRowAvailable(view.state)) {
      view.state.facet(reviewHostFacet)?.requestComment?.();
    }
  };
  return [
    suggestModeExtension({ isRemote, isOwnToken, mintToken }),
    commentAnchorDecorationsExtension({ isRemote, isOwnToken, onActivate: activate }),
    commentTagsLayer((token) => activate(token, "tag")),
    commentShortcutExtension(comment),
    suggestingCompartment.of(suggestingFacet.of(options.suggesting ?? false)),
    visibilityCompartment.of(commentsVisibilityFacet.of(options.visibility ?? "minimized")),
    tagsCompartment.of(commentTagsFacet.of(host.threadTags?.() ?? [])),
    ownershipCompartment.of(commentOwnershipFacet.of(0)),
    reviewHostFacet.of(host),
    selectionMenuItems.of(commentMenuItem),
    bulkDecisionsField,
  ];
}

function reconfigure(view: EditorView, compartment: Compartment, content: Extension): boolean {
  if (compartment.get(view.state) === undefined) {
    return false;
  }
  view.dispatch({ effects: compartment.reconfigure(content) });
  return true;
}

/** Turn suggest mode on or off. False, and nothing happens, in an editor without the review layer. */
export function setSuggesting(view: EditorView, suggesting: boolean): boolean {
  return reconfigure(view, suggestingCompartment, suggestingFacet.of(suggesting));
}

/** Set how much of the comments is shown. False in an editor without the review layer. */
export function setCommentsVisibility(view: EditorView, visibility: AnchorVisibility): boolean {
  return reconfigure(view, visibilityCompartment, commentsVisibilityFacet.of(visibility));
}

/**
 * Set the margin tags. With no `tags`, the host is asked again
 * (`ReviewHost.threadTags`), which is what to call when threads were
 * loaded or changed. False in an editor without the review layer.
 */
export function setCommentTags(view: EditorView, tags?: readonly CommentTagInfo[]): boolean {
  return reconfigure(view, tagsCompartment, commentTagsFacet.of(tags ?? view.state.facet(reviewHostFacet)?.threadTags?.() ?? []));
}

/**
 * Say that the host's answers to `isOwnThread` may have changed, so own
 * and other people's suggestions are drawn again. False in an editor
 * without the review layer.
 */
export function refreshCommentOwnership(view: EditorView): boolean {
  return reconfigure(view, ownershipCompartment, commentOwnershipFacet.of(view.state.facet(commentOwnershipFacet) + 1));
}
