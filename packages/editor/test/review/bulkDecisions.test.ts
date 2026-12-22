// SPDX-License-Identifier: MIT
// @vitest-environment jsdom
/**
 * Accepting many suggestions at once: one transaction accepts them all, and
 * a record mapped through every later change lets each be put back only
 * where its text is untouched.
 */
import { history, undo } from "@codemirror/commands";
import { EditorState, type Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  BULK_NOT_READY_MESSAGE,
  BULK_NOT_WRITABLE_MESSAGE,
  BULK_UNKNOWN_MESSAGE,
  MAX_BULK_ACCEPT_RECORDS,
  applyBulkAccept,
  bulkDecisionsExtension,
  bulkDecisionsField,
  hasBulkAcceptRecord,
  revertBulkAccept,
  type BulkDecisionOptions,
} from "../../src/review/bulkDecisions.js";
import { anchorScanField } from "../../src/review/commentAnchorDecorations.js";
import { suggestModeExtension, suggestingFacet } from "../../src/review/suggestMode.js";
import "../support/layout.js";

const A = "aaaaaaa1";
const B = "bbbbbbb2";
const C = "ccccccc3";
const ins = (token: string, text: string) => `<!--mica:s+:${token}-->${text}<!--/mica:s:${token}-->`;
const del = (token: string, text: string) => `<!--mica:s-:${token}-->${text}<!--/mica:s:${token}-->`;

const views: EditorView[] = [];
afterEach(() => {
  for (const view of views.splice(0)) {
    view.destroy();
  }
});

function open(doc: string, extra: Extension = []) {
  const view = new EditorView({ state: EditorState.create({ doc, extensions: [history(), bulkDecisionsExtension(), extra] }) });
  views.push(view);
  return view;
}

let ids = 0;
const opts = (extra: Partial<BulkDecisionOptions> = {}): BulkDecisionOptions => ({ canWrite: () => true, newRecordId: () => `r${++ids}`, ...extra });

function typeAt(view: EditorView, pos: number, text: string) {
  view.dispatch({ changes: { from: pos, insert: text }, userEvent: "input.type" });
}

/** A change that is not this editor's own user's: no user event, and not part of this editor's undo history. */
function arriveAt(view: EditorView, pos: number, text: string) {
  view.dispatch({ changes: { from: pos, insert: text } });
}

function accepted(view: EditorView, tokens: string[]): string {
  const result = applyBulkAccept(view, tokens, opts());
  if (!result.ok || !result.recordId) {
    throw new Error("expected a bulk accept that applied something");
  }
  return result.recordId;
}

