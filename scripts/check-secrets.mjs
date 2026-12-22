// SPDX-License-Identifier: MIT
/**
 * Check the repository for text shaped like a credential: private key
 * blocks, and the token formats of common hosts and services. A match is
 * reported by location and kind only; the text itself is never printed.
 *
 * This is a second net under the code host's own secret scanning, not a
 * replacement for it. It knows shapes, not which values are live.
 *
 * Usage: node scripts/check-secrets.mjs
 */
import fs from "node:fs";
import { pathToFileURL } from "node:url";
import { isText, repoFiles } from "./lib.mjs";

/** Each rule names a kind of credential and the shape it has. */
export const RULES = [
  { kind: "private key block", re: /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY(?: BLOCK)?-----/ },
  { kind: "cloud access key id", re: /(?<![A-Za-z0-9])(?:AKIA|ASIA)[0-9A-Z]{16}(?![A-Za-z0-9])/ },
  // The body may hold "_" and "." as well: some tokens carry an id and a dotted, signed part.
  { kind: "code host token", re: /(?<![A-Za-z0-9_])(?:gh[pousr]_[A-Za-z0-9][A-Za-z0-9_.-]{35,}|github_pat_[A-Za-z0-9_]{50,})/ },
  { kind: "package registry token", re: /(?<![A-Za-z0-9_])npm_[A-Za-z0-9]{36}(?![A-Za-z0-9])/ },
  { kind: "chat token", re: /(?<![A-Za-z0-9])xox[abeprs]-[A-Za-z0-9-]{10,}/ },
  { kind: "payment key", re: /(?<![A-Za-z0-9_])(?:[rs]k_(?:live|test)_[A-Za-z0-9]{16,}|whsec_[A-Za-z0-9]{20,})/ },
  { kind: "API key", re: /(?<![A-Za-z0-9_-])AIza[0-9A-Za-z_-]{35}(?![A-Za-z0-9_-])/ },
  { kind: "model provider key", re: /(?<![A-Za-z0-9_-])sk-(?:ant-|proj-)?[A-Za-z0-9_-]{40,}/ },
  { kind: "signed web token", re: /(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/ },
  {
    kind: "assigned secret",
    // A name that says secret, given a long value with both letters and digits.
    re: /(?:pass(?:word|wd)|secret|api[_-]?key|access[_-]?key|private[_-]?key)["']?\s*[:=]\s*["'](?=[^"'\s]*[0-9])(?=[^"'\s]*[A-Za-z])[A-Za-z0-9+/=_-]{24,}["']/i,
  },
];

/**
 * The credential shapes found in a text.
 * @param {string} text
 * @returns {{ line: number, kind: string }[]} One entry per line and kind, in order.
 */
export function findSecrets(text) {
  const found = [];
  text.split("\n").forEach((line, i) => {
    for (const rule of RULES) {
      if (rule.re.test(line)) found.push({ line: i + 1, kind: rule.kind });
    }
  });
  return found;
}

function main() {
  let failed = 0;
  let checked = 0;
  for (const file of repoFiles()) {
    const buf = fs.readFileSync(file);
    if (!isText(buf)) continue;
    checked++;
    for (const hit of findSecrets(buf.toString("utf8"))) {
      console.error(`secrets: ${file}:${hit.line}: looks like a ${hit.kind}`);
      failed++;
    }
  }
  if (failed) process.exit(1);
  console.log(`secrets: ok (${checked} files)`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main();
