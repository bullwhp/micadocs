// SPDX-License-Identifier: MIT
/**
 * The sanitizer every drawing passes before it reaches a page: a renderer's
 * raw SVG markup goes in, and a safe `SVGSVGElement` comes out.
 *
 * A fence's source is document text, so the SVG drawn from it is untrusted
 * content that would run inside the host page's origin. It is cleaned in two
 * layers, and neither is a regular expression over markup:
 *
 * 1. DOMPurify, as an instance of its own so that the hook added here reaches
 *    no other caller, with the SVG profiles and an explicit list of forbidden
 *    elements: no script, no `foreignObject` (HTML inside SVG), no links, no
 *    `image` or `feImage` (they fetch), no `use` (it can reference another
 *    document) and no animation elements.
 * 2. A closed rebuild. The purified tree is walked and every node is created
 *    again with `createElementNS`, from a closed set of element names and a
 *    closed set of attribute names, with each value checked once more. Text
 *    is copied as text. The result is a DOM node: no markup string is ever
 *    assigned to `innerHTML`.
 *
 * Style sheets are handled apart, because a `<style>` inside an inline SVG
 * applies to the whole page and not only to the drawing. The sheet is parsed
 * by the browser's own CSS parser, without being applied, and a rule is kept
 * only when it can reach nothing but the drawing:
 *
 * - It is a plain style rule. Every at-rule is dropped, and so is every rule
 *   nested inside another: a kept rule is written out again as its selector
 *   and its own declarations, and nothing else.
 * - Every selector begins with the drawing's own `#id` and goes on to that
 *   element or to something inside it. A selector that steps sideways from
 *   the root, with `+` or `~`, would choose what follows the drawing on the
 *   page, and is refused.
 * - A rule that applies to the root element itself keeps `font-family`,
 *   `font-size` and `fill`, which is all the diagram library sets there. The
 *   root is the one element of a drawing that is a box on the page, so it is
 *   the one that `position`, `inset`, `z-index`, a margin, a transform or a
 *   shadow could move or paint over the application.
 * - What is left is refused if it still names anything that fetches: `url()`
 *   other than `url(#fragment)`, `image-set()`, `image()`, `cross-fade()`,
 *   `element()` or `src()`. A `style` attribute gets the same check.
 *
 * Elsewhere: `href` and `xlink:href` survive only as a same-document
 * `#fragment`; an attribute value that names a script scheme, a CSS
 * expression or a `url()` that is not a fragment is dropped; a class token is
 * a plain word; and of the `data-*` attributes only the ones in
 * `DATA_ATTRS` are kept, the ones a drawing's own style sheet selects by.
 */
import DOMPurify from "dompurify";
import { sanitizeToFragment } from "./trusted.js";

const SVG_NS = "http://www.w3.org/2000/svg";

/** Elements a drawing may keep. SVG names are case-sensitive. */
const SVG_TAGS = new Set([
  "svg", "g", "defs", "symbol", "title", "desc", "style",
  "path", "rect", "circle", "ellipse", "line", "polyline", "polygon",
  "text", "tspan",
  "marker", "clipPath", "mask", "pattern",
  "linearGradient", "radialGradient", "stop",
  "filter", "feBlend", "feColorMatrix", "feComponentTransfer", "feComposite", "feDropShadow",
  "feFlood", "feFuncA", "feFuncB", "feFuncG", "feFuncR", "feGaussianBlur", "feMerge",
  "feMergeNode", "feMorphology", "feOffset",
]);

/** Attributes a drawing may keep, besides `aria-*` and the `data-*` names in `DATA_ATTRS`. */
const SVG_ATTRS = new Set([
  "id", "class", "style", "role", "tabindex",
  "xmlns", "version", "viewBox", "preserveAspectRatio", "width", "height", "x", "y",
  "x1", "x2", "y1", "y2", "cx", "cy", "r", "rx", "ry", "d", "points", "transform",
  "dx", "dy", "rotate", "textLength", "lengthAdjust",
  "fill", "fill-opacity", "fill-rule", "stroke", "stroke-width", "stroke-opacity", "stroke-dasharray",
  "stroke-dashoffset", "stroke-linecap", "stroke-linejoin", "stroke-miterlimit", "opacity",
  "font-family", "font-size", "font-style", "font-weight", "letter-spacing", "text-anchor",
  "text-decoration", "dominant-baseline", "alignment-baseline", "baseline-shift", "writing-mode",
  "visibility", "display", "overflow", "vector-effect", "shape-rendering", "paint-order",
  "marker-start", "marker-mid", "marker-end", "markerWidth", "markerHeight", "markerUnits",
  "refX", "refY", "orient", "clip-path", "clipPathUnits", "mask", "maskUnits", "filter",
  "filterUnits", "primitiveUnits", "patternUnits", "patternContentUnits", "patternTransform",
  "gradientUnits", "gradientTransform", "spreadMethod", "offset", "stop-color", "stop-opacity",
  "fx", "fy", "in", "in2", "result", "mode", "operator", "k1", "k2", "k3", "k4", "stdDeviation",
  "flood-color", "flood-opacity", "values", "type", "tableValues", "slope", "intercept",
  "amplitude", "exponent", "radius", "href", "xlink:href",
]);

