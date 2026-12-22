// SPDX-License-Identifier: MIT
import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { EditorState } from "@codemirror/state";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { suggestTokenSpansAround, suggestionSafeRange, suggestionTokenSpans } from "../../src/extensions/suggestTokens.js";
import { MICA_MARKDOWN_EXTENSIONS } from "../../src/markdown/parser.js";

// The conformance cases named `suggest-…` say what each selection widens to.
// Every implementation of the format is held to them, and so is this one. A
// missing folder fails the suite.
interface SuggestSpanCase {
  name: string;
  text: string;
  select: string;
  expect: string;
  point: boolean;
}

const CASES_DIR = new URL("../../../../conformance/cases/placement/", import.meta.url);

const CASES: SuggestSpanCase[] = fs
  .readdirSync(CASES_DIR)
  .filter((name) => name.startsWith("suggest-"))
  .sort()
  .map((name) => {
    const input = JSON.parse(fs.readFileSync(new URL(`${name}/input.json`, CASES_DIR), "utf8")) as { name: string; doc: string; select: string; point: boolean };
    const expected = JSON.parse(fs.readFileSync(new URL(`${name}/expected.json`, CASES_DIR), "utf8")) as { text: string };
    return { name: input.name, text: input.doc, select: input.select, expect: expected.text, point: input.point };
  });

function mdState(doc: string) {
  return EditorState.create({ doc, extensions: [markdown({ base: markdownLanguage, extensions: MICA_MARKDOWN_EXTENSIONS })] });
}

describe("suggestTokens: the conformance cases", () => {
  it("has cases", () => {
    expect(CASES.length).toBeGreaterThan(10);
  });

  for (const testCase of CASES) {
    it(testCase.name, () => {
      const { text } = testCase;
      const from = text.indexOf(testCase.select);
      expect(from).toBeGreaterThanOrEqual(0);
      expect(text.indexOf(testCase.select, from + 1)).toBe(-1);
      const to = testCase.point ? from : from + testCase.select.length;
      const range = suggestionSafeRange(suggestTokenSpansAround(mdState(text), from, to), from, to);
      expect(text.slice(range.from, range.to)).toBe(testCase.expect);
    });
  }
});

describe("suggestTokens: the window", () => {
  it("finds tokens only within the scanned lines, offset into the document", () => {
    expect(suggestionTokenSpans("a [b](c) d", 10)).toEqual([{ from: 12, to: 18 }]);
    const far = `${"x".repeat(5000)}\n[far](away.md)\nclose [near](here.md)`;
    const at = far.indexOf("here");
    const spans = suggestTokenSpansAround(mdState(far), at, at);
    expect(spans.map((span) => far.slice(span.from, span.to))).toEqual(["[far](away.md)", "[near](here.md)"]);
  });
});
