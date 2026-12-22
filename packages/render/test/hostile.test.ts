// SPDX-License-Identifier: MIT
// @vitest-environment jsdom
/**
 * One hostile document, rendered under every set of options and then drawn
 * (math typeset, the recipe card built), must come out inert: nothing in the
 * page can run, fetch, navigate or name an element, whatever the document
 * says and however carelessly a host answers.
 */
import { beforeAll, describe, expect, it } from "vitest";
import {
  MATH_CLASSES,
  hydrateMathIn,
  loadKatex,
  readDocRecipe,
  recipeCardView,
  renderMarkdown,
  renderRecipeCard,
  type RenderOptions,
} from "../src/index.js";

const HOSTILE = [
  // A heading with markup characters.
  '# Title "><script>alert("h1")</script> <img src=x onerror=alert(1)> `<b>` & <i>',
  "",
  "Setext <svg/onload=alert(2)>",
  "===",
  "",
  // A javascript: link, in every spelling a link can take.
  "[click](javascript:alert(3)) [caps](JAVASCRIPT:alert(4)) [angle](<javascript:alert(5)>) [data](data:text/html,<script>alert(6)</script>)",
  '[quote](https://example.com/"onmouseover="alert(7)) <javascript:alert(8)> [vb](vbscript:x) [tab](java\tscript:alert(9))',
  "[frag](#\"><img src=x onerror=alert(10)>) [frag2](#javascript:alert(11)) [id](mica://doc/x\"onclick=alert(12))",
  '[path](../a".md) [[Wiki"><img src=x onerror=alert(13)>|alias <b>bold</b>]] [ref][x" onclick="y]',
  "",
  // Raw script, handlers and other active elements.
  "<script>alert(14)</script>",
  "",
  '<div onclick="alert(15)" style="background:url(javascript:alert(16));position:fixed" id="clobber" class="evil">block <iframe src="https://evil.example"></iframe></div>',
  "",
  'Inline <img src=x onerror=alert(17)> <a href="javascript:alert(18)" onclick="alert(19)">a</a> <svg><script>alert(20)</script></svg> <form action="https://evil.example"><input name=x></form> <style>*{display:none}</style> <base href="https://evil.example/"> <meta http-equiv="refresh" content="0;url=https://evil.example">',
  "",
  '<details open ontoggle="alert(21)"><summary onclick="alert(22)">S<script>alert(23)</script></summary>',
  "",
  "body",
  "",
  "</details>",
  "",
  // A data: image, and other image sources no host should load.
  "![data](data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9ImFsZXJ0KDI0KSI+PC9zdmc+) ![js](javascript:alert(25)) ![remote](https://evil.example/pixel.png) ![alt \"><script>alert(26)</script>](pic.png)",
  "",
  // An HTML comment that is not a marker, and things shaped to close one early.
  "<!-- note <script>alert(27)</script> --> after <!-- --> <img src=x onerror=alert(28)> -->",
  "",
  "Markers: <!--mica:c:abcdefghij-->\"><img src=x onerror=alert(30)><!--/mica:c:abcdefghij--> <!--mica:evil:abcdefghij--> <!--/mica:c:zzzzzzzzzz\"><script>-->",
  "",
  // A footnote label with markup characters, and labels named like object members.
  'Note[^"><img/src=x/onerror=alert(31)>] and[^__proto__] and[^constructor] and[^<script>alert(32)</script>].',
  "",
  '[^"><img/src=x/onerror=alert(31)>]: defined <b>one</b>',
  "[^__proto__]: defined two",
  "[^constructor]: defined three",
  "[^<script>alert(32)</script>]: defined four",
  "",
  // Callouts, tables, tasks, fences.
  '> [!NOTE" onclick="alert(33)]',
  "> body",
  "",
  '> [!<img src=x onerror=alert(34)>]',
  "",
  '| a" onmouseover="alert(35) | <script>alert(36)</script> |',
  '|:--" class="evil|---:|',
  '| [x] "><img src=x onerror=alert(37)> | [ ] |',
  "",
  '- [ ] task "><img src=x onerror=alert(38)>',
  "",
  // An ordered list that does not start at 1.
  '42. step "><img src=x onerror=alert(50)>',
  "",
  '```mermaid" onload="alert(39)',
  "<script>alert(40)</script>",
  "```",
  "",
  "```mermaid",
  'graph TD; A["<img src=x onerror=alert(41)>"]',
  "```",
  "",
  "```mica-recipe",
  "every: day",
  "by: 07:00",
  "---",
  '<img src=x onerror="alert(42)"><script>alert(43)</script>',
  "```",
  "",
  // Hostile LaTeX.
  "Math $\\href{javascript:alert(44)}{click}$ and $\\htmlClass{evil}{x}$ and $\\htmlId{clobber}{x}$ and $\\htmlStyle{position:fixed;top:0;left:0}{x}$ and $\\htmlData{onclick=alert(45)}{x}$ and $\\url{javascript:alert(46)}$ and $\\includegraphics{https://evil.example/a.png}$ and $\\text{</span><script>alert(47)</script>}$.",
  "",
  "$$",
  "\\def\\x{\\x\\x}\\x \\rule{9999em}{9999em} \\color{red;position:fixed}{x}",
  "$$",
  "",
  "```math",
  "\\href{javascript:alert(48)}{<img src=x onerror=alert(49)>}",
  "```",
  "",
  // An unclosed comment, last: it would otherwise run on to the next closing mark.
  "<!-- unclosed <script>alert(29)</script>",
  "",
  "the end",
  "",
].join("\n");

