// SPDX-License-Identifier: MIT
/**
 * Where a new comment's markers go, and the change that writes them.
 *
 * The format decides the place. `placement` in `@micadocs/core` moves a
 * selection so that the document renders the same with the markers as
 * without them: out of a line's opening syntax, out of a table's
 * structure, out of code spans, math, tags and link destinations, and
 * never into front matter or a fenced code block. It writes a guard before
 * a marker that begins a line's content. Every function here asks it, so
 * the editor writes exactly what any other tool of the format writes, and
 * a place the format refuses is refused here with the format's own reason.
 *
 * Two rules are this editor's own. A range that would leave exactly one
 * marker of an existing pair between the new markers is not wrapped: the
 * new comment becomes a point at the range's start, and a thread being
 * attached again is refused. And a selection made in a rendered view is
 * mapped back to the source by the lines and the table cell it covers
 * (`locateReadingSelection`).
 */
import type { ChangeSpec, EditorState, Text } from "@codemirror/state";
import { MicaDocsError, markers, placement, type MarkerSegment, type PlacedEdit } from "@micadocs/core";
import { readingCell, tablesForAnchoring } from "../extensions/tableState.js";
import { anchorSegmentsIn } from "./commentAnchorDecorations.js";
import { changeBetween } from "./textChange.js";

export interface SourceSpan {
  from: number;
  to: number;
}

export interface CommentInsert {
  /** The token the new markers carry. */
  token: string;
  /** The range the markers enclose, in the document before the change: what the thread is about. */
  from: number;
  to: number;
  changes: ChangeSpec[];
  /** Where the cursor goes in the changed document: just inside the close marker. */
  selection: { anchor: number };
  /** True when the markers wrap text, false for a point comment. */
  wrapped: boolean;
}

/**
 * A comment the format does not allow here. `refused` is the reason
 * `@micadocs/core` gave, such as `inside_code_block`, `inside_front_matter`,
 * `inside_tag`, `table_structure`, `invalid_token` or `token_in_use`.
 */
export interface CommentRefusal {
  refused: string;
}

/** True when a comment was refused: for the answer of any function here and of `insertComment`. */
export function isCommentRefusal(result: object): result is CommentRefusal {
  return typeof (result as CommentRefusal).refused === "string";
}

/**
 * Whether wrapping `[from, to)` would leave exactly one marker of an
 * existing pair between the new markers. A range that lies wholly inside a
 * segment, or holds a whole one, nests and is fine.
 */
export function splitsAnchorPair(segments: readonly MarkerSegment[], from: number, to: number): boolean {
  for (const segment of segments) {
    const inMarker = (pos: number) => (pos > segment.start && pos < segment.innerStart) || (pos > segment.innerEnd && pos < segment.end);
    if (inMarker(from) || inMarker(to)) {
      return true;
    }
    const openInside = from <= segment.start && segment.innerStart <= to;
    const closeInside = from <= segment.innerEnd && segment.end <= to;
    if (openInside !== closeInside) {
      return true;
    }
  }
  return false;
}

/**
 * `[from, to)` moved to where the format lets a comment's markers stand
 * (`placement.anchorRange`). A point stays a point. This never refuses: a
 * range the format leaves in place and then refuses to write, such as one
 * inside a fenced code block, comes back as given.
 */
export function safeAnchorRange(doc: Text | string, from: number, to: number): SourceSpan {
  const range = placement.anchorRange(doc.toString(), { start: from, end: to });
  return { from: range.start, to: range.end };
}

/**
 * The changes that turn `text` into what the format library wrote. The
 * library keeps the text and adds two markers, each with a guard or
 * without, so the changes are two insertions and every position in the
 * text keeps its meaning. Should the result ever not be of that form, one
 * change that replaces what differs is used in its place.
 */
