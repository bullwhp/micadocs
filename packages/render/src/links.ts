// SPDX-License-Identifier: MIT
/**
 * Links and images are the host's to resolve. This module holds the
 * interfaces a host answers through, the fixed text an unresolved link
 * carries, and the checks every address passes before it is written into an
 * `href` or a `src`.
 *
 * The renderer never builds an address from what an author wrote, with two
 * exceptions that are checked against anchored patterns: an `http` or
 * `https` link, and a same-document `#section`. Everything else is the
 * host's answer about a link `@micadocs/core` found, and that answer is
 * checked too.
 */
import { links, markers, type LinkRef, type LinkResolution } from "@micadocs/core";

/**
 * How a host answers for the links of one document: a function called with
 * each relative path link and wiki link (`@micadocs/core`'s `LinkRef`), or
 * answers made ahead of time in a map keyed by `LinkRef.key`. A link with no
 * answer (`undefined`, `null`, or missing from the map) is drawn as the
 * render's `linksPending` state says.
 *
 * `links.resolveLink` from `@micadocs/core` has this shape once a tree is
 * bound to it.
 */
export type LinkLookup = ReadonlyMap<string, LinkResolution> | ((link: LinkRef) => LinkResolution | null | undefined);

/**
 * The address that opens document `docId` at `fragment`, or null for none.
 * The answer is checked with `isSafeHostUrl` before it is written.
 */
export type DocHref = (docId: string, fragment: string | null) => string | null | undefined;

/**
 * The address to load an image from, given its destination as written (angle
 * brackets removed), or null to show its alt text. A map answers the same
 * question ahead of time. The answer is checked with `isSafeImageSrc` before
 * it is written.
 */
export type ImageLookup = ReadonlyMap<string, string> | ((src: string) => string | null | undefined);

/** The fixed text a link carries when it is not an ordinary link. Never anything from the document. */
export const LINK_TITLES = Object.freeze({
  broken: "No document found for this link",
  ambiguous: "Several documents have this name",
  outside: "This link points outside the folder",
  sectionUnknown: "Section not found",
  pending: "Finding this document…",
  unchecked: "This link could not be checked yet",
  needsHost: "This link opens only in the app it was written in",
} as const);

/** Only `http` and `https` addresses an author writes become a real `href`. */
export const SAFE_HREF_RE = /^https?:\/\//;

/**
 * A same-document section link, `#install` or `#install/code-2`. Anchored at
 * both ends to the characters a section fragment can hold (letters, marks,
 * numbers, connectors, `-`, the code separator `/`, and `%` for a
 * percent-encoded one), so it can name no scheme, carry no white space or
 * quote, and reach nothing beyond the page.
 */
export const SAFE_FRAGMENT_HREF_RE = /^#[\p{L}\p{M}\p{N}\p{Pc}\-/%]{1,256}$/u;

/** A fragment without its `#`, under the same rule. */
const SAFE_FRAGMENT_RE = /^[\p{L}\p{M}\p{N}\p{Pc}\-/%]{1,256}$/u;

/**
 * An address with no scheme and no host: a path or fragment in the page's
 * own site. It may not start with a scheme or with `//`, and may hold only
 * letters, digits and the punctuation a path, query or fragment uses, so no
 * white space, quote, angle bracket, backslash or control character.
 */
