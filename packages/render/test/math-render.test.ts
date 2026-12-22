// SPDX-License-Identifier: MIT
// @vitest-environment jsdom
/**
 * The typesetter under the fixed settings and the closed sanitizer: the
 * settings are locked, every expression gets fresh macros, the typesetter's
 * real output passes the sanitizer unchanged, and every hostile input comes
 * out inert.
 */
import { createRequire } from "node:module";
import katex from "katex";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  KATEX_FIXED_SETTINGS,
  MATH_CLASSES,
  MATH_SOURCE_CAP,
  MATH_TOO_LONG_MESSAGE,
  cleanMathStyle,
  clearMathCache,
  freshMacros,
  katexOptions,
  renderMath,
  sanitizeKatexHtml,
} from "../src/index.js";
import { loadFixture } from "./helpers.js";

const require = createRequire(import.meta.url);
const corpus = loadFixture<{ expressions: Array<[string, boolean]> }>("katex-corpus.json").expressions;

const MATHML_NAMES = new Set(["math", "semantics", "annotation", "mrow", "mi", "mn", "mo", "ms", "mtext", "mspace", "msup", "msub", "msubsup", "mfrac", "msqrt", "mroot", "mover", "munder", "munderover", "mtable", "mtr", "mtd", "mlabeledtr", "mpadded", "mphantom", "menclose", "mstyle", "mmultiscripts", "mprescripts", "none"]);

/**
 * An element's children, with one quirk of the typesetter flattened. For
 * `\stackrel` and its like it nests MathML inside a token element
 * (`<mo><mover>...`), which an HTML parser files under the HTML namespace: an
 * unknown element no browser draws as math. The sanitizer keeps its content
 * and drops the wrapper. Only the visually hidden MathML copy is affected.
 */
function childrenOf(el: Element): Node[] {
  return Array.from(el.childNodes).flatMap((n): Node[] => {
    if (n.nodeType === 1 && (n as Element).namespaceURI === "http://www.w3.org/1999/xhtml" && MATHML_NAMES.has((n as Element).localName)) {
      return childrenOf(n as Element);
    }
    return n.nodeType === 1 || n.nodeType === 3 ? [n] : [];
  });
}

/** MathML inside a token element: see `childrenOf`. */
const TOKEN_NESTING_RE = /<m(?:o|i|n|text)\b[^>]*><m[a-z]/;

/** How many corpus expressions, inline and display, hit the quirk today. */
const QUIRK_LIMIT = 8;

type Canon = [string, string, Array<[string, string]>, Canon[]] | string;

/** A picture of a tree that knows namespaces and ignores attribute order. `xmlns` is implied by the namespace. */
function canon(node: Node): Canon {
  if (node.nodeType === 3) return (node as Text).data;
  const el = node as Element;
  const attrs = Array.from(el.attributes)
    .filter((a) => a.name !== "xmlns")
    .map(
      (a) =>
        [
          a.name,
          a.name === "style"
            ? a.value
                .split(";")
                .map((s) => s.trim().replace(/\s*:\s*/, ":"))
                .filter(Boolean)
                .join(";")
            : a.value,
        ] as [string, string],
    )
    .sort((a, b) => a[0].localeCompare(b[0]));
  return [el.namespaceURI ?? "", el.localName, attrs, childrenOf(el).map(canon)];
}

function katexMarkup(tex: string, display: boolean): string | null {
  try {
    return katex.renderToString(tex, katexOptions(display));
  } catch {
    return null;
  }
}

function allElements(node: Element): Element[] {
  return [node, ...Array.from(node.querySelectorAll("*"))];
}

