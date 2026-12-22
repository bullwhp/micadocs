// SPDX-License-Identifier: MIT
/**
 * Accepting many suggestions at once, and taking that back.
 *
 * Every listed suggestion is accepted in one transaction, worked out
 * against one reading of the document. It is one undo step: the
 * transaction asks the editor's history to keep it apart, and a host whose
 * undo is kept elsewhere passes that undo manager, which is told to stop
 * capturing before and after. The transaction carries `suggestBypass`, so
 * suggest mode never turns the accept into a suggestion.
 *
 * Taking it back has to work after whatever happened since: the person
 * kept typing, or a change the host calls remote arrived. So each accepted
 * suggestion is recorded with the span it now covers, which is mapped
 * through every later transaction, the text the accept left there, and the
 * text with markers that was there before. A token is put back only if its
 * span still reads exactly what the accept left. Any other token is
 * reported as changed and stays accepted. The records live in the editor
 * state, so a new editor state has none, and an unknown record puts
 * nothing back.
 *
 * Suggestions whose spans overlap are not accepted here. One inside
 * another cannot be recorded as two spans that stand alone, so each is
 * left to be decided on its own.
 */
import { isolateHistory } from "@codemirror/commands";
import { MapMode, StateEffect, StateField, type ChangeDesc, type Extension } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { markers } from "@micadocs/core";
import type { BulkAcceptResult, BulkRevertResult } from "../helpers/editorCommands.js";
import { suggestBypass } from "./commentAnchorDecorations.js";
import { markerDecisionChanges } from "./decisions.js";
import type { TextChange } from "./textChange.js";

export type { BulkAcceptResult, BulkRevertResult };

/** How many bulk accepts are remembered. An older one can still be undone with the editor's undo. */
export const MAX_BULK_ACCEPT_RECORDS = 10;

export interface BulkDecisionOptions {
  /** Whether the person may change the document now. */
  canWrite: () => boolean;
  /**
   * The undo manager, for a host that keeps undo outside the editor's
   * history and groups changes made close together. It is asked to stop
   * capturing before and after, so the accept is a step of its own.
   */
  undoManager?: { stopCapturing(): void } | null;
  /** Makes the id of a new record. For tests. */
  newRecordId?: () => string;
}

interface AcceptedSpan {
  token: string;
  /** The span the accepted suggestion now covers, mapped forward. Null once it cannot be found again. */
  from: number | null;
  to: number | null;
  /** What the accept left there. */
  kept: string;
  /** What was there before: the suggestion's markers and both of its texts. */
  original: string;
}

interface BulkAcceptRecord {
  id: string;
  spans: AcceptedSpan[];
}

const addRecord = StateEffect.define<BulkAcceptRecord>();
const dropTokens = StateEffect.define<{ id: string; tokens: string[] }>();

function mapSpan(span: AcceptedSpan, changes: ChangeDesc): AcceptedSpan {
  if (span.from === null || span.to === null) {
    return span;
  }
  if (span.from === span.to) {
    // An accepted deletion left nothing behind, so there is no text to
    // compare later. Any change that touches the point makes it lost, or
    // putting the suggestion back would insert blind. A change elsewhere
    // only moves the point.
    if (changes.touchesRange(span.from)) {
      return { ...span, from: null, to: null };
    }
    const pos = changes.mapPos(span.from, -1, MapMode.TrackDel);
    return pos === null ? { ...span, from: null, to: null } : { ...span, from: pos, to: pos };
  }
  // Both ends map inwards: text typed right at an edge is not part of the
  // accepted span, so it neither widens the span nor spoils the comparison.
  const from = changes.mapPos(span.from, 1);
  const to = changes.mapPos(span.to, -1);
  return to < from ? { ...span, from: null, to: null } : { ...span, from, to };
}

/** The records of bulk accepts. Without this field in the state, nothing can be taken back. */
export const bulkDecisionsField = StateField.define<BulkAcceptRecord[]>({
  create: () => [],
  update(records, tr) {
    let next = records;
    if (tr.docChanged && next.length > 0) {
      next = next.map((record) => ({ ...record, spans: record.spans.map((span) => mapSpan(span, tr.changes)) }));
    }
    for (const effect of tr.effects) {
      if (effect.is(addRecord)) {
        // Added after the mapping above: its positions are already those of the changed document.
        next = [...next, effect.value].slice(-MAX_BULK_ACCEPT_RECORDS);
      } else if (effect.is(dropTokens)) {
        const { id, tokens } = effect.value;
        next = next
          .map((record) => (record.id === id ? { ...record, spans: record.spans.filter((span) => !tokens.includes(span.token)) } : record))
          .filter((record) => record.spans.length > 0);
      }
    }
    return next;
  },
});

export function bulkDecisionsExtension(): Extension {
  return bulkDecisionsField;
}

export const BULK_NOT_READY_MESSAGE = "The editor is not ready yet.";
export const BULK_NOT_WRITABLE_MESSAGE = "The document is read-only right now, so it cannot be changed.";
export const BULK_UNKNOWN_MESSAGE = "These suggestions can no longer be restored from here. Use undo instead.";

function refusal(view: EditorView | null, options: BulkDecisionOptions): string | null {
  if (!view) {
    return BULK_NOT_READY_MESSAGE;
  }
  if (view.state.readOnly || !options.canWrite()) {
    return BULK_NOT_WRITABLE_MESSAGE;
  }
  return null;
}

