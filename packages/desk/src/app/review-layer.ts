// SPDX-License-Identifier: MIT
/**
 * The app's side of review inside the editor: what goes in the editor's
 * `review` slot. Everything else in the app reaches it only through this
 * module.
 *
 * The layer is `@micadocs/editor`'s own. It hides every paired marker with
 * its guard, steps the cursor over it, draws the text a thread is about,
 * keeps marker pairs whole, and, while suggest mode is on, turns what the
 * person types into a suggestion. Every marker rule in it is
 * `@micadocs/core`'s. The threads themselves are the app's: the panels keep
 * them, and the layer is told only what it asks.
 *
 * Two things here are the app's own, because the layer knows a thread by
 * its token alone: which thread the cursor is in is reported to the panels,
 * and a thread that is resolved is drawn fainter.
 */
import { Prec, StateEffect, StateField, type Annotation, type EditorState, type Extension, type Range } from "@codemirror/state";
import { Decoration, EditorView, type DecorationSet } from "@codemirror/view";
import {
  activeAnchorField,
  anchorSegmentsIn,
  reviewLayer as editorReviewLayer,
  refreshCommentOwnership,
  scrollToAnchor,
  segmentAt,
  setActiveAnchor,
  setSuggesting,
  suggestBypass,
  suggestionRefused,
  suggestionTokenMinted,
} from "@micadocs/editor";

/** How a thread stands, for drawing it. */
export type ThreadStatus = "open" | "resolved" | "accepted" | "rejected";

export interface ReviewLayerOptions {
  /** Called when the cursor enters or leaves a thread's text. */
  onThreadSelected(token: string | null): void;
  /** A thread's status, for drawing it. */
  status(token: string): ThreadStatus | undefined;
  /** Whether a thread is the person's own. A token nothing is known about yet is. */
  isOwnThread(token: string): boolean;
  /** The person asked for a comment on the selection, with the shortcut or the context menu. */
  requestComment(): void;
  /** Whether a comment can be added to the open document. */
  canComment(): boolean;
  /** Typing in suggest mode made a new suggestion, with this token. The app gives it a record when the text is saved. */
  onSuggested(token: string): void;
  /** An edit was refused in suggest mode, for this reason, and nothing changed. */
  onRefused(reason: string): void;
}

export interface ReviewLayer {
  /** What goes in the editor's `review` slot, with suggest mode on or off to begin with. */
  extension(suggesting: boolean): Extension;
  /** Turn suggest mode on or off. */
  setSuggesting(view: EditorView, suggesting: boolean): void;
  /** Put the cursor in a thread's text, scroll there and flash it. False when its markers are not in the document. */
  show(view: EditorView, token: string): boolean;
  /** The editor was given a new document: no thread of it has been reported as the cursor's yet. */
  loaded(): void;
  /** Draw the threads again after their statuses, or whose they are, changed. */
  refresh(view: EditorView): void;
  /**
   * Marks a change the app makes itself, such as putting the file's new
   * text in the editor: suggest mode does not turn it into a suggestion,
   * and it is taken as it is.
   */
  ownChange: Annotation<boolean>;
}

/** The thread the cursor is in: the innermost one whose text holds it, or null. */
function threadAt(state: EditorState): string | null {
  return segmentAt(anchorSegmentsIn(state), state.selection.main.head)?.token ?? null;
}

/** Asks for the settled threads to be marked again. */
const statusesChanged = StateEffect.define<null>();

const SETTLED = Decoration.mark({ class: "desk-thread-settled" });

export function reviewLayer(options: ReviewLayerOptions): ReviewLayer {
  /**
   * A mark around the text of every thread that is no longer open. It is
   * given the lowest precedence, which puts it around the layer's own
   * mark, so the theme below can draw that mark fainter.
   */
  const settledMarks = (state: EditorState): DecorationSet => {
    const ranges: Range<Decoration>[] = [];
    for (const segment of anchorSegmentsIn(state)) {
      if (segment.innerStart === segment.innerEnd) continue;
      const status = options.status(segment.token);
      if (status !== undefined && status !== "open") ranges.push(SETTLED.range(segment.innerStart, segment.innerEnd));
    }
    return Decoration.set(ranges, true);
  };
  const settled = StateField.define<DecorationSet>({
    create: settledMarks,
    update: (value, tr) => (tr.docChanged || tr.effects.some((effect) => effect.is(statusesChanged)) ? settledMarks(tr.state) : value),
    provide: (field) => EditorView.decorations.from(field),
  });
  const theme = EditorView.baseTheme({
    ".desk-thread-settled .cm-comment-anchor:not(.cm-comment-anchor-active)": { background: "transparent", textDecoration: "underline dotted" },
    ".desk-thread-settled .cm-suggest-ins, .desk-thread-settled .cm-suggest-del": { opacity: "0.7" },
  });

  /** The thread last reported to the app as the one the cursor is in, in the document the editor holds now. */
  let reported: string | null = null;
  const watch = EditorView.updateListener.of((update) => {
    for (const tr of update.transactions) {
      for (const effect of tr.effects) {
        if (effect.is(suggestionTokenMinted)) options.onSuggested(effect.value.token);
        if (effect.is(suggestionRefused)) options.onRefused(effect.value);
      }
    }
    if (!update.selectionSet && !update.docChanged) return;
    const token = threadAt(update.state);
    if (token !== reported) {
      reported = token;
      options.onThreadSelected(token);
    }
    if (token === (update.state.field(activeAnchorField, false) ?? null)) return;
    // The layer draws the thread the cursor is in stronger. A listener may not
    // change the state it is being told about, so that follows it.
    const view = update.view;
    queueMicrotask(() => {
      if (!view.dom.isConnected) return;
      const now = threadAt(view.state);
      if (now !== (view.state.field(activeAnchorField, false) ?? null)) view.dispatch({ effects: setActiveAnchor.of(now) });
    });
  });

  return {
    extension: (suggesting) => [
      editorReviewLayer({
        // The panels beside the document show every thread in full, so the layer draws no tags of its own.
        host: { isOwnThread: options.isOwnThread, requestComment: options.requestComment, canComment: options.canComment },
        suggesting,
        visibility: "expanded",
      }),
      Prec.lowest(settled),
      theme,
      watch,
    ],
    setSuggesting(view, suggesting) {
      setSuggesting(view, suggesting);
    },
    show: (view, token) => scrollToAnchor(view, token),
    loaded() {
      reported = null;
    },
    refresh(view) {
      view.dispatch({ effects: statusesChanged.of(null) });
      refreshCommentOwnership(view);
    },
    ownChange: suggestBypass.of(true),
  };
}