/** Nothing in a typeset expression can act, fetch, navigate or leave its box. */
function expectInert(node: Element): void {
  for (const el of allElements(node)) {
    expect(["span", "svg", "path", "line"].includes(el.localName) || el.namespaceURI === "http://www.w3.org/1998/Math/MathML").toBe(true);
    expect(el.localName).not.toMatch(/^(a|img|image|script|style|iframe|foreignObject|use|object|embed|link)$/i);
    for (const attr of Array.from(el.attributes)) {
      expect(attr.name).not.toMatch(/^(on|href|src|xlink:href|id|data-|action|formaction)/i);
      expect(attr.value).not.toMatch(/javascript:|url\(|expression\(/i);
    }
    const style = el.getAttribute("style") ?? "";
    expect(style).not.toMatch(/position:(?!relative)|fixed|absolute|@import|\\/i);
  }
}

describe("the typesetter's settings", () => {
  it("belong to one version of the typesetter, which the package pins exactly", () => {
    const pinned = (require("../package.json") as { dependencies: Record<string, string> }).dependencies.katex;
    expect(pinned).toMatch(/^\d+\.\d+\.\d+$/);
    expect((require("katex/package.json") as { version: string }).version).toBe(pinned);
  });

  it("are fixed and frozen", () => {
    expect(KATEX_FIXED_SETTINGS).toEqual({
      trust: false,
      throwOnError: true,
      maxExpand: 1000,
      maxSize: 10,
      output: "htmlAndMathml",
      globalGroup: false,
      fleqn: false,
      leqno: false,
      colorIsTextColor: false,
    });
    expect(Object.isFrozen(KATEX_FIXED_SETTINGS)).toBe(true);
    expect(MATH_SOURCE_CAP).toBe(5000);
  });

  it("give every call its own macros object", () => {
    const a = katexOptions(false);
    const b = katexOptions(true);
    expect(a.macros).not.toBe(b.macros);
    expect(freshMacros()).not.toBe(freshMacros());
    expect(a.trust).toBe(false);
    expect(b.trust).toBe(false);
    expect(b.displayMode).toBe(true);
  });

  it("record strict warnings as codes instead of logging or throwing", () => {
    const warnings: string[] = [];
    const log = vi.spyOn(console, "warn").mockImplementation(() => {});
    katex.renderToString("\\text{é}", katexOptions(false, warnings));
    expect(log).not.toHaveBeenCalled();
    log.mockRestore();
    expect(warnings.every((code) => /^[a-zA-Z]+$/.test(code))).toBe(true);
  });
});

describe("renderMath", () => {
  beforeEach(() => clearMathCache());
  afterEach(() => vi.restoreAllMocks());

  it("typesets ordinary formulas", () => {
    for (const tex of ["\\text{speed} = \\frac{\\text{distance}}{\\text{time}}", "\\text{area} = \\text{width} \\times \\text{height}"]) {
      const result = renderMath(katex, tex, false);
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.node.classList.contains("katex")).toBe(true);
        expect(result.node.querySelector("annotation")?.textContent).toBe(tex);
        expectInert(result.node);
      }
    }
  });

  it("a \\gdef in one expression cannot redefine \\frac in the next", () => {
    renderMath(katex, "\\gdef\\frac#1#2{HACKED}", false);
    renderMath(katex, "\\def\\x{y}\\x", false);
    const next = renderMath(katex, "\\frac{a}{b}", false);
    expect(next.ok).toBe(true);
    if (next.ok) {
      expect(next.node.textContent).not.toContain("HACKED");
      expect(next.node.querySelector(".mfrac")).not.toBeNull();
    }
  });

  it("\\message, \\errmessage and \\show never reach the console", () => {
    const spies = (["log", "warn", "error", "info"] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {}));
    for (const tex of ["\\message{secret}x", "\\errmessage{secret}x", "\\show\\frac x"]) {
      renderMath(katex, tex, false);
    }
    for (const spy of spies) {
      expect(spy).not.toHaveBeenCalled();
    }
  });

  it("caches by source and display mode, and hands out copies", () => {
    const a = renderMath(katex, "x^2", false);
    const b = renderMath(katex, "x^2", false);
    const c = renderMath(katex, "x^2", true);
    expect(a.ok && b.ok && c.ok).toBe(true);
    if (a.ok && b.ok && c.ok) {
      expect(a.node).not.toBe(b.node);
      expect(a.node.outerHTML).toBe(b.node.outerHTML);
      expect(c.node.classList.contains("katex-display")).toBe(true);
    }
  });

  it("an error is a message, not markup", () => {
    const result = renderMath(katex, "\\frac{a}{", false);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.message).toMatch(/expected '\}'/);
      expect(result.message).not.toMatch(/^KaTeX parse error/);
    }
  });

  it("source over the cap is refused before typesetting, with a fixed message", () => {
    const spy = vi.fn(() => "");
    const result = renderMath({ renderToString: spy }, "x".repeat(MATH_SOURCE_CAP + 1), false);
    expect(spy).not.toHaveBeenCalled();
    expect(result).toEqual({ ok: false, message: MATH_TOO_LONG_MESSAGE });
  });

  it("puts whatever the typesetter returns through the sanitizer", () => {
    const hostile =
      '<span class="katex" onclick="alert(1)"><a href="javascript:alert(2)">a</a><img src=x onerror="alert(3)"><script>alert(4)</script><span class="mord evil" style="position:fixed;color:red">x</span></span>';
    const result = renderMath({ renderToString: () => hostile }, "hostile-engine", false);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expectInert(result.node);
      expect(result.node.querySelector("a, img, script, [onclick]")).toBeNull();
      expect(result.node.querySelector("span span")?.getAttribute("class")).toBe("mord");
      expect(result.node.querySelector("span span")?.getAttribute("style")).toBe("color:red");
    }
    expect(renderMath({ renderToString: () => "<img src=x onerror=alert(1)>" }, "hostile-engine-2", false)).toEqual({
      ok: false,
      message: "This formula could not be displayed.",
    });
  });

  it("is handed the fixed settings and a new macros object on every call", () => {
    const seen: Array<Record<string, unknown>> = [];
    const engine = {
      renderToString: (_tex: string, options?: object) => {
        seen.push(options as Record<string, unknown>);
        return '<span class="katex">x</span>';
      },
    };
    renderMath(engine, "a", false);
    renderMath(engine, "b", true);
    expect(seen).toHaveLength(2);
    for (const options of seen) {
      expect(options).toMatchObject({ ...KATEX_FIXED_SETTINGS });
      expect(options.trust).toBe(false);
    }
    expect(seen[0]!.macros).not.toBe(seen[1]!.macros);
    expect(seen[1]!.displayMode).toBe(true);
  });
});

