// SPDX-License-Identifier: MIT
/** Copy the stylesheets the package ships from `src/styles` to `dist/styles`. */
import fs from "node:fs";

const from = new URL("../src/styles/", import.meta.url);
const to = new URL("../dist/styles/", import.meta.url);
fs.rmSync(to, { recursive: true, force: true });
fs.mkdirSync(to, { recursive: true });
for (const name of fs.readdirSync(from).sort()) {
  if (name.endsWith(".css")) fs.copyFileSync(new URL(name, from), new URL(name, to));
}
