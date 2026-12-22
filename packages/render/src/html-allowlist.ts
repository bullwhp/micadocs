// SPDX-License-Identifier: MIT
/**
 * The small set of raw HTML a document may use when a render opts in
 * (`allowHtml`).
 *
 * - Tags: `br div span p u sup sub hr` (`ALLOWED_TAGS`).
 * - One attribute, `style`, and in it only the properties in `STYLE_VALUES`,
 *   each with a closed set of values or a bounded length. Anything else, such
 *   as `url(...)`, `expression(...)`, an escape or `!important`, is dropped.
 *
 * Two layers, and neither is a regular expression over HTML:
 *
 * 1. A sanitizing parser reads the fragment and drops every other tag
 *    (keeping its text), every other attribute, every comment, and `script`
 *    and `style` with their contents. A hook rewrites each `style` through
 *    `cleanStyle`, or drops it.
 * 2. A closed emitter (`nodesHtml`) walks the sanitized nodes and writes the
 *    eight tags itself: every text node escaped, every `style` this module's
 *    own canonical string, nothing else. The sanitizer's markup, like the
 *    document's, is never passed on.
 *
 * This needs a DOM. Where there is no `window`, every function that needs
 * one answers null and the renderer escapes raw HTML as text.
 */
import DOMPurify from "dompurify";
import type { DOMPurify as Purifier } from "dompurify";
import { escapeHtml } from "./html.js";
import { sanitizeToFragment } from "./trusted.js";

export const ALLOWED_TAGS = ["br", "div", "span", "p", "u", "sup", "sub", "hr"] as const;
const ALLOWED = new Set<string>(ALLOWED_TAGS);
export const BLOCK_TAGS: ReadonlySet<string> = new Set(["div", "p"]);
export const VOID_TAGS: ReadonlySet<string> = new Set(["br", "hr"]);
/** Dropped together with their contents: their text is code, never something to show. */
export const CONTENT_DROPPED_TAGS: ReadonlySet<string> = new Set(["script", "style"]);

const PAGE_BREAK = new Set(["always", "auto", "avoid", "left", "right"]);
const BREAK = new Set(["page", "always", "auto", "avoid", "avoid-page", "left", "right"]);
const LENGTH = "length";
const WEIGHTS = ["normal", "bold", "bolder", "lighter", ...Array.from({ length: 9 }, (_, i) => String((i + 1) * 100))];

/** Each allowed property with its closed set of values, or `"length"` for a bounded length. */
export const STYLE_VALUES: Readonly<Record<string, ReadonlySet<string> | typeof LENGTH>> = {
  "page-break-before": PAGE_BREAK,
  "page-break-after": PAGE_BREAK,
  "break-before": BREAK,
  "break-after": BREAK,
  "break-inside": new Set(["auto", "avoid", "avoid-page"]),
  "text-align": new Set(["left", "right", "center", "justify", "start", "end"]),
  "margin-top": LENGTH,
  "margin-bottom": LENGTH,
  height: LENGTH,
  "font-weight": new Set(WEIGHTS),
  "text-decoration": new Set(["none", "underline", "line-through", "underline line-through", "line-through underline"]),
};

/** Points per unit, with `em` and `rem` taken as 12 pt. */
const POINTS: Record<string, number> = { pt: 1, px: 0.75, in: 72, cm: 72 / 2.54, mm: 72 / 25.4, em: 12, rem: 12 };
/** The longest length allowed: eleven inches, one sheet. */
export const MAX_LENGTH_POINTS = 11 * 72;
/** A number and a unit, or a bare zero. Anchored, so it accepts only digits, a dot and a unit name. */
const LENGTH_RE = /^(?:0|(\d{1,4}(?:\.\d{1,3})?|\.\d{1,3})(pt|px|in|cm|mm|em|rem))$/;
const FORCED = new Set(["always", "page", "left", "right"]);

/** A validated length in points, or null when it is not a length or is over the cap. */
export function lengthPoints(value: string): number | null {
  const match = LENGTH_RE.exec(value);
  if (!match) return null;
  if (value === "0") return 0;
  const points = Number(match[1]) * POINTS[match[2]!]!;
  return points <= MAX_LENGTH_POINTS ? points : null;
}

function valid(prop: string, value: string): boolean {
  const allowed = Object.hasOwn(STYLE_VALUES, prop) ? STYLE_VALUES[prop] : undefined;
  if (!allowed) return false;
  return allowed === LENGTH ? lengthPoints(value) !== null : allowed.has(value);
}