const LOCAL_REFERENCE_RE = /^(?![A-Za-z][A-Za-z0-9+.-]*:)(?!\/\/)[\p{L}\p{M}\p{N}\-._~!$&'()*+,;=:@%/?#[\]]{1,4096}$/u;

/** Characters no absolute address may hold: controls, space, a double quote, angle brackets, a backslash. */
const UNSAFE_URL_CHARS_RE = /[\u0000-\u0020\u007f"<>\\]/;

const BLOB_RE = /^blob:[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]{1,2048}$/;
const RASTER_DATA_RE = /^data:image\/(?:png|jpeg|gif|webp|avif);base64,[A-Za-z0-9+/]+={0,2}$/;

/** A fragment a host returned, or null when it is not one the renderer will write. */
export function safeFragment(fragment: string | null | undefined): string | null {
  return typeof fragment === "string" && SAFE_FRAGMENT_RE.test(fragment) ? fragment : null;
}

/** Whether an address a host built may be written as an `href`: `http`, `https`, or a local reference. */
export function isSafeHostUrl(url: unknown): url is string {
  return typeof url === "string" && (SAFE_HREF_RE.test(url) ? !UNSAFE_URL_CHARS_RE.test(url) : LOCAL_REFERENCE_RE.test(url));
}

/**
 * Whether an address a host built may be written as an image `src`: what
 * `isSafeHostUrl` allows, a `blob:` address, or a base64 `data:` address of a
 * raster image type. Never a script scheme, and never an SVG in a `data:`
 * address.
 */
export function isSafeImageSrc(url: unknown): url is string {
  return isSafeHostUrl(url) || (typeof url === "string" && (BLOB_RE.test(url) || RASTER_DATA_RE.test(url)));
}

/**
 * A link's or an image's destination as written, without the angle brackets
 * it may be written in: `<https://example.com/a b>` is `https://example.com/a b`.
 * The brackets are syntax, as the parentheses around them are, and no part
 * of the address. Nothing else is changed, and the answer is checked like
 * any other destination before it is written anywhere.
 */
export function bareDestination(written: string): string {
  return written.startsWith("<") && written.endsWith(">") ? written.slice(1, -1) : written;
}

/** Whether a link destination as written is a host id link (`mica://doc/<id>`), angle brackets allowed. */
export function isHostIdLink(destination: string): boolean {
  return bareDestination(destination).startsWith(links.HOST_LINK_PREFIX);
}

/** The text a wiki link shows: its alias when it has one, else its target as written. */
export function wikiLinkLabel(raw: string): string {
  const inner = raw.startsWith("[[") && raw.endsWith("]]") ? raw.slice(2, -2) : raw;
  const bar = inner.indexOf("|");
  if (bar < 0) return inner;
  const alias = inner.slice(bar + 1);
  if (alias.trim()) return alias;
  const target = inner.slice(0, bar);
  // In a table the pipe is written `\|`.
  return target.endsWith("\\") ? target.slice(0, -1) : target;
}

/** Every link `@micadocs/core` finds in `source`, by the offset it starts at. */
export function linksByStart(source: string): Map<number, LinkRef> {
  const found = new Map<number, LinkRef>();
  for (const link of links.findLinks(source)) found.set(link.start, link);
  return found;
}

/**
 * The 1-based source line of the section a fragment names, or null when the
 * document has no such section. Sections and their fragments are
 * `@micadocs/core`'s (`links.sections`): headings, and fenced code blocks.
 *
 * A render with `lineAttribute` writes each block's source lines as
 * `data-md-line`, so a host can follow a `#section` link by finding the
 * block that starts on this line. The renderer writes no `id`.
 */
export function sectionLine(markdown: string, fragment: string): number | null {
  let wanted = fragment.startsWith("#") ? fragment.slice(1) : fragment;
  try {
    wanted = decodeURIComponent(wanted);
  } catch {
    // Not percent-encoded text: compared as written.
  }
  if (wanted === "") return null;
  const found = links.sections(markers.strip(markdown));
  const exact = found.find((section) => section.fragment === wanted);
  const match = exact ?? found.find((section) => section.fragment.toLowerCase() === wanted.toLowerCase());
  return match ? match.line : null;
}

/**
 * The document link an event landed on, or null: the id and fragment the
 * renderer wrote on a resolved link, read from the nearest
 * `.doc-chip-reading`. For a host's click handler.
 *
 * Only an HTML `<a>` counts, which is what the renderer writes. A rendered
 * view can also hold a drawing, and an element in a drawing can carry the
 * same class: it is SVG, and it is no link.
 */
export function docLinkTarget(target: Element | null): { docId: string; fragment: string | null } | null {
  const anchor = target?.closest(".doc-chip-reading");
  if (!anchor || anchor.localName !== "a" || anchor.namespaceURI !== "http://www.w3.org/1999/xhtml") return null;
  const docId = anchor.getAttribute("data-doc-id");
  if (!docId) return null;
  return { docId, fragment: anchor.getAttribute("data-doc-fragment") };
}
