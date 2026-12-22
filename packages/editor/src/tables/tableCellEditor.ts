// SPDX-License-Identifier: MIT
/**
 * The one live editor a table mounts in the cell being edited. The table
 * widget owns it, and the table state decides which cell is active.
 *
 * It is a real editor view over the cell's text alone, so the inline live
 * preview, the link editor, completion lists an application adds and input
 * methods all work as they do in a paragraph. It is never a second copy of
 * the truth:
 *
 * - every transaction is applied here and then passed on to the document's
 *   editor as one transaction: the same changes moved by the cell's start,
 *   the same user event, annotated `tableCellSync`. Suggest mode, the
 *   marker pair filter and history all see an ordinary edit, as if it had
 *   been typed in the main view. No filter that rewrites runs in here, or a
 *   suggestion would be wrapped twice;
 * - after every update of the document's editor, `reconcile` reads the
 *   cell's text from the document again and patches in any difference: a
 *   suggestion's markers, a refused edit, a change made to the same cell
 *   from outside it, an undo. While an input method is composing the patch waits
 *   for the composition to end, because rewriting the text under a
 *   composition breaks it;
 * - the cell keeps no history. Its undo and redo keys run the document
 *   editor's, and the result arrives through `reconcile`.
 *
 * A cell edit never puts a line break or an unescaped pipe into the
 * document: a typed `|` becomes `\|`, Return becomes `<br>`, and anything
 * pasted or completed is flattened the same way (`flattenCellText`).
 */
import { completionStatus } from "@codemirror/autocomplete";
import { defaultKeymap, redo, undo } from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { defaultHighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { Annotation, ChangeSet, EditorSelection, EditorState, Prec, StateEffect, StateField, Transaction } from "@codemirror/state";
import type { Extension, TransactionSpec } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, WidgetType, drawSelection, keymap, showTooltip } from "@codemirror/view";
import type { DecorationSet, KeyBinding, TooltipView, ViewUpdate } from "@codemirror/view";
import { FootnoteReferences, InlineMath, cellTaskState } from "@micadocs/render";
import { inlineMathPlugin, mathSourceField } from "../blocks/mathPreview.js";
import { clipboardExportExtension } from "../extensions/clipboardExport.js";
import { commentShortcutExtension } from "../extensions/commentShortcut.js";
import { TaskCheckboxWidget, docLinkClickHandler, linkClickHandler, liveMarkdownPlugin } from "../extensions/decorations.js";
import { formatShortcutsExtension } from "../extensions/formatMenu.js";
import { linkEditorExtension } from "../extensions/linkEditor.js";
import { selectionTouches } from "../extensions/selection.js";
import { tableCellSync } from "../extensions/tableState.js";
import { textPatternsPlugin } from "../extensions/textPatterns.js";
import { commentAnchorDisplayExtension } from "../review/commentAnchorDecorations.js";
import { reviewHostFacet, type ReviewHost } from "../review/host.js";
import { tableHostOf } from "./host.js";

/**
 * Whether math is typeset in the editor this state belongs to: true when
 * the math preview is installed. A table follows the document it is in. With
 * the preview, math in a cell is typeset, in a drawn cell and in the cell's
 * editor alike. Without it, math in a cell reads as its source, as it does
 * in the rest of the document, and the typesetter is never loaded.
 */
export function drawsMath(state: EditorState): boolean {
  return state.field(mathSourceField, false) !== undefined;
}

/** Marks a cell editor's transaction that came from the document. Such a transaction is never passed back to it. */
export const cellResync = Annotation.define<boolean>();

/** The block constructs a cell cannot hold: a cell is one line of inline Markdown inside a table row. */
const BLOCK_PARSERS = [
  "ATXHeading",
  "SetextHeading",
  "BulletList",
  "OrderedList",
  "Blockquote",
  "FencedCode",
  "IndentedCode",
  "HorizontalRule",
  "HTMLBlock",
  "LinkReference",
  "Table",
  "TaskList",
];

/** Markdown with its inline syntax only: `# x` in a cell is text, as it is inside a table row. */
export const cellLanguage = markdown({ base: markdownLanguage, extensions: [FootnoteReferences, InlineMath, { remove: BLOCK_PARSERS }] });

