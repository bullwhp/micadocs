// SPDX-License-Identifier: MIT
/**
 * Keeps the trailing edge of a fenced code block escapable.
 *
 * A fenced block that ends the document is a trap, for two reasons that both
 * come from how fences parse:
 *
 * 1. The caret can sit at the end of the document's last line, which for a
 *    block that ends the document is its closing fence, drawn inside the
 *    shaded block. One typed character makes that line no longer a closing
 *    fence, so the block reopens and swallows everything to the end of the
 *    document. Whatever is typed next is code, Return cannot get out, and
 *    only undo helps.
 * 2. An unclosed fence runs to the end of the document by definition, so
 *    inside one every Return adds another line of code. It is reached by
 *    typing an opening fence and Return by hand, by (1), or by opening a file
 *    that already ends in an unclosed fence.
 *
 * The `compute*` functions below close both holes. Each is pure over an
 * editor state, so it can be tested without a view; one thin extension ties
 * them to typing and to Return.
 *
 * Return at the end of an intact closing fence already works: it adds a
 * plain line below the block. None of these rules touch it.
 */
import { EditorSelection, Prec } from "@codemirror/state";
import type { ChangeSpec, EditorState } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { syntaxTree } from "@codemirror/language";
import type { SyntaxNode } from "@lezer/common";

/** The `FencedCode` node around `pos`, or null. It looks to the left, so a caret at the node's end still finds it. */
function fencedCodeAt(state: EditorState, pos: number): SyntaxNode | null {
  let node: SyntaxNode | null = syntaxTree(state).resolveInner(pos, -1);
  while (node && node.name !== "FencedCode") {
    node = node.parent;
  }
  return node;
}

/**
 * A fenced block's opening fence text and its closing mark, which an
 * unclosed block lacks. Any fence this module writes copies the opening
 * one, character and length both: a `~~~` block cannot be closed with
 * backticks, nor a four-backtick block with three.
 */
function fenceParts(state: EditorState, node: SyntaxNode) {
  const marks = node.getChildren("CodeMark");
  const first = marks[0];
  return {
    open: first ? state.doc.sliceString(first.from, first.to) : "",
    closing: marks.length > 1 ? marks[marks.length - 1] : null,
  };
}

/**
 * What a line must open with to belong to the list item or block quote a
 * fenced block opens in: the text before the opening fence on its line,
 * with each list marker turned into spaces and each quote mark kept. So
 * `- ` gives two spaces, `1. ` three and `> - ` gives `>   `. Empty for a
 * block that sits directly in the document.
 *
 * A closing fence written without it is outside the container. It closes
 * nothing there: the container's end has already closed the block, and the
 * new fence opens a second block that runs to the end of the document.
 */
function containerPrefix(state: EditorState, node: SyntaxNode): string {
  let contained = false;
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (parent.name === "ListItem" || parent.name === "Blockquote") {
      contained = true;
      break;
    }
  }
  if (!contained) {
    return "";
  }
  return state.doc.sliceString(state.doc.lineAt(node.from).from, node.from).replace(/[^>\s]/g, " ");
}

/**
 * Each rule here makes one change worked out from the main selection, so
 * with several cursors it steps aside for the default handling and does not
 * drop the other cursors' edits.
 */
function isMultiCursor(state: EditorState): boolean {
  return state.selection.ranges.length > 1;
}

/**
 * Sends text typed at the very end of a closing fence line onto a new line
 * below the block, which is the only thing it could have meant. See (1) at
 * the top for what happens otherwise.
 *
 * Returns null, leaving the text to be inserted as usual, unless this is a
 * single caret taking single-line text at or past the end of a closing mark
 * whose line holds nothing else but optional trailing blanks. Two cases are
 * left alone on purpose:
 *
 * - Text made only of the fence character, typed directly at the mark. A
 *   longer run still closes the block, so that is real fence editing, but
 *   only with nothing in between.
 * - Anywhere before the closing mark ends: the opening line's info string,
 *   or the middle of the mark's run.
 *
 * This applies to every closing fence and not only one that ends the
 * document. In the middle of a document the same keystroke turns the rest of
 * it into code, and there the text simply lands on a new line above what
 * followed.
 */
export function computeFenceLineEscape(state: EditorState, from: number, to: number, text: string) {
  if (from !== to || !text || /[\n\r]/.test(text) || isMultiCursor(state)) {
    return null;
  }
  const node = fencedCodeAt(state, from);
  if (!node) {
    return null;
  }
  const { open, closing } = fenceParts(state, node);
  if (!closing) {
    return null;
  }
  // At or past the end of the closing mark. Before it is either the info
  // string of the opening line or the middle of the mark's run, and both are
  // real edits to the fence.
  const line = state.doc.lineAt(from);
  if (from < closing.to) {
    return null;
  }
  // A closing fence may carry trailing spaces or tabs and still close the
  // block. The whole tail must be blank for this to be the fence line.
  if (!/^[ \t]*$/.test(state.doc.sliceString(closing.to, line.to))) {
    return null;
  }
  // Lengthening the mark's run only parses with nothing in between. Past any
  // trailing white space, a fence character breaks the block like any other.
  const fenceChar = open.charAt(0);
  if (from === closing.to && fenceChar && text.split("").every((char) => char === fenceChar)) {
    return null;
  }
  // The new line goes after the end of the line, not after the caret, so
  // text typed with the caret before a trailing space still lands below the
  // fence and not inside it.
  return {
    changes: { from: line.to, insert: `\n${text}` } as ChangeSpec,
    selection: EditorSelection.cursor(line.to + 1 + text.length),
  };
}

