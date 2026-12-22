// SPDX-License-Identifier: MIT
/**
 * Select-all in two steps. The first Mod-a selects the Markdown block the
 * cursor is in: a paragraph, heading, list item, code block, block quote,
 * table and so on. A second press, recognised simply by the selection
 * already being exactly that block, selects the whole document.
 *
 * The binding has the highest precedence, so it runs before a default
 * keymap's plain "select everything".
 */
import { EditorSelection, Prec } from "@codemirror/state";
import type { EditorState, TransactionSpec } from "@codemirror/state";
import { syntaxTree } from "@codemirror/language";
import { keymap } from "@codemirror/view";
import type { EditorView } from "@codemirror/view";

const BLOCK_NODE_NAMES = new Set([
  "Paragraph",
  "ATXHeading1",
  "ATXHeading2",
  "ATXHeading3",
  "ATXHeading4",
  "ATXHeading5",
  "ATXHeading6",
  "SetextHeading1",
  "SetextHeading2",
  "FencedCode",
  "CodeBlock",
  "Blockquote",
  "ListItem",
  "Table",
  "HorizontalRule",
]);

/** The range of the block at `pos`, or of the line there when no block node matches. */
export function blockRangeAt(state: EditorState, pos: number): { from: number; to: number } {
  let node = syntaxTree(state).resolveInner(pos, 1);
  while (node && node.parent && !BLOCK_NODE_NAMES.has(node.name)) {
    node = node.parent;
  }
  if (node && BLOCK_NODE_NAMES.has(node.name)) {
    return { from: node.from, to: node.to };
  }
  const line = state.doc.lineAt(pos);
  return { from: line.from, to: line.to };
}

/** Selects the current block, or the whole document if that block is already exactly selected. Pure. */
export function computeSelectBlockChange(state: EditorState): TransactionSpec {
  const selection = state.selection.main;
  const block = blockRangeAt(state, selection.head);
  const alreadySelectedThisBlock = selection.from === block.from && selection.to === block.to;
  const next = alreadySelectedThisBlock ? EditorSelection.single(0, state.doc.length) : EditorSelection.single(block.from, block.to);
  return { selection: next };
}

export const selectBlockExtension = Prec.highest(
  keymap.of([
    {
      key: "Mod-a",
      run(view: EditorView) {
        view.dispatch(computeSelectBlockChange(view.state));
        return true;
      },
      preventDefault: true,
    },
  ]),
);
