// SPDX-License-Identifier: MIT
/**
 * Actions that add a block at the cursor, or turn the selected lines into
 * one: a code block, a math block, a wireframe, a table, a footnote, a
 * callout, a list, a quote. The format menu's actions, by contrast, wrap or
 * unwrap what is selected.
 *
 * Each action is a pure `compute…` function that returns the change, which
 * can be tested against a bare editor state, and a thin function that
 * dispatches it to a view.
 */
import { EditorSelection } from "@codemirror/state";
import type { EditorState, SelectionRange, TransactionSpec } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { WIREFRAME_STARTER_SOURCE } from "@micadocs/diagrams";
import type { AlertType } from "@micadocs/render";
import type { ListKind } from "../helpers/editorCommands.js";

/** A fenced code block around the selection, or an empty one at the cursor. Always a fence, however short the selection. */
export function computeCodeBlockChange(state: EditorState): TransactionSpec {
  return state.changeByRange((range) => {
    const before = "```\n";
    const after = "\n```";
    const inner = state.doc.sliceString(range.from, range.to);
    return {
      changes: [{ from: range.from, to: range.to, insert: before + inner + after }],
      range: EditorSelection.range(range.from + before.length, range.from + before.length + inner.length),
    };
  });
}

/**
 * A display math block around the selection, or an empty one with the
 * cursor inside. Each `$$` goes on a line of its own, because a display
 * block opens where a line starts and closes where one ends: in the middle
 * of a line it gets a line break before and after.
 */
export function computeMathBlockChange(state: EditorState): TransactionSpec {
  return state.changeByRange((range) => {
    const startLine = state.doc.lineAt(range.from);
    const endLine = state.doc.lineAt(range.to);
    const lead = range.from > startLine.from ? "\n" : "";
    const trail = range.to < endLine.to ? "\n" : "";
    const before = `${lead}$$\n`;
    const after = `\n$$${trail}`;
    const inner = state.doc.sliceString(range.from, range.to);
    return {
      changes: [{ from: range.from, to: range.to, insert: before + inner + after }],
      range: EditorSelection.range(range.from + before.length, range.from + before.length + inner.length),
    };
  });
}

/** The screen name in the starter wireframe. It is left selected, so that typing renames the screen. */
const WIREFRAME_STARTER_NAME = "New screen";

/**
 * A `wirelith` fence holding a small starter screen, on lines of its own at
 * the cursor. Nothing is replaced. The starter's screen name is selected,
 * so the first keystroke renames it.
 */
export function computeWireframeInsert(state: EditorState): TransactionSpec {
  const range = state.selection.main;
  const line = state.doc.lineAt(range.head);
  const lead = range.head > line.from ? "\n" : "";
  const trail = range.head < line.to ? "\n" : "";
  const fence = `${lead}\`\`\`wirelith\n${WIREFRAME_STARTER_SOURCE}\`\`\`${trail}`;
  const name = range.head + fence.indexOf(WIREFRAME_STARTER_NAME);
  return {
    changes: { from: range.head, insert: fence },
    selection: EditorSelection.single(name, name + WIREFRAME_STARTER_NAME.length),
    scrollIntoView: true,
  };
}

/** What a line inside block quotes and list items starts with, and nothing else: `> `, `- `, `12. `, white space. */
const CONTAINER_PREFIX_RE = /^[ \t]*(?:(?:>|(?:[-+*]|\d{1,9}[.)])(?=[ \t]))[ \t]*)*$/;

/**
 * A starter table of `cols` columns and `rows` data rows, under the header
 * row and delimiter row a table must have. It replaces the selection. The
 * first header cell's placeholder, "Column 1", is left selected, so that a
 * table drawn as a table opens straight into that cell and the first
 * keystroke names the column.
 *
 * Where the table starts a line inside a block quote or a list item, or an
 * indented line, its other lines start as that line does: the same `>` and
 * indentation, with a list marker written as the spaces of its width. So
 * every row is in the container the header is in.
 */
export function computeTableInsert(state: EditorState, rows = 1, cols = 2): TransactionSpec {
  return state.changeByRange((range) => {
    const header = `| ${Array.from({ length: cols }, (_, i) => `Column ${i + 1}`).join(" | ")} |`;
    const separator = `| ${Array<string>(cols).fill("---").join(" | ")} |`;
    const dataRow = `| ${Array<string>(cols).fill("").join(" | ")} |`;
    const line = state.doc.lineAt(range.from);
    const before = state.doc.sliceString(line.from, range.from);
    // Only quote marks, list markers and white space: the table starts the line's own text.
    const prefix = CONTAINER_PREFIX_RE.test(before) ? before.replace(/[^>\s]/g, " ") : "";
    const insert = [header, separator, ...Array<string>(rows).fill(dataRow)].join(`\n${prefix}`);
    const firstHeaderFrom = range.from + "| ".length;
    return {
      changes: [{ from: range.from, to: range.to, insert }],
      range: EditorSelection.range(firstHeaderFrom, firstHeaderFrom + "Column 1".length),
    };
  });
}