/**
 * Typing the third backtick of a line that is nothing but an opening fence
 * closes the block at once and leaves the caret on the blank line between
 * the two fences. Without it the lone opening fence runs to the end of the
 * document until Return, so everything below looks like code in the
 * meantime.
 *
 * It acts only for a single caret typing exactly one backtick at the end of
 * a line that is optional indentation (up to three spaces) and two
 * backticks, and only outside a fenced block: inside one, three backticks
 * are a closing fence and stay the writer's to type. The closing fence
 * copies the indentation, and inside a list item so does the line between
 * the fences, so that what is typed there stays in the item. A line that
 * opens with a list marker or a quote mark (`- ``` `) does not match, so
 * those keep the Return rule.
 */
export function computeFenceOnType(state: EditorState, from: number, to: number, text: string) {
  if (text !== "`" || from !== to || isMultiCursor(state) || state.selection.main.head !== from) {
    return null;
  }
  const line = state.doc.lineAt(from);
  if (from !== line.to) {
    return null;
  }
  const match = /^( {0,3})``$/.exec(line.text);
  if (!match || fencedCodeAt(state, from)) {
    return null;
  }
  const indent = match[1] ?? "";
  let inListItem = false;
  for (let node: SyntaxNode | null = syntaxTree(state).resolveInner(from, -1); node; node = node.parent) {
    if (node.name === "ListItem") {
      inListItem = true;
      break;
    }
  }
  const between = inListItem ? indent : "";
  return {
    changes: { from, insert: `\`\n${between}\n${indent}\`\`\`` } as ChangeSpec,
    selection: EditorSelection.cursor(from + 2 + between.length),
  };
}

/**
 * Return on a line that is nothing but a newly typed opening fence closes
 * the block and leaves the caret on the blank line between the fences. This
 * keeps the unclosed block of (2) from being reached by typing.
 *
 * It applies only to an unclosed block that runs to the end of the document
 * and whose whole extent is that one opening line. With code already below
 * it, Return means another line of code.
 *
 * In a list item or a block quote both new lines open as the container
 * needs (`containerPrefix`), and the caret goes after that on the first.
 */
export function computeFenceAutoClose(state: EditorState) {
  const range = state.selection.main;
  if (!range.empty || isMultiCursor(state)) {
    return null;
  }
  const node = fencedCodeAt(state, range.head);
  if (!node || node.to !== state.doc.length) {
    return null;
  }
  const { open, closing } = fenceParts(state, node);
  if (closing || !open) {
    return null;
  }
  const openLine = state.doc.lineAt(node.from);
  if (node.to !== openLine.to || range.head !== openLine.to) {
    return null;
  }
  const prefix = containerPrefix(state, node);
  return {
    changes: { from: range.head, insert: `\n${prefix}\n${prefix}${open}` } as ChangeSpec,
    selection: EditorSelection.cursor(range.head + 1 + prefix.length),
  };
}

/**
 * Return on a blank last line of an unclosed block that ends the document
 * closes the fence and puts the caret below it. This is the way out of (2)
 * for a block that was already unclosed when the file was opened.
 *
 * It is the same leave-on-a-blank-line habit that lists have. The line must
 * be blank, so this never takes a Return that was adding a line of code. In
 * a list item the closing fence is indented as the item needs
 * (`containerPrefix`), and the caret goes below it, out of the item.
 */
export function computeFenceExit(state: EditorState) {
  const range = state.selection.main;
  if (!range.empty || isMultiCursor(state)) {
    return null;
  }
  const node = fencedCodeAt(state, range.head);
  if (!node || node.to !== state.doc.length) {
    return null;
  }
  const { open, closing } = fenceParts(state, node);
  if (closing || !open) {
    return null;
  }
  const line = state.doc.lineAt(range.head);
  if (line.to !== state.doc.length || line.from === state.doc.lineAt(node.from).from) {
    return null;
  }
  if (!/^\s*$/.test(line.text)) {
    return null;
  }
  const closer = containerPrefix(state, node) + open;
  return {
    changes: { from: line.from, to: line.to, insert: `${closer}\n` } as ChangeSpec,
    selection: EditorSelection.cursor(line.from + closer.length + 1),
  };
}

/**
 * The extension: the two typing rules as an input handler and the two
 * Return rules as a key binding.
 *
 * It has the highest precedence so that its Return runs before the Markdown
 * language package's own. An open completion list binds Return at the same
 * precedence; when the completion extension comes before this one it wins
 * while a list is open, and passes Return on when none is.
 */
export const codeBlockEdgesExtension = Prec.highest([
  EditorView.inputHandler.of((view, from, to, text) => {
    const spec = computeFenceOnType(view.state, from, to, text) ?? computeFenceLineEscape(view.state, from, to, text);
    if (!spec) {
      return false;
    }
    view.dispatch({ ...spec, userEvent: "input.type", scrollIntoView: true });
    return true;
  }),
  keymap.of([
    {
      key: "Enter",
      run(view: EditorView) {
        const spec = computeFenceAutoClose(view.state) ?? computeFenceExit(view.state);
        if (!spec) {
          return false;
        }
        view.dispatch({ ...spec, userEvent: "input", scrollIntoView: true });
        return true;
      },
    },
  ]),
]);
