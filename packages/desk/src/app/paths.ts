// SPDX-License-Identifier: MIT
/** Paths in the folder, as the tree and the storage name them: relative to the root, with `/` between names. */
import { threads } from "@micadocs/core";

/** The folder part of a tree path; the empty string for a file in the root. */
export function dirOf(p: string): string {
  const i = p.lastIndexOf("/");
  return i < 0 ? "" : p.slice(0, i);
}

/**
 * A destination written in the document at `from`, as a tree path. Null when
 * it has a scheme or a host, is empty, does not decode, or leaves the folder.
 * A fragment is dropped; a leading `/` starts at the folder's root.
 */
export function folderPath(from: string, href: string): string | null {
  if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith("//")) return null;
  let target = href.split("#")[0] ?? "";
  if (target === "") return null;
  try {
    target = decodeURIComponent(target);
  } catch {
    return null;
  }
  const joined = target.startsWith("/") ? target.slice(1) : dirOf(from) === "" ? target : `${dirOf(from)}/${target}`;
  try {
    return threads.normalizePath(joined);
  } catch {
    return null;
  }
}

/**
 * A document's address inside the folder: its path from the root, each name
 * percent-encoded, with a leading `/`. Written as a link's destination it
 * leads to the document from any document of the folder.
 */
export function documentAddress(path: string): string {
  // Brackets are legal in an address but would end a Markdown link's destination early.
  const name = (part: string): string => encodeURIComponent(part).replace(/[()]/g, (c) => `%${c.charCodeAt(0).toString(16)}`);
  return `/${path.split("/").map(name).join("/")}`;
}
