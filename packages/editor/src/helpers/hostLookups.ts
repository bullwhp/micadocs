// SPDX-License-Identifier: MIT
/**
 * Asking the host about a document's links and images.
 *
 * The editor never decides where a link between documents leads or where an
 * image loads from. It finds the link or the image in the text, in the
 * format's own terms (`links.findLinks` of `@micadocs/core`), and asks the
 * host through the two lookups a rendered view uses too.
 */
import { syntaxTree } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";
import type { SyntaxNode } from "@lezer/common";
import { links, type LinkRef, type LinkResolution } from "@micadocs/core";
import { isSafeImageSrc } from "@micadocs/render";
import type { EditorHost } from "../host.js";

/** The one link `@micadocs/core` reads `source` as, when the link is all of `source`. */
function soleLink(source: string): LinkRef | null {
  const found = links.findLinks(source);
  const link = found.length === 1 ? found[0] : undefined;
  return link && link.start === 0 && link.end === source.length ? link : null;
}

/**
 * The link a `Link` node with a destination is, in the format's terms: its
 * kind, and the key a host's answers are filed under. Null when the node's
 * text does not read as one link. `start` and `end` in the result are
 * offsets in the link's own text, not in the document.
 */
export function inlineLinkRef(state: EditorState, node: SyntaxNode): LinkRef | null {
  return soleLink(state.doc.sliceString(node.from, node.to));
}

/**
 * The wiki link around a `Link` node, or null.
 *
 * The parser reads `[[Name]]` as a shortcut link over `[Name]` and leaves
 * the outer brackets as text, so the wiki link starts one character before
 * the node and ends one after. An outer bracket that is escaped (`\[[Name]]`)
 * is not one.
 */
export function wikiLinkRef(state: EditorState, node: SyntaxNode): LinkRef | null {
  if (node.getChildren("LinkMark").length !== 2 || node.getChild("URL") || node.getChild("LinkLabel")) {
    return null;
  }
  const from = node.from - 1;
  const to = node.to + 1;
  if (from < 0 || to > state.doc.length) {
    return null;
  }
  const raw = state.doc.sliceString(from, to);
  if (!raw.startsWith("[[") || !raw.endsWith("]]") || syntaxTree(state).resolveInner(from, 1).name === "Escape") {
    return null;
  }
  const link = soleLink(raw);
  return link && link.kind === "wiki" && link.key !== null ? link : null;
}

/** The host's answer for a link, or undefined when it has none. */
export function linkAnswer(host: Pick<EditorHost, "links">, link: LinkRef): LinkResolution | undefined {
  const lookup = host.links;
  if (!lookup || link.key === null) {
    return undefined;
  }
  return (typeof lookup === "function" ? lookup(link) : lookup.get(link.key)) ?? undefined;
}

/**
 * Whether an image destination is a path relative to the document: not
 * empty, with no scheme, not starting at the site's root or at another
 * host, not a fragment or a query alone, and free of backslashes, control
 * characters and white space at either end.
 */
export function isRelativeImagePath(src: string): boolean {
  if (src === "" || src !== src.trim()) {
    return false;
  }
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(src) || /^[/#?]/.test(src) || /[\\\u0000-\u001f\u007f]/.test(src)) {
    return false;
  }
  return true;
}

/** An image destination as the host is asked about it: angle brackets removed. */
export function imageDestination(raw: string): string {
  return raw.startsWith("<") && raw.endsWith(">") ? raw.slice(1, -1) : raw;
}

/**
 * The address to show the image at relative path `src` from, or null. The
 * host's answer is used only if it passes the renderer's check of what may
 * reach an image's `src`.
 */
export function imageAddress(host: Pick<EditorHost, "images">, src: string): string | null {
  const lookup = host.images;
  if (!lookup || !isRelativeImagePath(src)) {
    return null;
  }
  const answer = typeof lookup === "function" ? lookup(src) : lookup.get(src);
  return isSafeImageSrc(answer) ? answer : null;
}