/**
 * Text on its way into a cell, made fit for one table row: each line break
 * becomes `<br>`, the form Return writes, and each `|` that is not already
 * escaped becomes `\|`.
 */
export function flattenCellText(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === "\\" && text[i + 1] === "|") {
      out += "\\|";
      i++;
    } else if (ch === "|") {
      out += "\\|";
    } else if (ch === "\r") {
      if (text[i + 1] === "\n") {
        i++;
      }
      out += "<br>";
    } else if (ch === "\n") {
      out += "<br>";
    } else {
      out += ch;
    }
  }
  return out;
}

/**
 * The smallest single change that turns `from` into `to`: what they share
 * at the start and at the end is kept. It patches the cell from the
 * document, and it describes how the two came apart before a change is
 * passed on, so that the change always applies to the document's text as it
 * is now. Null when the two are equal.
 */
export function diffChange(from: string, to: string): { from: number; to: number; insert: string } | null {
  if (from === to) {
    return null;
  }
  let start = 0;
  const max = Math.min(from.length, to.length);
  while (start < max && from.charCodeAt(start) === to.charCodeAt(start)) {
    start++;
  }
  let endFrom = from.length;
  let endTo = to.length;
  while (endFrom > start && endTo > start && from.charCodeAt(endFrom - 1) === to.charCodeAt(endTo - 1)) {
    endFrom--;
    endTo--;
  }
  return { from: start, to: endFrom, insert: to.slice(start, endTo) };
}

/** `<br>` in a cell is drawn as a line break until the cursor touches it. */
class CellBreakWidget extends WidgetType {
  toDOM(): HTMLElement {
    return document.createElement("br");
  }

  override eq(): boolean {
    return true;
  }

  override get lineBreaks(): number {
    return 1;
  }
}

const BREAK_RE = /<br\s*\/?>/gi;
const ESCAPED_PIPE_RE = /\\\|/g;
const HIDE = Decoration.replace({});
const BREAK = Decoration.replace({ widget: new CellBreakWidget() });

function cellSyntaxDecorations(state: EditorState): DecorationSet {
  const text = state.doc.toString();
  const ranges = [];
  for (const match of text.matchAll(BREAK_RE)) {
    const from = match.index ?? 0;
    const to = from + match[0].length;
    if (!selectionTouches(state, from, to)) {
      ranges.push(BREAK.range(from, to));
    }
  }
  for (const match of text.matchAll(ESCAPED_PIPE_RE)) {
    const from = match.index ?? 0;
    if (!selectionTouches(state, from, from + 2)) {
      ranges.push(HIDE.range(from, from + 1));
    }
  }
  // A box at the start of the cell is drawn as a task item's checkbox until the cursor touches it.
  const lead = text.length - text.trimStart().length;
  const checked = cellTaskState(text.slice(lead));
  if (checked !== null && !selectionTouches(state, lead, lead + 3)) {
    ranges.push(Decoration.replace({ widget: new TaskCheckboxWidget(checked, lead, lead + 3) }).range(lead, lead + 3));
  }
  return Decoration.set(ranges, true);
}

/** Row syntax a reader should not see, and a cell's checkbox: `<br>`, the backslash of `\|`, and a leading box. */
const cellSyntaxPlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = cellSyntaxDecorations(view.state);
    }

    update(update: ViewUpdate) {
      if (update.docChanged || update.selectionSet) {
        this.decorations = cellSyntaxDecorations(update.state);
      }
    }
  },
  { decorations: (plugin) => plugin.decorations },
);

interface CellMenu {
  pos: number;
  build(close: () => void): TooltipView;
}

const setCellMenu = StateEffect.define<CellMenu | null>();

/** The table menu when it is opened from inside a cell: a tooltip of the cell's editor, so that it sits at the click. */
const cellMenuField = StateField.define<CellMenu | null>({
  create: () => null,
  update(value, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setCellMenu)) {
        return effect.value;
      }
    }
    return value && tr.docChanged ? null : value;
  },
  provide: (field) =>
    showTooltip.from(field, (menu) =>
      menu
        ? {
            pos: menu.pos,
            above: false,
            create: (view) => menu.build(() => view.dispatch({ effects: setCellMenu.of(null) })),
          }
        : null,
    ),
});

