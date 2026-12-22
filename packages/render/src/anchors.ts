// SPDX-License-Identifier: MIT
/**
 * What becomes of the format's comment and suggestion markers before a
 * document is parsed.
 *
 * A marker is an HTML comment, so left in place it would either be hidden
 * (losing where a thread is anchored) or, at the start of a line, open an
 * HTML block that swallows the line. A render therefore either strips every
 * marker (`@micadocs/core`'s `markers.strip`) or swaps each paired marker
 * for a placeholder: a run of plain text that survives parsing and escaping
 * unchanged. A host finds the placeholders in the rendered text and turns
 * them into its own elements once the HTML is in a page, so no attribute the
 * renderer writes ever carries anything read from a marker.
 *
 * A placeholder is text, and a document is text too, so a placeholder has
 * to be something no document can spell. Each one therefore carries a key:
 * random, made for one render after the document was written, and handed
 * to the host beside the HTML. A view looks for placeholders with that key
 * alone (`anchorPlaceholderPattern`). A run that an author typed to look
 * like a placeholder cannot hold the key, whichever way it reaches the page
 * (as written, through an escape, a character reference or a typesetter),
 * so it stays the text it is.
 *
 * Markers are found and paired by `@micadocs/core`. A guard written before a
 * marker goes with it.
 */
import { markers } from "@micadocs/core";

/** A marker's kind: a comment anchor, a suggested insertion or a suggested deletion. */
export type AnchorKind = "c" | "s+" | "s-";

/** Delimits a placeholder: a control-picture glyph a document is unlikely to hold. */
export const ANCHOR_PLACEHOLDER_DELIMITER = "␞";

const KIND_CODES: Record<AnchorKind, string> = { c: "c", "s+": "si", "s-": "sd" };
const KINDS_BY_CODE: Record<string, AnchorKind> = { c: "c", si: "s+", sd: "s-" };

const KEY_BYTES = 16;
const KEY_RE = /^[0-9a-f]{32}$/;

/** True if `value` is a placeholder key: 32 lowercase hexadecimal digits. */
export function isAnchorKey(value: unknown): value is string {
  return typeof value === "string" && KEY_RE.test(value);
}

function checkKey(key: string): void {
  if (!isAnchorKey(key)) throw new TypeError("a placeholder key is 32 lowercase hexadecimal digits: use mintAnchorKey()");
}

/**
 * A new placeholder key: 128 bits from the platform's cryptographic
 * generator, as hexadecimal digits. There is no weaker fallback. Without
 * that generator this throws, because a key that can be guessed protects
 * nothing.
 */
