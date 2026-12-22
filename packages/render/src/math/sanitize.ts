// SPDX-License-Identifier: MIT
/**
 * The sanitizer every piece of typeset math goes through before it reaches a
 * page. The typesetter runs with `trust: false` (see `settings.ts`) and is
 * still never trusted to be the last layer. Two layers, and neither is a
 * regular expression over markup:
 *
 * 1. A sanitizing parser, an instance of this module's own, allowing only the
 *    tags the typesetter emits: its HTML (`span`), the few SVG pieces it
 *    draws (`svg`, `path`, `line`, for square roots, stretchy arrows and
 *    braces, and `\cancel`) and MathML. The markup is parsed in an inert
 *    document, never in the page.
 * 2. A closed rebuild that walks the sanitized tree and creates every node
 *    again with `createElement` or `createElementNS`, from the closed sets
 *    below, checking each attribute value again: a class token only from
 *    `MATH_CLASSES`; a `style` only as the declarations in `MATH_STYLE`, each
 *    value matched to its property's shape (an em length, a plain colour,
 *    `relative` for `position`); SVG geometry only as numbers and path data.
 *    Text is copied as text. The result is a DOM node: no markup string from
 *    this module ever reaches `innerHTML`.
 *
 * The sets are exactly what the pinned typesetter emits for the corpus in
 * this package's tests, plus every class its stylesheet styles. The tests
 * feed that corpus through and require it to come out unchanged, so an
 * upgrade that emits something new fails there instead of losing it
 * silently.
 */
import DOMPurify from "dompurify";
import { sanitizeToFragment } from "../trusted.js";

const HTML_NS = "http://www.w3.org/1999/xhtml";
const SVG_NS = "http://www.w3.org/2000/svg";
const MATHML_NS = "http://www.w3.org/1998/Math/MathML";

const HTML_TAGS = new Set(["span"]);
const SVG_TAGS = new Set(["svg", "path", "line"]);
const MATHML_TAGS = new Set([
  "math", "semantics", "annotation", "mrow", "mi", "mn", "mo", "ms", "mtext", "mspace",
  "msup", "msub", "msubsup", "mfrac", "msqrt", "mroot", "mover", "munder", "munderover",
  "mtable", "mtr", "mtd", "mlabeledtr", "mpadded", "mphantom", "menclose", "mstyle",
  "mmultiscripts", "mprescripts", "none",
]);

/** Every class the typesetter's output or stylesheet uses. Anything else is dropped. */
export const MATH_CLASSES: ReadonlySet<string> = new Set([
  "accent-body", "accent-full", "allowbreak", "amsrm", "angl", "anglpad", "arraycolsep", "boldsymbol", "boxpad",
  "brace-center", "brace-left", "brace-right", "cancel-lap", "cancel-pad", "cd-arrow-pad", "cd-label-left",
  "cd-label-right", "cd-vert-arrow", "clap", "col-align-c", "col-align-l", "col-align-r", "colorbox", "delim-size1",
  "delim-size4", "delimcenter", "delimsizing", "eqn-num", "fbox", "fcolorbox", "fleqn", "fontsize-ensurer",
  "frac-line", "halfarrow-left", "halfarrow-right", "hide-tail", "katex", "katex-accent", "katex-base",
  "katex-display", "katex-fix", "katex-hdashline", "katex-hline", "katex-html", "katex-inner", "katex-mathml",
  "katex-newline", "katex-overlay", "katex-overline", "katex-root", "katex-rule", "katex-sizing", "katex-smash",
  "katex-sout", "katex-stretchy", "katex-strut", "katex-tag", "katex-thinbox", "katex-underline", "katex-vbox",
  "large-op", "leqno", "llap", "mainrm", "mathbb", "mathbf", "mathboldfrak", "mathboldsf", "mathcal", "mathfrak",
  "mathit", "mathitsf", "mathnormal", "mathrm", "mathscr", "mathsf", "mathsfit", "mathtt", "mbin", "mclose",
  "mfrac", "minner", "mml-eqn-num", "mop", "mopen", "mord", "mover", "mpunct", "mrel", "mspace", "msupsub",
  "mtable", "mtight", "mtr-glue", "mult", "munder", "newline", "nobreak", "nulldelimiter", "op-limits",
  "op-symbol", "overline-line", "pstrut", "reflectbox", "reset-size1", "reset-size2", "reset-size3",
  "reset-size4", "reset-size5", "reset-size6", "reset-size7", "reset-size8", "reset-size9", "reset-size10",
  "reset-size11", "rlap", "size1", "size2", "size3", "size4", "size5", "size6", "size7", "size8", "size9",
  "size10", "size11", "small-op", "sqrt", "svg-align", "text", "textbb", "textbf", "textboldfrak", "textboldsf",
  "textfrak", "textit", "textitsf", "textrm", "textscr", "textsf", "texttt", "underline-line", "vcenter",
  "vertical-separator", "vlist", "vlist-r", "vlist-s", "vlist-t", "vlist-t2", "x-arrow", "x-arrow-pad",
]);