function insertOf(text: string, placed: PlacedEdit): CommentInsert {
  const { token } = placed;
  const open = markers.openMarker("c", token);
  const close = markers.closeMarker("c", token);
  const closeGuard = placed.text.startsWith(close, placed.range.end) ? "" : markers.GUARD;
  const openGuard = placed.text.length - text.length - open.length - close.length - closeGuard.length > 0 ? markers.GUARD : "";
  const from = placed.range.start - open.length - openGuard.length;
  const to = from + (placed.range.end - placed.range.start);
  const wrapped = to > from;
  const result = { token, from, to, selection: { anchor: placed.range.end }, wrapped };
  const rebuilt = text.slice(0, Math.max(from, 0)) + openGuard + open + text.slice(Math.max(from, 0), to) + closeGuard + close + text.slice(to);
  if (from < 0 || rebuilt !== placed.text) {
    const change = changeBetween(text, placed.text);
    return { ...result, from: Math.max(from, 0), changes: change ? [change] : [] };
  }
  const changes: ChangeSpec[] = wrapped
    ? [
        { from, insert: openGuard + open },
        { from: to, insert: closeGuard + close },
      ]
    : [{ from, insert: openGuard + open + closeGuard + close }];
  return { ...result, changes };
}

function refusalOf(error: unknown): CommentRefusal {
  if (error instanceof MicaDocsError) {
    return { refused: error.code };
  }
  throw error;
}

/**
 * The change that wraps `[from, to)` in a new pair of comment markers for
 * `token`, or marks the point `from` when the range is empty. The range is
 * placed by the format first. One that would then split an existing pair
 * becomes a point at its start.
 *
 * @param segments - The document's paired segments. Scanned from `doc` when left out.
 */
export function commentInsertAt(
  doc: Text | string,
  from: number,
  to: number,
  token: string,
  segments: readonly MarkerSegment[] = markers.scan(doc.toString()).segments,
): CommentInsert | CommentRefusal {
  const text = doc.toString();
  try {
    const placedAt = placement.anchorRange(text, { start: from, end: to });
    const range =
      placedAt.end > placedAt.start && splitsAnchorPair(segments, placedAt.start, placedAt.end) ? { start: placedAt.start, end: placedAt.start } : { start: from, end: to };
    return insertOf(text, placement.addComment(text, range, token));
  } catch (error) {
    return refusalOf(error);
  }
}

/** `commentInsertAt` for the editor's main selection. */
export function commentWrapChange(state: EditorState, token: string): CommentInsert | CommentRefusal {
  const { from, to } = state.selection.main;
  return commentInsertAt(state.doc, from, to, token, anchorSegmentsIn(state));
}

/**
 * The change that wraps `[from, to)` with the token of a thread that
 * exists already and has lost its markers, attaching it to the text again.
 * Null when the range is empty, when it would split a pair, or when the
 * format refuses the place. A new comment falls back to a point where it
 * cannot wrap, but a thread attached again has nothing to say at a point,
 * and a broken pair would not bring it back.
 */
export function reanchorInsertAt(
  doc: Text | string,
  from: number,
  to: number,
  token: string,
  segments: readonly MarkerSegment[] = markers.scan(doc.toString()).segments,
): CommentInsert | null {
  if (to <= from) {
    return null;
  }
  const insert = commentInsertAt(doc, from, to, token, segments);
  return !isCommentRefusal(insert) && insert.wrapped ? insert : null;
}

/** `reanchorInsertAt` for the editor's main selection. */
export function reanchorWrapChange(state: EditorState, token: string): CommentInsert | null {
  const { from, to } = state.selection.main;
  return reanchorInsertAt(state.doc, from, to, token, anchorSegmentsIn(state));
}

/**
 * A selection made in a rendered view of the document, as that view can
 * report it: the source lines of the blocks it covers and the text
 * selected.
 */
export interface ReadingSelectionInfo {
  /** The first and last source lines the selection covers, 1-based. */
  fromLine: number;
  toLine: number;
  /** The selected text, as the page shows it. */
  text: string;
  /**
   * The table cell the selection starts in: its row's 1-based source line
   * and its 0-based column. The renderer of `@micadocs/render` writes both
   * on a table's rows and cells when asked for source lines. Absent
   * outside a table.
   */
  cell?: { line: number; index: number } | null;
}