describe("the sanitizer", () => {
  it("lets every corpus expression through unchanged: the allowlist is exactly what the typesetter emits", () => {
    let rendered = 0;
    let quirks = 0;
    for (const [tex, display] of corpus) {
      const markup = katexMarkup(tex, display);
      if (markup === null) continue;
      rendered++;
      const original = new DOMParser().parseFromString(`<body>${markup}</body>`, "text/html").body.firstElementChild!;
      const cleaned = sanitizeKatexHtml(markup);
      expect(cleaned, tex).not.toBeNull();
      // The TeX annotation, which Copy puts on the clipboard, always survives.
      expect(cleaned!.querySelector("annotation")?.textContent, tex).toBe(tex);
      // The visible HTML always comes through exactly. The hidden MathML copy
      // does too, except where MathML is nested inside a token element.
      const parts: Array<[string, Element | null, Element | null]> = [["html", original.querySelector(".katex-html"), cleaned!.querySelector(".katex-html")]];
      if (TOKEN_NESTING_RE.test(markup)) {
        quirks++;
      } else {
        parts.push(["mathml", original.querySelector(".katex-mathml"), cleaned!.querySelector(".katex-mathml")]);
      }
      for (const [part, want, got] of parts) {
        const a = JSON.stringify(want ? canon(want) : null);
        const b = JSON.stringify(got ? canon(got) : null);
        if (a !== b) {
          let at = 0;
          while (a[at] === b[at]) at++;
          expect(b.slice(at - 80, at + 80), `${tex} (${part}, first difference)`).toBe(a.slice(at - 80, at + 80));
        }
      }
    }
    expect(rendered).toBeGreaterThan(170);
    // Counted, so an upgrade that nests more is noticed.
    expect(quirks, "more corpus expressions nest MathML in a token element than before").toBeLessThanOrEqual(QUIRK_LIMIT);
  });

  it("MathML nested in a token element loses only that wrapper's markup, never the visible math", () => {
    const markup = katexMarkup("\\stackrel{def}{=}", false)!;
    expect(TOKEN_NESTING_RE.test(markup)).toBe(true);
    const cleaned = sanitizeKatexHtml(markup)!;
    expectInert(cleaned);
    expect(cleaned.querySelector(".katex-html")?.textContent).toContain("def");
    expect(cleaned.querySelector("annotation")?.textContent).toBe("\\stackrel{def}{=}");
  });

  it("drops everything outside the closed sets, even when handed hostile markup directly", () => {
    const hostile =
      '<span class="katex evil" onclick="alert(1)" id="x" data-x="1" style="position:fixed;top:0em;background:url(https://evil.example/a.png);height:1em">' +
      '<a href="javascript:alert(1)">link</a><img src="https://evil.example/p.png">' +
      "<script>alert(1)</script><style>body{display:none}</style>" +
      '<svg width="1em" onload="alert(1)"><use href="https://evil.example/s.svg#a"/><path d="M0 0 L1 1" style="fill:url(#x)"/><foreignObject><div>x</div></foreignObject></svg>' +
      '<math xmlns="http://www.w3.org/1998/Math/MathML"><mi href="javascript:alert(1)" mathvariant="normal">x</mi><maction actiontype="statusline"><mi>y</mi></maction></math>' +
      '<span style="color:red;position:relative;margin-left:-1em">ok</span></span>';
    const node = sanitizeKatexHtml(hostile);
    expect(node).not.toBeNull();
    expectInert(node!);
    expect(node!.getAttribute("class")).toBe("katex");
    expect(node!.getAttribute("style")).toBe("top:0em;height:1em");
    expect(node!.querySelector("path")?.getAttribute("style")).toBeNull();
    expect(node!.querySelector("mi")?.getAttribute("mathvariant")).toBe("normal");
    expect(node!.textContent).toContain("ok");
    expect(node!.textContent).not.toContain("alert");
  });

  it("keeps an allowed attribute only when its value has the shape that attribute takes", () => {
    const node = sanitizeKatexHtml(
      '<span class="katex" aria-hidden="false"><svg width="100vw" height="2em" viewBox="0 0 10 10; x" preserveAspectRatio="evil"><path d="M0 0 L1 1 Z"></path><path d="M0 0 url(x)"></path><line x1="1" y1="0" x2="9em" y2="calc(1px)" stroke-width="0.04em"></line></svg>' +
        '<math xmlns="http://www.w3.org/1998/Math/MathML" display="flex"><mo stretchy="true" fence="maybe" lspace="0em" rspace="100vw">(</mo><mi mathvariant="bold-italic">x</mi><mi mathvariant="a&quot;b">y</mi><annotation encoding="application/x-tex">x</annotation><annotation encoding="text/html">z</annotation></math></span>',
    )!;
    expect(node.hasAttribute("aria-hidden")).toBe(false);
    const names = (el: Element | null): string[] => Array.from(el?.attributes ?? []).map((a) => `${a.name}=${a.value}`);
    expect(names(node.querySelector("svg"))).toEqual(["height=2em"]);
    expect(Array.from(node.querySelectorAll("path")).map(names)).toEqual([["d=M0 0 L1 1 Z"], []]);
    expect(names(node.querySelector("line")).sort()).toEqual(["stroke-width=0.04em", "x1=1", "x2=9em", "y1=0"]);
    expect(names(node.querySelector("math"))).toEqual([]);
    expect(names(node.querySelector("mo")).sort()).toEqual(["lspace=0em", "stretchy=true"]);
    expect(Array.from(node.querySelectorAll("mi")).map(names)).toEqual([["mathvariant=bold-italic"], []]);
    expect(Array.from(node.querySelectorAll("annotation")).map(names)).toEqual([["encoding=application/x-tex"], []]);
  });

  it("answers null for markup with no single span at its root", () => {
    expect(sanitizeKatexHtml("")).toBeNull();
    expect(sanitizeKatexHtml("<div>x</div>")).toBeNull();
    expect(sanitizeKatexHtml("<span>a</span><span>b</span>")).toBeNull();
  });

  it("cleans style declaration by declaration", () => {
    expect(cleanMathStyle("height:0.5em;position:fixed;color:red;top:calc(1em)")).toBe("height:0.5em;color:red");
    expect(cleanMathStyle("position:relative")).toBe("position:relative");
    expect(cleanMathStyle("color:red;position:fixed")).toBe("color:red");
    expect(cleanMathStyle("border:0.04em solid red")).toBe("border:0.04em solid red");
    expect(cleanMathStyle("background-color:url(x)")).toBe("");
    expect(cleanMathStyle("__proto__:x;constructor:y")).toBe("");
  });

  it("classes come only from the closed set", () => {
    expect(MATH_CLASSES.has("katex")).toBe(true);
    expect(MATH_CLASSES.has("woff2")).toBe(false);
  });
});

