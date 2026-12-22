// SPDX-License-Identifier: MIT
/**
 * Live-preview decorations for two inline patterns the Markdown parser has
 * no node for: `==highlight==` and `%%comment%%`. The parser reads both as
 * plain text, so there is no tree to walk. This file scans the text of each
 * line with regular expressions and follows the preview's usual habit:
 * hide the markup, and show it raw while the selection is on it.
 */
import { Decoration, ViewPlugin, type DecorationSet, type EditorView } from "@codemirror/view";
import type { EditorState, Range } from "@codemirror/state";
import { syntaxTree } from "@codemirror/language";
import { selectionTouches } from "./selection.js";

const HIDE = Decoration.replace({});
const REVEALED_MARK = Decoration.mark({ class: "cm-live-mark" });

// The content must start and end with something that is neither white space
// nor `=` (`==x==`, not `== x ==`), and neither marker may have another `=`
// beside it on the outside. Together these keep `===odd===` from matching
// on its inner two `=` of each side and leaving one stray `=` at each end.
const HIGHLIGHT_RE = /(?<!=)==(?!=|\s)([^=\n]+?)(?<!=|\s)==(?!=)/g;

// The content may be empty (`%%%%`) and may hold anything except `%` and a
// line break: a comment of this kind stays on one line.
const COMMENT_RE = /%%([^%\n]*)%%/g;

/**
 * Whether `pos` is inside code: a fenced block, an indented block or an
 * inline code span. The patterns above are skipped there, and so is anything
 * else that should treat code as literal text.
 */
export function isInsideCode(state: EditorState, pos: number): boolean {
  const node = syntaxTree(state).resolveInner(pos, 0);
  for (let n: typeof node | null = node; n; n = n.parent) {
    if (n.name === "FencedCode" || n.name === "CodeBlock" || n.name === "InlineCode") {
      return true;
    }
  }
  return false;
}

function scanLineFor(
  state: EditorState,
  out: Range<Decoration>[],
  from: number,
  to: number,
  regexp: RegExp,
  build: (state: EditorState, out: Range<Decoration>[], matchFrom: number, matchTo: number, contentFrom: number, contentTo: number) => void,
): void {
  let cursor = from;
  while (cursor <= to) {
    const line = state.doc.lineAt(cursor);
    regexp.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = regexp.exec(line.text))) {
      const matchFrom = line.from + match.index;
      const matchTo = matchFrom + match[0].length;
      if (!isInsideCode(state, matchFrom)) {
        const markerLen = (match[0].length - match[1]!.length) / 2;
        build(state, out, matchFrom, matchTo, matchFrom + markerLen, matchTo - markerLen);
      }
    }
    cursor = line.to + 1;
  }
}

function addHighlight(state: EditorState, out: Range<Decoration>[], matchFrom: number, matchTo: number, contentFrom: number, contentTo: number): void {
  const active = selectionTouches(state, matchFrom, matchTo);
  out.push(Decoration.mark({ class: "cm-live-highlight" }).range(contentFrom, contentTo));
  out.push((active ? REVEALED_MARK : HIDE).range(matchFrom, contentFrom));
  out.push((active ? REVEALED_MARK : HIDE).range(contentTo, matchTo));
}

function addComment(out: Range<Decoration>[], matchFrom: number, matchTo: number, contentFrom: number, contentTo: number): void {
  // Never hidden. A `%%` comment is left out wherever the document is
  // rendered, so if the editor hid it too there would be no sign anywhere
  // that the text exists.
  out.push(Decoration.mark({ class: "cm-live-comment-mark" }).range(matchFrom, contentFrom));
  out.push(Decoration.mark({ class: "cm-live-comment" }).range(contentFrom, contentTo));
  out.push(Decoration.mark({ class: "cm-live-comment-mark" }).range(contentTo, matchTo));
}

/** The decorations for the two patterns over `ranges`. Pure, so it can be tested against a bare state. */
export function computeTextPatternDecorations(state: EditorState, ranges: readonly { from: number; to: number }[]): DecorationSet {
  const out: Range<Decoration>[] = [];
  for (const { from, to } of ranges) {
    scanLineFor(state, out, from, to, HIGHLIGHT_RE, addHighlight);
    scanLineFor(state, out, from, to, COMMENT_RE, (_state, o, matchFrom, matchTo, contentFrom, contentTo) =>
      addComment(o, matchFrom, matchTo, contentFrom, contentTo),
    );
  }
  return Decoration.set(out, true);
}

/** The view plugin: the decorations for what is on screen, rebuilt when the document, the viewport or the selection changes. */
export const textPatternsPlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;

    constructor(view: EditorView) {
      this.decorations = computeTextPatternDecorations(view.state, view.visibleRanges);
    }

    update(update: { view: EditorView; docChanged: boolean; viewportChanged: boolean; selectionSet: boolean }) {
      if (update.docChanged || update.viewportChanged || update.selectionSet) {
        this.decorations = computeTextPatternDecorations(update.view.state, update.view.visibleRanges);
      }
    }
  },
  {
    decorations: (plugin) => plugin.decorations,
  },
);
