// SPDX-License-Identifier: MIT
/** Helpers shared by this package's tests. */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "fixtures");

/** Read one of the fixtures in `test/fixtures`. */
export function loadFixture<T>(name: string): T {
  return JSON.parse(fs.readFileSync(path.join(FIXTURES, name), "utf8")) as T;
}

/** `items[index]`, throwing when nothing is there, so a wrong fixture fails where it is read. */
export function at<T>(items: ArrayLike<T>, index: number): T {
  const item = items[index];
  if (item === undefined) throw new Error(`expected an element at index ${index} (length ${items.length})`);
  return item;
}

/** A value the test knows is present, or an error naming `what`. */
export function must<T>(value: T | null | undefined, what = "value"): T {
  if (value === undefined || value === null) throw new Error(`expected ${what} to be present`);
  return value;
}