/** The allowed declarations of a `style` value that carry an allowed value. The last one wins. */
export function parseStyle(raw: string | null | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const declaration of (raw ?? "").split(";")) {
    const colon = declaration.indexOf(":");
    if (colon < 0) continue;
    const prop = declaration.slice(0, colon).trim().toLowerCase();
    const value = declaration
      .slice(colon + 1)
      .trim()
      .toLowerCase()
      .split(/\s+/)
      .join(" ");
    if (valid(prop, value)) out[prop] = value;
  }
  return out;
}

/** `parseStyle`'s declarations as one canonical `style` value, or the empty string when none survive. */
export function cleanStyle(raw: string | null | undefined): string {
  return Object.entries(parseStyle(raw))
    .map(([prop, value]) => `${prop}: ${value}`)
    .join("; ");
}

/** Whether a style forces a page break before its element. */
export function forcedBreakBefore(style: Record<string, string>): boolean {
  return FORCED.has(style["page-break-before"] ?? "") || FORCED.has(style["break-before"] ?? "");
}

/** Whether a style forces a page break after its element. */
export function forcedBreakAfter(style: Record<string, string>): boolean {
  return FORCED.has(style["page-break-after"] ?? "") || FORCED.has(style["break-after"] ?? "");
}

/** Elements whose contents are dropped with them. */
const FORBID_CONTENTS = [
  ...CONTENT_DROPPED_TAGS,
  "template",
  "noscript",
  "iframe",
  "object",
  "embed",
  "svg",
  "math",
  "title",
  "textarea",
  "xmp",
  "noembed",
  "noframes",
  "plaintext",
];

let purifier: Purifier | null = null;

function getPurifier(): Purifier | null {
  if (typeof window === "undefined") return null;
  if (!purifier) {
    // An instance of this module's own, so the hook below reaches no other caller.
    const instance = DOMPurify(window);
    // A DOM the sanitizer cannot work in would get its input handed back unchanged: treated as no DOM at all.
    if (!instance.isSupported) return null;
    instance.addHook("uponSanitizeAttribute", (_node, data) => {
      if (data.attrName !== "style") return;
      const cleaned = cleanStyle(data.attrValue);
      if (cleaned) data.attrValue = cleaned;
      else data.keepAttr = false;
    });
    purifier = instance;
  }
  return purifier;
}

/** `fragment` sanitized under this module's allowlist, as a DOM fragment, or null without a DOM. */
export function sanitizeFragment(fragment: string): DocumentFragment | null {
  const instance = getPurifier();
  if (!instance) return null;
  return sanitizeToFragment(instance, fragment, {
    ALLOWED_TAGS: [...ALLOWED_TAGS],
    ALLOWED_ATTR: ["style"],
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false,
    FORBID_CONTENTS,
  });
}

/**
 * One HTML block of a collapsible section: an opener (`<details>` plus at
 * most one `<summary>...</summary>`), a closer (`</details>`), or a whole
 * `<details>...</details>` in one block.
 *
 * `summary` and `body` are sanitized nodes, to be written back only by the
 * closed emitter. `open` is whether the attribute is present, the only thing
 * read off either tag: a handler, a style or anything else is gone.
 */
export interface DetailsBlock {
  kind: "open" | "close" | "whole";
  open: boolean;
  summary: Node[] | null;
  body: Node[];
}

// One closing tag on its own, anchored.
const CLOSE_DETAILS_RE = /^<\/details\s*>$/i;
const ENDS_WITH_CLOSE_DETAILS_RE = /<\/details\s*>$/i;

/** Whether an HTML block's text could open or close a section at all: a cheap look before sanitizing. */
export function mayBeDetailsBlock(raw: string): boolean {
  const probed = probeTag(raw.trim());
  return probed?.tag === "details";
}

/**
 * An HTML block read as part of a collapsible section, or null, in which
 * case it is an ordinary block under the allowlist. The block is sanitized
 * with `details` and `summary` added to the allowlist for this one read, and
 * nothing this returns is markup.
 */
