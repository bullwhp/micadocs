// SPDX-License-Identifier: MIT
/**
 * The host for an ordinary web page: links open in a new tab, navigation
 * replaces the page, and copies go to the browser's clipboard.
 */
import { writeToClipboard } from "./helpers/clipboardWrite.js";
import { safeNavigationUrl } from "./helpers/safeNavigation.js";
import type { EditorHost } from "./host.js";

export const browserHost: EditorHost = {
  /**
   * A new tab. `noopener` keeps the opened page from reaching back into this
   * one, and `noreferrer` keeps this page's address out of what the
   * destination is told.
   *
   * The editor only ever passes an address its navigation policy allowed.
   * The address is checked here again all the same, so nothing that calls
   * this host directly can open a `javascript:` or other non-web address.
   */
  openLink(url) {
    const safe = safeNavigationUrl(url);
    if (safe !== null) {
      window.open(safe, "_blank", "noopener,noreferrer");
    }
  },
  writeClipboard: writeToClipboard,
};