export function mintAnchorKey(): string {
  const bytes = new Uint8Array(KEY_BYTES);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * A new key that `text` does not hold. A random key is not in a document
 * written before it was made, and this makes sure of it whatever the
 * generator returned.
 */
function mintKeyOutside(text: string): string {
  for (let attempt = 0; attempt < 8; attempt++) {
    const key = mintAnchorKey();
    if (!text.includes(key)) return key;
  }
  throw new Error("no placeholder key could be made that the document does not already hold");
}

/**
 * A pattern matching each placeholder written with `key` in rendered text.
 * Global, and a new object every call. Groups: the kind code, the edge (`o`
 * for open, `x` for close) and the token.
 */
export function anchorPlaceholderPattern(key: string): RegExp {
  checkKey(key);
  return new RegExp(`${ANCHOR_PLACEHOLDER_DELIMITER}mica-anchor:${key}:(c|si|sd):(o|x):([A-Za-z0-9_-]{6,32})${ANCHOR_PLACEHOLDER_DELIMITER}`, "g");
}

/** The placeholder for one edge of a marker pair, under `key`. */
export function anchorPlaceholder(key: string, kind: AnchorKind, edge: "open" | "close", token: string): string {
  checkKey(key);
  return `${ANCHOR_PLACEHOLDER_DELIMITER}mica-anchor:${key}:${KIND_CODES[kind]}:${edge === "open" ? "o" : "x"}:${token}${ANCHOR_PLACEHOLDER_DELIMITER}`;
}

/** One decoded placeholder. */
export interface AnchorPlaceholder {
  kind: AnchorKind;
  edge: "open" | "close";
  token: string;
}

/** Decode the groups of one `anchorPlaceholderPattern` match, or null when they name no marker. */
export function parseAnchorPlaceholder(kindCode: string, edgeCode: string, token: string): AnchorPlaceholder | null {
  const kind = Object.hasOwn(KINDS_BY_CODE, kindCode) ? KINDS_BY_CODE[kindCode] : undefined;
  if (!kind || !markers.isToken(token)) return null;
  return { kind, edge: edgeCode === "o" ? "open" : "close", token };
}

/** `text` with every marker removed and all the text between markers kept. */
export function stripMarkers(text: string): string {
  return markers.strip(text);
}

/** `text` with each paired marker's two edges replaced by what `stand` gives for them, and every orphan removed. */
function replaceMarkers(text: string, stand: (kind: AnchorKind, edge: "open" | "close", token: string) => string): string {
  if (!markers.hasMarkerShape(text)) return text;
  const { segments, orphans } = markers.scan(text);
  const edits: { from: number; to: number; insert: string }[] = [];
  for (const segment of segments) {
    edits.push({ from: segment.start, to: segment.innerStart, insert: stand(segment.kind, "open", segment.token) });
    edits.push({ from: segment.innerEnd, to: segment.end, insert: stand(segment.kind, "close", segment.token) });
  }
  for (const orphan of orphans) {
    edits.push({ from: orphan.start, to: orphan.end, insert: "" });
  }
  edits.sort((a, b) => a.from - b.from);
  let out = "";
  let cursor = 0;
  for (const edit of edits) {
    out += text.slice(cursor, edit.from) + edit.insert;
    cursor = edit.to;
  }
  return out + text.slice(cursor);
}

/**
 * `text` with every paired marker replaced by its placeholder under `key`
 * and every orphan removed. No marker holds a line break, so the result has
 * the same number of lines as `text` and a line number in one names the same
 * line in the other.
 *
 * `key` must be one `text` does not hold, made after `text` was written:
 * `renderMarkdown` makes its own. The result is text for a view to search,
 * not Markdown to parse: a token may hold `_`, which a parser can read as
 * emphasis. `renderMarkdown` parses with `stagedMarkers` instead.
 */
export function placeholderMarkers(text: string, key: string): string {
  checkKey(key);
  return replaceMarkers(text, (kind, edge, token) => anchorPlaceholder(key, kind, edge, token));
}

/** A document made ready for a render that keeps its markers as placeholders. */
export interface StagedMarkers {
  /** The key of this render's placeholders. */
  key: string;
  /** The text to parse: each paired marker's edge is a numbered stand-in, and every orphan is gone. */
  text: string;
  /** The rendered HTML with every stand-in replaced by its placeholder. */
  settle(html: string): string;
}

/**
 * Make `text` ready to be parsed with its markers kept, under a new key.
 *
 * In the text to parse, an edge is not yet its placeholder but a stand-in:
 * the delimiter, the key and a number, with nothing a Markdown parser reads
 * as syntax. A token can hold `_` and `-`, and `_abc_` written into the
 * source would be read as emphasis and its placeholder broken in two.
 * `settle` puts the placeholder where each stand-in ended up. It matches the
 * key, so it changes nothing an author wrote, and what it writes is the
 * fixed words of a placeholder and a token the format library accepted.
 */
export function stagedMarkers(text: string): StagedMarkers {
  const key = mintKeyOutside(text);
  const placeholders: string[] = [];
  const stand = (kind: AnchorKind, edge: "open" | "close", token: string): string => {
    placeholders.push(anchorPlaceholder(key, kind, edge, token));
    return `${ANCHOR_PLACEHOLDER_DELIMITER}mica-anchor:${key}:${placeholders.length - 1}${ANCHOR_PLACEHOLDER_DELIMITER}`;
  };
  const staged = replaceMarkers(text, stand);
  const standIn = new RegExp(`${ANCHOR_PLACEHOLDER_DELIMITER}mica-anchor:${key}:(\\d+)${ANCHOR_PLACEHOLDER_DELIMITER}`, "g");
  return {
    key,
    text: staged,
    settle: (html) => (placeholders.length ? html.replace(standIn, (_match, index: string) => placeholders[Number(index)] ?? "") : html),
  };
}

/**
 * Anything spelled like a marker, with its guard when it has one, whether or
 * not it pairs. Groups: `/` for a close marker, the kind as spelled (both
 * suggestion kinds close as `s`), the token. Global: copy it before use.
 */
export const MARKER_SHAPE_RE = new RegExp(
  `(?:${markers.GUARD}|${markers.GUARD_CHAR})?<!--(\\/?)mica:(c|s\\+|s-|s):([A-Za-z0-9_-]{6,32})-->`,
  "g",
);
