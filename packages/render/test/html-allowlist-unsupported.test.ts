// SPDX-License-Identifier: MIT
// @vitest-environment jsdom
/**
 * A DOM the sanitizer cannot work in is treated as no DOM: the allowlist
 * answers null and raw HTML is escaped, instead of passing through unread.
 */
import { describe, expect, it } from "vitest";

describe("in a DOM the sanitizer cannot use", () => {
  it("answers null and escapes raw HTML", async () => {
    // Taken away from every document before the modules load, so their first sanitizer is made without it.
    const implementation = DOMImplementation.prototype as { createHTMLDocument?: unknown };
    const original = implementation.createHTMLDocument;
    implementation.createHTMLDocument = undefined;
    try {
      const { readDetailsBlock, renderMarkdownToHtml, sanitizeFragment, sanitizeHtml, sanitizeKatexHtml, tagToken } = await import("../src/index.js");
      expect(sanitizeFragment("<u>x</u>")).toBeNull();
      expect(sanitizeHtml("<script>alert(1)</script>")).toBeNull();
      expect(readDetailsBlock("<details>")).toBeNull();
      expect(tagToken("<span>")).toBeNull();
      expect(sanitizeKatexHtml('<span class="katex">x</span>')).toBeNull();
      expect(renderMarkdownToHtml("a <span>b</span> <script>alert(1)</script>", { allowHtml: true })).toBe(
        "<p>a &lt;span&gt;b&lt;/span&gt; &lt;script&gt;alert(1)&lt;/script&gt;</p>",
      );
    } finally {
      implementation.createHTMLDocument = original;
    }
  });
});