// One length: the typesetter writes em, and a bare 0.
const EM = String.raw`(?:-?(?:\d+\.?\d*|\.\d+)em|0)`;
const EM_RE = new RegExp(`^${EM}$`);
const EM_LIST_RE = new RegExp(`^${EM}(?: ${EM}){0,3}$`);
// A plain colour, in the shapes the typesetter's own colour check lets through: a name, or a hex value.
const COLOR = String.raw`(?:[A-Za-z]{1,32}|#[0-9A-Fa-f]{3,4}|#[0-9A-Fa-f]{6}|#[0-9A-Fa-f]{8})`;
const COLOR_RE = new RegExp(`^${COLOR}$`);
const BORDER_STYLE_RE = /^(?:solid|dashed)$/;
const BORDER_RE = new RegExp(`^${EM} (?:solid|dashed) ${COLOR}$`);

/** The style properties the typesetter emits, each with the only shape its value may take. */
export const MATH_STYLE: Readonly<Record<string, RegExp>> = Object.freeze({
  height: EM_RE,
  width: EM_RE,
  "min-width": EM_RE,
  "vertical-align": EM_RE,
  top: EM_RE,
  bottom: EM_RE,
  left: EM_RE,
  margin: EM_LIST_RE,
  "margin-left": EM_RE,
  "margin-right": EM_RE,
  "padding-left": EM_RE,
  "border-bottom-width": EM_RE,
  "border-top-width": EM_RE,
  "border-right-width": EM_RE,
  "border-width": EM_RE,
  "border-right-style": BORDER_STYLE_RE,
  "border-style": BORDER_STYLE_RE,
  border: BORDER_RE,
  position: /^relative$/,
  color: COLOR_RE,
  "background-color": COLOR_RE,
  "border-color": COLOR_RE,
});

const SVG_LENGTH_RE = /^(?:-?(?:\d+\.?\d*|\.\d+)(?:em|%)?)$/;
const VIEWBOX_RE = /^-?[\d.]+ -?[\d.]+ [\d.]+ [\d.]+$/;
const PRESERVE_RE = /^(?:none|x(?:Min|Mid|Max)Y(?:Min|Mid|Max)(?: (?:meet|slice))?)$/;
const PATH_D_RE = /^[MmLlHhVvCcSsQqTtAaZz0-9\s.,eE+-]{1,20000}$/;
const MATH_LENGTH_RE =
  /^(?:[+-]?(?:\d+\.?\d*|\.\d+)(?:em|ex|pt|px|mu|%|width|height|depth)?|0|(?:negative)?(?:very)*(?:thin|medium|thick)mathspace|infinity)$/;
const WORD_RE = /^[A-Za-z][A-Za-z0-9 -]{0,63}$/;
const COLUMN_LIST_RE = /^[A-Za-z0-9 .-]{1,512}$/;

type Check = (value: string) => boolean;
const re =
  (pattern: RegExp): Check =>
  (value) =>
    pattern.test(value);
const oneOf =
  (...values: string[]): Check =>
  (value) =>
    values.includes(value);

/** The attributes each element may keep, with the check for its value. `class` and `style` are handled apart. */
const ATTRIBUTES: Record<string, Record<string, Check>> = {
  span: { "aria-hidden": oneOf("true") },
  svg: { width: re(SVG_LENGTH_RE), height: re(SVG_LENGTH_RE), viewBox: re(VIEWBOX_RE), preserveAspectRatio: re(PRESERVE_RE) },
  path: { d: re(PATH_D_RE) },
  line: { x1: re(SVG_LENGTH_RE), x2: re(SVG_LENGTH_RE), y1: re(SVG_LENGTH_RE), y2: re(SVG_LENGTH_RE), "stroke-width": re(SVG_LENGTH_RE) },
  math: { display: oneOf("block", "inline") },
  annotation: { encoding: oneOf("application/x-tex") },
  mi: { mathvariant: re(WORD_RE) },
  mtext: { mathvariant: re(WORD_RE) },
  mn: { mathvariant: re(WORD_RE) },
  mo: {
    fence: oneOf("true", "false"),
    largeop: oneOf("true", "false"),
    stretchy: oneOf("true", "false"),
    separator: oneOf("true", "false"),
    movablelimits: oneOf("true", "false"),
    lspace: re(MATH_LENGTH_RE),
    rspace: re(MATH_LENGTH_RE),
    minsize: re(MATH_LENGTH_RE),
    maxsize: re(MATH_LENGTH_RE),
    mathvariant: re(WORD_RE),
  },
  mstyle: { displaystyle: oneOf("true", "false"), scriptlevel: re(/^[+-]?\d$/), mathcolor: re(COLOR_RE), mathsize: re(MATH_LENGTH_RE) },
  mfrac: { linethickness: re(MATH_LENGTH_RE) },
  mover: { accent: oneOf("true", "false") },
  munder: { accentunder: oneOf("true", "false") },
  munderover: { accent: oneOf("true", "false"), accentunder: oneOf("true", "false") },
  mtable: {
    columnalign: re(COLUMN_LIST_RE),
    rowalign: re(COLUMN_LIST_RE),
    columnlines: re(COLUMN_LIST_RE),
    rowlines: re(COLUMN_LIST_RE),
    columnspacing: re(COLUMN_LIST_RE),
    rowspacing: re(COLUMN_LIST_RE),
    width: re(MATH_LENGTH_RE),
    side: re(WORD_RE),
  },
  mtd: { width: re(MATH_LENGTH_RE), columnalign: re(WORD_RE) },
  mpadded: {
    width: re(MATH_LENGTH_RE),
    height: re(MATH_LENGTH_RE),
    depth: re(MATH_LENGTH_RE),
    lspace: re(MATH_LENGTH_RE),
    voffset: re(MATH_LENGTH_RE),
    mathbackground: re(COLOR_RE),
  },
  mspace: {
    width: re(MATH_LENGTH_RE),
    height: re(MATH_LENGTH_RE),
    depth: re(MATH_LENGTH_RE),
    mathbackground: re(COLOR_RE),
    linebreak: re(WORD_RE),
  },
  menclose: { notation: re(COLUMN_LIST_RE) },
};

