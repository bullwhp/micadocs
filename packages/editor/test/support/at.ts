// SPDX-License-Identifier: MIT
/** Reads that fail at once, naming what was missing, where a test knows a value is there. */

/** `items[index]`, or an error if there is no element there. */
export function at<T>(items: ArrayLike<T>, index: number): T {
  const item = items[index];
  if (item === undefined) {
    throw new Error(`expected an element at index ${index} (length ${items.length})`);
  }
  return item;
}

/** `value`, or an error naming `what` if it is null or undefined. */
export function must<T>(value: T | null | undefined, what = "value"): T {
  if (value === undefined || value === null) {
    throw new Error(`expected ${what} to be present`);
  }
  return value;
}
