// SPDX-License-Identifier: MIT
// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { sanitizeDiagramCss, sanitizeDiagramSvg } from "../src/sanitize-svg.js";

const ROOT = "mica-diagram-7";

function svg(inner: string, style = ""): string {
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" id="${ROOT}" width="200" height="100" viewBox="0 0 200 100">` +
    `<style>${style}</style>${inner}</svg>`
  );
}

function clean(markup: string) {
  const result = sanitizeDiagramSvg(markup, ROOT);
  expect(result).not.toBeNull();
  return result!.svg;
}

describe("sanitizeDiagramSvg", () => {
  it("keeps an ordinary diagram: shapes, text, markers by #fragment, its own size", () => {
    const out = sanitizeDiagramSvg(
      svg(
        '<defs><marker id="arrow" refX="5" refY="5"><path d="M0,0 L10,5 L0,10 z"/></marker></defs>' +
          '<g class="node default"><rect x="1" y="1" width="50" height="20" style="fill:#f9f;stroke:#333"/>' +
          '<text x="5" y="15"><tspan>Hello</tspan><tspan dy="1em">there</tspan></text></g>' +
          '<path d="M0 0 L10 10" marker-end="url(#arrow)"/>',
        `#${ROOT} .node rect { fill: #eee; } #${ROOT} .edge { stroke: red; }`,
      ),
      ROOT,
    )!;
    expect(out.width).toBe(200);
    expect(out.height).toBe(100);
    expect(out.svg.querySelector("marker#arrow path")).not.toBeNull();
    expect(out.svg.querySelector("path[marker-end]")?.getAttribute("marker-end")).toBe("url(#arrow)");
    expect(out.svg.querySelectorAll("tspan")).toHaveLength(2);
    expect(out.svg.textContent).toContain("Hello");
    expect(out.svg.querySelector("rect")?.getAttribute("style")).toContain("fill");
    const css = out.svg.querySelector("style")?.textContent ?? "";
    expect(css).toContain(`#${ROOT} .node rect`);
    expect(css).toContain(`#${ROOT} .edge`);
  });

  it("strips script, event handlers, foreignObject, links, images, use and animation", () => {
    const out = clean(
      svg(
        "<script>window.__pwned = 1</script>" +
          '<g onload="window.__pwned=2" onclick="x()"><rect width="1" height="1" onmouseover="y()"/></g>' +
          '<foreignObject width="10" height="10"><div xmlns="http://www.w3.org/1999/xhtml"><img src="x" onerror="window.__pwned=3"></div></foreignObject>' +
          '<a href="javascript:window.__pwned=4"><text>link</text></a>' +
          '<image href="https://evil.example/px.png" width="1" height="1"/>' +
          '<use href="https://evil.example/sprite.svg#a"/>' +
          '<animate attributeName="href" to="javascript:alert(1)"/>' +
          '<set attributeName="onclick" to="alert(1)"/>',
      ),
    );
    const html = new XMLSerializer().serializeToString(out);
    expect(out.querySelector("script, foreignObject, foreignobject, a, image, use, animate, set, img")).toBeNull();
    expect(html).not.toMatch(/\son[a-z]+=/i);
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain("evil.example");
    expect(html).not.toContain("__pwned");
  });

  it("keeps an href only as a same-document #fragment", () => {
    const out = clean(
      svg(
        '<linearGradient id="g1"><stop offset="0"/></linearGradient>' +
          '<linearGradient id="g2" href="#g1"/>' +
          '<linearGradient id="g3" href="https://evil.example/g.svg#x"/>',
      ),
    );
    expect(out.querySelector("#g2")?.getAttribute("href")).toBe("#g1");
    expect(out.querySelector("#g3")?.hasAttribute("href")).toBe(false);
  });

  it("drops any attribute value that would fetch: url() other than url(#…), in attributes and inline styles", () => {
    const out = clean(
      svg(
        '<rect id="a" width="1" height="1" fill="url(https://evil.example/f)"/>' +
          '<rect id="b" width="1" height="1" style="fill:url(https://evil.example/s)"/>' +
          '<rect id="c" width="1" height="1" style="background-image:image-set(\'https://evil.example/i.png\' 1x)"/>' +
          '<rect id="d" width="1" height="1" filter="url(#ok)" style="fill:#fff"/>',
      ),
    );
    expect(out.querySelector("#a")?.hasAttribute("fill")).toBe(false);
    expect(out.querySelector("#b")?.hasAttribute("style")).toBe(false);
    expect(out.querySelector("#c")?.hasAttribute("style")).toBe(false);
    expect(out.querySelector("#d")?.getAttribute("filter")).toBe("url(#ok)");
    expect(out.querySelector("#d")?.getAttribute("style")).toBe("fill:#fff");
  });

  it("a label payload stays text: <img onerror> and <script> in a label are characters, not elements", () => {
    const out = clean(svg("<text><tspan>&lt;img src=x onerror=alert(1)&gt; &lt;script&gt;x&lt;/script&gt;</tspan></text>"));
    expect(out.querySelector("img, script")).toBeNull();
    expect(out.querySelector("tspan")?.textContent).toBe("<img src=x onerror=alert(1)> <script>x</script>");
  });

  it("keeps of the data attributes only the two a drawing's style sheet selects by, each a plain word", () => {
    const out = clean(
      svg(
        '<g id="a" class="node" data-look="neo" data-color-id="color-2" data-id="A" data-et="node" data-points="W10=" data-doc-id="doc1" data-href="https://evil.example/">' +
          '<rect width="1" height="1" data-look="a b" data-color-id="&quot;x&quot;"/></g>',
      ),
    );
    const names = (el: Element | null) => Array.from(el?.attributes ?? [], (attr) => attr.name).filter((name) => name.startsWith("data-"));
    expect(names(out.querySelector("#a"))).toEqual(["data-look", "data-color-id"]);
    expect(out.querySelector("#a")?.getAttribute("data-look")).toBe("neo");
    expect(names(out.querySelector("rect"))).toEqual([]);
  });

  it("keeps only plain class tokens", () => {
    const out = clean(svg('<g class="node ok-1 &quot;x&quot; a:b"><rect width="1" height="1"/></g>'));
    expect(out.querySelector("g")?.getAttribute("class")).toBe("node ok-1");
  });

  it("refuses markup with no svg root, or one with no size", () => {
    expect(sanitizeDiagramSvg("<div>not svg</div>", ROOT)).toBeNull();
    expect(sanitizeDiagramSvg(`<svg xmlns="http://www.w3.org/2000/svg" id="${ROOT}"></svg>`, ROOT)).toBeNull();
  });
});