/** Open the menu `build` makes at `pos` in a cell's editor. */
export function showCellMenu(view: EditorView, pos: number, build: CellMenu["build"]): void {
  view.dispatch({ effects: setCellMenu.of({ pos: Math.min(pos, view.state.doc.length), build }) });
}

/** Where the cursor should go when a key runs out of cell. */
export type CellExit = "next" | "prev" | "up" | "down" | "left" | "right" | "escape" | "select-all";

export interface CellEditorCallbacks {
  /** The active cell's range in the document now, or null when there is none. */
  range(): { from: number; to: number } | null;
  /** Tab and Shift-Tab, an arrow key past an edge, Escape, a second select-all. True when handled. */
  exit(direction: CellExit): boolean;
  /** A context click, or the menu key, at `pos` in the cell's own text. */
  openMenu(pos: number, event?: MouseEvent): void;
}

/** Whether `pos` is on the cell's first drawn line (`up`) or its last. */
function onEdgeLine(view: EditorView, pos: number, up: boolean): boolean {
  const here = view.coordsAtPos(pos);
  const edge = view.coordsAtPos(up ? 0 : view.state.doc.length);
  if (!here || !edge) {
    return true;
  }
  return Math.abs(here.top - edge.top) < 2;
}

/**
 * What a cell shares with a document that has the review layer: comments
 * and suggestions are drawn, and the comment shortcut works. Only the
 * display half is installed. The filters stay with the document's editor,
 * where every change of the cell ends up.
 */
function reviewInCell(review: ReviewHost): Extension {
  return [
    commentAnchorDisplayExtension({
      isOwnToken: (token) => review.isOwnThread(token),
      onActivate: (token, from) => review.onThreadActivated?.(token, from),
    }),
    commentShortcutExtension(() => {
      if (review.canComment?.() !== false) {
        review.requestComment?.();
      }
    }),
    reviewHostFacet.of(review),
  ];
}

export class CellEditor {
  readonly view: EditorView;
  private pendingReconcile = false;
  private destroyed = false;