export function readDetailsBlock(raw: string): DetailsBlock | null {
  const trimmed = raw.trim();
  if (CLOSE_DETAILS_RE.test(trimmed)) {
    return { kind: "close", open: false, summary: null, body: [] };
  }
  const probed = probeTag(trimmed);
  if (probed?.kind !== "open" || probed.tag !== "details") return null;
  const instance = getPurifier();
  if (!instance) return null;
  const dom = sanitizeToFragment(instance, trimmed, {
    ALLOWED_TAGS: [...ALLOWED_TAGS, "details", "summary"],
    ALLOWED_ATTR: ["style", "open"],
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false,
    FORBID_CONTENTS,
  });
  if (!dom) return null;
  const top = Array.from(dom.childNodes).filter((node) => !(node.nodeType === 3 && !(node.textContent ?? "").trim()));
  const details = top[0];
  if (top.length !== 1 || details?.nodeType !== 1 || (details as Element).tagName.toLowerCase() !== "details") {
    return null;
  }
  let summary: Node[] | null = null;
  const body: Node[] = [];
  for (const child of Array.from(details.childNodes)) {
    const isSummary = child.nodeType === 1 && (child as Element).tagName.toLowerCase() === "summary";
    if (isSummary && summary === null && !body.some((node) => (node.textContent ?? "").trim())) {
      summary = Array.from(child.childNodes);
    } else {
      body.push(child);
    }
  }
  return {
    kind: ENDS_WITH_CLOSE_DETAILS_RE.test(trimmed) ? "whole" : "open",
    open: (details as Element).hasAttribute("open"),
    summary,
    body,
  };
}

/** The canonical open tag for one allowed element: its name and this module's own `style`, nothing else. */
export function openTag(tag: string, style: Record<string, string>): string {
  const css = Object.entries(style)
    .map(([prop, value]) => `${prop}: ${value}`)
    .join("; ");
  return `<${tag}${css ? ` style="${escapeHtml(css)}"` : ""}>`;
}

/** A sanitized element read back through the allowlist as `[tag, style]`, or null for anything else. */
export function readElement(node: Node): [string, Record<string, string>] | null {
  if (node.nodeType !== 1) return null;
  const el = node as Element;
  const tag = el.tagName.toLowerCase();
  return ALLOWED.has(tag) ? [tag, parseStyle(el.getAttribute("style"))] : null;
}

/**
 * The closed emitter: sanitized nodes written back as HTML. Only the eight
 * tags, only this module's canonical `style`, every text node escaped.
 */
export function nodesHtml(nodes: Iterable<Node>): string {
  let out = "";
  for (const node of nodes) {
    if (node.nodeType === 3) {
      out += escapeHtml(node.textContent ?? "");
      continue;
    }
    const read = readElement(node);
    if (!read) {
      // The sanitizer leaves no such node, but the emitter stays total: its text, escaped.
      out += escapeHtml(node.textContent ?? "");
      continue;
    }
    const [tag, style] = read;
    out += VOID_TAGS.has(tag) ? openTag(tag, style) : `${openTag(tag, style)}${nodesHtml(Array.from(node.childNodes))}</${tag}>`;
  }
  return out;
}

/** `fragment` sanitized and written back by the closed emitter, or null without a DOM. */
export function sanitizeHtml(fragment: string): string | null {
  const dom = sanitizeFragment(fragment);
  return dom ? nodesHtml(Array.from(dom.childNodes)) : null;
}

/** What one raw tag is: opening or closing, and its lower-cased name. Nothing about its attributes. */
export function probeTag(raw: string): { kind: "open" | "close"; tag: string } | null {
  const match = /^<(\/?)([A-Za-z][A-Za-z0-9-]*)/.exec(raw);
  return match ? { kind: match[1] ? "close" : "open", tag: match[2]!.toLowerCase() } : null;
}

/**
 * One raw inline tag as `{form, tag, style}`, or null to drop it. An opening
 * tag is sanitized on its own and read back by `readElement`. A closing tag
 * carries no attributes, so it is only checked against the list.
 */
export function tagToken(raw: string): { form: "open" | "close" | "void"; tag: string; style: Record<string, string> } | null {
  const probed = probeTag(raw);
  if (!probed || !ALLOWED.has(probed.tag)) return null;
  if (probed.kind === "close") return { form: "close", tag: probed.tag, style: {} };
  const dom = sanitizeFragment(raw);
  const element = dom ? Array.from(dom.childNodes).find((node) => node.nodeType === 1) : undefined;
  const read = element ? readElement(element) : null;
  if (!read || read[0] !== probed.tag) return null;
  return { form: VOID_TAGS.has(read[0]) ? "void" : "open", tag: read[0], style: read[1] };
}
