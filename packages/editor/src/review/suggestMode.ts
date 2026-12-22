// SPDX-License-Identifier: MIT
/**
 * Suggest mode: every local edit becomes a suggestion in the document and
 * not a change to it.
 *
 * A transaction filter rewrites the person's change before it is applied.
 * Typed text is wrapped in `s+` markers, deleted text is kept and wrapped
 * in `s-` markers, and typing over a selection is both, with one token.
 * The wrapped text is ordinary document text, so it is saved and kept in
 * history like any other, and accepting or rejecting the suggestion
 * resolves it later.
 *
 * A new suggestion is written by `placement.addSuggestion` of
 * `@micadocs/core`, so it is byte for byte what any tool of the format
 * writes: an edit that would cut a link, an image, a code span, a tag or
 * an HTML comment proposes the whole token, opening syntax the old and new
 * text share stays outside the markers, a marker that begins a line gets
 * its guard, and a place the format refuses (a fenced code block, front
 * matter, a table's structure, an unclosed tag) is refused here.
 *
 * What comes before that is this editor's own, because it depends on whose
 * suggestion the cursor is in:
 *
 * - inserting inside the person's own insertion is an ordinary edit, and
 *   so is inserting right after it: the insertion grows;
 * - inserting inside the person's own deletion starts an insertion after
 *   it with the same token, which makes it a replacement;
 * - deleting inside an own insertion really deletes, and an insertion left
 *   empty loses its markers;
 * - deleting inside an own deletion changes nothing and moves the cursor
 *   past it;
 * - deleting next to an own deletion grows that deletion over the text;
 * - anything inside someone else's suggestion, across the edge of any
 *   suggestion, or cutting into a marker is refused: the format cannot
 *   nest one suggestion in another.
 *
 * The filter leaves alone remote transactions, undo and redo, the review
 * layer's own annotated changes, and text being composed with an input
 * method. Rewriting the page in the middle of a composition breaks the
 * input method, so composed text lands as a direct edit.
 *
 * A rewrite replaces the transaction with one spec, which makes it one
 * change set: one undo step, and one change for whatever follows the
 * document's transactions.
 */
import { isolateHistory } from "@codemirror/commands";
import { ChangeSet, EditorState, Facet, StateEffect, Transaction } from "@codemirror/state";
import type { ChangeSpec, Extension } from "@codemirror/state";
import { dropMarkers } from "@micadocs/codemirror";
import { MicaDocsError, markers, placement, type MarkerSegment } from "@micadocs/core";
import { MARKER_SHAPE_RE } from "@micadocs/render";
import { MARKER_REACH, anchorSegmentsIn, commentAnchorAnnotation, suggestBypass } from "./commentAnchorDecorations.js";
import { changeBetween } from "./textChange.js";

/** Whether suggest mode is on. */
export const suggestingFacet = Facet.define<boolean, boolean>({
  combine: (values) => values[values.length - 1] ?? false,
});

/** A suggestion got a new token in this transaction. The host makes the thread's record. */
export const suggestionTokenMinted = StateEffect.define<{ token: string }>();

/**
 * Why an edit was refused in suggest mode: `nested` when it lies inside
 * another person's suggestion, crosses the edge of any suggestion or cuts
 * a marker; otherwise the reason `@micadocs/core` gave, such as
 * `inside_code_block`, `inside_front_matter`, `inside_tag` or
 * `table_structure`.
 */
export type SuggestionRefusal = string;

/** The edit was refused and nothing changed. A host tells the person why. */
export const suggestionRefused = StateEffect.define<SuggestionRefusal>();

export interface SuggestModeOptions {
  /** Whether a transaction came from somewhere other than this editor's own user. A host that syncs the text says so here; any other passes `() => false`. */
  isRemote(tr: Transaction): boolean;
  /** Whether `token` is the person's own suggestion. A token nothing is known about yet counts as their own. */
  isOwnToken(token: string): boolean;
  /** A token for a new suggestion. */
  mintToken(): string;
}

export interface SuggestRewrite {
  changes: ChangeSpec[];
  selection?: { anchor: number };
  minted: string[];
}

export type SuggestOutcome = { kind: "pass" } | { kind: "refuse"; reason: SuggestionRefusal } | { kind: "rewrite"; rewrite: SuggestRewrite };