/**
 * The `data-*` attributes a drawing may keep: the two the diagram library's
 * own style sheet selects by (`[data-look="neo"]`, `[data-color-id="color-1"]`).
 * Each value must be a plain word. No renderer needs another one once it has
 * drawn, and a page's own code may act on `data-*` attributes it finds.
 */
const DATA_ATTRS = new Set(["data-look", "data-color-id"]);

/** What a rule may set on the drawing's root element: all the diagram library sets there. */
const ROOT_PROPERTIES = ["font-family", "font-size", "fill"];

/** What makes a style sheet or a `style` attribute fetch something. */
const CSS_FETCH_RE = /(?:^|[^a-z0-9_-])(?:-webkit-)?(?:image-set|image|cross-fade|element|src)\s*\(|@import|@font-face/i;
const NON_FRAGMENT_URL_RE = /url\(\s*(?!["']?#)/i;
const DANGEROUS_VALUE_RE = /javascript:|vbscript:|expression\s*\(|-moz-binding|behavior\s*:/i;
const FRAGMENT_HREF_RE = /^#[A-Za-z_][\w.:-]*$/;
const CLASS_TOKEN_RE = /^[A-Za-z_][\w-]*$/;

let purifier: ReturnType<typeof DOMPurify> | null = null;

function getPurifier(): ReturnType<typeof DOMPurify> | null {
  if (purifier) return purifier;
  if (typeof window === "undefined") return null;
  const instance = DOMPurify(window);
  if (!instance.isSupported) return null;
  instance.addHook("uponSanitizeAttribute", (_node, data) => {
    const name = data.attrName.toLowerCase();
    if (name === "href" || name === "xlink:href") {
      data.keepAttr = FRAGMENT_HREF_RE.test(data.attrValue.trim());
      return;
    }
    if (!safeAttributeValue(name, data.attrValue)) data.keepAttr = false;
  });
  purifier = instance;
  return purifier;
}

/**
 * What the browser's HTML parser makes of each of `references`: character
 * references as markup has them, each a `&`, then letters, digits and `#`,
 * and perhaps a `;`. The answer is plain text, one for each reference in
 * order, and is null where the page gives this package no parser.
 *
 * The parse is the sanitizing library's, in a document of its own, so it
 * needs nothing of a page that the sanitizer does not already need. Each
 * reference stands in an element of its own behind an empty one: the
 * library drops an element whose only content is text that reads like the
 * start of a tag, which `&lt;b` comes to.
 */
export function readCharacterReferences(references: readonly string[]): string[] | null {
  const instance = getPurifier();
  if (!instance) return null;
  const fragment = sanitizeToFragment(instance, references.map((reference) => `<p><i></i>${reference}</p>`).join(""), { ALLOWED_TAGS: ["p", "i"], ALLOWED_ATTR: [] });
  const cells = fragment ? Array.from(fragment.children) : [];
  if (cells.length !== references.length || cells.some((cell) => cell.localName !== "p")) return null;
  return cells.map((cell) => cell.textContent ?? "");
}

/** Whether an attribute value is inert: no script scheme, no fetch, no CSS expression, no escape. */
function safeAttributeValue(name: string, value: string): boolean {
  if (DANGEROUS_VALUE_RE.test(value) || value.includes("\\")) return false;
  if (name === "style") return !CSS_FETCH_RE.test(value) && !NON_FRAGMENT_URL_RE.test(value);
  return !NON_FRAGMENT_URL_RE.test(value);
}

/** The rules of `css`, parsed and never applied; null when the browser has no way to parse without applying. */
function parseCssRules(css: string): CSSRuleList | null {
  try {
    if (typeof CSSStyleSheet === "function" && "replaceSync" in CSSStyleSheet.prototype) {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(css);
      return sheet.cssRules;
    }
  } catch {
    // Try the detached document below.
  }
  try {
    const inert = document.implementation.createHTMLDocument("");
    const style = inert.createElement("style");
    style.textContent = css;
    inert.head.appendChild(style);
    return style.sheet?.cssRules ?? null;
  } catch {
    return null;
  }
}

/**
 * The selectors of a list, split at its top-level commas: a comma inside
 * brackets or a quoted string belongs to one selector. Null when brackets or
 * quotes do not close.
 */
function splitSelectors(selectorText: string): string[] | null {
  const out: string[] = [];
  let depth = 0;
  let quote = "";
  let start = 0;
  for (let i = 0; i < selectorText.length; i++) {
    const ch = selectorText.charAt(i);
    if (quote) {
      if (ch === quote) quote = "";
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === "(" || ch === "[") {
      depth++;
    } else if (ch === ")" || ch === "]") {
      if (--depth < 0) return null;
    } else if (ch === "," && depth === 0) {
      out.push(selectorText.slice(start, i));
      start = i + 1;
    }
  }
  if (depth !== 0 || quote) return null;
  out.push(selectorText.slice(start));
  return out;
}

/**
 * Where one selector reaches: `"root"` for the drawing's root element itself
 * (`#id`, `#id.x`, `#id:hover`), `"inside"` for something inside it
 * (`#id .x`, `#id > g + g`), and null for anything else, which is refused.
 *
 * The first compound must be the root's `#id`. After it, the first step must
 * go down, as a descendant or a child: from there every further step, even a
 * sideways one, stays inside the root. A first step sideways (`#id ~ *`,
 * `#id + *`) leaves the drawing. A nesting selector (`&`) and a column or
 * namespace bar (`|`) are refused wherever they stand outside brackets and
 * quotes, because what they select depends on where the rule is used.
 */
function selectorReach(selector: string, rootId: string): "root" | "inside" | null {
  const text = selector.trim();
  const prefix = `#${rootId}`;
  if (!text.startsWith(prefix)) return null;
  let depth = 0;
  let quote = "";
  // The end of the first compound: the first white space or combinator outside brackets and quotes.
  let end = -1;
  for (let i = prefix.length; i < text.length; i++) {
    const ch = text.charAt(i);
    if (quote) {
      if (ch === quote) quote = "";
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === "(" || ch === "[") {
      depth++;
    } else if (ch === ")" || ch === "]") {
      depth--;
    } else if (depth === 0) {
      if (ch === "&" || ch === "|") return null;
      if (end < 0 && /[\s>+~]/.test(ch)) end = i;
    }
  }
  if (depth !== 0 || quote) return null;
  // The id must end where the compound goes on or stops: `#id-other` is another element's id.
  const next = text.charAt(prefix.length);
  if (next !== "" && !/[\s.:>[+~#]/.test(next)) return null;
  if (end < 0) return "root";
  const step = text.slice(end).trimStart().charAt(0);
  if (step === "" || step === "+" || step === "~") return null;
  return "inside";
}

/** The declarations of `style`, written out again: all of them, or for the root element only the ones in `ROOT_PROPERTIES`. */
function declarationsOf(style: CSSStyleDeclaration, root: boolean): string {
  if (!root) return style.cssText;
  const kept: string[] = [];
  for (const name of ROOT_PROPERTIES) {
    const value = style.getPropertyValue(name);
    if (value) kept.push(`${name}: ${value}${style.getPropertyPriority(name) ? " !important" : ""};`);
  }
  return kept.join(" ");
}

/**
 * A drawing's style sheet cut down to plain style rules that reach only the
 * drawing and fetch nothing: see the top of this file. A sheet holding a
 * backslash is refused whole, because a CSS escape could spell `url(`, or a
 * selector, past the checks.
 */
export function sanitizeDiagramCss(css: string, rootId: string): string {
  if (!CLASS_TOKEN_RE.test(rootId) || css.includes("\\")) return "";
  const rules = parseCssRules(css);
  if (!rules) return "";
  const kept: string[] = [];
  for (const rule of Array.from(rules)) {
    // Type 1 is a plain style rule. Media, keyframes, font-face, import and layer rules all go.
    if (rule.type !== 1) continue;
    const styleRule = rule as CSSStyleRule;
    if (!styleRule.selectorText || !styleRule.style) continue;
    const selectors = splitSelectors(styleRule.selectorText);
    if (!selectors) continue;
    const reach = selectors.map((selector) => selectorReach(selector, rootId));
    if (reach.includes(null)) continue;
    // Written from the selector and the rule's own declarations, so a rule nested inside it is left behind.
    const declarations = declarationsOf(styleRule.style, reach.includes("root"));
    if (!declarations.trim()) continue;
    const text = `${styleRule.selectorText} { ${declarations} }`;
    if (CSS_FETCH_RE.test(text) || NON_FRAGMENT_URL_RE.test(text) || DANGEROUS_VALUE_RE.test(text) || text.includes("\\")) {
      continue;
    }
    kept.push(text);
  }
  return kept.join("\n");
}

function rebuild(source: Element, rootId: string, doc: Document): SVGElement | null {
  const tag = source.localName === "clippath" ? "clipPath" : source.localName;
  if (source.namespaceURI !== SVG_NS || !SVG_TAGS.has(tag)) return null;
  const out = doc.createElementNS(SVG_NS, tag) as SVGElement;
  for (const attr of Array.from(source.attributes)) {
    const name = attr.name;
    const lower = name.toLowerCase();
    const allowed = SVG_ATTRS.has(name) || /^aria-[a-z]+$/.test(lower) || DATA_ATTRS.has(name);
    if (!allowed || lower.startsWith("on")) continue;
    const value = attr.value;
    if (DATA_ATTRS.has(name) && !CLASS_TOKEN_RE.test(value)) continue;
    if (lower === "href" || lower === "xlink:href") {
      if (FRAGMENT_HREF_RE.test(value.trim())) out.setAttribute("href", value.trim());
      continue;
    }
    if (!safeAttributeValue(lower, value)) continue;
    if (lower === "class") {
      const tokens = value.split(/\s+/).filter((token) => CLASS_TOKEN_RE.test(token));
      if (tokens.length) out.setAttribute("class", tokens.join(" "));
      continue;
    }
    if (lower === "xmlns") continue;
    out.setAttribute(name, value);
  }
  if (tag === "style") {
    out.textContent = sanitizeDiagramCss(source.textContent ?? "", rootId);
    return out;
  }
  for (const child of Array.from(source.childNodes)) {
    if (child.nodeType === 3) {
      out.appendChild(doc.createTextNode(child.textContent ?? ""));
    } else if (child.nodeType === 1) {
      const rebuilt = rebuild(child as Element, rootId, doc);
      if (rebuilt) out.appendChild(rebuilt);
    }
  }
  return out;
}

/** A sanitized drawing and its own size in CSS pixels. */
export interface SanitizedDiagram {
  svg: SVGSVGElement;
  width: number;
  height: number;
}

/** The size `svg` gives itself: its width and height attributes, or else its viewBox. */
function intrinsicSize(svg: SVGSVGElement): { width: number; height: number } | null {
  const width = Number.parseFloat(svg.getAttribute("width") ?? "");
  const height = Number.parseFloat(svg.getAttribute("height") ?? "");
  if (width > 0 && height > 0 && !/%/.test(svg.getAttribute("width") ?? "")) return { width, height };
  const box = (svg.getAttribute("viewBox") ?? "").trim().split(/[\s,]+/).map(Number);
  if (box.length === 4 && box[2]! > 0 && box[3]! > 0) return { width: box[2]!, height: box[3]! };
  return null;
}

/**
 * Sanitize and rebuild `markup`, a renderer's raw SVG. The answer is null
 * when nothing safe and well formed is left, or when there is no DOM to work
 * in. `rootId` is the id the renderer was asked to give its root element: the
 * only scope the drawing's own CSS may target.
 */
export function sanitizeDiagramSvg(markup: string, rootId: string): SanitizedDiagram | null {
  const instance = getPurifier();
  if (!instance) return null;
  const fragment = sanitizeToFragment(instance, markup, {
    USE_PROFILES: { svg: true, svgFilters: true },
    ADD_TAGS: ["style"],
    FORBID_TAGS: [
      "script", "foreignObject", "foreignobject", "a", "image", "feImage", "use", "iframe",
      "animate", "animateMotion", "animateTransform", "set", "discard", "textPath", "switch",
    ],
    FORBID_ATTR: ["xml:base"],
  });
  const root = fragment?.firstElementChild;
  if (!root || root.localName !== "svg" || root.namespaceURI !== SVG_NS) return null;
  const svg = rebuild(root, rootId, document) as SVGSVGElement | null;
  if (!svg) return null;
  const size = intrinsicSize(svg);
  if (!size) return null;
  svg.setAttribute("width", String(size.width));
  svg.setAttribute("height", String(size.height));
  svg.removeAttribute("style");
  return { svg, ...size };
}
