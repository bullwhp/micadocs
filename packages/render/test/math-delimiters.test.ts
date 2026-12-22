// SPDX-License-Identifier: MIT
/**
 * The dollar-sign rules: the tokenizer must find exactly the spans
 * `fixtures/math-delimiters.json` lists.
 */
import { render } from "@micadocs/core";
import { describe, expect, it } from "vitest";
import {
  RENDERED_MARKDOWN_EXTENSIONS,
  closesMathBlock,
  interruptsParagraph,
  markdownParser,
  mathSpansOf,
  normalizeMathTex,
  opensMathBlock,
  scanInlineMath,
} from "../src/index.js";
import { loadFixture } from "./helpers.js";

interface DelimiterCase {
  name: string;
  markdown: string;
  spans: Array<{ kind: "inline" | "display"; tex: string }>;
}

const cases = loadFixture<{ cases: DelimiterCase[] }>("math-delimiters.json").cases;

function spansOf(markdown: string) {
  return mathSpansOf(markdown, markdownParser().parse(markdown)).map(({ kind, tex }) => ({ kind, tex }));
}

describe("fixtures/math-delimiters.json", () => {
  it("is not empty, and covers prices", () => {
    expect(cases.length).toBeGreaterThan(40);
    expect(cases.map((c) => c.name)).toContain("prices in a sentence");
  });

  for (const c of cases) {
    it(c.name, () => {
      expect(spansOf(c.markdown)).toEqual(c.spans);
    });
  }

  it("finds the same spans inside a larger document: no case leaks into the next", () => {
    const doc = cases.map((c) => c.markdown).join("\n\n<!-- case -->\n\n");
    expect(spansOf(doc)).toEqual(cases.flatMap((c) => c.spans));
  });
});

describe("the tokenizer's pieces", () => {
  it("scanInlineMath returns the index past the closing dollar", () => {
    expect(scanInlineMath("$x$", 0)).toBe(3);
    expect(scanInlineMath("a $x$ b", 2)).toBe(5);
    expect(scanInlineMath("$5 and $10", 0)).toBe(-1);
    expect(scanInlineMath("$$x$$", 0)).toBe(-1);
  });

  it("never reads a price as math", () => {
    for (const text of ["$5 and $10", "$20,000 or $30,000", "costs $5, about $6", "$ 5$", "$5 $", "a $1 b $2"]) {
      expect(spansOf(text), text).toEqual([]);
    }
    expect(spansOf("the price is \\$5 and \\$10")).toEqual([]);
  });

  it("stops at code, raw HTML, an autolink and a link destination, and steps over the format's markers", () => {
    expect(scanInlineMath("$a `b$ c`", 0)).toBe(-1);
    expect(scanInlineMath("$a <b>x$", 0)).toBe(-1);
    expect(scanInlineMath("$a <https://example.com/$>", 0)).toBe(-1);
    expect(scanInlineMath("$a [x](y$z)", 0)).toBe(-1);
    expect(scanInlineMath("$a <!-- note --> b$", 0)).toBe(-1);
    const marked = "$a<!--mica:c:abcdefghij-->b<!--/mica:c:abcdefghij-->$";
    expect(scanInlineMath(marked, 0)).toBe(marked.length);
  });

  it("a $$ block opens only on $$ that is not $$$, and closes only on an unescaped $$ at the end", () => {
    expect(opensMathBlock("$$")).toBe(true);
    expect(opensMathBlock("$$$ budget")).toBe(false);
    expect(closesMathBlock("$$", false)).toBe(true);
    expect(closesMathBlock("a \\$$", false)).toBe(false);
    expect(closesMathBlock("$$", true)).toBe(false);
    expect(closesMathBlock("$$ $$", true)).toBe(false);
    expect(closesMathBlock("$$x$$  ", true)).toBe(true);
    expect(interruptsParagraph("  $$ ")).toBe(true);
    expect(interruptsParagraph("$$x")).toBe(false);
  });

  it("counts the backslashes before a closing $$: an even run escapes nothing", () => {
    expect(closesMathBlock("c = d \\\\$$", false)).toBe(true);
    expect(closesMathBlock("c = d \\\\\\$$", false)).toBe(false);
    expect(closesMathBlock("c = d \\\\\\\\$$", false)).toBe(true);
    expect(closesMathBlock("$$a \\\\$$", true)).toBe(true);
    expect(closesMathBlock("$$a \\$$", true)).toBe(false);
    expect(interruptsParagraph("$$a \\\\$$")).toBe(true);
  });

  it("closes a display block whose last line ends with a line break and then $$", () => {
    const doc = "$$\na = b \\\\\nc = d \\\\$$\n\nafter $x$";
    expect(spansOf(doc)).toEqual([
      { kind: "display", tex: "a = b \\\\\nc = d \\\\" },
      { kind: "inline", tex: "x" },
    ]);
    expect(spansOf("$$a \\\\$$\n\nafter")).toEqual([{ kind: "display", tex: "a \\\\" }]);
    // The format library finds the same blocks.
    for (const text of [doc, "$$a \\\\$$\n\nafter", "$$\na \\$$\nb\n$$"]) {
      const here = mathSpansOf(text, markdownParser().parse(text)).map(({ kind, from, to }) => ({ kind, from, to }));
      expect(here).toEqual(render.mathSpans(text).map(({ kind, start, end }) => ({ kind, from: start, to: end })));
    }
  });

  it("normalizes each line", () => {
    expect(normalizeMathTex("\n  a  \n   b\n")).toBe("a\nb");
  });

  it("lists math among what is drawn", () => {
    expect(RENDERED_MARKDOWN_EXTENSIONS).toContain("math");
  });
});