/** A host that answers as carelessly as it can: it passes the author's own strings back. */
const CARELESS: RenderOptions = {
  images: (src) => src,
  links: (link) => ({ status: "resolved", docId: link.target ?? "", fragment: link.fragment }),
  docHref: (docId, fragment) => `${docId}${fragment ? `#${fragment}` : ""}`,
};

const ALL: RenderOptions = {
  lineAttribute: true,
  markers: "placeholder",
  externalLinks: true,
  tableAlign: true,
  tableWidths: true,
  tableScroll: true,
  fragmentLinks: true,
  allowHtml: true,
  diagrams: true,
  recipes: true,
  math: true,
};

const OPTION_SETS: Array<[string, RenderOptions]> = [
  ["defaults", {}],
  ["every option", ALL],
  ["every option, and a careless host", { ...ALL, ...CARELESS }],
  ["a careless host alone", CARELESS],
  ["links still pending", { ...ALL, linksPending: true }],
  ["links final", { ...ALL, links: new Map(), linksPending: false, linksIncomplete: true }],
  ["raw HTML allowed, markers stripped", { allowHtml: true, math: true }],
];

const ACTIVE = "script, iframe, object, embed, link, style, base, meta, form, textarea, select, button, video, audio, source, svg script, foreignObject, use, a[target]:not([rel~=noopener])";

/** The classes this package writes outside typeset math. */
const CLASS_RE =
  /^(md-alert|md-alert-(note|tip|important|warning|caution)|md-alert-title|md-alert-icon|md-fn-ref|md-fn-back|md-footnotes|md-footnotes-title|md-details|md-page-break|md-html-hr|md-html-spacer|md-html-keep|md-table-scroll|md-col-widths|md-math|md-math-block|md-math-error|md-math-source|md-math-message|align-(left|center|right)|doc-chip-reading|section-unknown|section-link-reading|link-unresolved|link-pending|markdown-image)$/;

const STYLE_RE = /^(width:[0-9.]+%|height: [0-9.]+pt|break-inside: avoid|((text-align: (left|right|center|justify)|margin-(top|bottom): [0-9.]+pt|font-weight: [a-z0-9]+|text-decoration: [a-z -]+)(; )?)+)$/;

const ALLOWED_ATTRIBUTES = new Set([
  "href",
  "src",
  "alt",
  "class",
  "style",
  "title",
  "type",
  "disabled",
  "checked",
  "open",
  "start",
  "target",
  "rel",
  "role",
  "referrerpolicy",
  "loading",
  "aria-label",
  "aria-hidden",
  "aria-disabled",
  "aria-busy",
  "focusable",
  "viewBox",
  "width",
  "height",
  "fill",
  "d",
]);