describe("applyBulkAccept", () => {
  it("accepts an insertion, a deletion and a replacement in one transaction", () => {
    const doc = `One ${ins(A, "new")} two ${del(B, "old")} three ${del(C, "x")}${ins(C, "y")}.`;
    let transactions = 0;
    const view = open(
      doc,
      EditorView.updateListener.of((update) => {
        transactions += update.transactions.length;
      }),
    );

    const result = applyBulkAccept(view, [A, B, C], opts());

    expect(result).toMatchObject({ ok: true, applied: [A, B, C], skipped: [] });
    expect(view.state.doc.toString()).toBe("One new two  three y.");
    expect(transactions).toBe(1);
  });

  it("is one undo step, apart from typing on either side", () => {
    const view = open(`a ${ins(A, "b")} c ${ins(B, "d")}`);
    typeAt(view, 0, "X");
    accepted(view, [A, B]);
    typeAt(view, view.state.doc.length, "Z");

    undo(view);
    expect(view.state.doc.toString()).toBe("Xa b c d");
    undo(view);
    expect(view.state.doc.toString()).toBe(`Xa ${ins(A, "b")} c ${ins(B, "d")}`);
  });

  it("skips a token not in the document, and suggestions that overlap", () => {
    const doc = `${ins(A, `outer ${ins(B, "inner")}`)} and ${ins(C, "free")}`;
    const view = open(doc);

    const result = applyBulkAccept(view, [A, B, C, "missing1"], opts());

    expect(result).toMatchObject({ ok: true, applied: [C], skipped: [A, B, "missing1"] });
    expect(view.state.doc.toString()).toBe(`${ins(A, `outer ${ins(B, "inner")}`)} and free`);
  });

  it("skips an outer suggestion and every suggestion inside it, not only the first", () => {
    const D = "ddddddd4";
    const doc = `${ins(A, `x ${ins(B, "one")} y ${ins(C, "two")} z`)} and ${ins(D, "free")}`;
    const view = open(doc);

    const result = applyBulkAccept(view, [A, B, C, D], opts());

    expect(result).toMatchObject({ ok: true, applied: [D], skipped: [A, B, C] });
    expect(view.state.doc.toString()).toBe(`${ins(A, `x ${ins(B, "one")} y ${ins(C, "two")} z`)} and free`);
  });

  it("skips a comment's token: only a suggestion is accepted", () => {
    const doc = `<!--mica:c:${A}-->note<!--/mica:c:${A}--> and ${ins(B, "more")}`;
    const view = open(doc);
    expect(applyBulkAccept(view, [A, B], opts())).toMatchObject({ ok: true, applied: [B], skipped: [A] });
    expect(view.state.doc.toString()).toBe(`<!--mica:c:${A}-->note<!--/mica:c:${A}--> and more`);
  });

  it("leaves comment markers inside a suggestion alone", () => {
    const view = open(`${ins(A, "keep <!--mica:c:cmtAAAA1-->this<!--/mica:c:cmtAAAA1-->")}`);
    accepted(view, [A]);
    expect(view.state.doc.toString()).toBe("keep <!--mica:c:cmtAAAA1-->this<!--/mica:c:cmtAAAA1-->");
  });

  it("takes each marker's guard with it", () => {
    const view = open(`- &#8288;${del(A, "Rolls")}${ins(A, "Buns")}\n⁠${ins(B, "Late")} orders`);
    accepted(view, [A, B]);
    expect(view.state.doc.toString()).toBe("- Buns\nLate orders");
  });

  it("with nothing to apply, dispatches nothing and names no record", () => {
    const view = open("plain text");
    expect(applyBulkAccept(view, [A], opts())).toEqual({ ok: true, recordId: null, applied: [], skipped: [A] });
    expect(view.state.doc.toString()).toBe("plain text");
  });

  it("refuses a document that cannot be changed, and an editor that is not there", () => {
    const view = open(ins(A, "x"));
    expect(applyBulkAccept(view, [A], opts({ canWrite: () => false }))).toEqual({ ok: false, error: BULK_NOT_WRITABLE_MESSAGE });
    expect(view.state.doc.toString()).toBe(ins(A, "x"));
    const readOnly = open(ins(A, "x"), EditorState.readOnly.of(true));
    expect(applyBulkAccept(readOnly, [A], opts())).toEqual({ ok: false, error: BULK_NOT_WRITABLE_MESSAGE });
    expect(applyBulkAccept(null, [A], opts())).toEqual({ ok: false, error: BULK_NOT_READY_MESSAGE });
    expect(revertBulkAccept(null, "r0", null, opts())).toEqual({ ok: false, error: BULK_NOT_READY_MESSAGE });
  });

  it("is never rewritten by suggest mode", () => {
    const suggestOptions = { isRemote: () => false, isOwnToken: () => true, mintToken: () => "minted0001" };
    const view = open(`a ${ins(A, "b")} c`, [anchorScanField, suggestingFacet.of(true), suggestModeExtension(suggestOptions)]);
    accepted(view, [A]);
    expect(view.state.doc.toString()).toBe("a b c");
  });

  it("tells a host's undo manager to stop capturing before and after, so the accept is a step of its own", () => {
    const view = open(`a ${ins(A, "b")}`);
    const calls: string[] = [];
    view.dispatch({ effects: [] });
    const undoManager = { stopCapturing: vi.fn(() => calls.push(view.state.doc.toString())) };
    applyBulkAccept(view, [A], opts({ undoManager }));
    expect(calls).toEqual([`a ${ins(A, "b")}`, "a b"]);
    expect(applyBulkAccept(view, [B], opts({ undoManager }))).toMatchObject({ recordId: null });
    expect(undoManager.stopCapturing).toHaveBeenCalledTimes(2);
  });

  it("remembers only the last few accepts", () => {
    const tokens = Array.from({ length: MAX_BULK_ACCEPT_RECORDS + 2 }, (_, index) => `record${String(index).padStart(4, "0")}`);
    const view = open(tokens.map((token) => ins(token, "x")).join(" "));
    const records = tokens.map((token) => accepted(view, [token]));
    expect(view.state.field(bulkDecisionsField)).toHaveLength(MAX_BULK_ACCEPT_RECORDS);
    expect(hasBulkAcceptRecord(view, records[0]!)).toBe(false);
    expect(hasBulkAcceptRecord(view, records[records.length - 1]!)).toBe(true);
  });
});