interface Change {
  fromA: number;
  toA: number;
  inserted: string;
}

interface Marker {
  segment: MarkerSegment;
  which: "open" | "close";
  from: number;
  to: number;
}

/**
 * Where the cursor should end up. `pos` is a position of the document
 * before the rewrite, mapped through it with `assoc`, then moved back by
 * `backoff`. With `offset`, the position is that far into the text
 * inserted at `pos`.
 */
type CaretRequest = { pos: number; assoc: 1 | -1; backoff: number } | { pos: number; offset: number };

const NESTED: SuggestOutcome = { kind: "refuse", reason: "nested" };

function markersOf(segments: readonly MarkerSegment[]): Marker[] {
  const out: Marker[] = [];
  for (const segment of segments) {
    out.push({ segment, which: "open", from: segment.start, to: segment.innerStart });
    out.push({ segment, which: "close", from: segment.innerEnd, to: segment.end });
  }
  return out;
}

/** The innermost suggestion whose inner text holds all of `[from, to]`. */
function enclosingSuggestion(segments: readonly MarkerSegment[], from: number, to: number): MarkerSegment | null {
  let best: MarkerSegment | null = null;
  for (const segment of segments) {
    if (segment.kind === "c") {
      continue;
    }
    if (segment.innerStart <= from && to <= segment.innerEnd && (!best || segment.innerStart >= best.innerStart)) {
      best = segment;
    }
  }
  return best;
}

/** Whether `[from, to)` overlaps a suggestion without lying wholly inside its inner text. */
function straddlesSuggestion(segments: readonly MarkerSegment[], from: number, to: number): boolean {
  return segments.some((segment) => segment.kind !== "c" && from < segment.end && to > segment.start && !(segment.innerStart <= from && to <= segment.innerEnd));
}

/** Whether the format would widen `[from, to)` to a whole token: the edit cuts a link, a code span, a tag or the like. */
function cutsToken(text: string, from: number, to: number): boolean {
  const range = placement.suggestionRange(text, { start: from, end: to });
  return range.start !== from || range.end !== to;
}

/**
 * Changes of one transaction that cut the same token, to be proposed as
 * one suggestion: two suggestions for one token would be two conflicting
 * rewrites of it. Only changes outside every suggestion and not on a
 * marker are looked at, and only a transaction with more than one of them.
 */
function tokenGroups(text: () => string, changes: readonly Change[], segments: readonly MarkerSegment[], all: readonly Marker[]): Map<Change, Change[]> {
  const loose = changes.filter(
    (change) => !all.some((marker) => marker.from === change.fromA && marker.to === change.toA) && !enclosingSuggestion(segments, change.fromA, change.toA),
  );
  const groupOf = new Map<Change, Change[]>();
  if (loose.length < 2) {
    return groupOf;
  }
  let last: { to: number; members: Change[] } | null = null;
  for (const change of loose) {
    const span = placement.suggestionRange(text(), { start: change.fromA, end: change.toA });
    if (last && span.start < last.to) {
      last.to = Math.max(last.to, span.end);
      last.members.push(change);
      for (const member of last.members) {
        groupOf.set(member, last.members);
      }
      continue;
    }
    last = { to: span.end, members: [change] };
  }
  return groupOf;
}

type Written = { kind: "nothing" } | { kind: "refuse"; reason: SuggestionRefusal } | { kind: "write"; change: ChangeSpec; caret: CaretRequest };

/** `pos`, or the start of the marker it is inside: the format reads an edit that ends inside a marker as ending before it. */
function beforeMarkerAt(text: string, pos: number): number {
  const from = Math.max(0, pos - MARKER_REACH);
  for (const match of text.slice(from, pos + MARKER_REACH).matchAll(new RegExp(MARKER_SHAPE_RE.source, "g"))) {
    const start = from + match.index;
    if (start < pos && pos < start + match[0].length) {
      return start;
    }
  }
  return pos;
}

/**
 * Where the typed text ends inside the insertion the format library wrote
 * for an edit of `text` that ended at `to`.
 *
 * With nothing replaced, the insertion is the typed text and no more. With
 * a deletion beside it, the insertion ends with whatever old text past the
 * edit the library took into the suggestion: the rest of a link whose text
 * was typed in, say. That is what the deletion holds beyond the edit's end,
 * without its markers, which the library leaves out of an insertion. The
 * typed text ends right before it.
 *
 * It is counted from the insertion's end because what comes before the
 * typed text cannot be counted on: the insertion may begin with old text
 * whose markers were left out, opening syntax the typed text shares stands
 * outside the markers, and an edit that began inside a marker is written
 * after that marker.
 */