function newId(): string {
  return `bulk-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Accept every suggestion in `tokens` in one transaction and record how to
 * put each back. A token with no suggestion in the document, or whose span
 * overlaps another's, is `skipped` and left as it is. With nothing to
 * apply, nothing is dispatched and `recordId` is null.
 */
export function applyBulkAccept(view: EditorView | null, tokens: string[], options: BulkDecisionOptions): BulkAcceptResult {
  const refused = refusal(view, options);
  if (refused || !view) {
    return { ok: false, error: refused ?? BULK_NOT_READY_MESSAGE };
  }
  const text = view.state.doc.toString();
  const wanted = new Set(tokens);
  const spans = new Map<string, { from: number; to: number }>();
  for (const segment of markers.scan(text).segments) {
    if (!wanted.has(segment.token) || segment.kind === "c") {
      continue;
    }
    const known = spans.get(segment.token);
    spans.set(segment.token, known ? { from: Math.min(known.from, segment.start), to: Math.max(known.to, segment.end) } : { from: segment.start, to: segment.end });
  }
  const ordered = [...spans.entries()].sort((a, b) => a[1].from - b[1].from);
  // Every pair is compared, not only neighbours: an outer suggestion that
  // holds two others overlaps both, and the second is not next to it once
  // sorted. The spans are sorted by start, so each scan stops at the first
  // span that begins at or after this one's end.
  const overlapping = new Set<string>();
  for (let i = 0; i < ordered.length; i++) {
    const [token, span] = ordered[i]!;
    for (let j = i + 1; j < ordered.length; j++) {
      const [other, next] = ordered[j]!;
      if (next.from >= span.to) {
        break;
      }
      overlapping.add(token);
      overlapping.add(other);
    }
  }
  const applied: string[] = [];
  const planned: { token: string; from: number; to: number; changes: TextChange[] }[] = [];
  for (const [token, span] of ordered) {
    if (overlapping.has(token)) {
      continue;
    }
    const changes = markerDecisionChanges(text, token, "accept");
    if (!changes) {
      continue;
    }
    planned.push({ token, from: span.from, to: span.to, changes });
    applied.push(token);
  }
  const skipped = tokens.filter((token) => !applied.includes(token));
  if (planned.length === 0) {
    return { ok: true, recordId: null, applied, skipped };
  }
  const changes = view.state.changes(planned.flatMap((plan) => plan.changes));
  const after = changes.apply(view.state.doc);
  const record: BulkAcceptRecord = {
    id: (options.newRecordId ?? newId)(),
    spans: planned.map((plan) => {
      const from = changes.mapPos(plan.from, -1);
      const to = changes.mapPos(plan.to, 1);
      return { token: plan.token, from, to, kept: after.sliceString(from, to), original: text.slice(plan.from, plan.to) };
    }),
  };
  options.undoManager?.stopCapturing();
  view.dispatch({
    changes,
    effects: addRecord.of(record),
    annotations: [suggestBypass.of(true), isolateHistory.of("full")],
  });
  options.undoManager?.stopCapturing();
  return { ok: true, recordId: record.id, applied, skipped };
}

/**
 * Put back the suggestions a bulk accept took, for `tokens` or with null
 * for all of the record's, wherever a span still reads exactly what the
 * accept left. One transaction. `changed` lists the tokens that stay
 * accepted.
 */
export function revertBulkAccept(view: EditorView | null, recordId: string, tokens: string[] | null, options: BulkDecisionOptions): BulkRevertResult {
  const refused = refusal(view, options);
  if (refused || !view) {
    return { ok: false, error: refused ?? BULK_NOT_READY_MESSAGE };
  }
  const record = view.state.field(bulkDecisionsField, false)?.find((candidate) => candidate.id === recordId);
  if (!record) {
    return { ok: false, error: BULK_UNKNOWN_MESSAGE };
  }
  const wanted = tokens ? new Set(tokens) : null;
  const restored: string[] = [];
  const changed: string[] = [];
  const changes: { from: number; to: number; insert: string }[] = [];
  for (const span of record.spans) {
    if (wanted && !wanted.has(span.token)) {
      continue;
    }
    if (span.from === null || span.to === null || view.state.sliceDoc(span.from, span.to) !== span.kept) {
      changed.push(span.token);
      continue;
    }
    changes.push({ from: span.from, to: span.to, insert: span.original });
    restored.push(span.token);
  }
  if (wanted) {
    for (const token of wanted) {
      if (!record.spans.some((span) => span.token === token)) {
        changed.push(token);
      }
    }
  }
  const settled = [...restored, ...changed];
  if (changes.length === 0) {
    view.dispatch({ effects: dropTokens.of({ id: recordId, tokens: settled }) });
    return { ok: true, restored, changed };
  }
  changes.sort((a, b) => a.from - b.from);
  options.undoManager?.stopCapturing();
  view.dispatch({
    changes,
    effects: dropTokens.of({ id: recordId, tokens: settled }),
    annotations: [suggestBypass.of(true), isolateHistory.of("full")],
  });
  options.undoManager?.stopCapturing();
  return { ok: true, restored, changed };
}

/** Whether this view still holds `recordId`: false in a new editor state, and once every token was put back or reported. */
export function hasBulkAcceptRecord(view: EditorView | null, recordId: string): boolean {
  return !!view?.state.field(bulkDecisionsField, false)?.some((record) => record.id === recordId);
}
