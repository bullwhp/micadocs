// SPDX-License-Identifier: MIT
/**
 * Some names may appear only where the project's rules allow:
 *
 * - the copyright holder, read from LICENSE, only in LICENSE and NOTICE;
 * - each product named in the "Planned" list of INTEGRATIONS.md, only in
 *   INTEGRATIONS.md, in pnpm-lock.yaml (where dependency package names
 *   appear), and in a file whose path, split on "/", has a segment equal to
 *   that name, ignoring case and a file extension (so a planned integration's
 *   own folder or note may name it).
 *
 * No such name is written in this file, so the check obeys its own rule.
 */
import fs from "node:fs";
import { isText, repoFiles } from "./lib.mjs";

const license = fs.readFileSync("LICENSE", "utf8");
const holder = /^Copyright \d{4} (.+)$/m.exec(license)?.[1]?.trim();
if (!holder) {
  console.error("check-names: no copyright line in LICENSE");
  process.exit(1);
}

const holderWord = holder.split(/\s+/)[0];
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const rules = [
  { what: "copyright holder", re: new RegExp(`(?<![\\p{L}\\p{N}_])${escape(holderWord)}(?![\\p{L}\\p{N}_])`, "iu"), allowed: ["LICENSE", "NOTICE"] },
];

const integrations = fs.readFileSync("INTEGRATIONS.md", "utf8");
const planned = /^## Planned\n([\s\S]*?)(?=^#|^To add|(?![\s\S]))/m.exec(integrations)?.[1] ?? "";
for (const [, name] of planned.matchAll(/^- \*\*([^*]+)\*\*/gm)) {
  const own = name.toLowerCase();
  rules.push({
    what: "planned integration's name",
    re: new RegExp(`(?<![\\p{L}\\p{N}_])${escape(name)}(?![\\p{L}\\p{N}_])`, "iu"),
    allowed: ["INTEGRATIONS.md", "pnpm-lock.yaml"],
    allowedIn: (file) => file.split("/").some((segment) => segment.replace(/\.[^.]*$/, "").toLowerCase() === own),
  });
}

let failed = 0;
for (const file of repoFiles()) {
  const buf = fs.readFileSync(file);
  if (!isText(buf)) continue;
  const lines = buf.toString("utf8").split("\n");
  for (const rule of rules) {
    if (rule.allowed.includes(file) || rule.allowedIn?.(file)) continue;
    lines.forEach((line, i) => {
      if (rule.re.test(line)) {
        console.error(`${file}:${i + 1}: names the ${rule.what}`);
        failed++;
      }
    });
  }
}
if (failed) process.exit(1);
console.log("names: ok");
