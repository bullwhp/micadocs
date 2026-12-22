// SPDX-License-Identifier: MIT
/**
 * A registry that lets application chrome far from the editor (a menu bar,
 * an outline pane) act on whichever document is open, without either side
 * knowing the other's internals. The mounted editor registers a set of
 * commands and clears it when it goes away; the chrome reads
 * `activeCommands` and disables itself while that is null.
 *
 * The registry holds live functions bound to one mounted editor. It is not
 * application state to save or restore.
 *
 * Each value is a signal: read `.value`, or `subscribe` to follow it.
 */
import type { OutlineHeading } from "./outline.js";
import { signal, type Signal } from "./signal.js";

export type ListKind = "bullet" | "ordered" | "task";

/** The editor's main selection. Lines are 1-based. */
export interface EditorSelectionInfo {
  text: string;
  from: number;
  to: number;
  fromLine: number;
  toLine: number;
}

/** What accepting several suggestions at once did: the record an undo names, or why nothing happened. */
export type BulkAcceptResult =
  | { ok: true; recordId: string | null; applied: string[]; skipped: string[] }
  | { ok: false; error: string };

/** What undoing that did: the tokens put back, and those whose text changed since, which stay accepted. */
export type BulkRevertResult = { ok: true; restored: string[]; changed: string[] } | { ok: false; error: string };

export interface EditorCommandSet {
  /** The document's Markdown as it stands now. */
  getContent(): string;
  /**
   * Whether an editor view is mounted, which is whether the answer of
   * `getContent()` means anything. A command set can be registered before
   * its view exists, and until then `getContent()` returns an empty string
   * for a document that is not empty. An outline uses this to say the
   * document is still opening and not that it has no headings.
   */
  isReady(): boolean;
  bold(): void;
  italic(): void;
  code(): void;
  highlight(): void;
  strikethrough(): void;
  math(): void;
  comment(): void;
  heading(level: number | null): void;
  undo(): void;
  redo(): void;
  cut(): void;
  copy(): void;
  paste(): void;
  pasteAndMatchStyle(): void;
  deleteSelection(): void;
  selectAll(): void;
  find(): void;
  replace(): void;
  insertLink(): void;
  /** Insert a callout of the given type, or of the default type. */
  insertCallout(type?: "note" | "tip" | "important" | "warning" | "caution"): void;
  insertCodeBlock(): void;
  insertMathBlock(): void;
  /** Insert a `wirelith` fence holding a starter screen. */
  insertWireframe(): void;
  /** Insert `\pagebreak` on a line of its own. */
  insertPageBreak(): void;
  /**
   * Insert a recipe block from the template. `folder` writes
   * `scope: folder`, `suggest` writes `changes: suggest`, and `notify`
   * fills the block's `notify` line.
   */
  insertRecipe(options?: { folder?: boolean; suggest?: boolean; notify?: readonly string[] }): void;
  insertTable(rows: number, cols: number): void;
  insertFootnote(): void;
  toggleList(kind: ListKind): void;
  toggleBlockquote(): void;
  /**
   * Scroll whichever surface is showing to `heading`: the editor by the
   * heading's offset, a rendered view by its place among the headings. The
   * choice is made inside the editor, which knows which surface is showing.
   */
  scrollToHeading(heading: OutlineHeading): void;
  /**
   * The main selection, or null when there is no view or nothing is
   * selected. A selection that ends at the very start of a line (a whole
   * line selected with its line break) reports the line before as `toLine`.
   */
  getSelection(): EditorSelectionInfo | null;
  /**
   * Wrap the selection in a new pair of comment markers, or mark the caret's
   * place with a point comment, open a draft for it, and report the new
   * token. Null when the editor is not ready or the person cannot write.
   *
   * With `token`, the token of a thread whose markers are gone, the
   * selection is wrapped with that token and no draft opens: the thread
   * already exists and is attached again. That path refuses, with null, an
   * empty selection and one that would split an existing pair.
   */
  insertComment(token?: string): { token: string } | null;
  /** Scroll whichever surface is showing to the text `token` marks and flash it. False when the token is not in the document. */
  scrollToAnchor(token: string): boolean;
  /** Accept suggestion `token` in the document, as one change and one undo step. False when it is not there. */
  acceptSuggestion(token: string): boolean;
  rejectSuggestion(token: string): boolean;
  /**
   * Accept every suggestion in `tokens` as one change and one undo step, and
   * record how to put each back. `skipped` lists the tokens that are not in
   * the document or that overlap another.
   */
  acceptSuggestions(tokens: string[]): BulkAcceptResult;
  /**
   * Put back what `acceptSuggestions` took, for `tokens` or for all of them,
   * wherever the text still reads exactly as the accept left it. Those in
   * `changed` stay accepted.
   */
  revertAcceptedSuggestions(recordId: string, tokens?: string[]): BulkRevertResult;
  /** Remove every marker that carries `token` and keep the text. This is how a comment draft is cancelled. */
  removeAnchor(token: string): boolean;
}

/**
 * Counts document changes. The command set is a fixed object of functions,
 * so `getContent()` returns live text but nothing tells a watcher that the
 * text changed. An outline follows this counter to know when to read the
 * headings again. It is apart from `activeCommands` so that a keystroke
 * does not look like a new command set.
 */
export const docRevision: Signal<number> = signal(0);

/** For the editor to call on each change to the document. */
export function bumpDocRevision(): void {
  docRevision.value += 1;
}

/**
 * Counts requests to read the open document's headings again at once. A
 * watcher of `docRevision` may wait between keystrokes; one of this should
 * not wait.
 */
export const outlineRefresh: Signal<number> = signal(0);

/** Ask for the open document's headings to be read again now. */
export function requestOutlineRefresh(): void {
  outlineRefresh.value += 1;
}

/**
 * Counts saves: it moves each time the open document's text reached
 * storage, not on each keystroke. Something that depends on the saved text
 * follows this and not `docRevision`.
 */
export const docSavedTick: Signal<number> = signal(0);

/** For the editor to call when a save of the open document has landed. */
export function noteDocSaved(): void {
  docSavedTick.value += 1;
}

const activeCommands: Signal<EditorCommandSet | null> = signal<EditorCommandSet | null>(null);

/** The registry's signals: the active command set and the three counters. */
export function useEditorCommands(): {
  activeCommands: Signal<EditorCommandSet | null>;
  docRevision: Signal<number>;
  outlineRefresh: Signal<number>;
  docSavedTick: Signal<number>;
} {
  return { activeCommands, docRevision, outlineRefresh, docSavedTick };
}

export function registerEditorCommands(commands: EditorCommandSet): void {
  activeCommands.value = commands;
  // A newly mounted editor holds a different document. Whatever was worked
  // out from the last one must be worked out again, even if this counter
  // would otherwise land on the same number.
  docRevision.value += 1;
}

/**
 * Clear the registry, but only if `commands` is still the active set. When
 * one document is opened straight after another, the old editor may go away
 * after the new one has registered, and must not clear the new one's set.
 */
export function clearEditorCommands(commands: EditorCommandSet): void {
  if (activeCommands.value === commands) {
    activeCommands.value = null;
  }
}