  /**
   * @param parent - The cell's element.
   * @param outer - The document's editor.
   * @param text - The cell's text.
   * @param selection - The selection to start with, in the cell's own text.
   * @param mirrored - Configuration copied from the document's editor, which the table widget keeps up to date.
   */
  constructor(
    parent: HTMLElement,
    private readonly outer: EditorView,
    text: string,
    selection: { anchor: number; head: number },
    private readonly callbacks: CellEditorCallbacks,
    mirrored: Extension,
  ) {
    const host = tableHostOf(outer.state);
    const review = outer.state.facet(reviewHostFacet);
    const runUndo = () => (host.undo ? host.undo(outer) : undo(outer));
    const runRedo = () => (host.redo ? host.redo(outer) : redo(outer));
    const bindings: KeyBinding[] = [
      { key: "Tab", run: () => callbacks.exit("next") },
      { key: "Shift-Tab", run: () => callbacks.exit("prev") },
      {
        key: "Enter",
        run: (view) => {
          const range = view.state.selection.main;
          view.dispatch({
            changes: { from: range.from, to: range.to, insert: "<br>" },
            selection: { anchor: range.from + "<br>".length },
            userEvent: "input",
          });
          return true;
        },
      },
      { key: "Escape", run: () => callbacks.exit("escape") },
      {
        key: "ArrowUp",
        run: (view) => view.state.selection.main.empty && onEdgeLine(view, view.state.selection.main.head, true) && callbacks.exit("up"),
      },
      {
        key: "ArrowDown",
        run: (view) => view.state.selection.main.empty && onEdgeLine(view, view.state.selection.main.head, false) && callbacks.exit("down"),
      },
      {
        key: "ArrowLeft",
        run: (view) => view.state.selection.main.empty && view.state.selection.main.head === 0 && callbacks.exit("left"),
      },
      {
        key: "ArrowRight",
        run: (view) => view.state.selection.main.empty && view.state.selection.main.head === view.state.doc.length && callbacks.exit("right"),
      },
      {
        key: "Mod-a",
        run: (view) => {
          const { from, to } = view.state.selection.main;
          if (from === 0 && to === view.state.doc.length) {
            return callbacks.exit("select-all");
          }
          view.dispatch({ selection: { anchor: 0, head: view.state.doc.length } });
          return true;
        },
      },
      { key: "Mod-z", preventDefault: true, run: runUndo },
      { key: "Mod-Shift-z", preventDefault: true, run: runRedo },
      { key: "Mod-y", preventDefault: true, run: runRedo },
      {
        key: "Shift-F10",
        run: (view) => {
          callbacks.openMenu(view.state.selection.main.head);
          return true;
        },
      },
      {
        key: "ContextMenu",
        run: (view) => {
          callbacks.openMenu(view.state.selection.main.head);
          return true;
        },
      },
    ];
    // An open completion list owns Return, Tab, Escape and the arrow keys.
    // At every other moment the cell's keys come first: a completion keymap
    // would otherwise take Escape whenever a source was merely pending.
    const keys = Prec.highest(
      keymap.of(
        bindings.map((binding) => ({
          ...binding,
          run: binding.run && ((view: EditorView) => completionStatus(view.state) !== "active" && binding.run!(view)),
        })),
      ),
    );

    const extensions: Extension[] = [
      // The cell's keys first, then what the application adds, then what a
      // cell shares with the rest of the document.
      keys,
      host.cellExtensions?.(outer) ?? [],
      docLinkClickHandler(host),
      linkClickHandler(host),
      linkEditorExtension,
      formatShortcutsExtension,
      review ? reviewInCell(review) : [],
      clipboardExportExtension,
      // Moving the cursor, deleting and selecting. The cell's own keys
      // above win where the two overlap.
      keymap.of(defaultKeymap),
      EditorView.inputHandler.of((view, from, to, insert) => {
        if (!insert.includes("|") || view.composing) {
          return false;
        }
        const flat = flattenCellText(insert);
        view.dispatch({ changes: { from, to, insert: flat }, selection: { anchor: from + flat.length }, userEvent: "input.type" });
        return true;
      }),
      // A paste, a drop or a completion: whatever went in is made one row's worth.
      EditorState.transactionFilter.of((tr) => {
        if (!tr.docChanged || tr.annotation(cellResync)) {
          return tr;
        }
        let unsafe = false;
        tr.changes.iterChanges((_fromA, _toA, _fromB, _toB, inserted) => {
          if (!unsafe) {
            const text = inserted.toString();
            unsafe = text.includes("\n") || /(^|[^\\])\|/.test(text);
          }
        });
        if (!unsafe) {
          return tr;
        }
        const changes: { from: number; to: number; insert: string }[] = [];
        let end = 0;
        let delta = 0;
        tr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
          const flat = flattenCellText(inserted.sliceString(0));
          changes.push({ from: fromA, to: toA, insert: flat });
          end = fromA + delta + flat.length;
          delta += flat.length - (toA - fromA);
        });
        const spec: TransactionSpec = { changes, selection: { anchor: end }, scrollIntoView: tr.scrollIntoView };
        const userEvent = tr.annotation(Transaction.userEvent);
        return userEvent ? { ...spec, userEvent } : spec;
      }),
      EditorState.allowMultipleSelections.of(false),
      cellMenuField,
      cellLanguage,
      syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
      liveMarkdownPlugin(host),
      textPatternsPlugin,
      drawsMath(outer.state) ? inlineMathPlugin : [],
      cellSyntaxPlugin,
      drawSelection(),
      EditorView.lineWrapping,
      EditorView.contentAttributes.of({ "aria-label": "Table cell", "aria-multiline": "false" }),
      // Given through the facet: an editor rewrites its root's class
      // attribute on every update, so a class added by hand would not last.
      EditorView.editorAttributes.of({ class: "cm-table-cell-editor" }),
      EditorView.domEventHandlers({
        contextmenu: (event, view) => {
          event.preventDefault();
          const pos = view.posAtCoords({ x: event.clientX, y: event.clientY }) ?? view.state.selection.main.head;
          callbacks.openMenu(pos, event);
          return true;
        },
        compositionend: () => {
          // Patch in whatever the document did while the composition held the text.
          if (this.pendingReconcile) {
            queueMicrotask(() => this.flushPending());
          }
          return false;
        },
      }),
      mirrored,
    ];

    this.view = new EditorView({
      state: EditorState.create({ doc: text, selection: EditorSelection.single(selection.anchor, selection.head), extensions }),
      parent,
      dispatchTransactions: (trs, view) => this.handle(trs, view),
    });
  }

  /** Apply each transaction here, then pass it on to the document's editor. */
  private handle(trs: readonly Transaction[], view: EditorView): void {
    for (const tr of trs) {
      const before = tr.startState.doc.toString();
      view.update([tr]);
      if (tr.annotation(cellResync) || this.destroyed) {
        continue;
      }
      if (!tr.docChanged && !tr.selection) {
        continue;
      }
      const range = this.callbacks.range();
      if (!range) {
        continue;
      }
      // The document's text may have moved on since the cell last matched
      // it: the cell was changed from outside while a composition held the
      // text here. The edit is mapped over that difference, so that it
      // lands where the person meant it.
      const outerText = this.outer.state.doc.sliceString(range.from, range.to);
      const drift = diffChange(before, outerText);
      const driftSet = drift ? ChangeSet.of([drift], before.length) : null;
      const selection = view.state.selection.main;
      let anchor = selection.anchor;
      let head = selection.head;
      const spec: TransactionSpec & { annotations: Annotation<unknown>[] } = { annotations: [tableCellSync.of(true)] };
      if (tr.docChanged) {
        const changes = driftSet ? tr.changes.map(driftSet) : tr.changes;
        if (driftSet) {
          // The selection is in the cell's text after the edit. The drift,
          // rebased over this edit, carries it into the document's.
          const driftAfter = driftSet.map(tr.changes);
          anchor = driftAfter.mapPos(anchor, 1);
          head = driftAfter.mapPos(head, 1);
        }
        const shifted: { from: number; to: number; insert: string }[] = [];
        changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
          shifted.push({ from: range.from + fromA, to: range.from + toA, insert: inserted.toString() });
        });
        spec.changes = shifted;
        const userEvent = tr.annotation(Transaction.userEvent);
        if (userEvent) {
          spec.annotations.push(Transaction.userEvent.of(userEvent));
        }
      } else if (driftSet) {
        anchor = driftSet.mapPos(anchor, -1);
        head = driftSet.mapPos(head, -1);
      }
      spec.selection = { anchor: range.from + anchor, head: range.from + head };
      this.outer.dispatch(spec);
    }
  }

  /**
   * Make the cell show `text`, the document's text for it, and put the
   * cursor where the document's selection says when that is inside the
   * cell. Put off while an input method is composing.
   *
   * @returns False when the patch had to be put off.
   */
  reconcile(text: string, outerSelection: { anchor: number; head: number } | null): boolean {
    if (this.destroyed) {
      return true;
    }
    const current = this.view.state.doc.toString();
    const change = diffChange(current, text);
    if (this.view.composing) {
      if (change) {
        this.pendingReconcile = true;
      }
      return !change;
    }
    this.pendingReconcile = false;
    const selection = outerSelection && outerSelection.anchor <= text.length && outerSelection.head <= text.length ? outerSelection : null;
    if (!change) {
      const main = this.view.state.selection.main;
      if (selection && (main.anchor !== selection.anchor || main.head !== selection.head)) {
        this.view.dispatch({ selection, annotations: cellResync.of(true) });
      }
      return true;
    }
    this.view.dispatch({
      changes: change,
      selection: selection ?? undefined,
      annotations: [cellResync.of(true), Transaction.addToHistory.of(false)],
    });
    return true;
  }

  /** Set by the table widget: called once a composition has ended with a patch still waiting. */
  onPendingFlush: (() => void) | null = null;

  private flushPending(): void {
    if (this.pendingReconcile && !this.view.composing) {
      this.onPendingFlush?.();
    }
  }

  /** Whether a patch from the document is waiting for a composition to end. */
  get hasPending(): boolean {
    return this.pendingReconcile;
  }

  focus(): void {
    if (!this.destroyed) {
      this.view.focus();
    }
  }

  destroy(): void {
    this.destroyed = true;
    this.view.destroy();
  }
}
