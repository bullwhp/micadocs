// SPDX-License-Identifier: MIT
/**
 * Comments around math. An end that falls inside an expression moves out:
 * for inline math to the whole `$…$`, for a `$$` block to just after its
 * opening `$$` and the end of its last content line. The document holds
 * exactly the same math afterwards.
 */
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { EditorState } from "@codemirror/state";
import { markers } from "@micadocs/core";
import { mathSpansOf, normalizeMathTex } from "@micadocs/render";
import { describe, expect, it } from "vitest";
import { MICA_MARKDOWN_EXTENSIONS, micaMarkdownParser } from "../../src/markdown/parser.js";
import { anchorScanField } from "../../src/review/commentAnchorDecorations.js";
import { commentWrapChange, isCommentRefusal, safeAnchorRange } from "../../src/review/commentInsert.js";

const TOKEN = "tok123";

function stateFor(doc: string, anchor: number, head = anchor) {
  return EditorState.create({ doc, selection: { anchor, head }, extensions: [anchorScanField, markdown({ base: markdownLanguage, extensions: MICA_MARKDOWN_EXTENSIONS })] });
}

function kinds(doc: string) {
  return mathSpansOf(doc, micaMarkdownParser().parse(doc)).map((span) => span.kind);
}

function texs(doc: string) {
  return mathSpansOf(doc, micaMarkdownParser().parse(doc)).map((span) => normalizeMathTex(markers.strip(span.tex)));
}

function wrap(doc: string, from: number, to: number): string {
  const state = stateFor(doc, from, to);
  const insert = commentWrapChange(state, TOKEN);
  if (isCommentRefusal(insert)) {
    throw new Error(`refused: ${insert.refused}`);
  }
  return state.update({ changes: insert.changes }).state.doc.toString();
}

describe("comments around math", () => {
  it("an end inside inline math moves to the whole $…$, with the markers outside the dollars", () => {
    const doc = "Rate $r = a/b$ today.";
    expect(safeAnchorRange(doc, 8, 10)).toEqual({ from: 5, to: 14 });
    expect(safeAnchorRange(doc, 8, 18)).toEqual({ from: 5, to: 18 });
    const out = wrap(doc, 8, 10);
    expect(out).toBe(`Rate <!--mica:c:${TOKEN}-->$r = a/b$<!--/mica:c:${TOKEN}--> today.`);
    expect(kinds(out)).toEqual(["inline"]);
  });

  it("a point inside inline math moves to its start", () => {
    expect(safeAnchorRange("Rate $r$ x", 6, 6)).toEqual({ from: 5, to: 5 });
  });

  for (const [name, doc] of [
    ["top level", "Intro\n\n$$\nE = mc^2\n$$\n\nEnd"],
    ["in a quote", "Intro\n\n> $$\n> E = mc^2\n> $$\n\nEnd"],
    ["in a list item", "Intro\n\n- $$\n  E = mc^2\n  $$\n\nEnd"],
    ["one line", "Intro\n\n$$E = mc^2$$\n\nEnd"],
  ] as const) {
    it(`a $$ block (${name}) is anchored from just after the opening $$, and stays math`, () => {
      const at = doc.indexOf("mc");
      const out = wrap(doc, at, at + 1);
      expect(out).toContain(`$$<!--mica:c:${TOKEN}-->`);
      expect(out).toContain(`mc^2<!--/mica:c:${TOKEN}-->`);
      expect(kinds(out)).toEqual(["display"]);
      expect(texs(out)).toEqual(["E = mc^2"]);
    });
  }

  it("a math fence is anchored around its content, inside the fence", () => {
    const doc = "Intro\n\n```math\nx^2\n```\n";
    const at = doc.indexOf("x^2");
    const out = wrap(doc, at + 1, at + 2);
    expect(out).toContain(`\`\`\`math\n<!--mica:c:${TOKEN}-->x^2<!--/mica:c:${TOKEN}-->\n\`\`\``);
    expect(kinds(out)).toEqual(["display"]);
  });

  it("prices are never taken for math", () => {
    expect(safeAnchorRange("Seeds cost $5 and $10 a month.", 12, 20)).toEqual({ from: 12, to: 20 });
  });
});

describe("comments after a math fence", () => {
  it("a comment on the line after a math fence stays on that line", () => {
    const doc = "Intro\n\n```math\nx^2\n```\nNext line here.\n";
    const at = doc.indexOf("Next");
    expect(safeAnchorRange(doc, at, at + 4)).toEqual({ from: at, to: at + 4 });
    expect(safeAnchorRange(doc, at, at)).toEqual({ from: at, to: at });
  });
});
