// SPDX-License-Identifier: MIT
/**
 * The host the app gives `@micadocs/editor`, and uses itself for the reading
 * view, so that both ask the same questions and open things the same way.
 *
 * - An address is opened only after the editor package's navigation policy
 *   has passed it, in a new tab that cannot reach back to the app and is not
 *   told where it came from.
 * - Links between documents are answered from the folder, by the format's
 *   own rules.
 * - Images are answered from the folder, as object URLs the page made.
 */
import { safeNavigationUrl, writeToClipboard, type EditorHost } from "@micadocs/editor";
import type { DocImages } from "./doc-images.js";
import type { FolderLinks } from "./folder-links.js";
import { documentAddress } from "./paths.js";

export interface EditorHostParts {
  links: FolderLinks;
  images: DocImages;
  /** The open document's path, or null. */
  path(): string | null;
  /** Open a document of the folder, at a section when one is named. */
  openDocument(path: string, fragment: string | null): void;
}

/**
 * Open a web address in a new tab, with no opener and no referrer. The
 * address is checked here too, whoever calls: only an absolute `http:` or
 * `https:` address opens.
 */
export function openInNewTab(url: string): void {
  const safe = safeNavigationUrl(url);
  if (safe !== null) window.open(safe, "_blank", "noopener,noreferrer");
}

export function appEditorHost(parts: EditorHostParts): EditorHost {
  return {
    openLink: openInNewTab,
    // The app never leaves its page, where unsaved text may be: an address it is asked to go to opens beside it.
    writeClipboard: writeToClipboard,
    links(link) {
      const from = parts.path();
      return from === null ? null : parts.links.resolve(from, link);
    },
    images: parts.images.lookup,
    // The app shows one document at a time, so a request for a new tab opens in place too.
    openDocument(docId, fragment) {
      parts.openDocument(docId, fragment);
    },
    documentUrl() {
      const path = parts.path();
      return path === null ? null : documentAddress(path);
    },
  };
}
