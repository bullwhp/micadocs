// SPDX-License-Identifier: MIT
/**
 * The editor: `@micadocs/editor`'s live preview over the document's own
 * text, with its block previews, its tables edited as tables, and its
 * review layer, as the app sets it up, in its `review` slot. History, the default keys, search and
 * the colours of code are added here, as that package leaves them to the
 * application.
 *
 * The document is never re-serialised: the editor keeps the file's line
 * break, and every change the app makes is the smallest replacement between
 * the old text and the new.
 *
 * Positions: the editor counts a line break as one character, the file as
 * however many it has. `toOffset` and `toPos` convert.
 */
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { search, searchKeymap } from "@codemirror/search";
import { Compartment, EditorState, Transaction, type Extension } from "@codemirror/state";
import { EditorView, keymap, type ViewUpdate } from "@codemirror/view";
import { blockPreviews, flashRange, micaEditor, refreshLivePreview, resolveDocFragment, tableEditing, type EditorHost } from "@micadocs/editor";
import { codeColours } from "./code-colours.js";
import { linkStyles } from "./page.js";
import { reviewLayer, type ReviewLayerOptions, type ThreadStatus } from "./review-layer.js";

/** The line break a text uses: `\r\n` when it holds one, else `\n`. */
export function lineBreakOf(text: string): string {
  return text.includes("\r\n") ? "\r\n" : "\n";
}

/** The file offset of an editor position. */
export function toOffset(state: EditorState, pos: number): number {
  const extra = state.lineBreak.length - 1;
  return extra === 0 ? pos : pos + (state.doc.lineAt(pos).number - 1) * extra;
}

/** The editor position of a file offset. An offset inside a line break maps to the break's start. */
export function toPos(state: EditorState, offset: number): number {
  const extra = state.lineBreak.length - 1;
  if (extra === 0) return Math.min(offset, state.doc.length);
  const text = state.sliceDoc();
  let pos = 0;
  let i = 0;
  while (i < offset && i < text.length) {
    if (text.startsWith(state.lineBreak, i)) {
      if (i + state.lineBreak.length > offset) break;
      i += state.lineBreak.length;
    } else {
      i++;
    }
    pos++;
  }
  return pos;
}

/** The smallest change from `before` to `after`, in file offsets. */
export function diff(before: string, after: string): { from: number; to: number; insert: string } | null {
  if (before === after) return null;
  let start = 0;
  const max = Math.min(before.length, after.length);
  while (start < max && before.charCodeAt(start) === after.charCodeAt(start)) start++;
  let endB = before.length;
  let endA = after.length;
  while (endB > start && endA > start && before.charCodeAt(endB - 1) === after.charCodeAt(endA - 1)) {
    endB--;
    endA--;
  }
  // Never split a line break or a surrogate pair.
  while (start > 0 && (isLow(before.charCodeAt(start)) || (before[start - 1] === "\r" && before[start] === "\n"))) start--;
  while (endB < before.length && endA < after.length && (isLow(before.charCodeAt(endB)) || (before[endB - 1] === "\r" && before[endB] === "\n"))) {
    endB++;
    endA++;
  }
  return { from: start, to: endB, insert: after.slice(start, endA) };
}

function isLow(c: number): boolean {
  return c >= 0xdc00 && c <= 0xdfff;
}

export interface EditorOptions {
  parent: HTMLElement;
  text: string;
  /** The accessible name of the editing surface. */
  label: string;
  /** False for a file the app must not change: the editor takes no edits. */
  editable: boolean;
  /** What the editor asks the app for: links, images, the clipboard, opening things. */
  host: EditorHost;
  onChange(update: ViewUpdate): void;
  onThreadSelected(token: string | null): void;
  status(token: string): ThreadStatus | undefined;
  /** What the review layer asks and tells besides. Left out, every thread is the person's own and no comment is asked for. */
  review?: Pick<ReviewLayerOptions, "isOwnThread" | "requestComment" | "canComment" | "onSuggested" | "onRefused">;
  dark: boolean;
}

export interface Editor {
  view: EditorView;
  /** The text exactly as it would be written to the file. */
  text(): string;
  /** Replace the text with the smallest change, outside the undo history. */
  setText(next: string): void;
  /** Load a new document: a fresh state and an empty history. */
  load(text: string, shown: { label: string; editable: boolean }): void;
  /** The main selection, in file offsets. */
  selection(): { start: number; end: number };
  /** Select a range given in file offsets and scroll it into view. */
  select(start: number, end: number): void;
  /** Scroll to the section a fragment names and flash it. False when the document has none by that name. */
  showSection(fragment: string): boolean;
  /** Put the cursor in a thread's text, scroll there and flash it. False when its markers are not in the document. */
  showThread(token: string): boolean;
  /** Redraw thread styles after their statuses, or whose they are, changed. */
  refreshStatus(): void;
  /** Turn suggest mode on or off: while it is on, what the person types becomes a suggestion. */
  setSuggesting(on: boolean): void;
  /** Draw the preview again after the host's answers about links or images changed. */
  refreshPreview(): void;
  setDark(dark: boolean): void;
  destroy(): void;
}