/** A `style` value rebuilt from the declarations `MATH_STYLE` allows, or the empty string when none survive. */
export function cleanMathStyle(style: string): string {
  const kept: string[] = [];
  for (const declaration of style.split(";")) {
    const colon = declaration.indexOf(":");
    if (colon < 0) continue;
    const property = declaration.slice(0, colon).trim().toLowerCase();
    const value = declaration.slice(colon + 1).trim();
    const shape = Object.hasOwn(MATH_STYLE, property) ? MATH_STYLE[property] : undefined;
    if (shape && shape.test(value)) kept.push(`${property}:${value}`);
  }
  return kept.join(";");
}

function cleanClass(value: string): string {
  return value
    .split(/\s+/)
    .filter((token) => MATH_CLASSES.has(token))
    .join(" ");
}

/** The namespace an element name belongs to: null for HTML, the empty string for a name that is not allowed. */
function namespaceOf(tag: string): string | null {
  if (HTML_TAGS.has(tag)) return null;
  if (SVG_TAGS.has(tag)) return SVG_NS;
  return MATHML_TAGS.has(tag) ? MATHML_NS : "";
}

/** The closed rebuild of one element and its subtree, or null when the element is not allowed. */
function rebuild(source: Element, doc: Document): Element | null {
  const tag = source.localName;
  const namespace = namespaceOf(tag);
  if (namespace === "") return null;
  // The element must also sit in the namespace its name belongs to.
  if (source.namespaceURI !== (namespace ?? HTML_NS)) return null;
  const out = namespace === null ? doc.createElement(tag) : doc.createElementNS(namespace, tag);
  const allowed = Object.hasOwn(ATTRIBUTES, tag) ? ATTRIBUTES[tag]! : {};
  for (const attribute of Array.from(source.attributes)) {
    const name = attribute.name;
    const value = attribute.value;
    if (name === "class") {
      const cleaned = cleanClass(value);
      if (cleaned) out.setAttribute("class", cleaned);
      continue;
    }
    if (name === "style") {
      // Spans, SVG boxes and a few MathML elements carry a style. Every one goes through the same closed set.
      const cleaned = cleanMathStyle(value);
      if (cleaned) out.setAttribute("style", cleaned);
      continue;
    }
    const check = Object.hasOwn(allowed, name) ? allowed[name] : undefined;
    if (check && check(value)) out.setAttribute(name, value);
  }
  for (const child of Array.from(source.childNodes)) {
    if (child.nodeType === 3) {
      out.appendChild(doc.createTextNode((child as Text).data));
    } else if (child.nodeType === 1) {
      const built = rebuild(child as Element, doc);
      if (built) out.appendChild(built);
    }
  }
  return out;
}

let purifier: ReturnType<typeof DOMPurify> | null = null;

function getPurifier(): ReturnType<typeof DOMPurify> | null {
  if (purifier) return purifier;
  if (typeof window === "undefined") return null;
  const instance = DOMPurify(window);
  if (!instance.isSupported) return null;
  purifier = instance;
  return purifier;
}

const ALLOWED_TAGS = [...HTML_TAGS, ...SVG_TAGS, ...MATHML_TAGS];
const ALLOWED_ATTR = ["class", "style", ...new Set(Object.values(ATTRIBUTES).flatMap((attrs) => Object.keys(attrs)))];

/**
 * The typesetter's markup for one expression as a sanitized DOM node (its
 * single `.katex` or `.katex-display` root), or null if nothing well formed
 * remains or there is no DOM to do it with.
 */
export function sanitizeKatexHtml(markup: string, doc?: Document): Element | null {
  const instance = getPurifier();
  if (!instance) return null;
  const fragment = sanitizeToFragment(instance, markup, {
    ALLOWED_TAGS,
    ALLOWED_ATTR,
    ALLOWED_NAMESPACES: [HTML_NS, SVG_NS, MATHML_NS],
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: true,
  });
  if (!fragment) return null;
  const root = fragment.firstElementChild;
  if (!root || fragment.childElementCount !== 1 || root.localName !== "span") return null;
  return rebuild(root, doc ?? document);
}
