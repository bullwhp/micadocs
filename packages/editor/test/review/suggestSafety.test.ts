// SPDX-License-Identifier: MIT
/**
 * Suggest mode never cuts a token and never splits a marker pair.
 *
 * The documents and selections are those of the format's placement cases,
 * which were written to be awkward: links, images, code, math, tags,
 * tables, quotes, lists, front matter. Each selection is typed at, deleted
 * and replaced in suggest mode, with and without a comment already wrapped
 * around it, and whatever comes out is checked against four rules:
 *
 * 1. no marker loses its partner, and every thread that was there is
 *    still there, in the same order;
 * 2. rejecting the new suggestion gives back the document exactly;
 * 3. accepting it gives the document with the edit made;
 * 4. neither end of the text the suggestion marks as old lies inside a
 *    token of the document.
 *
 * An edit that is refused must leave the document as it was and say why.
 */
import fs from "node:fs";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { EditorState } from "@codemirror/state";
import { dropMarkers } from "@micadocs/codemirror";
import { markers, placement } from "@micadocs/core";
import { describe, expect, it } from "vitest";
import { MICA_MARKDOWN_EXTENSIONS } from "../../src/markdown/parser.js";
import { anchorScanField } from "../../src/review/commentAnchorDecorations.js";
import { suggestModeExtension, suggestingFacet, suggestionRefused } from "../../src/review/suggestMode.js";

interface Selection {
  name: string;
  doc: string;
  from: number;
  to: number;
}

const CASES_DIR = new URL("../../../../conformance/cases/placement/", import.meta.url);