describe("revertBulkAccept", () => {
  it("puts every suggestion back, after typing elsewhere moved them", () => {
    const doc = `One ${ins(A, "new")} two ${del(B, "old")} three`;
    const view = open(doc);
    const recordId = accepted(view, [A, B]);
    typeAt(view, 0, "START ");
    typeAt(view, view.state.doc.length, " END");

    expect(revertBulkAccept(view, recordId, null, opts())).toEqual({ ok: true, restored: [A, B], changed: [] });
    expect(view.state.doc.toString()).toBe(`START ${doc} END`);
    expect(hasBulkAcceptRecord(view, recordId)).toBe(false);
  });

  it("restores the untouched ones and reports the one edited since", () => {
    const doc = `One ${ins(A, "new")} two ${ins(B, "more")} three`;
    const view = open(doc);
    const recordId = accepted(view, [A, B]);
    typeAt(view, view.state.doc.toString().indexOf("more") + 2, "zz");

    expect(revertBulkAccept(view, recordId, null, opts())).toEqual({ ok: true, restored: [A], changed: [B] });
    expect(view.state.doc.toString()).toBe(`One ${ins(A, "new")} two mozzre three`);
  });

  it("an accepted deletion cannot be put back once anything lands at its point", () => {
    const view = open(`a ${del(A, "gone")}b`);
    const recordId = accepted(view, [A]);
    expect(view.state.doc.toString()).toBe("a b");
    typeAt(view, 2, "Q");

    expect(revertBulkAccept(view, recordId, null, opts())).toEqual({ ok: true, restored: [], changed: [A] });
    expect(view.state.doc.toString()).toBe("a Qb");
  });

  it("typing right at an edge is not part of the span", () => {
    const doc = `x${ins(A, "mid")}y`;
    const view = open(doc);
    const recordId = accepted(view, [A]);
    typeAt(view, 1, "[");
    typeAt(view, 5, "]");
    expect(view.state.doc.toString()).toBe("x[mid]y");

    expect(revertBulkAccept(view, recordId, null, opts())).toMatchObject({ ok: true, restored: [A] });
    expect(view.state.doc.toString()).toBe(`x[${ins(A, "mid")}]y`);
  });

  it("reverts only the tokens asked for, and keeps the rest for later", () => {
    const view = open(`${ins(A, "a")} ${ins(B, "b")}`);
    const recordId = accepted(view, [A, B]);

    expect(revertBulkAccept(view, recordId, [B], opts())).toEqual({ ok: true, restored: [B], changed: [] });
    expect(view.state.doc.toString()).toBe(`a ${ins(B, "b")}`);
    expect(hasBulkAcceptRecord(view, recordId)).toBe(true);
    expect(revertBulkAccept(view, recordId, [A], opts())).toEqual({ ok: true, restored: [A], changed: [] });
    expect(view.state.doc.toString()).toBe(`${ins(A, "a")} ${ins(B, "b")}`);
  });

  it("reports a token the record does not hold as changed", () => {
    const view = open(`${ins(A, "a")} ${ins(B, "b")}`);
    const recordId = accepted(view, [A]);
    expect(revertBulkAccept(view, recordId, [B], opts())).toEqual({ ok: true, restored: [], changed: [B] });
    expect(view.state.doc.toString()).toBe(`a ${ins(B, "b")}`);
  });

  it("a record this view never made puts nothing back", () => {
    const view = open(ins(A, "a"));
    expect(revertBulkAccept(view, "unknown", null, opts())).toEqual({ ok: false, error: BULK_UNKNOWN_MESSAGE });
  });

  it("a new editor has no records", () => {
    const first = open(ins(A, "a"));
    const recordId = accepted(first, [A]);
    const second = open(first.state.doc.toString());
    expect(revertBulkAccept(second, recordId, null, opts())).toEqual({ ok: false, error: BULK_UNKNOWN_MESSAGE });
  });

  it("the revert is itself one undo step", () => {
    const view = open(`a ${ins(A, "b")}`);
    const recordId = accepted(view, [A]);
    revertBulkAccept(view, recordId, null, opts());
    undo(view);
    expect(view.state.doc.toString()).toBe("a b");
  });

  it("maps the record through a change from elsewhere and restores at the right place", () => {
    const doc = `alpha ${ins(A, "beta")} gamma`;
    const view = open(doc);
    const recordId = accepted(view, [A]);
    arriveAt(view, 0, "REMOTE ");
    expect(view.state.doc.toString()).toBe("REMOTE alpha beta gamma");

    expect(revertBulkAccept(view, recordId, null, opts())).toMatchObject({ ok: true, restored: [A] });
    expect(view.state.doc.toString()).toBe(`REMOTE ${doc}`);
  });

  it("a change from elsewhere inside the passage keeps it accepted", () => {
    const view = open(`alpha ${ins(A, "beta")} gamma`);
    const recordId = accepted(view, [A]);
    arriveAt(view, view.state.doc.toString().indexOf("beta") + 2, "zz");

    expect(revertBulkAccept(view, recordId, null, opts())).toEqual({ ok: true, restored: [], changed: [A] });
    expect(view.state.doc.toString()).toBe("alpha bezzta gamma");
  });
});
