// SPDX-License-Identifier: MIT
/**
 * The format's conformance cases, answered by the editor's own review
 * layer: each case's input goes to the function the editor runs for that
 * operation, and the answer is compared with the case's expected answer.
 * Every implementation of the format is held to these cases. A missing
 * folder fails the suite.
 *
 * What the layer answers itself:
 *
 * - `markers`: the segments, orphans and tokens of the scan the layer
 *   keeps in the editor state, and the documents its accept, reject and
 *   remove changes leave;
 * - `placement`, `anchor`: where a comment's range is moved to;
 * - `placement`, `write-comment`: the document after a comment is written
 *   on the selection, or the refusal;
 * - `placement`, `write-suggestion`: the document after the replacement is
 *   typed over the selection in suggest mode, or the refusal;
 * - `placement`, `suggestion`: the text a suggestion on the selection
 *   takes as its old text, read from what suggest mode writes.
 *
 * `strip` and `shape` of `markers`, and the `guards` operation, are not the
 * editor's: it has no function of its own for them.
 */
import fs from "node:fs";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { EditorState, type Extension } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { MICA_MARKDOWN_EXTENSIONS } from "../../src/markdown/parser.js";
import { anchorScanField } from "../../src/review/commentAnchorDecorations.js";
import { commentWrapChange, isCommentRefusal, safeAnchorRange } from "../../src/review/commentInsert.js";
import { markerDecisionChanges, type MarkerDecision } from "../../src/review/decisions.js";
import { suggestModeExtension, suggestingFacet, suggestionRefused } from "../../src/review/suggestMode.js";

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

interface Case {
  folder: string;
  input: Record<string, Json> & { op: string; name: string };
  expected: Record<string, Json>;
}

const CASES = new URL("../../../../conformance/cases/", import.meta.url);

function casesOf(area: string): Case[] {
  const dir = new URL(`${area}/`, CASES);
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()
    .map((folder) => ({
      folder,
      input: JSON.parse(fs.readFileSync(new URL(`${folder}/input.json`, dir), "utf8")) as Case["input"],
      expected: JSON.parse(fs.readFileSync(new URL(`${folder}/expected.json`, dir), "utf8")) as Case["expected"],
    }));
}

const MARKERS = casesOf("markers");
const PLACEMENT = casesOf("placement");

/** An editor state as the editor makes it: its own parser and the layer's scan. */
function mdState(doc: string, from = 0, to = from, extra: Extension = []) {
  return EditorState.create({
    doc,
    selection: { anchor: from, head: to },
    extensions: [markdown({ base: markdownLanguage, extensions: MICA_MARKDOWN_EXTENSIONS }), anchorScanField, extra],
  });
}

function selectionOf(input: Case["input"]): { doc: string; from: number; to: number } {
  const doc = input.doc as string;
  const select = input.select as string;
  const from = doc.indexOf(select);
  expect(from, "the selection is in the document").toBeGreaterThanOrEqual(0);
  return { doc, from, to: input.point === true ? from : from + select.length };
}

function decided(text: string, token: string, decision: MarkerDecision): string | null {
  const changes = markerDecisionChanges(text, token, decision);
  return changes === null ? null : EditorState.create({ doc: text }).update({ changes }).newDoc.toString();
}

/** Type `insert` over `[from, to)` in suggest mode, as the person at the editor would, and report what came of it. */
function suggest(doc: string, from: number, to: number, insert: string, token: string): { text: string } | { error: string } {
  const options = { isRemote: () => false, isOwnToken: () => true, mintToken: () => token };
  const state = mdState(doc, from, to, [suggestingFacet.of(true), suggestModeExtension(options)]);
  const tr = state.update({ changes: { from, to, insert }, userEvent: insert === "" ? "delete.backward" : "input.type" });
  const refused = tr.effects.find((effect) => effect.is(suggestionRefused));
  return refused ? { error: refused.value } : { text: tr.newDoc.toString() };
}

