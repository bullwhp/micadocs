// SPDX-License-Identifier: MIT
/**
 * Writing to the browser's clipboard, rich first and plain second. This is
 * how `browserHost` copies; a host with its own clipboard does not need it.
 */

/**
 * Write `text` to the clipboard. When `html` is given it goes alongside as a
 * `text/html` entry, so a paste into a rich editor keeps its formatting
 * while a plain target still gets the source text.
 *
 * Never throws. Resolves false only when every write was refused, which
 * does happen: some browsers have no `ClipboardItem`, and the clipboard is
 * refused outright on an insecure page, under a restrictive permissions
 * policy, or outside a user gesture. A caller that confirms a copy must not
 * confirm on false.
 */
export async function writeToClipboard(text: string, html?: string): Promise<boolean> {
  if (html !== undefined && typeof ClipboardItem === "function") {
    try {
      await navigator.clipboard.write([
        new ClipboardItem({
          "text/plain": new Blob([text], { type: "text/plain" }),
          "text/html": new Blob([html], { type: "text/html" }),
        }),
      ]);
      return true;
    } catch {
      // A browser that refuses the rich write often accepts the plain one below.
    }
  }
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