/**
 * A footnote: `[^n]` at the cursor and a matching `[^n]: ` line at the end
 * of the document, where `n` is one more than the highest footnote number
 * anywhere in it. The cursor ends on the new line, ready for the note's
 * text.
 */
export function computeFootnoteInsert(state: EditorState): TransactionSpec {
  const existing = [...state.doc.toString().matchAll(/\[\^(\d+)\]/g)].map((m) => Number(m[1]));
  const n = existing.length ? Math.max(...existing) + 1 : 1;
  const marker = `[^${n}]`;
  const docEnd = state.doc.length;
  const needsBlankLine = docEnd > 0 && state.doc.sliceString(Math.max(0, docEnd - 2), docEnd) !== "\n\n";
  const trailing = needsBlankLine ? (state.doc.sliceString(Math.max(0, docEnd - 1), docEnd) === "\n" ? "\n" : "\n\n") : "";
  const reference = `${trailing}${marker}: `;
  return state.changeByRange((range) => {
    const markerShift = range.from <= docEnd ? marker.length : 0;
    return {
      changes: [
        { from: range.from, to: range.to, insert: marker },
        { from: docEnd, insert: reference },
      ],
      range: EditorSelection.cursor(docEnd + markerShift + reference.length),
    };
  });
}

/**
 * A callout: `> [!NOTE]` (or another type) with the content quoted under it.
 *
 * - With a selection, every line it touches becomes the callout's content.
 * - With the cursor on a line of text, that line does.
 * - With the cursor on an empty line, the callout is empty and the cursor
 *   is put on its body line.
 *
 * A blank line is added above and below where the neighbouring line has
 * text, so that the paragraphs around the callout stay themselves: a line
 * right after a quote would otherwise be read as part of it.
 */
export function computeCalloutInsert(state: EditorState, type: AlertType = "note"): TransactionSpec {
  const marker = `> [!${type.toUpperCase()}]`;
  return state.changeByRange((range) => {
    const { doc } = state;
    const first = doc.lineAt(range.from);
    // A selection that ends at the very start of a line does not take in that line.
    const endsAtLineStart = range.to > range.from && doc.lineAt(range.to).from === range.to;
    const last = doc.lineAt(range.empty ? range.from : Math.max(range.from, range.to - (endsAtLineStart ? 1 : 0)));
    const lines: string[] = [];
    for (let n = first.number; n <= last.number; n++) {
      lines.push(doc.line(n).text);
    }
    const empty = lines.every((line) => !line.trim());
    const body = empty ? ["> "] : lines.map((line) => (line ? `> ${line}` : ">"));
    const before = first.number > 1 && doc.line(first.number - 1).text.trim() ? "\n" : "";
    const after = last.number < doc.lines && doc.line(last.number + 1).text.trim() ? "\n" : "";
    const insert = `${before}${marker}\n${body.join("\n")}${after}`;
    const end = first.from + before.length + marker.length + 1 + body.join("\n").length;
    return {
      changes: [{ from: first.from, to: last.to, insert }],
      range: EditorSelection.cursor(end),
    };
  });
}

const LIST_LINE_RE: Record<ListKind, RegExp> = {
  bullet: /^(\s*)[-*+]\s+(?!\[[ xX]\])/,
  ordered: /^(\s*)\d+\.\s+/,
  task: /^(\s*)[-*+]\s+\[[ xX]\]\s+/,
};

function stripAnyListMarker(line: string): string {
  for (const re of Object.values(LIST_LINE_RE)) {
    const match = re.exec(line);
    if (match) {
      return match[1]! + line.slice(match[0].length);
    }
  }
  return line;
}

function markerFor(kind: ListKind, index: number): string {
  switch (kind) {
    case "bullet":
      return "- ";
    case "ordered":
      return `${index + 1}. `;
    case "task":
      return "- [ ] ";
  }
}

interface LineLike {
  from: number;
  to: number;
  length: number;
}

/**
 * A cursor at the end of the last of a set of rewritten lines.
 *
 * The selection's own shape is not kept: once a prefix has been added to or
 * taken from a line, a selection that began or ended inside that line has
 * no one right place to go. Each change's `from` is an offset in the old
 * document, so the lengths gained or lost by all the earlier lines are
 * added before it is a position in the new one.
 */
