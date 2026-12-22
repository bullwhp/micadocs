// SPDX-License-Identifier: MIT
/** Without a DOM the allowlist answers null and the renderer escapes raw HTML as text. */
import { describe, expect, it } from "vitest";
import { readDetailsBlock, renderMarkdownToHtml, sanitizeFragment, sanitizeHtml, sanitizeKatexHtml, tagToken } from "../src/index.js";

describe("with no DOM", () => {
  it("has no window to sanitize with", () => {
    expect(typeof window).toBe("undefined");
    expect(sanitizeFragment("<u>x</u>")).toBeNull();
    expect(sanitizeHtml("<u>x</u>")).toBeNull();
    expect(readDetailsBlock("<details>")).toBeNull();
    expect(tagToken("<span>")).toBeNull();
    expect(sanitizeKatexHtml('<span class="katex">x</span>')).toBeNull();
  });

  it("escapes raw HTML even when the render asks for the allowlist", () => {
    expect(renderMarkdownToHtml('<div style="page-break-after: always"></div>', { allowHtml: true })).toBe(
      "&lt;div style=&quot;page-break-after: always&quot;&gt;&lt;/div&gt;",
    );
    expect(renderMarkdownToHtml("a <span>b</span> <script>alert(1)</script>", { allowHtml: true })).toBe(
      "<p>a &lt;span&gt;b&lt;/span&gt; &lt;script&gt;alert(1)&lt;/script&gt;</p>",
    );
    expect(renderMarkdownToHtml("\\pagebreak", { allowHtml: true })).toBe("<p>\\pagebreak</p>");
  });
});