describe("conformance: markers, answered by the review layer", () => {
  it("has the cases", () => {
    expect(MARKERS.length).toBeGreaterThanOrEqual(28);
    expect(MARKERS.every((c) => c.input.op === "markers")).toBe(true);
  });

  for (const c of MARKERS) {
    it(c.input.name, () => {
      const text = c.input.text as string;
      const offsets = c.input.offsets === true;
      const scan = mdState(text).field(anchorScanField);
      expect(
        scan.segments.map((s) => ({
          token: s.token,
          kind: s.kind,
          inner: text.slice(s.innerStart, s.innerEnd),
          ...(offsets ? { start: s.start, end: s.end, inner_start: s.innerStart, inner_end: s.innerEnd } : {}),
        })),
      ).toEqual(c.expected.segments);
      expect(scan.orphans.map((o) => ({ token: o.token, marker: text.slice(o.start, o.end), ...(offsets ? { start: o.start, end: o.end } : {}) }))).toEqual(c.expected.orphans);
      expect(scan.tokens).toEqual(c.expected.tokens);
      for (const decision of ["accept", "reject", "remove"] as const) {
        const answers = Object.fromEntries((c.input.query as string[]).map((token) => [token, decided(text, token, decision)]));
        expect(answers, decision).toEqual(c.expected[decision]);
      }
    });
  }
});

describe("conformance: placement, answered by the review layer", () => {
  const byOp = (op: string) => PLACEMENT.filter((c) => c.input.op === op);

  it("has the cases of every operation", () => {
    expect(byOp("anchor").length).toBeGreaterThanOrEqual(49);
    expect(byOp("write-comment").length).toBeGreaterThanOrEqual(90);
    expect(byOp("write-suggestion").length).toBeGreaterThanOrEqual(39);
    expect(byOp("suggestion").length).toBeGreaterThanOrEqual(22);
    // Every other operation is one this suite knows it does not answer.
    expect([...new Set(PLACEMENT.map((c) => c.input.op))].sort()).toEqual(["anchor", "guards", "suggestion", "write-comment", "write-suggestion"]);
  });

  describe("anchor: where a comment's range goes", () => {
    for (const c of byOp("anchor")) {
      it(c.input.name, () => {
        const { doc, from, to } = selectionOf(c.input);
        const range = safeAnchorRange(mdState(doc).doc, from, to);
        expect(c.input.point === true ? { offset: range.from } : { text: doc.slice(range.from, range.to) }).toEqual(c.expected);
      });
    }
  });

  describe("write-comment: the Comment command on the selection", () => {
    for (const c of byOp("write-comment")) {
      it(c.input.name, () => {
        const { doc, from, to } = selectionOf(c.input);
        const state = mdState(doc, from, to);
        const result = commentWrapChange(state, c.input.token as string);
        const answer = isCommentRefusal(result) ? { error: result.refused } : { text: state.update({ changes: result.changes }).newDoc.toString() };
        expect(answer).toEqual(c.expected);
        if (!isCommentRefusal(result)) {
          // The cursor is just inside the close marker, and the range reported is the text between the markers.
          const text = (c.expected as { text: string }).text;
          const open = `<!--mica:c:${c.input.token as string}-->`;
          const close = `<!--/mica:c:${c.input.token as string}-->`;
          expect(text.slice(result.selection.anchor).replace(/^(?:&#8288;|\u2060)/, "").startsWith(close)).toBe(true);
          expect(text.slice(text.indexOf(open) + open.length, result.selection.anchor)).toBe(doc.slice(result.from, result.to));
          expect(result.wrapped).toBe(result.to > result.from);
        }
      });
    }
  });

  describe("write-suggestion: the replacement typed over the selection in suggest mode", () => {
    for (const c of byOp("write-suggestion")) {
      it(c.input.name, () => {
        const { doc, from, to } = selectionOf(c.input);
        expect(suggest(doc, from, to, c.input.with as string, c.input.token as string)).toEqual(c.expected);
      });
    }
  });

  describe("suggestion: the text a suggestion on the selection takes whole", () => {
    const TOKEN = "Sugg3stT0ken";

    for (const c of byOp("suggestion")) {
      it(c.input.name, () => {
        const { doc, from, to } = selectionOf(c.input);
        const expected = (c.expected as { text: string }).text;
        // A range is deleted and a point is typed at. Whatever the edit
        // would cut is then the suggestion's old text.
        const point = from === to;
        const written = suggest(doc, from, to, point ? "x" : "", TOKEN);
        if ("error" in written) {
          throw new Error(`the edit was refused: ${written.error}`);
        }
        const open = `<!--mica:s-:${TOKEN}-->`;
        const start = written.text.indexOf(open);
        const old = start === -1 ? "" : written.text.slice(start + open.length, written.text.indexOf(`<!--/mica:s:${TOKEN}-->`, start));
        expect(old).toBe(expected);
        if (point && expected === "") {
          // Nothing was cut, so the typed text is a plain insertion at the point.
          expect(written.text).toContain(`<!--mica:s+:${TOKEN}-->x<!--/mica:s:${TOKEN}-->`);
        }
      });
    }
  });
});
