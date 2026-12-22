// SPDX-License-Identifier: MIT
// @vitest-environment jsdom
/**
 * The raw-HTML allowlist, held to the shared cases in
 * `fixtures/export-html.json`. The sanitizer needs a DOM that walks like a
 * browser's, so this file runs under jsdom.
 */
import { describe, expect, it } from "vitest";
import { cleanStyle, lengthPoints, parseStyle, readElement, renderMarkdownToHtml, sanitizeFragment, sanitizeHtml, tagToken } from "../src/index.js";
import { loadFixture } from "./helpers.js";

interface Fixture {
  fragments: Array<{ html: string; elements: Array<[string, Record<string, string>]>; text: string }>;
  styles: Array<{ style: string; expect: Record<string, string> }>;
  markdown: Array<{ markdown: string; page_breaks: number; absent: string[] }>;
}

const fixture = loadFixture<Fixture>("export-html.json");

function elements(nodes: Iterable<ChildNode>): Array<[string, Record<string, string>]> {
  const out: Array<[string, Record<string, string>]> = [];
  for (const node of Array.from(nodes)) {
    const read = readElement(node);
    if (read) {
      out.push(read);
      out.push(...elements(Array.from(node.childNodes)));
    }
  }
  return out;
}

/** What a reader sees of rendered HTML: its text, not its markup. */
function shown(html: string): string {
  const holder = document.createElement("div");
  holder.innerHTML = html;
  return holder.textContent ?? "";
}

describe("the shared fixture", () => {
  it.each(fixture.fragments)("keeps exactly the allowlist of $html", ({ html, elements: expected, text }) => {
    const dom = sanitizeFragment(html)!;
    expect(elements(Array.from(dom.childNodes))).toEqual(expected);
    expect((dom.textContent ?? "").split(/\s+/).filter(Boolean).join(" ")).toBe(text);
  });

  it.each(fixture.styles)("keeps only allowed properties and values of $style", ({ style, expect: expected }) => {
    expect(parseStyle(style)).toEqual(expected);
  });

  it.each(fixture.markdown)("draws the page breaks of $markdown and never its tags", ({ markdown, page_breaks: breaks, absent }) => {
    const html = renderMarkdownToHtml(markdown, { allowHtml: true });
    expect(html.match(/class="md-page-break"/g)?.length ?? 0).toBe(breaks);
    const text = shown(html);
    for (const literal of absent) {
      expect(text).not.toContain(literal);
    }
  });
});

describe("sanitizeHtml", () => {
  it.each([
    "<script>alert(1)</script>",
    "<img src=x onerror=alert(1)>",
    '<div style="background:url(http://evil.example/p)">x</div>',
    '<iframe src="https://evil.example"></iframe>',
    '<a href="javascript:alert(1)">x</a>',
    "<style>*{}</style>",
    '<link rel="stylesheet" href="https://evil.example/s.css">',
    '<svg onload="alert(1)"></svg>',
    '<div style="height: expression(alert(1))">x</div>',
  ])("leaves no markup, address or handler from %s", (attack) => {
    const cleaned = sanitizeHtml(attack)!.toLowerCase();
    for (const needle of ["<script", "<img", "<iframe", "<a ", "<style", "<link", "<svg", "url(", "javascript:", "onerror", "onload", "expression"]) {
      expect(cleaned).not.toContain(needle);
    }
  });

  it("removes the format's comment and suggestion markers", () => {
    expect(sanitizeHtml("<!--mica:c:abcdefghij-->a<!--/mica:c:abcdefghij--><!--mica:s+:abcdefghij-->b<!--/mica:s:abcdefghij-->")).toBe("ab");
  });

  it("escapes text again after the parser decoded it", () => {
    expect(sanitizeHtml("1 &lt; 2 &amp; <span>&lt;script&gt;alert(1)&lt;/script&gt;</span>")).toBe(
      "1 &lt; 2 &amp; <span>&lt;script&gt;alert(1)&lt;/script&gt;</span>",
    );
    expect(sanitizeHtml("<b>&lt;img src=x onerror=alert(1)&gt;</b>")).toBe("&lt;img src=x onerror=alert(1)&gt;");
  });

  it("writes its own canonical style, never the document's", () => {
    expect(sanitizeHtml('<span STYLE="FONT-WEIGHT : BOLD ;color:red">x</span>')).toBe('<span style="font-weight: bold">x</span>');
  });
});

describe("parseStyle", () => {
  it("treats a property named like an object's own members as any other unknown property", () => {
    for (const prop of ["constructor", "__proto__", "toString", "hasOwnProperty", "valueOf"]) {
      expect(parseStyle(`${prop}: bold; font-weight: bold`)).toEqual({ "font-weight": "bold" });
      expect(cleanStyle(`${prop}: x`)).toBe("");
    }
    expect(sanitizeHtml('<span style="constructor: x; __proto__: y">t</span>')).toBe("<span>t</span>");
    expect(({} as Record<string, unknown>).bold).toBeUndefined();
  });

  it("keeps the last of two declarations of one property", () => {
    expect(parseStyle("text-align: left; text-align: center")).toEqual({ "text-align": "center" });
  });
});

describe("tagToken", () => {
  it("classifies one tag and never trusts its attributes", () => {
    expect(tagToken('<span style="font-weight: bold; color: red">')).toEqual({ form: "open", tag: "span", style: { "font-weight": "bold" } });
    expect(tagToken("</u>")).toEqual({ form: "close", tag: "u", style: {} });
    expect(tagToken("<br/>")).toEqual({ form: "void", tag: "br", style: {} });
    expect(tagToken("<b>")).toBeNull();
    expect(tagToken("<img src=x onerror=alert(1)>")).toBeNull();
  });
});

describe("lengthPoints", () => {
  it("caps a length at one sheet", () => {
    expect(lengthPoints("11in")).toBe(792);
    expect(lengthPoints("12in")).toBeNull();
  });

  it("accepts only a number with a known unit, or a bare zero", () => {
    expect(lengthPoints("0")).toBe(0);
    expect(lengthPoints("12pt")).toBe(12);
    expect(lengthPoints("16px")).toBe(12);
    for (const bad of ["12", "1e3pt", "-1pt", "calc(1pt)", "1pt;", " 1pt", "1vh", ""]) {
      expect(lengthPoints(bad)).toBeNull();
    }
  });
});
