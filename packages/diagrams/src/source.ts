// SPDX-License-Identifier: MIT
/**
 * A fence's source, normalized the same way wherever it is read, and the two
 * keys derived from it.
 *
 * Markdown parsers differ on a fence inside a list item: one keeps the item's
 * indentation on the fence's lines and another removes it. So the indentation
 * shared by every line is removed before anything else. The source key is the
 * SHA-256 of that normalized text; the shared fixture `diagram-keys.json`
 * pins it. A mismatch between two implementations is safe: one side finds no
 * drawing for the fence and leaves it as a code block.
 */

/**
 * CRLF and CR become LF, blank lines at both ends are dropped, and the
 * indentation every non-blank line shares is removed. Everything inside is
 * left alone: directives, comments and inner indentation.
 */
export function normalizeDiagramSource(text: string): string {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  while (lines.length && !lines[lines.length - 1]!.trim()) lines.pop();
  while (lines.length && !lines[0]!.trim()) lines.shift();
  let common: number | null = null;
  for (const line of lines) {
    if (!line.trim()) continue;
    const indent = /^[ \t]*/.exec(line)![0].length;
    common = common === null ? indent : Math.min(common, indent);
  }
  return lines.map((line) => line.slice(Math.min(common ?? 0, /^[ \t]*/.exec(line)![0].length))).join("\n");
}

/** SHA-256, in hex, of the normalized source: a stable key for a drawing of this fence. */
export async function diagramSourceKey(source: string): Promise<string> {
  const bytes = new TextEncoder().encode(normalizeDiagramSource(source));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * A fast, synchronous 53-bit hash (cyrb53), for the render cache only. The
 * cache also compares the source on a hit, so a collision costs one more
 * render and never shows the wrong drawing.
 */
export function quickHash(text: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}
