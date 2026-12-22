// SPDX-License-Identifier: MIT
// @vitest-environment jsdom
/** The `allowHtml` option. The sanitizer needs a DOM, so this file runs under jsdom. */
import { describe, expect, it } from "vitest";
import { renderMarkdownToHtml } from "../src/index.js";

/** A short agreement that uses raw HTML the way a signed document does: spacers, alignment, page breaks. */
const AGREEMENT = [
  '<div style="text-align: center; font-weight: bold">SERVICES AGREEMENT</div>',
  "",
  "This agreement is made between **Northwind Tools Ltd** and **Lakeside Press Ltd**.",
  "",
  "1. The provider supplies the services in Schedule A<sup>1</sup>.",
  "2. Fees are due within <u>thirty days</u> of invoice.",
  "",
  "[Signature Page Follows]",
  "",
  "\\pagebreak",
  "",
  "IN WITNESS WHEREOF the parties have signed below.",
  "",
  "By: ______________________",
  "<br><br>",
  "Name: Ada Okafor",
  "",
  '<div style="page-break-after: always"></div>',
  "",
  "## Schedule A",
  "",
  '<div style="height: 24pt"></div>',
  "",
  "The services.",
  "",
].join("\n");

function shown(html: string): string {
  const holder = document.createElement("div");
  holder.innerHTML = html;
  return holder.textContent ?? "";
}