function typedEndIn(text: string, to: number, del: MarkerSegment | undefined, ins: MarkerSegment): number {
  if (!del) {
    return ins.innerEnd;
  }
  // The text before the suggestion's first marker is unchanged, so the deletion's text stands in `text` from there.
  const replacedEnd = del.start + (del.innerEnd - del.innerStart);
  const editEnd = beforeMarkerAt(text, to);
  const kept = replacedEnd > editEnd ? dropMarkers(text.slice(editEnd, replacedEnd)).length : 0;
  return Math.max(ins.innerEnd - kept, ins.innerStart);
}

/**
 * A new suggestion that replaces `[from, to)` of `text` with `insert`, as
 * the format library writes it, turned into one change of `text` and the
 * place the cursor goes: after the typed text where there is any, and for
 * a plain deletion before the kept text on Backspace and after it on
 * Delete.
 */
function writeSuggestion(text: string, from: number, to: number, insert: string, token: string, forward: boolean): Written {
  let after: string;
  try {
    after = placement.addSuggestion(text, { start: from, end: to }, insert, token).text;
  } catch (error) {
    if (!(error instanceof MicaDocsError)) {
      throw error;
    }
    if (error.code === "empty_range") {
      // The new text is the old text: there is nothing to suggest.
      return { kind: "nothing" };
    }
    return { kind: "refuse", reason: error.code === "inside_suggestion" ? "nested" : error.code };
  }
  const change = changeBetween(text, after);
  if (!change) {
    return { kind: "nothing" };
  }
  const mine = markers.scan(after).segments.filter((segment) => segment.token === token);
  const del = mine.find((segment) => segment.kind === "s-");
  const ins = mine.find((segment) => segment.kind === "s+");
  // The cursor's place in the text the library wrote.
  let caret = change.from;
  if (ins) {
    caret = typedEndIn(text, to, del, ins);
  } else if (del) {
    caret = forward ? del.end : del.start;
  }
  const insertedEnd = change.from + change.insert.length;
  let request: CaretRequest;
  if (caret < change.from) {
    request = { pos: caret, assoc: -1, backoff: 0 };
  } else if (caret <= insertedEnd) {
    request = { pos: change.from, offset: caret - change.from };
  } else {
    request = { pos: change.to + (caret - insertedEnd), assoc: 1, backoff: 0 };
  }
  return { kind: "write", change, caret: request };
}

/**
 * What suggest mode makes of one local transaction. It reads the state
 * the transaction starts from and the transaction's changes, and
 * dispatches nothing.
 */