export function createEditor(options: EditorOptions): Editor {
  let dark = options.dark;
  const themeSlot = new Compartment();
  const breakSlot = new Compartment();
  let suggesting = false;
  const review = reviewLayer({
    onThreadSelected: options.onThreadSelected,
    status: options.status,
    isOwnThread: options.review?.isOwnThread ?? (() => true),
    requestComment: options.review?.requestComment ?? (() => {}),
    canComment: options.review?.canComment ?? (() => false),
    onSuggested: options.review?.onSuggested ?? (() => {}),
    onRefused: options.review?.onRefused ?? (() => {}),
  });
  // The app's one touch. Sizes, fonts and the rest of the layout are the editor package's.
  const themeOf = (dark: boolean): Extension => EditorView.theme({ "&.cm-focused": { outline: "2px solid var(--focus)", outlineOffset: "-2px" } }, { dark });

  const extensions = (text: string, shown: { label: string; editable: boolean }): Extension[] => [
    breakSlot.of(EditorState.lineSeparator.of(lineBreakOf(text))),
    history(),
    search({ top: true }),
    codeColours,
    keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap, indentWithTab]),
    EditorView.contentAttributes.of({ "aria-label": shown.label, "aria-multiline": "true", spellcheck: "true" }),
    micaEditor({
      host: options.host,
      editable: shown.editable,
      blocks: blockPreviews({ host: options.host }),
      tables: tableEditing({ host: options.host }),
      review: review.extension(suggesting),
    }),
    themeSlot.of(themeOf(dark)),
    EditorView.updateListener.of(options.onChange),
  ];

  // The editor lives in a shadow root, where its generated styles are
  // constructed style sheets rather than a style element in the page, so the
  // editor itself asks the content security policy for no inline style. The
  // content style sheet is linked there too, and the theme's name is
  // repeated on the mount, since a selector cannot see the page's root from
  // inside.
  const shadow = options.parent.shadowRoot ?? options.parent.attachShadow({ mode: "open" });
  const mount = document.createElement("div");
  mount.className = "editor-mount";
  mount.style.height = "100%";
  mount.dataset.theme = dark ? "dark" : "light";
  shadow.append(mount);
  const view = new EditorView({
    root: shadow,
    parent: mount,
    state: EditorState.create({ doc: options.text, extensions: extensions(options.text, options) }),
  });
  linkStyles(shadow, () => view.requestMeasure());

  return {
    view,
    text: () => view.state.sliceDoc(),
    setText(next) {
      const state = view.state;
      const change = diff(state.sliceDoc(), next);
      if (!change) return;
      view.dispatch({
        changes: { from: toPos(state, change.from), to: toPos(state, change.to), insert: change.insert },
        // The file's text, taken as it is: not an edit of the person's, so not a suggestion and not an undo step.
        annotations: [Transaction.addToHistory.of(false), review.ownChange],
      });
    },
    load(text, shown) {
      view.setState(EditorState.create({ doc: text, extensions: extensions(text, shown) }));
      // The new document starts with no thread selected, whatever the last one ended on.
      review.loaded();
    },
    selection() {
      const r = view.state.selection.main;
      return { start: toOffset(view.state, r.from), end: toOffset(view.state, r.to) };
    },
    select(start, end) {
      const state = view.state;
      view.dispatch({ selection: { anchor: toPos(state, start), head: toPos(state, end) }, scrollIntoView: true });
    },
    showSection(fragment) {
      const section = resolveDocFragment(view.state.doc.toString(), fragment);
      if (!section) return false;
      view.dispatch({ effects: EditorView.scrollIntoView(section.from, { y: "start" }) });
      flashRange(view, section.from, section.to);
      return true;
    },
    showThread: (token) => review.show(view, token),
    refreshStatus() {
      review.refresh(view);
    },
    setSuggesting(on) {
      suggesting = on;
      review.setSuggesting(view, on);
    },
    refreshPreview() {
      refreshLivePreview(view);
    },
    setDark(next) {
      dark = next;
      mount.dataset.theme = dark ? "dark" : "light";
      view.dispatch({ effects: themeSlot.reconfigure(themeOf(dark)) });
    },
    destroy() {
      view.destroy();
    },
  };
}