const SELECTIONS: Selection[] = fs
  .readdirSync(CASES_DIR, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort()
  .flatMap((folder) => {
    const input = JSON.parse(fs.readFileSync(new URL(`${folder}/input.json`, CASES_DIR), "utf8")) as { name: string; doc?: string; select?: string; point?: boolean };
    if (typeof input.doc !== "string" || typeof input.select !== "string") {
      return [];
    }
    const from = input.doc.indexOf(input.select);
    return from < 0 ? [] : [{ name: `${folder}: ${input.name}`, doc: input.doc, from, to: input.point ? from : from + input.select.length }];
  });

const NEW = "N3wSuggest10";
const THEIRS = "Th3irComment";

interface Edit {
  what: string;
  from: number;
  to: number;
  insert: string;
  userEvent: string;
}

/** The edits tried on one selection: typing at each end, and deleting, replacing and retyping the selected text. */
function editsOf(doc: string, from: number, to: number): Edit[] {
  const edits: Edit[] = [
    { what: "type at the start", from, to: from, insert: "x", userEvent: "input.type" },
    { what: "type at the end", from: to, to, insert: "y", userEvent: "input.type" },
    { what: "paste a line break at the start", from, to: from, insert: "one\ntwo", userEvent: "input.paste" },
  ];
  if (to > from) {
    edits.push(
      { what: "delete", from, to, insert: "", userEvent: "delete.backward" },
      { what: "delete forward", from, to, insert: "", userEvent: "delete.forward" },
      { what: "replace", from, to, insert: "new text", userEvent: "input.type" },
      { what: "delete its first character", from, to: from + 1, insert: "", userEvent: "delete.forward" },
      { what: "delete its last character", from: to - 1, to, insert: "", userEvent: "delete.backward" },
    );
  }
  if (from > 0 && to < doc.length) {
    edits.push({ what: "replace it and a character each side", from: from - 1, to: to + 1, insert: "z", userEvent: "input.paste" });
  }
  return edits;
}

/** The threads of a text, as token and kind, in order. */
const threadsOf = (text: string): string[] => markers.scan(text).segments.map((segment) => `${segment.kind} ${segment.token}`);

function check(doc: string, edit: Edit, own: boolean): "written" | "refused" | "passed" {
  const state = EditorState.create({
    doc,
    extensions: [
      markdown({ base: markdownLanguage, extensions: MICA_MARKDOWN_EXTENSIONS }),
      anchorScanField,
      suggestingFacet.of(true),
      suggestModeExtension({ isRemote: () => false, isOwnToken: () => own, mintToken: () => NEW }),
    ],
  });
  const tr = state.update({ changes: { from: edit.from, to: edit.to, insert: edit.insert }, userEvent: edit.userEvent });
  const result = tr.newDoc.toString();
  const refusal = tr.effects.find((effect) => effect.is(suggestionRefused));
  if (refusal) {
    expect(result, "a refused edit changes nothing").toBe(doc);
    expect(refusal.value).toMatch(/^[a-z_]+$/);
    return "refused";
  }

  // 1. No marker lost its partner, and the threads that were there are still there.
  const before = markers.scan(doc);
  const after = markers.scan(result);
  expect(after.orphans.map((orphan) => orphan.marker)).toEqual(before.orphans.map((orphan) => orphan.marker));
  if (!own) {
    expect(threadsOf(result).filter((thread) => !thread.endsWith(` ${NEW}`))).toEqual(threadsOf(doc));
  }

  const mine = after.segments.filter((segment) => segment.token === NEW);
  if (mine.length === 0) {
    return "passed";
  }

  // 2. Rejecting gives back the document. 3. Accepting gives the edit.
  expect(markers.reject(result, NEW)).toBe(doc);
  const edited = doc.slice(0, edit.from) + edit.insert + doc.slice(edit.to);
  // Markers aside: an edit that removes one marker of a pair leaves the other behind as text, or takes both.
  expect(dropMarkers(markers.accept(result, NEW) ?? "")).toBe(dropMarkers(edited));

  // 4. The old text's two ends are not inside a token of the document.
  const old = mine.find((segment) => segment.kind === "s-");
  const ends = old ? [old.start, old.start + (old.innerEnd - old.innerStart)] : [mine[0]!.start];
  for (const end of ends) {
    expect(placement.suggestionRange(doc, { start: end, end }), `position ${end} is inside a token`).toEqual({ start: end, end });
  }
  return "written";
}

describe("suggest mode over the placement cases", () => {
  it("has the cases", () => {
    expect(SELECTIONS.length).toBeGreaterThanOrEqual(200);
  });

  const outcomes = { written: 0, refused: 0, passed: 0 };

  for (const selection of SELECTIONS) {
    it(selection.name, () => {
      for (const edit of editsOf(selection.doc, selection.from, selection.to)) {
        outcomes[check(selection.doc, edit, false)]++;
      }
    });
  }

  it("wrote suggestions for most of the edits, and refused some", () => {
    expect(outcomes.written).toBeGreaterThan(500);
    expect(outcomes.refused).toBeGreaterThan(20);
  });
});

describe("suggest mode over the placement cases, with a comment already on the selection", () => {
  const outcomes = { written: 0, refused: 0, passed: 0 };
  let commented = 0;

  for (const selection of SELECTIONS) {
    it(selection.name, () => {
      let doc: string;
      try {
        doc = placement.addComment(selection.doc, { start: selection.from, end: selection.to }, THEIRS).text;
      } catch {
        // The format allows no comment here, so there is no such document to edit.
        return;
      }
      commented++;
      const segment = markers.scan(doc).segments.find((candidate) => candidate.token === THEIRS)!;
      const edits: Edit[] = [
        ...editsOf(doc, segment.innerStart, segment.innerEnd),
        { what: "type before its open marker", from: segment.start, to: segment.start, insert: "x", userEvent: "input.type" },
        { what: "type after its close marker", from: segment.end, to: segment.end, insert: "y", userEvent: "input.type" },
        { what: "Backspace on its open marker", from: segment.start, to: segment.innerStart, insert: "", userEvent: "delete.backward" },
        { what: "Delete on its close marker", from: segment.innerEnd, to: segment.end, insert: "", userEvent: "delete.forward" },
        { what: "delete the whole of it", from: segment.start, to: segment.end, insert: "", userEvent: "delete.selection" },
        { what: "cut into its open marker", from: segment.start + 3, to: segment.innerStart, insert: "", userEvent: "delete.selection" },
        { what: "type inside its close marker", from: segment.innerEnd + 4, to: segment.innerEnd + 4, insert: "x", userEvent: "input.type" },
      ];
      if (segment.start > 0 && segment.innerEnd > segment.innerStart) {
        edits.push({ what: "delete across its open marker", from: segment.start - 1, to: segment.innerStart + 1, insert: "", userEvent: "delete.selection" });
        edits.push({ what: "replace across its close marker", from: segment.innerEnd - 1, to: segment.end, insert: "q", userEvent: "input.paste" });
      }
      for (const edit of edits) {
        outcomes[check(doc, edit, false)]++;
        check(doc, edit, true);
      }
    });
  }

  it("had a comment to edit around in most cases, and both wrote and refused", () => {
    expect(commented).toBeGreaterThan(150);
    expect(outcomes.written).toBeGreaterThan(500);
    expect(outcomes.refused).toBeGreaterThan(150);
  });
});