export function computeSuggestRewrite(startState: EditorState, tr: Transaction, options: SuggestModeOptions): SuggestOutcome {
  const segments = anchorSegmentsIn(startState);
  const all = markersOf(segments);
  const doc = startState.doc;
  let cachedText: string | null = null;
  const text = () => (cachedText ??= doc.toString());
  const own = (segment: MarkerSegment) => options.isOwnToken(segment.token);
  const forward = tr.isUserEvent("delete.forward");

  const changes: Change[] = [];
  tr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
    changes.push({ fromA, toA, inserted: inserted.toString() });
  });
  const groupOf = tokenGroups(text, changes, segments, all);

  const out: ChangeSpec[] = [];
  const minted: string[] = [];
  let caret: CaretRequest | null = null;
  let untouched = true;

  /** Write a new suggestion for `change`, or for the whole group of changes that cut one token with it. */
  const suggest = (change: Change): SuggestOutcome | null => {
    const members = groupOf.get(change) ?? [change];
    const first = members[0]!;
    const last = members[members.length - 1]!;
    if (first !== change) {
      // Written with the group's first change.
      return null;
    }
    let proposed = "";
    let cursor = first.fromA;
    for (const member of members) {
      // Text a person inserts never brings markers in: a marker inside a suggestion would be a suggestion nested in it.
      proposed += doc.sliceString(cursor, member.fromA) + dropMarkers(member.inserted);
      cursor = member.toA;
    }
    const token = options.mintToken();
    const written = writeSuggestion(text(), first.fromA, last.toA, proposed, token, forward);
    if (written.kind === "refuse") {
      return written;
    }
    if (written.kind === "write") {
      minted.push(token);
      out.push(written.change);
      caret = written.caret;
    }
    return null;
  };

  for (const change of changes) {
    const { fromA, toA, inserted } = change;
    const insertion = inserted.length > 0;
    const deletion = toA > fromA;

    // A change on a marker itself. The cursor cannot be inside one, so this
    // is Backspace or Delete at a marker's edge, which takes the whole
    // marker: for one of the person's own it moves the cursor, and for
    // anyone else's suggestion it is refused.
    const exact = all.find((marker) => marker.from === fromA && marker.to === toA);
    if (exact && !insertion) {
      const { segment, which } = exact;
      if (segment.kind === "c" || !own(segment)) {
        if (segment.kind !== "c") {
          return NESTED;
        }
        caret = forward ? { pos: exact.to, assoc: 1, backoff: 0 } : { pos: exact.from, assoc: -1, backoff: 0 };
        untouched = false;
        continue;
      }
      if (segment.kind === "s+") {
        // Backspace after an own insertion, or Delete before it, takes one
        // of its characters, as it would outside suggest mode. An insertion
        // left empty loses its markers.
        if (segment.innerStart === segment.innerEnd) {
          out.push({ from: segment.start, to: segment.end });
          caret = { pos: segment.start, assoc: -1, backoff: 0 };
        } else if (which === "close" && !forward) {
          out.push({ from: segment.innerEnd - 1, to: segment.innerEnd });
          caret = { pos: segment.innerEnd - 1, assoc: -1, backoff: 0 };
        } else if (which === "open" && forward) {
          out.push({ from: segment.innerStart, to: segment.innerStart + 1 });
          caret = { pos: segment.innerStart, assoc: 1, backoff: 0 };
        } else {
          caret = forward ? { pos: exact.to, assoc: 1, backoff: 0 } : { pos: exact.from, assoc: -1, backoff: 0 };
        }
      } else {
        // An own deletion: its text is as good as gone, so step over the whole segment.
        caret = forward ? { pos: segment.end, assoc: 1, backoff: 0 } : { pos: segment.start, assoc: -1, backoff: 0 };
      }
      untouched = false;
      continue;
    }
    // Partly inside a marker, which only a change made by a program can be.
    // A deletion that holds a whole marker is fine: the text is kept, so the
    // marker stays inside the new segment.
    const partial = (marker: Marker) =>
      deletion ? fromA < marker.to && toA > marker.from && !(fromA <= marker.from && toA >= marker.to) : fromA > marker.from && fromA < marker.to;
    if (all.some(partial)) {
      return NESTED;
    }

    if (!deletion) {
      const pos = fromA;
      const inside = enclosingSuggestion(segments, pos, pos);
      if (inside) {
        if (!own(inside)) {
          return NESTED;
        }
        if (inside.kind === "s+") {
          out.push({ from: pos, insert: inserted });
          caret = { pos, assoc: 1, backoff: 0 };
          continue;
        }
        const ins = markers.openMarker("s+", inside.token) + inserted + markers.closeMarker("s", inside.token);
        out.push({ from: inside.end, insert: ins });
        caret = { pos: inside.end, assoc: 1, backoff: markers.closeMarker("s", inside.token).length };
        untouched = false;
        continue;
      }
      const adjacent = groupOf.has(change) ? undefined : segments.find((segment) => segment.kind === "s+" && segment.end === pos && own(segment));
      if (adjacent && !cutsToken(text(), pos, pos)) {
        out.push({ from: adjacent.innerEnd, insert: inserted });
        caret = { pos: adjacent.innerEnd, assoc: 1, backoff: 0 };
        untouched = false;
        continue;
      }
      const refused = suggest(change);
      if (refused) {
        return refused;
      }
      untouched = false;
      continue;
    }

    if (straddlesSuggestion(segments, fromA, toA)) {
      return NESTED;
    }
    const inside = enclosingSuggestion(segments, fromA, toA);
    if (inside) {
      if (!own(inside)) {
        return NESTED;
      }
      if (inside.kind === "s+") {
        if (!insertion && fromA === inside.innerStart && toA === inside.innerEnd) {
          out.push({ from: inside.start, to: inside.end });
          caret = { pos: inside.start, assoc: -1, backoff: 0 };
          untouched = false;
        } else {
          out.push({ from: fromA, to: toA, insert: inserted });
          caret = { pos: fromA, assoc: 1, backoff: 0 };
        }
        continue;
      }
      if (insertion) {
        const close = markers.closeMarker("s", inside.token);
        out.push({ from: inside.end, insert: markers.openMarker("s+", inside.token) + inserted + close });
        caret = { pos: inside.end, assoc: 1, backoff: close.length };
      } else {
        caret = forward ? { pos: toA, assoc: 1, backoff: 0 } : { pos: fromA, assoc: -1, backoff: 0 };
      }
      untouched = false;
      continue;
    }

    if (!insertion && !groupOf.has(change)) {
      const before = segments.find((segment) => segment.kind === "s-" && segment.start === toA && own(segment));
      const after = before ? undefined : segments.find((segment) => segment.kind === "s-" && segment.end === fromA && own(segment));
      if ((before || after) && !cutsToken(text(), fromA, toA)) {
        if (before) {
          // The open marker moves to the start of the deleted text.
          out.push({ from: fromA, insert: doc.sliceString(before.start, before.innerStart) });
          out.push({ from: before.start, to: before.innerStart });
          caret = { pos: fromA, assoc: -1, backoff: 0 };
        } else if (after) {
          // The close marker moves to the end of the deleted text.
          out.push({ from: after.innerEnd, to: after.end });
          out.push({ from: toA, insert: doc.sliceString(after.innerEnd, after.end) });
          caret = { pos: toA, assoc: 1, backoff: 0 };
        }
        untouched = false;
        continue;
      }
    }

    const refused = suggest(change);
    if (refused) {
      return refused;
    }
    untouched = false;
  }

  if (untouched) {
    return { kind: "pass" };
  }
  const changeSet = ChangeSet.of(out, doc.length);
  const request = caret as CaretRequest | null;
  let selection: { anchor: number } | undefined;
  if (request) {
    const anchor = "offset" in request ? changeSet.mapPos(request.pos, -1) + request.offset : changeSet.mapPos(request.pos, request.assoc) - request.backoff;
    selection = { anchor: Math.min(Math.max(anchor, 0), changeSet.newLength) };
  }
  return { kind: "rewrite", rewrite: { changes: out, ...(selection ? { selection } : {}), minted } };
}

