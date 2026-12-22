// SPDX-License-Identifier: MIT
/**
 * Keeps an ordered list's numbers consecutive when one of its items is
 * deleted.
 *
 * The live preview leaves ordered markers as the text they are, so
 * `1.`/`2.`/`3.` is what the writer sees and what is saved. The Markdown
 * language package already renumbers the items that follow when Return adds
 * one. Nothing renumbered when an item went away, so deleting the middle
 * line of three left `1.` and `3.` behind.
 *
 * `computeOrderedListRenumber` is pure over an editor state, so it can be
 * tested without a view. The extension at the bottom is a thin wrapper.
 *
 * The rule: a list is renumbered only if it was strictly consecutive before
 * the edit (`n[i] === n[0] + i`). That spares the two styles people write
 * on purpose: the lazy `1.` / `1.` / `1.`, which every renderer numbers
 * 1, 2, 3 anyway, and a hand-numbered `1.` / `5.` / `9.`. The list also
 * keeps the number it started at, so a list that began at `5.` renumbers to
 * 5, 6, 7: deleting an item is not a request to start again from 1.
 */
import { EditorState } from "@codemirror/state";
import type { ChangeSet, ChangeSpec, Extension, Text, Transaction } from "@codemirror/state";
import { syntaxTree } from "@codemirror/language";
import type { SyntaxNode } from "@lezer/common";

/** Up to nine digits, which is the longest list number CommonMark allows. */
const MARKER_RE = /^(\d{1,9})([.)])(\s|$)/;

/** A run of fence characters and what follows it on the line. The run is captured so that a closer can be matched to its opener. */
const FENCE_RE = /^(`{3,}|~{3,})(.*)$/;

interface OpenFence {
  char: string;
  length: number;
}

/**
 * The fence that `text` opens, if it opens one. `text` is a line with the
 * list's prefix, and any list marker, already removed.
 *
 * A backtick fence's info string may not hold a backtick, so
 * ```` ```x``` ```` is an inline code span and not a fence. Reading it as an
 * opener would swallow every list marker below it.
 */
function fenceOpener(text: string): OpenFence | null {
  const match = FENCE_RE.exec(text.trimStart());
  if (!match || (match[1]![0] === "`" && match[2]!.includes("`"))) {
    return null;
  }
  return { char: match[1]!.charAt(0), length: match[1]!.length };
}

/** Whether `text`, prefix removed, closes `fence`: a run of the same character, at least as long, with nothing after it. */
function closesFence(text: string, fence: OpenFence): boolean {
  const match = FENCE_RE.exec(text.trimStart());
  return !!match && match[1]![0] === fence.char && match[1]!.length >= fence.length && !match[2]!.trim();
}

interface ListItemInfo {
  /** The number as written: 7 in `7. foo`. */
  number: number;
  /** `.` or `)`. A list may not mix them. */
  delimiter: string;
  /** The text before the marker on its line: indentation, or `> ` inside a block quote. */
  prefix: string;
}

/**
 * Read one `ListItem`'s marker from its `ListMark` child, not from where the
 * item starts.
 *
 * Where an item starts is not consistent about indentation: a top-level
 * `   1. a` starts at its indent, while the same line nested under another
 * item starts at its marker. The `ListMark` is always the marker itself, and
 * the text before it on the line is the item's prefix.
 */
function readListItem(doc: Text, item: SyntaxNode): ListItemInfo | null {
  const mark = item.firstChild;
  if (!mark || mark.name !== "ListMark") {
    return null;
  }
  const marker = /^(\d{1,9})([.)])$/.exec(doc.sliceString(mark.from, mark.to));
  if (!marker) {
    return null;
  }
  const line = doc.lineAt(mark.from);
  return {
    number: Number(marker[1]),
    delimiter: marker[2]!,
    prefix: line.text.slice(0, mark.from - line.from),
  };
}

/**
 * Every `OrderedList` node the change touched, in the positions of the
 * document before the change.
 *
 * Both directions count. The list around a deleted line is an ancestor of
 * the changed range, while a change that spans a whole list finds it by
 * walking inside the range. Nested lists give two candidates, inner and
 * outer, and each is renumbered on its own at its own prefix.
 *
 * Candidates come from the syntax tree and not from marker-shaped lines of
 * text. The parser makes no `OrderedList` inside a top-level fenced block,
 * so a `1.` typed into a code sample is never a candidate.
 */
function candidateLists(state: EditorState, changes: ChangeSet): SyntaxNode[] {
  const tree = syntaxTree(state);
  const found = new Map<string, SyntaxNode>();
  const add = (node: SyntaxNode) => {
    found.set(`${node.from}:${node.to}`, node);
  };
  changes.iterChangedRanges((fromA, toA) => {
    for (const pos of [fromA, toA]) {
      for (let node: SyntaxNode | null = tree.resolveInner(pos, 1); node; node = node.parent) {
        if (node.name === "OrderedList") {
          add(node);
        }
      }
    }
    tree.iterate({
      from: fromA,
      to: toA,
      enter: (node) => {
        if (node.name === "OrderedList") {
          add(node.node);
        }
      },
    });
  });
  return [...found.values()];
}

/**
 * The marker lines of one list that are still there in the new document, or
 * null if the new text around the list is no longer shaped like that list.
 *
 * Lines are matched by an equal prefix. That keeps a nested sublist out of
 * its parent's numbering, since a deeper indent is a different prefix, and
 * it is what makes a quoted `> 1.` list work, whose prefix is `> `.
 */
function survivingMarkers(
  newDoc: Text,
  fromB: number,
  toB: number,
  prefix: string,
  delimiter: string,
): { from: number; to: number; digits: string }[] | null {
  const firstLine = newDoc.lineAt(fromB);
  // The first line must still be an item of this list. A delete that
  // reaches from the prose above into the first item (`intro\n\n1. a\n2. b`
  // to `int2. b`) leaves the list's start in the middle of a line that is no
  // list item. Without this check the scan would skip that line, find the
  // items below it and renumber them as if they headed the list.
  if (!firstLine.text.startsWith(prefix) || !MARKER_RE.test(firstLine.text.slice(prefix.length))) {
    return null;
  }
  const markers: { from: number; to: number; digits: string }[] = [];
  let fence: OpenFence | null = null;
  const lastLineNumber = newDoc.lineAt(toB).number;
  for (let n = firstLine.number; n <= lastLineNumber; n++) {
    const line = newDoc.line(n);
    if (!line.text.startsWith(prefix)) {
      continue;
    }
    const rest = line.text.slice(prefix.length);
    if (fence) {
      // Inside a fence every line is code, so the only thing to look for is
      // this fence's own closer. Remembering its character and length, and
      // not just that one is open, keeps an item that holds a ``` opener and
      // a ~~~ line from leaving the scan open for the rest of the list.
      if (closesFence(rest, fence)) {
        fence = null;
      }
      continue;
    }
    const marker = MARKER_RE.exec(rest);
    if (marker) {
      if (marker[2] !== delimiter) {
        // A different delimiter starts a different list.
        break;
      }
      const from = line.from + prefix.length;
      markers.push({ from, to: from + marker[1]!.length, digits: marker[1]! });
    }
    // A fence may open on a line of its own inside an item, or on the
    // marker line itself: `2. ```js` is an item whose content is a fenced
    // block. Both are looked for, or the indented closer below the second
    // form would be read as an opener and every marker after it skipped.
    fence = fenceOpener(marker ? rest.slice(marker[0].length) : rest);
  }
  return markers;
}