/**
 * `span` with every marker taken out, and a map from each index of what is
 * left back to its index in `span`, one past the end included, so that a
 * match found in the stripped text can be placed in the original.
 * `hits` are the document's markers and `offset` is where `span` starts.
 */
function stripWithMap(span: string, offset: number, hits: readonly markers.MarkerHit[]): { stripped: string; map: number[] } {
  const map: number[] = [];
  let stripped = "";
  let cursor = 0;
  for (const hit of hits) {
    const start = hit.start - offset;
    const end = hit.end - offset;
    if (end <= cursor || start >= span.length) {
      continue;
    }
    for (let i = cursor; i < Math.max(start, cursor); i++) {
      map.push(i);
      stripped += span[i];
    }
    cursor = Math.min(end, span.length);
  }
  for (let i = cursor; i < span.length; i++) {
    map.push(i);
    stripped += span[i];
  }
  map.push(span.length);
  return { stripped, map };
}

/**
 * The one place `needle` occurs in `text[from, to)` with markers left out
 * of the comparison, or null for none or several.
 *
 * The range starts at the first character matched and ends right after the
 * last one. It then takes in each close marker that follows directly and
 * whose open marker is inside the range, so that words which end with a
 * commented phrase hold that comment's whole pair. No other marker after
 * the last character is taken in: one that opens there, or closes a pair
 * that began before the range, belongs to other text, and a range that
 * held it would hold one marker of a pair.
 */
function uniqueMatch(text: string, hits: readonly markers.MarkerHit[], from: number, to: number, needle: string): SourceSpan | null {
  const { stripped, map } = stripWithMap(text.slice(from, to), from, hits);
  const hit = stripped.indexOf(needle);
  if (!needle || hit === -1 || stripped.includes(needle, hit + 1)) {
    return null;
  }
  const first = map[hit];
  const last = map[hit + needle.length - 1];
  if (first === undefined || last === undefined) {
    return null;
  }
  const start = from + first;
  let end = from + last + 1;
  for (;;) {
    const next = hits.find((candidate) => candidate.start === end);
    const partner = next?.close && next.end <= to ? hits[next.partner] : undefined;
    if (!next || !partner || partner.start < start) {
      break;
    }
    end = next.end;
  }
  return { from: start, to: end };
}

/**
 * The source range a selection in a rendered view names.
 *
 * When the selected text occurs exactly once in the lines it covers,
 * markers aside, that occurrence is the range. A selection that crosses
 * formatting, or whose words occur more than once, does not match, and the
 * range is then the whole of those lines. A table is one block, so inside
 * one the cell the selection starts in (`selection.cell`) narrows both
 * steps: the words are looked for in that cell, and the fallback is the
 * cell's text, never the table.
 *
 * The range is then placed by the format (`safeAnchorRange`). Null for a
 * selection with no text and for lines the document does not have.
 */
export function locateReadingSelection(state: EditorState, selection: ReadingSelectionInfo): SourceSpan | null {
  const { doc } = state;
  const needle = selection.text.trim();
  if (!needle || selection.fromLine < 1 || selection.fromLine > doc.lines) {
    return null;
  }
  const text = doc.toString();
  const hits = markers.markerHits(text);
  const cell = selection.cell ? readingCell(tablesForAnchoring(state), doc, selection.cell) : null;
  if (cell) {
    const inCell = uniqueMatch(text, hits, cell.innerFrom, cell.innerTo, needle) ?? { from: cell.innerFrom, to: cell.innerTo };
    return safeAnchorRange(text, inCell.from, inCell.to);
  }
  const toLine = Math.min(Math.max(selection.toLine, selection.fromLine), doc.lines);
  const first = doc.line(selection.fromLine);
  const last = doc.line(toLine);
  const range = uniqueMatch(text, hits, first.from, last.to, needle) ?? { from: first.from, to: last.to };
  return safeAnchorRange(text, range.from, range.to);
}
