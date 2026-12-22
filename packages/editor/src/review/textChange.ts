// SPDX-License-Identifier: MIT
/**
 * The one change that turns a text into another: what lies between their
 * longest common start and their longest common end. The review layer uses
 * it to apply a text `@micadocs/core` computed, so the editor's document
 * ends up byte for byte what the format library wrote.
 */

export interface TextChange {
  from: number;
  to: number;
  insert: string;
}

/** The change from `before` to `after`, or null when they are equal. */
export function changeBetween(before: string, after: string): TextChange | null {
  if (before === after) {
    return null;
  }
  const max = Math.min(before.length, after.length);
  let prefix = 0;
  while (prefix < max && before.charCodeAt(prefix) === after.charCodeAt(prefix)) {
    prefix++;
  }
  let suffix = 0;
  while (suffix < max - prefix && before.charCodeAt(before.length - 1 - suffix) === after.charCodeAt(after.length - 1 - suffix)) {
    suffix++;
  }
  return { from: prefix, to: before.length - suffix, insert: after.slice(prefix, after.length - suffix) };
}
