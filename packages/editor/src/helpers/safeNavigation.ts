// SPDX-License-Identifier: MIT
/**
 * The gate in front of every address the editor opens: a link written in a
 * document.
 *
 * This is a security control. A `javascript:` address that reaches the
 * page's location, or a window it opens, runs as script in the page's own
 * origin. No other check can be relied on to stop it, so nothing opens such
 * an address without passing through here first.
 *
 * The check parses the address with `new URL()` and reads `protocol` from
 * the result. It never tests the raw string for a prefix: the URL parser
 * drops tabs, line breaks and leading white space before it reads the
 * scheme, so `"java\tscript:"` is `javascript:` to a browser, and a prefix
 * test would let it through.
 *
 * There is one policy, `"link"`: `https:` or `http:` on any host, since a
 * link in a document may point at a plain-http site. Every other scheme is
 * refused, and so is anything that is not an absolute address.
 */
import type { EditorHost } from "../host.js";

/**
 * The address in its parsed, normalized form when it may be opened, and null
 * otherwise.
 *
 * Only an absolute address passes. It is parsed with no base, so a relative
 * path or a protocol-relative `//host` does not parse and is refused.
 */
export function safeNavigationUrl(raw: unknown): string | null {
  if (typeof raw !== "string" || raw === "") {
    return null;
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol === "https:" || url.protocol === "http:") {
    return url.href;
  }
  return null;
}

/**
 * Open `raw` for the reader if it may be opened, through the host. The host
 * is handed the normalized address, and is not called at all for a refused
 * one. Returns whether it opened.
 */
export function openSafeUrl(host: Pick<EditorHost, "openLink">, raw: unknown): boolean {
  const safe = safeNavigationUrl(raw);
  if (safe === null) {
    return false;
  }
  host.openLink(safe);
  return true;
}