/**
 * The filter. Install it ahead of the marker pair filter: a rewrite is a
 * new spec, which the editor resolves without running the filters again,
 * and a transaction passed through goes on to the next filter as it is.
 */
export function suggestModeExtension(options: SuggestModeOptions): Extension {
  return EditorState.transactionFilter.of((tr) => {
    if (!tr.docChanged || !tr.startState.facet(suggestingFacet)) {
      return tr;
    }
    if (
      options.isRemote(tr) ||
      tr.isUserEvent("undo") ||
      tr.isUserEvent("redo") ||
      tr.isUserEvent("input.type.compose") ||
      tr.annotation(suggestBypass) ||
      tr.annotation(commentAnchorAnnotation)
    ) {
      return tr;
    }
    let outcome: SuggestOutcome;
    try {
      outcome = computeSuggestRewrite(tr.startState, tr, options);
    } catch {
      // A throw here would leave the dispatch and lose the person's edit.
      return tr;
    }
    if (outcome.kind === "pass") {
      return tr;
    }
    if (outcome.kind === "refuse") {
      return [{ effects: suggestionRefused.of(outcome.reason) }];
    }
    const { rewrite } = outcome;
    const isolate = tr.annotation(isolateHistory);
    return [
      {
        changes: rewrite.changes,
        selection: rewrite.selection,
        effects: rewrite.minted.map((token) => suggestionTokenMinted.of({ token })),
        userEvent: tr.annotation(Transaction.userEvent),
        // A new spec drops the annotations of the transaction it replaces.
        // The one worth keeping is a request to stand alone in the undo
        // history, so that a rewritten batch is still its own undo step.
        annotations: isolate ? isolateHistory.of(isolate) : [],
        scrollIntoView: tr.scrollIntoView,
      },
    ];
  });
}
