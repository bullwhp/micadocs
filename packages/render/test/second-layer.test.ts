// SPDX-License-Identifier: MIT
// @vitest-environment jsdom
/**
 * Neither sanitizer trusts its first layer to be the last. Here the
 * sanitizing parser is replaced by one that lets everything through, and the
 * second layer alone (the closed emitter for raw HTML, the closed rebuild
 * for math) must still give inert output.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("dompurify", () => {
  const passThrough = () => ({
    isSupported: true,
    addHook: () => {},
    sanitize: (dirty: string) => {
      const template = document.createElement("template");
      template.innerHTML = dirty;
      return template.content;
    },
  });
  return { default: Object.assign(passThrough, passThrough()) };
});

const { nodesHtml, renderMarkdownToHtml, renderMath, sanitizeFragment, sanitizeHtml, sanitizeKatexHtml, tagToken } = await import("../src/index.js");

const HOSTILE_HTML =
  '<div onclick="alert(1)" id="clobber" class="evil" style="position:fixed; text-align: center; background:url(https://evil.example/x)">' +
  'text <script>alert(2)</script><img src=x onerror=alert(3)><a href="javascript:alert(4)">link</a>' +
  '<span style="font-weight: bold; color: red" onmouseover="alert(5)">bold</span><iframe src="https://evil.example"></iframe>' +
  "<svg onload=alert(6)><script>alert(7)</script></svg><style>*{display:none}</style><br onclick=alert(8)>&lt;b&gt;escaped&lt;/b&gt;</div>";

function parse(html: string): HTMLElement {
  const root = document.createElement("div");
  root.innerHTML = html;
  return root;
}

function expectOnlyAllowlist(root: HTMLElement): void {
  for (const el of Array.from(root.querySelectorAll("*"))) {
    expect(["br", "div", "span", "p", "u", "sup", "sub", "hr"], el.localName).toContain(el.localName);
    for (const attr of Array.from(el.attributes)) {
      expect(["style", "class"], `${el.localName} ${attr.name}`).toContain(attr.name);
      if (attr.name === "class") expect(attr.value).toMatch(/^md-html-(hr|spacer|keep)$/);
      if (attr.name === "style") expect(attr.value).toMatch(/^((text-align|font-weight|margin-top|margin-bottom|height|break-inside|text-decoration): [a-z0-9. -]+(; )?)+$/);
    }
  }
}

describe("the first layer is really gone in this file", () => {
  it("lets a script element through", () => {
    expect(sanitizeFragment("<script>x</script>")!.querySelector("script")).not.toBeNull();
  });
});

describe("the closed emitter alone", () => {
  it("writes only the eight tags, its own style and escaped text", () => {
    const out = sanitizeHtml(HOSTILE_HTML)!;
    expect(out).not.toMatch(/<(script|img|a|iframe|svg|style)\b/i);
    expect(out).not.toMatch(/onclick|onerror|onload|onmouseover|id=|class=|url\(|position/i);
    expect(out).toContain('<div style="text-align: center">');
    expect(out).toContain('<span style="font-weight: bold">bold</span>');
    expect(out).toContain("<br>");
    expect(out).toContain("&lt;b&gt;escaped&lt;/b&gt;");
    const root = parse(out);
    expectOnlyAllowlist(root);
    // What an element it does not know held is shown as text, never as that element.
    expect(root.textContent).toContain("alert(2)");
  });

  it("escapes the text of a node it does not know", () => {
    const holder = document.createElement("div");
    holder.innerHTML = "<b>&lt;i&gt;x&lt;/i&gt;</b>";
    expect(nodesHtml(Array.from(holder.childNodes))).toBe("&lt;i&gt;x&lt;/i&gt;");
  });

  it("reads one inline tag back through the allowlist", () => {
    expect(tagToken('<span style="color:red; font-weight:bold" onclick="x()">')).toEqual({ form: "open", tag: "span", style: { "font-weight": "bold" } });
    expect(tagToken('<img src=x onerror="alert(1)">')).toBeNull();
    expect(tagToken("<script>")).toBeNull();
  });
});

describe("the renderer on top of the closed emitter alone", () => {
  it("draws a hostile HTML block, inline tags and a collapsible section with nothing live in them", () => {
    const markdown = [
      HOSTILE_HTML,
      "",
      "<div><b>&lt;img src=x onerror=alert(16)&gt;</b> and <i>&lt;script&gt;alert(17)&lt;/script&gt;</i></div>",
      "",
      'Inline <span style="color:red; font-weight:bold" onclick="alert(9)">a</span> <img src=x onerror=alert(10)> <a href="javascript:alert(11)">b</a> <script>alert(12)</script> end.',
      "",
      '<details open onclick="alert(13)" style="position:fixed"><summary onclick="alert(14)">S <img src=x onerror=alert(15)></summary>',
      "",
      "body",
      "",
      "</details>",
      "",
    ].join("\n");
    const html = renderMarkdownToHtml(markdown, { allowHtml: true });
    expect(html).not.toMatch(/<(script|img|a|iframe|svg|style)\b/i);
    const root = parse(html);
    expect(root.querySelector("script, img, a, iframe, svg, style, [onclick], [onerror], [id]")).toBeNull();
    // The text of an element the emitter does not know is escaped again, not passed on.
    expect(html).toContain("&lt;img src=x onerror=alert(16)&gt; and &lt;script&gt;alert(17)&lt;/script&gt;");
    const section = root.querySelector("details")!;
    expect(Array.from(section.attributes).map((a) => a.name).sort()).toEqual(["class", "open"]);
    expect(section.querySelector("summary")!.attributes).toHaveLength(0);
    for (const el of Array.from(root.querySelectorAll("details, summary"))) el.replaceWith(...Array.from(el.childNodes));
    expectOnlyAllowlist(root);
  });
});

describe("the closed rebuild of math alone", () => {
  const HOSTILE_MATH =
    '<span class="katex evil" onclick="alert(1)" id="x" data-x="1" style="position:fixed;top:0em;background:url(https://evil.example/a.png);height:1em">' +
    '<a href="javascript:alert(2)">link</a><img src="https://evil.example/p.png" onerror="alert(3)">' +
    "<script>alert(4)</script><style>body{display:none}</style><iframe src=x></iframe>" +
    '<svg width="100vw" height="1em" viewBox="javascript:alert(5)" onload="alert(6)"><use href="https://evil.example/s.svg#a"/>' +
    '<path d="M0 0 L1 1" style="fill:url(#x)" onclick="alert(7)"/><path d="url(javascript:alert(8))"/><foreignObject><div>x</div></foreignObject></svg>' +
    '<math xmlns="http://www.w3.org/1998/Math/MathML"><mi href="javascript:alert(9)" mathvariant="normal">x</mi>' +
    '<mi mathvariant="<script>">y</mi><maction actiontype="statusline"><mi>z</mi></maction><annotation encoding="text/html">w</annotation></math>' +
    '<span aria-hidden="false" style="color:red;position:relative;margin-left:-1em">ok</span></span>';

  function expectClosedSets(node: Element): void {
    for (const el of [node, ...Array.from(node.querySelectorAll("*"))]) {
      expect(["span", "svg", "path", "line"].includes(el.localName) || el.namespaceURI === "http://www.w3.org/1998/Math/MathML", el.localName).toBe(true);
      expect(el.localName).not.toMatch(/^(a|img|script|style|iframe|use|foreignObject|maction)$/);
      for (const attr of Array.from(el.attributes)) {
        expect(attr.name, `${el.localName} ${attr.name}`).not.toMatch(/^(on|href|src|id|data-|xlink)/);
        expect(attr.value, `${el.localName} ${attr.name}`).not.toMatch(/javascript:|url\(|<|vw|fixed/);
      }
    }
  }

  it("creates every node again from the closed sets, checking each attribute's value", () => {
    const node = sanitizeKatexHtml(HOSTILE_MATH)!;
    expectClosedSets(node);
    expect(node.getAttribute("class")).toBe("katex");
    expect(node.getAttribute("style")).toBe("top:0em;height:1em");
    const svg = node.querySelector("svg")!;
    expect(Array.from(svg.attributes).map((a) => a.name)).toEqual(["height"]);
    expect(Array.from(node.querySelectorAll("path")).map((p) => p.getAttribute("d"))).toEqual(["M0 0 L1 1", null]);
    expect(Array.from(node.querySelectorAll("mi")).map((mi) => mi.getAttribute("mathvariant"))).toEqual(["normal", null]);
    expect(node.querySelector("annotation")?.hasAttribute("encoding")).toBe(false);
    expect(node.querySelector("span span")?.hasAttribute("aria-hidden")).toBe(false);
    expect(node.querySelector("span span")?.getAttribute("style")).toBe("color:red;position:relative;margin-left:-1em");
    expect(node.textContent).toContain("ok");
    expect(node.textContent).not.toContain("alert");
  });

  it("drops an element that sits in the wrong namespace for its name", () => {
    // A MathML name outside <math> is an HTML element no browser draws as math.
    const node = sanitizeKatexHtml('<span class="katex"><mi>stray</mi><mrow><mo>+</mo></mrow><span>kept</span></span>')!;
    expect(node.querySelector("mi")).toBeNull();
    expect(node.textContent).toBe("kept");
  });

  it("holds whatever a typesetter returns", () => {
    const result = renderMath({ renderToString: () => HOSTILE_MATH }, "x", false);
    expect(result.ok).toBe(true);
    if (result.ok) expectClosedSets(result.node);
    expect(renderMath({ renderToString: () => "<script>alert(1)</script>" }, "y", false)).toEqual({ ok: false, message: "This formula could not be displayed." });
  });
});