function expectInert(root: HTMLElement, label: string): void {
  expect(root.querySelector(ACTIVE), `${label}: an active element`).toBeNull();
  expect(root.querySelector("[id]"), `${label}: an id`).toBeNull();
  for (const el of Array.from(root.querySelectorAll("*"))) {
    const inMath = el.closest(".katex, .katex-display") !== null;
    for (const attr of Array.from(el.attributes)) {
      const where = `${label}: <${el.localName} ${attr.name}="${attr.value}">`;
      expect(attr.name.toLowerCase().startsWith("on"), where).toBe(false);
      expect(attr.value, where).not.toMatch(/javascript:|vbscript:|data:text|expression\(|url\(/i);
      if (inMath) continue;
      if (attr.name.startsWith("data-")) {
        // Fixed names only. Values are integers, closed words, or escaped text a host reads back.
        expect(attr.name, where).toMatch(/^data-(md-(line|line-end|row|cell|task)|fn|fn-ref|fn-def|fn-back|math|math-ready|math-drawn|diagram|recipe|doc-id|doc-fragment|link-key)$/);
        if (/^data-(md-|fn)/.test(attr.name)) expect(attr.value, where).toMatch(/^[0-9]+$/);
        if (attr.name === "data-diagram") expect(attr.value, where).toMatch(/^(mermaid|vega-lite|wirelith)$/);
        if (attr.name === "data-recipe") expect(attr.value, where).toMatch(/^(1|plain)$/);
        if (attr.name === "data-math") expect(attr.value, where).toMatch(/^(inline|display|fence)$/);
        continue;
      }
      expect(ALLOWED_ATTRIBUTES.has(attr.name), where).toBe(true);
      if (attr.name === "class") {
        for (const token of attr.value.split(/\s+/).filter(Boolean)) expect(token, where).toMatch(CLASS_RE);
      }
      if (attr.name === "style") expect(attr.value, where).toMatch(STYLE_RE);
      if (attr.name === "start") {
        expect(el.localName, where).toBe("ol");
        expect(attr.value, where).toMatch(/^[0-9]{1,9}$/);
      }
      if (attr.name === "href") {
        // The inert #, a same-document fragment, an http(s) address, or a careless host's own local path.
        expect(attr.value, where).toMatch(/^(#[\p{L}\p{M}\p{N}\p{Pc}\-/%]*|https?:\/\/\S+|(?![A-Za-z][A-Za-z0-9+.-]*:)(?!\/\/)[\p{L}\p{M}\p{N}\-._~!$&'()*+,;=:@%/?#[\]]+)$/u);
      }
      if (attr.name === "src") {
        expect(el.localName, where).toBe("img");
        expect(el.getAttribute("referrerpolicy"), where).toBe("no-referrer");
        expect(attr.value, where).toMatch(/^(https?:\/\/[^\s"<>\\]+|(?![A-Za-z][A-Za-z0-9+.-]*:)(?!\/\/)[\p{L}\p{M}\p{N}\-._~!$&'()*+,;=:@%/?#[\]]+)$/u);
      }
      if (attr.name === "target") expect(el.getAttribute("rel"), where).toBe("noopener noreferrer");
    }
    if (inMath) {
      // Typeset math: only the closed sets of the math sanitizer.
      expect(["span", "svg", "path", "line"].includes(el.localName) || el.namespaceURI === "http://www.w3.org/1998/Math/MathML", `${label}: <${el.localName}> in math`).toBe(true);
      for (const token of (el.getAttribute("class") ?? "").split(/\s+/).filter(Boolean)) {
        expect(MATH_CLASSES.has(token), `${label}: math class ${token}`).toBe(true);
      }
      expect(el.getAttribute("style") ?? "", `${label}: math style`).not.toMatch(/fixed|absolute|position:(?!relative)/);
      expect(el.hasAttribute("href") || el.hasAttribute("src"), `${label}: an address in math`).toBe(false);
    } else if (el.localName === "input") {
      expect(el.getAttribute("type"), label).toBe("checkbox");
      expect(el.hasAttribute("disabled"), label).toBe(true);
    }
  }
}

beforeAll(async () => {
  await loadKatex();
});

describe("a hostile document", () => {
  it.each(OPTION_SETS)("is inert with %s", async (label, options) => {
    const result = renderMarkdown(HOSTILE, options);
    // Every tag in the output is one the renderer wrote itself.
    expect(result.html).not.toMatch(/<(script|iframe|object|embed|style|link|base|meta|form)\b/i);
    const root = document.createElement("div");
    root.innerHTML = result.html;
    document.body.replaceChildren(root);
    expectInert(root, label);

    // Drawn: math typeset, or left as its source with an error.
    await hydrateMathIn(root, document, true);
    expectInert(root, `${label}, math drawn`);
    if (options.math) {
      const math = Array.from(root.querySelectorAll(".md-math"));
      // Seven inline, one display block and one fence. The expression holding raw HTML is not math at all.
      expect(math).toHaveLength(9);
      expect(math.every((el) => el.hasAttribute("data-math-drawn"))).toBe(true);
    }

    // What the document said is still there to read, as text.
    expect(root.textContent).toContain('Title ">');
    expect(root.textContent).toContain("defined two");
    // A script's own text is shown as text where raw HTML is escaped, and dropped where the allowlist reads it.
    expect(root.textContent?.includes('alert("h1")')).toBe(options.allowHtml !== true);
    // And nothing reached an object's prototype on the way.
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(Object.prototype, "evil")).toBe(false);
  });

  it("loads no image unless the host answers, and then only from an address that passes the check", () => {
    expect(renderMarkdown(HOSTILE, ALL).html).not.toContain("<img");
    const root = document.createElement("div");
    root.innerHTML = renderMarkdown(HOSTILE, { ...ALL, ...CARELESS }).html;
    // The careless host handed back each source as written: the data: and javascript: ones are refused.
    expect(Array.from(root.querySelectorAll("img")).map((img) => img.getAttribute("src"))).toEqual(["https://evil.example/pixel.png", "pic.png"]);
    expect(renderMarkdown(HOSTILE).images).toEqual([
      "data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9ImFsZXJ0KDI0KSI+PC9zdmc+",
      "javascript:alert(25)",
      "https://evil.example/pixel.png",
      "pic.png",
    ]);
  });

  it("gives every link an address from the closed forms only", () => {
    const hrefs = (options: RenderOptions): string[] => [...renderMarkdown(HOSTILE, options).html.matchAll(/href="([^"]*)"/g)].map((m) => m[1]!);
    for (const href of hrefs(ALL)) {
      // The inert #, or the one http(s) address the document holds, its quotes escaped.
      expect(href).toMatch(/^(#|https:\/\/example\.com\/&quot;onmouseover=&quot;alert\(7\))$/);
    }
    // Under a careless host the only new addresses are local paths it built from a target.
    for (const href of hrefs({ ...ALL, ...CARELESS })) {
      expect(href).not.toMatch(/^[a-z][a-z0-9+.-]*:(?!\/\/example\.com)/i);
    }
  });

  it("keeps a comment that is not a marker out of the page, and shows an unclosed one as text", () => {
    const html = renderMarkdown(HOSTILE, ALL).html;
    expect(html).not.toContain("<!--");
    expect(html).not.toContain("alert(27)");
    expect(html).toContain("&lt;!-- unclosed");
    const root = document.createElement("div");
    root.innerHTML = html;
    const comments = document.createTreeWalker(root, NodeFilter.SHOW_COMMENT);
    expect(comments.nextNode()).toBeNull();
  });

  it("numbers the hostile footnotes and writes none of their labels", () => {
    const root = document.createElement("div");
    root.innerHTML = renderMarkdown(HOSTILE, ALL).html;
    const defs = Array.from(root.querySelectorAll(".md-footnotes li"));
    expect(defs.map((li) => li.getAttribute("data-fn-def"))).toEqual(["1", "2", "3", "4"]);
    expect(defs.map((li) => li.textContent?.replace(/\s*↩$/, ""))).toEqual(["defined one", "defined two", "defined three", "defined four"]);
    for (const el of Array.from(root.querySelectorAll("*"))) {
      for (const attr of Array.from(el.attributes)) {
        expect(attr.value).not.toMatch(/__proto__|constructor|onerror/);
      }
    }
  });

  it("draws the hostile recipe as a card of text", () => {
    const { recipe, blocks } = readDocRecipe(HOSTILE);
    expect(blocks).toBe(1);
    const card = document.createElement("div");
    renderRecipeCard(card, recipeCardView({ recipe: recipe!, expanded: true }), { act: () => {}, toggleExpanded: () => {} });
    expect(card.querySelector("img, script")).toBeNull();
    expect(card.querySelector(".mica-recipe-card__instructions-text")?.textContent).toBe('<img src=x onerror="alert(42)"><script>alert(43)</script>');
    for (const el of Array.from(card.querySelectorAll("*"))) {
      for (const attr of Array.from(el.attributes)) {
        expect(attr.name.startsWith("on")).toBe(false);
      }
    }
  });

  it("never throws, whatever is cut out of it", () => {
    // Every prefix on a line boundary, and the document cut mid-construct.
    const lines = HOSTILE.split("\n");
    for (let end = 1; end <= lines.length; end += 3) {
      const part = lines.slice(0, end).join("\n");
      expect(() => renderMarkdown(part, { ...ALL, ...CARELESS })).not.toThrow();
    }
    for (let cut = 0; cut < HOSTILE.length; cut += 97) {
      expect(() => renderMarkdown(HOSTILE.slice(cut), ALL)).not.toThrow();
      expect(() => renderMarkdown(HOSTILE.slice(0, cut), ALL)).not.toThrow();
    }
  });
});