describe("sanitizeDiagramCss", () => {
  it("keeps only style rules scoped to the diagram's own root id", () => {
    const css = sanitizeDiagramCss(
      `#${ROOT} .a { fill: red; } body { display: none; } .app { opacity: 0; } ` +
        `#${ROOT}-other .b { fill: blue; } #${ROOT} .c, html { color: red; } #${ROOT}>g { stroke: #000; }`,
      ROOT,
    );
    expect(css).toContain(`#${ROOT} .a`);
    expect(css).toMatch(new RegExp(`#${ROOT} ?> ?g`));
    expect(css).not.toContain("body");
    expect(css).not.toContain(".app");
    expect(css).not.toContain(`${ROOT}-other`);
    expect(css).not.toContain("html");
  });

  it("refuses a selector that steps sideways from the root to what follows the drawing", () => {
    const css = sanitizeDiagramCss(
      `#${ROOT} ~ * { display: none; } #${ROOT} + div { display: none; } #${ROOT}~p { color: red; } #${ROOT}+p { color: red; } ` +
        `#${ROOT}.x ~ * { display: none; } #${ROOT}:not(.y) + * { display: none; } #${ROOT} .a, #${ROOT} ~ .b { opacity: 0; } ` +
        `#${ROOT} .a ~ .b { fill: green; } #${ROOT} > g + g { fill: blue; }`,
      ROOT,
    );
    expect(css).not.toContain("display");
    expect(css).not.toContain("color");
    expect(css).not.toContain("opacity");
    // A step sideways between two elements inside the drawing stays inside it.
    expect(css).toMatch(new RegExp(`#${ROOT} \\.a ?~ ?\\.b`));
    expect(css).toMatch(new RegExp(`#${ROOT} ?> ?g ?\\+ ?g`));
  });

  it("keeps on the root element itself only the font and the fill", () => {
    const css = sanitizeDiagramCss(
      `#${ROOT} { font-family: sans-serif; font-size: 14px; fill: #211f26; position: fixed; top: 0; left: 0; right: 0; bottom: 0; inset: 0; ` +
        `width: 100vw; height: 100vh; z-index: 2147483647; margin: -100px; transform: scale(50); box-shadow: 0 0 0 9999px red; outline: 9999px solid red; }`,
      ROOT,
    );
    expect(css).toMatch(/font-family: ?sans-serif/);
    expect(css).toMatch(/font-size: ?14px/);
    expect(css).toMatch(/fill: ?(#211f26|rgb\(33, 31, 38\))/);
    for (const name of ["position", "top", "left", "right", "bottom", "inset", "width", "height", "z-index", "margin", "transform", "box-shadow", "outline"]) {
      expect(css, name).not.toContain(`${name}:`);
    }
  });

  it.each([
    ["with a class", `#${ROOT}.flowchart`],
    ["with a pseudo-class", `#${ROOT}:hover`],
    ["with an attribute", `#${ROOT}[role="img"]`],
    ["in a list beside a rule for something inside", `#${ROOT} .a, #${ROOT}`],
    ["with a pseudo-class that takes a selector", `#${ROOT}:not(.a ~ .b)`],
  ])("treats a rule for the root %s as a rule for the root", (_name, selector) => {
    const css = sanitizeDiagramCss(`${selector} { position: fixed; z-index: 9; top: 0; fill: red; }`, ROOT);
    expect(css).not.toContain("position");
    expect(css).not.toContain("z-index");
    expect(css).not.toContain("top");
    expect(css).toMatch(/fill: ?red/);
  });

  it("drops a rule for the root that sets nothing it may keep", () => {
    expect(sanitizeDiagramCss(`#${ROOT} { position: fixed; inset: 0; z-index: 9; }`, ROOT)).toBe("");
  });

  it("leaves a rule for something inside the drawing as it was", () => {
    const css = sanitizeDiagramCss(`#${ROOT} .actorPopupMenu { position: absolute; } #${ROOT} .node rect { fill: #eee; stroke: #333; stroke-width: 1px; }`, ROOT);
    expect(css).toMatch(new RegExp(`#${ROOT} \\.actorPopupMenu ?\\{ ?position: ?absolute`));
    expect(css).toMatch(/stroke-width: ?1px/);
  });

  it("refuses a nesting selector and a selector whose brackets or quotes do not close", () => {
    expect(sanitizeDiagramCss(`#${ROOT} & { display: none; }`, ROOT)).toBe("");
    expect(sanitizeDiagramCss(`#${ROOT}:is(&) ~ * { display: none; }`, ROOT)).toBe("");
    expect(sanitizeDiagramCss(`#${ROOT}|a { display: none; }`, ROOT)).toBe("");
  });

  it("drops every @-rule and anything that fetches", () => {
    const css = sanitizeDiagramCss(
      `@import url(https://evil.example/a.css); @font-face { font-family: x; src: url(https://evil.example/f.woff); } ` +
        `@media screen { #${ROOT} .m { fill: red; } } ` +
        `#${ROOT} .u { fill: url(https://evil.example/p); } #${ROOT} .i { background: image-set("https://evil.example/i.png" 1x); } ` +
        `#${ROOT} .ok { stroke: url(#arrow); }`,
      ROOT,
    );
    expect(css).not.toContain("evil.example");
    expect(css).not.toContain("@");
    expect(css).not.toContain(".m");
    expect(css).toContain(`#${ROOT} .ok`);
  });

  it("refuses CSS escapes outright (they could spell url( past a filter)", () => {
    expect(sanitizeDiagramCss(`#${ROOT} .x { fill: \\75 rl(https://evil.example/p); }`, ROOT)).toBe("");
  });

  it("an injected break-out from a directive value cannot reach the page", () => {
    // What a crafted init directive, such as {"fontFamily": "x} body { display:none } .y {"}, would leave in the sheet.
    const css = sanitizeDiagramCss(`#${ROOT} { font-family: x } body { display: none } .y { color: red; }`, ROOT);
    expect(css).not.toContain("body");
    expect(css).not.toContain(".y");
  });

  it("drops an @font-face the diagram carries: fonts come only from the host, after sanitizing", () => {
    const css = sanitizeDiagramCss(
      "@font-face { font-family: x; src: url(data:font/woff2;base64,AAAA); } #mica-diagram-1 .a { fill: red; }",
      "mica-diagram-1",
    );
    expect(css).not.toContain("@font-face");
    expect(css).not.toContain("data:");
    expect(css).toContain("#mica-diagram-1 .a");
  });
});

describe("reading character references", () => {
  it("gives what the parser makes of each one, in order, whatever it comes to", async () => {
    const { readCharacterReferences } = await import("../src/sanitize-svg.js");
    const asked = ["&lpar;", "&#117;", "&#x75;", "&#00000000117;", "&sol;", "&ast;", "&bsol;", "&zzzz;", "&LPAR;", "&lt;b", "&ltx;", "&lt;/p", "&lt;!--", "&#60;script&#62;", "&amp;lt;", "&notit;", "&quot", "&NewLine;", "&Tab;", "&#0;", "&#x110000;", "&f96;", "&#333;"];
    expect(readCharacterReferences(asked)).toEqual([
      "(", "u", "u", "u", "/", "*", "\\", "&zzzz;", "&LPAR;", "<b", "<x;", "</p", "<!--", "<script>", "&lt;", "\u00acit;", '"', "\n", "\t", "\ufffd", "\ufffd", "&f96;", "\u014d",
    ]);
    expect(readCharacterReferences([])).toEqual([]);
  });
});