/**
 * The renumbering to add to a deleting transaction, in the positions of the
 * new document, or null when nothing should change.
 *
 * `newDoc` is passed in (it is the transaction's `newDoc`, already worked
 * out). The transaction's new state is never read: inside a transaction
 * filter that would build and parse a whole state for a transaction that is
 * about to be replaced.
 */
export function computeOrderedListRenumber(startState: EditorState, changes: ChangeSet, newDoc: Text): ChangeSpec[] | null {
  const startDoc = startState.doc;
  const out: { from: number; to: number; insert: string }[] = [];

  for (const list of candidateLists(startState, changes)) {
    const items: ListItemInfo[] = [];
    let readable = true;
    for (let child = list.firstChild; child; child = child.nextSibling) {
      if (child.name !== "ListItem") {
        continue;
      }
      const info = readListItem(startDoc, child);
      if (!info) {
        readable = false;
        break;
      }
      items.push(info);
    }
    if (!readable || items.length < 2) {
      continue;
    }
    const first = items[0];
    if (!first) {
      continue;
    }
    const wasConsecutive = items.every(
      (item, i) => item.number === first.number + i && item.delimiter === first.delimiter && item.prefix === first.prefix,
    );
    if (!wasConsecutive) {
      continue;
    }

    const fromB = changes.mapPos(list.from, 1);
    const toB = changes.mapPos(list.to, -1);
    if (toB <= fromB) {
      continue;
    }
    const survivors = survivingMarkers(newDoc, fromB, toB, first.prefix, first.delimiter);
    // Strictly fewer markers than the list had is what "an item was removed"
    // means. An equal count means the edit stayed inside an item's text, or
    // rewrote a digit by hand, and is left alone. More would mean items were
    // added, which this does not act on.
    if (!survivors || survivors.length === 0 || survivors.length >= items.length) {
      continue;
    }
    survivors.forEach((marker, i) => {
      const wanted = String(first.number + i);
      // A marker that already reads right gets no change at all: the change
      // set holds only the digits that differ.
      if (wanted !== marker.digits) {
        out.push({ from: marker.from, to: marker.to, insert: wanted });
      }
    });
  }

  if (out.length === 0) {
    return null;
  }
  return out.sort((a, b) => a.from - b.from);
}

/**
 * Adds the renumbering to the deleting transaction itself, with a
 * transaction filter.
 *
 * A filter, and not a listener that dispatches a second transaction, because
 * the added changes then travel with the delete as one change set: one
 * history step, so a single undo puts back the item and its numbering, and
 * one change for anything that follows the document's transactions.
 *
 * Three facts about the editor's state package that this relies on:
 *
 * - Returning `[tr, {...}]` does not run the filters again, so there is no
 *   recursion to guard against.
 * - The added changes are merged in sequence: the delete's own selection is
 *   mapped through them and its annotations are kept, so its user event and
 *   the caret both come through.
 * - A transaction extender would run twice on a transaction rewritten this
 *   way. This package registers none.
 *
 * `isRemote` says whether a transaction came from somewhere other than this
 * editor's own user: a host that syncs the text passes it. Such a change is
 * not rewritten. It backs up the user-event check, which already leaves out
 * a paste, a drag and a transaction with no user event.
 */
export function orderedListRenumberExtension(isRemote: (tr: Transaction) => boolean): Extension {
  return EditorState.transactionFilter.of((tr) => {
    if (!tr.docChanged || !tr.isUserEvent("delete") || isRemote(tr)) {
      return tr;
    }
    let changes: ChangeSpec[] | null;
    try {
      changes = computeOrderedListRenumber(tr.startState, tr.changes, tr.newDoc);
    } catch {
      // An error here would take the person's delete with it. The delete
      // matters; the renumbering is a nicety.
      return tr;
    }
    return changes ? [tr, { changes, sequential: true }] : tr;
  });
}