describe("hostile expressions", () => {
  beforeEach(() => clearMathCache());

  const cases: Array<[string, string]> = [
    ["href javascript", "\\href{javascript:alert(1)}{x}"],
    ["url", "\\url{https://evil.example}"],
    ["includegraphics", "\\includegraphics{https://evil.example/a.png}"],
    ["htmlStyle", "\\htmlStyle{position:fixed;top:0}{x}"],
    ["htmlData", "\\htmlData{onclick=alert(1)}{x}"],
    ["htmlId", "\\htmlId{app}{x}"],
    ["htmlClass", "\\htmlClass{overlay}{x}"],
    [
      "def bomb",
      "\\def\\a{\\b\\b}\\def\\b{\\c\\c}\\def\\c{\\d\\d}\\def\\d{\\e\\e}\\def\\e{\\f\\f}\\def\\f{\\g\\g}\\def\\g{\\h\\h}\\def\\h{\\i\\i}\\def\\i{\\j\\j}\\def\\j{\\k\\k}\\def\\k{xx}\\a",
    ],
    ["gdef bomb", "\\gdef\\x{\\x\\x}\\x"],
    ["huge rule", "\\rule{100000em}{100000em}"],
    ["Huge stack", `${"\\Huge ".repeat(200)}x`],
    ["color injection", "\\color{red;position:fixed}{x}"],
    ["script in text", "\\text{</span><script>alert(1)</script>}"],
    ["unbalanced at the cap", "{".repeat(MATH_SOURCE_CAP)],
    ["over the cap", `${"x".repeat(MATH_SOURCE_CAP)}{`],
  ];

  for (const [name, tex] of cases) {
    it(`${name} is inert`, () => {
      for (const display of [false, true]) {
        const started = Date.now();
        const result = renderMath(katex, tex, display);
        expect(Date.now() - started).toBeLessThan(2000);
        if (result.ok) {
          expectInert(result.node);
          // Markup typed inside \text{} is shown as the characters it is.
          expect(result.node.querySelector("script")).toBeNull();
        } else {
          expect(typeof result.message).toBe("string");
        }
      }
    });
  }

  it("commands that need trust make no link, id, class, style or data attribute", () => {
    for (const tex of [
      "\\href{javascript:alert(1)}{x}",
      "\\url{https://evil.example}",
      "\\includegraphics{a.png}",
      "\\htmlStyle{color:red}{x}",
      "\\htmlData{x=1}{x}",
      "\\htmlId{a}{x}",
      "\\htmlClass{a}{x}",
    ]) {
      const result = renderMath(katex, tex, false);
      // With trust off the command's text is drawn in an error colour, or the
      // call fails. Either way nothing it named reaches the page.
      if (result.ok) {
        expectInert(result.node);
        expect(result.node.querySelector("a, [id], [data-x]")).toBeNull();
      }
    }
  });

  it("an expansion bomb hits the expansion limit", () => {
    const result = renderMath(katex, "\\gdef\\x{\\x\\x}\\x", false);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.message).toMatch(/expansion/i);
    }
  });

  it("a huge rule is held to the size limit", () => {
    const result = renderMath(katex, "\\rule{100000em}{100000em}", false);
    expect(result.ok).toBe(true);
    if (result.ok) {
      const rule = result.node.querySelector(".katex-rule")!;
      const sizes = (rule.getAttribute("style") ?? "").match(/-?[\d.]+(?=em)/g)!.map(Number);
      expect(Math.max(...sizes)).toBeLessThanOrEqual(10);
    }
  });

  it("an invalid colour is refused by the typesetter before the sanitizer sees it", () => {
    expect(renderMath(katex, "\\color{red;position:fixed}{x}", false).ok).toBe(false);
  });
});