describe("renderMarkdownToHtml with allowHtml", () => {
  it("is off by default: the source stays escaped", () => {
    expect(renderMarkdownToHtml('<div style="page-break-after: always"></div>')).toBe("&lt;div style=&quot;page-break-after: always&quot;&gt;&lt;/div&gt;");
    expect(renderMarkdownToHtml("\\pagebreak")).toBe("<p>\\pagebreak</p>");
    expect(renderMarkdownToHtml("a <span>b</span>")).toBe("<p>a &lt;span&gt;b&lt;/span&gt;</p>");
  });

  it("draws both spellings of a page break as one marker", () => {
    expect(renderMarkdownToHtml("A\n\n\\pagebreak\n\nB", { allowHtml: true })).toBe('<p>A</p>\n\n<div class="md-page-break"></div>\n\n<p>B</p>');
    expect(renderMarkdownToHtml('A\n\n<div style="page-break-after: always"></div>\n\nB', { allowHtml: true })).toBe(
      '<p>A</p>\n\n<div class="md-page-break"></div>\n\n<p>B</p>',
    );
  });

  it("names the source line of a page break", () => {
    expect(renderMarkdownToHtml("A\n\n\\pagebreak\n\nB", { allowHtml: true, lineAttribute: true })).toContain(
      '<div class="md-page-break" data-md-line="3" data-md-line-end="3"></div>',
    );
  });

  it("draws no break inside a list, and none first, last or twice", () => {
    expect(renderMarkdownToHtml("- a\n\n  \\pagebreak\n", { allowHtml: true })).not.toContain("md-page-break");
    const html = renderMarkdownToHtml("\\pagebreak\n\nOne\n\n\\pagebreak\n\n\\pagebreak\n\nTwo\n\n\\pagebreak\n", { allowHtml: true });
    expect(html.match(/md-page-break/g)).toHaveLength(1);
    expect(html.trim().startsWith("<p>One</p>") && html.trim().endsWith("<p>Two</p>")).toBe(true);
  });

  it("cannot be made to draw a page break by text that spells the renderer's own marker", () => {
    const html = renderMarkdownToHtml('A\n\n`<div class="md-page-break"></div>`\n\n&lt;div class="md-page-break"&gt;&lt;/div&gt;\n\nB', { allowHtml: true });
    expect(html).not.toContain('<div class="md-page-break">');
  });

  it("renders the allowed inline tags as canonical tags", () => {
    expect(renderMarkdownToHtml('a <u>b</u> <sup>1</sup> <sub>2</sub> <span style="font-weight:bold; color:red">c</span>', { allowHtml: true })).toBe(
      '<p>a <u>b</u> <sup>1</sup> <sub>2</sub> <span style="font-weight: bold">c</span></p>',
    );
  });

  it("turns <br> spacers into line breaks", () => {
    expect(renderMarkdownToHtml("By: ____\n<br><br>\nName", { allowHtml: true })).toBe("<p>By: ____\n<br><br>\nName</p>");
  });

  it("drops other tags but keeps their text, and drops a script with its contents", () => {
    const html = renderMarkdownToHtml("Hi <b>there</b> <script>alert(1)</script> <img src=x onerror=alert(1)> end", { allowHtml: true });
    expect(html).toBe("<p>Hi there   end</p>");
  });

  it("closes a tag left open, and a crossing tag ends early instead of breaking the markup", () => {
    expect(renderMarkdownToHtml("a <u>b", { allowHtml: true })).toBe("<p>a <u>b</u></p>");
    expect(renderMarkdownToHtml("**a <u>b** c</u>", { allowHtml: true })).toBe("<p><strong>a <u>b</u></strong> c</p>");
  });

  it("lays out an HTML block through the closed emitter: alignment, space, keep, spacer, rule", () => {
    expect(renderMarkdownToHtml('<div style="text-align: center; margin-top: 24pt; break-inside: avoid">Title<br>sub</div>', { allowHtml: true })).toBe(
      '<div class="md-html-keep" style="break-inside: avoid"><p style="text-align: center; margin-top: 24pt">Title<br>sub</p></div>',
    );
    expect(renderMarkdownToHtml('<div style="height: 1in"></div>', { allowHtml: true })).toBe('<div class="md-html-spacer" style="height: 72pt"></div>');
    expect(renderMarkdownToHtml("<hr>", { allowHtml: true })).toBe('<hr class="md-html-hr">');
  });

  it("writes only its own styles: a closed alignment word or a number it computed", () => {
    const html = renderMarkdownToHtml(
      '<div style="text-align: center; margin-top: 2em; margin-bottom: 99999pt; height: 3cm; color: red; background: url(x)">a</div>\n\n<p style="text-align: JUSTIFY">b</p>',
      { allowHtml: true },
    );
    for (const match of html.matchAll(/style="([^"]*)"/g)) {
      for (const declaration of match[1]!.split("; ")) {
        expect(declaration).toMatch(/^(text-align: (left|right|center|justify)|margin-(top|bottom): [0-9.]+pt|height: [0-9.]+pt|break-inside: avoid)$/);
      }
    }
    expect(html).toContain("text-align: center; margin-top: 24pt");
    expect(html).toContain("text-align: justify");
  });

  it("neutralises attacks inside an HTML block", () => {
    const html = renderMarkdownToHtml(
      '<div style="background:url(http://evil.example)" onclick="x()">t<iframe src="https://evil.example"></iframe><a href="javascript:alert(1)">l</a><style>*{}</style></div>',
      { allowHtml: true },
    );
    expect(html).toBe("<p>tl</p>");
  });

  it("escapes markup that was written as character references, in a block and in running text", () => {
    expect(renderMarkdownToHtml("<div>&lt;script&gt;alert(1)&lt;/script&gt; &lt;img src=x onerror=alert(2)&gt;</div>", { allowHtml: true })).toBe(
      "<p>&lt;script&gt;alert(1)&lt;/script&gt; &lt;img src=x onerror=alert(2)&gt;</p>",
    );
    const section = renderMarkdownToHtml("<details><summary>&lt;img src=x onerror=alert(3)&gt;</summary>\n\nbody\n\n</details>", { allowHtml: true });
    expect(section).toContain("<summary>&lt;img src=x onerror=alert(3)&gt;</summary>");
    expect(shown(section)).toContain("<img src=x onerror=alert(3)>");
    const holder = document.createElement("div");
    holder.innerHTML = section;
    expect(holder.querySelector("img, script")).toBeNull();
  });

  it("does not fail on a style property named like an object's own members", () => {
    expect(renderMarkdownToHtml('a <span style="constructor: x; __proto__: y; font-weight: bold">b</span>', { allowHtml: true })).toBe(
      '<p>a <span style="font-weight: bold">b</span></p>',
    );
    expect(renderMarkdownToHtml('<div style="toString: 1; text-align: right">b</div>', { allowHtml: true })).toBe('<p style="text-align: right">b</p>');
  });

  it("keeps an unclosed comment visible as before, and drops the format's markers", () => {
    expect(renderMarkdownToHtml("<!-- unclosed\n\nmore", { allowHtml: true })).toContain("&lt;!-- unclosed");
    expect(shown(renderMarkdownToHtml("Note <!--mica:c:abcdefghij-->text<!--/mica:c:abcdefghij-->", { allowHtml: true }))).toBe("Note text");
  });

  it("keeps a no-break space inside an HTML block", () => {
    expect(renderMarkdownToHtml("<div>&nbsp;</div>", { allowHtml: true })).toBe("<p>\u00a0</p>");
    expect(renderMarkdownToHtml("<div>\n&nbsp;Signed\n</div>", { allowHtml: true })).toBe("<p>\u00a0Signed</p>");
  });

  it("keeps a no-break-space spacer line as a paragraph", () => {
    expect(renderMarkdownToHtml("A\n\n&nbsp;\n\nB", { allowHtml: true })).toContain("<p>&amp;nbsp;</p>");
  });

  it("renders an agreement with its signature page on its own and no tag in view", () => {
    const html = renderMarkdownToHtml(AGREEMENT, { allowHtml: true });
    expect(html.match(/class="md-page-break"/g)).toHaveLength(2);
    const text = shown(html);
    for (const literal of ["<br", "<div", "<u>", "<sup", "\\pagebreak", "page-break"]) {
      expect(text).not.toContain(literal);
    }
    const signature = html.indexOf("IN WITNESS WHEREOF");
    expect(html.lastIndexOf("md-page-break", signature)).toBeGreaterThan(html.indexOf("[Signature Page Follows]"));
    expect(html).toContain("<sup>1</sup>");
    expect(html).toContain("<u>thirty days</u>");
    expect(html).toContain('<div class="md-html-spacer" style="height: 24pt"></div>');
  });
});