function lastLineCursor(changes: { from: number; to: number; insert: string }[], lines: LineLike[]): SelectionRange {
  let deltaBeforeLast = 0;
  for (let i = 0; i < changes.length - 1; i++) {
    const change = changes[i];
    const line = lines[i];
    if (!change || !line) {
      throw new Error(`lastLineCursor: no line for change ${i} (${changes.length} changes, ${lines.length} lines)`);
    }
    deltaBeforeLast += change.insert.length - line.length;
  }
  const lastChange = changes[changes.length - 1];
  if (!lastChange) {
    throw new Error("lastLineCursor: called with no changes");
  }
  return EditorSelection.cursor(lastChange.from + deltaBeforeLast + lastChange.insert.length);
}

/**
 * Turn a kind of list on or off for every line the selection touches. If
 * every such line already has that kind of marker, the markers are removed.
 * Otherwise every line is given it, in place of any other list marker the
 * line had, so markers never pile up.
 */
export function computeListToggle(state: EditorState, kind: ListKind): TransactionSpec {
  return state.changeByRange((range) => {
    const startLine = state.doc.lineAt(range.from);
    let endLine = state.doc.lineAt(range.to);
    // A selection that only ends at the start of the next line did not select that line.
    if (range.to > range.from && range.to === endLine.from && endLine.number > startLine.number) {
      endLine = state.doc.line(endLine.number - 1);
    }
    let lines = [];
    for (let n = startLine.number; n <= endLine.number; n++) {
      lines.push(state.doc.line(n));
    }
    // Blank lines between paragraphs stay blank, and count neither against
    // "every line already has it" nor in the numbering. The exception is a
    // lone empty line under the cursor, where a marker starts a list.
    if (lines.length > 1) {
      lines = lines.filter((line) => line.text.trim());
    }
    if (!lines.length) {
      return { range };
    }
    const allAlreadyKind = lines.every((line) => LIST_LINE_RE[kind].test(line.text));
    let delta = 0;
    const changes = lines.map((line, index) => {
      const indent = /^\s*/.exec(line.text)![0];
      const existing = stripAnyListMarker(line.text);
      // Only the marker is replaced, so the indent stays in front of it and a nested item stays nested.
      const markerEnd = line.text.length - existing.length + indent.length;
      const insert = allAlreadyKind ? "" : markerFor(kind, index);
      delta += insert.length - (markerEnd - indent.length);
      return { from: line.from + indent.length, to: line.from + markerEnd, insert };
    });
    const last = lines[lines.length - 1];
    if (!last) {
      return { range };
    }
    return { changes, range: EditorSelection.cursor(last.to + delta) };
  });
}

const BLOCKQUOTE_RE = /^>\s?/;

/** Turn `> ` on or off for every line the selection touches: off when every line has it, on otherwise. */
export function computeBlockquoteToggle(state: EditorState): TransactionSpec {
  return state.changeByRange((range) => {
    const startLine = state.doc.lineAt(range.from);
    const endLine = state.doc.lineAt(range.to);
    const lines = [];
    for (let n = startLine.number; n <= endLine.number; n++) {
      lines.push(state.doc.line(n));
    }
    const allQuoted = lines.every((line) => BLOCKQUOTE_RE.test(line.text));
    const changes = lines.map((line) => ({
      from: line.from,
      to: line.to,
      insert: allQuoted ? line.text.replace(BLOCKQUOTE_RE, "") : `> ${line.text}`,
    }));
    return { changes, range: lastLineCursor(changes, lines) };
  });
}

/** Apply an insert to a view and return the focus to it. A read-only editor is left as it is. */
function dispatchChange(view: EditorView, spec: TransactionSpec): void {
  if (view.state.readOnly) {
    return;
  }
  view.dispatch(spec);
  view.focus();
}

export function insertCodeBlock(view: EditorView): void {
  dispatchChange(view, computeCodeBlockChange(view.state));
}
export function insertMathBlock(view: EditorView): void {
  dispatchChange(view, computeMathBlockChange(view.state));
}
export function insertWireframe(view: EditorView): void {
  dispatchChange(view, computeWireframeInsert(view.state));
}
export function insertTable(view: EditorView, rows = 1, cols = 2): void {
  dispatchChange(view, computeTableInsert(view.state, rows, cols));
}
export function insertFootnote(view: EditorView): void {
  dispatchChange(view, computeFootnoteInsert(view.state));
}
export function insertCallout(view: EditorView, type: AlertType = "note"): void {
  dispatchChange(view, computeCalloutInsert(view.state, type));
}
export function toggleList(view: EditorView, kind: ListKind): void {
  dispatchChange(view, computeListToggle(view.state, kind));
}
export function toggleBlockquote(view: EditorView): void {
  dispatchChange(view, computeBlockquoteToggle(view.state));
}
