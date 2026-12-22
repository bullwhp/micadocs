// SPDX-License-Identifier: MIT
/**
 * Write THIRD-PARTY-NOTICES.md: every development dependency of this
 * package with its licence, and, for the packages bundled into the browser
 * app, their licence texts and notice files, which a copy of the bundle must
 * carry. The bundler's own helpers and the fonts the bundle carries are
 * listed too.
 *
 * The bundled packages are the browser app's imports and everything they
 * depend on, found through the installed packages. The walk passes through
 * this repository's own packages (`@micadocs/...`) without listing them:
 * they are under the repository's licence. A package installed in two
 * versions is listed twice. A test holds this list against what each build
 * was really made of (`dist/bundle-*.json`, written by the build).
 *
 * A bundled package whose licence file is the very text of the
 * repository's LICENSE is listed with its licence's name and pointed at
 * that file, which is packed with this package, rather than having the
 * text, or its notice file, repeated.
 *
 * A bundled package under the Eclipse Public License 2.0 gets, above its
 * licence text, the statement that licence asks for: that the package is
 * included unmodified, under that licence, and where its source code is to
 * be had, which is read from the package's own `repository` field.
 *
 * The fonts are the math typesetter's. Each font file says in its own
 * naming table what licence it is under, which is not the licence of the
 * package's code, so the files are read here: a font that does not name the
 * licence this script knows the text of stops the script.
 *
 * `--check` compares instead of writing and exits 1 on a difference.
 *
 * Usage: node scripts/notices.mjs [--check]
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

const here = path.dirname(fileURLToPath(import.meta.url));
const pkgDir = path.resolve(here, "..");
const out = path.join(pkgDir, "THIRD-PARTY-NOTICES.md");

/** What the browser app imports: its own direct imports, and the repository's packages it is built from. */
const BUNDLE_ROOTS = [
  "@codemirror/commands",
  "@codemirror/language",
  "@codemirror/search",
  "@codemirror/state",
  "@codemirror/view",
  "@lezer/highlight",
  "katex",
  "@micadocs/cli",
  "@micadocs/core",
  "@micadocs/diagrams",
  "@micadocs/editor",
  "@micadocs/render",
];

/** The package whose font files the build copies into the app, and where they are. */
const FONTS = { package: "katex", dir: "dist/fonts", extension: ".woff2" };

/**
 * The one font licence this script knows: what a font's own licence record
 * must say, the licence's name, and its text. The text is the standard one
 * of the SPDX licence list (`OFL-1.1`), kept beside this script because no
 * installed package carries it.
 */
const FONT_LICENCE = {
  stated: "SIL Open Font License, Version 1.1",
  name: "SIL Open Font License, Version 1.1 (OFL-1.1)",
  text: fs.readFileSync(path.join(here, "licences", "OFL-1.1.txt"), "utf8").replace(/\r\n/g, "\n").trim(),
};

/**
 * The licence that asks a copy of a program to come with a statement that
 * its source code is available under the licence, and how to get it
 * (section 3.1 of the Eclipse Public License 2.0). A bundled package whose
 * licence field names it gets that statement above its licence text.
 */
const SOURCE_STATEMENT = { licence: "EPL-2.0", name: "Eclipse Public License 2.0" };

/**
 * What adds code of its own to every built file: the bundler's helpers for
 * loading the app's other files. `from` is the package whose dependency it
 * is, where it is not this package's own.
 */
const BUNDLER = [{ name: "vite" }, { name: "rolldown", from: "vite" }];

const OWN_SCOPE = "@micadocs/";

/**
 * The repository's own licence text, which is packed with this package as
 * LICENSE. A bundled package under the very same text is pointed there
 * instead of having the text repeated.
 */
const ownLicence = fs.readFileSync(path.resolve(pkgDir, "../../LICENSE"), "utf8").replace(/\r\n/g, "\n").trim();
const inOwnLicenceFile = (licence) => `${licence} licence. Its text is in the LICENSE file that comes with this package.`;

const pkg = JSON.parse(fs.readFileSync(path.join(pkgDir, "package.json"), "utf8"));

/** The `node_modules` folder a package's own dependencies are installed in. */
function modulesOf(dir, own) {
  if (own) return path.join(dir, "node_modules");
  const marker = `${path.sep}node_modules${path.sep}`;
  const i = dir.lastIndexOf(marker);
  return dir.slice(0, i + marker.length - 1);
}

function packageDir(fromDir, name) {
  return fs.realpathSync(path.join(fromDir, name));
}

/** A file of `dir` whose name matches `pattern`, as text with plain line breaks, or null. */
function fileText(dir, pattern) {
  const name = fs.readdirSync(dir).find((f) => pattern.test(f));
  return name ? fs.readFileSync(path.join(dir, name), "utf8").replace(/\r\n/g, "\n").trim() : null;
}

/**
 * Where a package says its source is kept, as a web address, or null when
 * it does not say: the `repository` field, a string or an object with a
 * `url`, without the prefix and the suffix that only a version control
 * tool reads.
 */
function repositoryOf(repository) {
  const url = typeof repository === "string" ? repository : repository?.url;
  if (typeof url !== "string") return null;
  const address = url
    .replace(/^git\+/, "")
    .replace(/^git:\/\//, "https://")
    .replace(/\.git$/, "");
  return /^https:\/\/[^\s<>]+$/.test(address) ? address : null;
}

function info(dir) {
  const p = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
  return {
    name: p.name,
    version: p.version,
    license: typeof p.license === "string" ? p.license : (p.license?.type ?? "not named in the package: see its text"),
    text: fileText(dir, /^(licen[cs]e|copying)(\.(md|txt))?$/i),
    notice: fileText(dir, /^notice(\.(md|txt))?$/i),
    repository: repositoryOf(p.repository),
    deps: Object.keys(p.dependencies ?? {}),
    own: p.name.startsWith(OWN_SCOPE),
    dir,
  };
}

/** A font's naming table: each record's text by its number. */
function nameTable(buf, at) {
  const count = buf.readUInt16BE(at + 2);
  const strings = at + buf.readUInt16BE(at + 4);
  const names = new Map();
  for (let i = 0; i < count; i++) {
    const record = at + 6 + i * 12;
    const platform = buf.readUInt16BE(record);
    const id = buf.readUInt16BE(record + 6);
    const raw = buf.subarray(strings + buf.readUInt16BE(record + 10), strings + buf.readUInt16BE(record + 10) + buf.readUInt16BE(record + 8));
    // Platforms 0 and 3 write two bytes for a character, high byte first. Platform 1 writes one.
    const text = platform === 1 ? raw.toString("latin1") : Buffer.from(raw).swap16().toString("utf16le");
    if (!names.has(id)) names.set(id, text.replace(/\r\n?/g, "\n").trim());
  }
  return names;
}

/** The table tags a WOFF2 file may name by number instead of spelling out. */
const WOFF2_TAGS =
  "cmap head hhea hmtx maxp name OS/2 post cvt_ fpgm glyf loca prep CFF_ VORG EBDT EBLC gasp hdmx kern LTSH PCLT VDMX vhea vmtx BASE GDEF GPOS GSUB EBSC JSTF MATH CBDT CBLC COLR CPAL SVG_ sbix acnt avar bdat bloc bsln cvar fdsc feat fmtx fvar gvar hsty just lcar mort morx opbd prop trak Zapf Silf Glat Gloc Feat Sill"
    .split(" ")
    .map((tag) => tag.replace("_", " "));

/**
 * The naming table of a WOFF2 font file. The file is a directory of tables
 * followed by all their bytes in one compressed stream, in the directory's
 * order; the naming table is stored there as it is in any font.
 */
function woff2Names(file) {
  const buf = fs.readFileSync(file);
  if (buf.toString("latin1", 0, 4) !== "wOF2") throw new Error(`${file} is not a WOFF2 font`);
  const tables = buf.readUInt16BE(12);
  const compressed = buf.readUInt32BE(20);
  let at = 48;
  const number = () => {
    let value = 0;
    for (;;) {
      const byte = buf[at++];
      value = value * 128 + (byte & 0x7f);
      if (!(byte & 0x80)) return value;
    }
  };
  const directory = [];
  for (let i = 0; i < tables; i++) {
    const flags = buf[at++];
    let tag;
    if ((flags & 0x3f) === 0x3f) {
      tag = buf.toString("latin1", at, at + 4);
      at += 4;
    } else {
      tag = WOFF2_TAGS[flags & 0x3f];
    }
    const version = flags >> 6;
    let length = number();
    // A table stored in another form says how long that form is. Only glyph tables and metrics ever are.
    if (tag === "glyf" || tag === "loca" ? version === 0 : version !== 0) length = number();
    directory.push({ tag, length });
  }
  const data = zlib.brotliDecompressSync(buf.subarray(at, at + compressed));
  let start = 0;
  for (const table of directory) {
    if (table.tag === "name") return nameTable(data, start);
    start += table.length;
  }
  throw new Error(`${file} has no naming table`);
}

const byName = (a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version, "en", { numeric: true });

const bundled = new Map();
const seen = new Set();
const queue = BUNDLE_ROOTS.map((name) => packageDir(path.join(pkgDir, "node_modules"), name));
while (queue.length) {
  const dir = queue.shift();
  if (seen.has(dir)) continue;
  seen.add(dir);
  const i = info(dir);
  if (!i.own) bundled.set(`${i.name}@${i.version}`, i);
  for (const dep of i.deps) queue.push(packageDir(modulesOf(dir, i.own), dep));
}

const dev = Object.entries(pkg.devDependencies ?? {})
  .filter(([, range]) => !String(range).startsWith("workspace:"))
  .map(([name]) => info(packageDir(path.join(pkgDir, "node_modules"), name)));

const fontSource = info(packageDir(path.join(pkgDir, "node_modules"), FONTS.package));
const fonts = fs
  .readdirSync(path.join(fontSource.dir, FONTS.dir))
  .filter((f) => f.endsWith(FONTS.extension))
  .sort();

// Each font's own licence record (number 13 of its naming table), and the files that carry each record.
const fontNotices = new Map();
for (const font of fonts) {
  const stated = woff2Names(path.join(fontSource.dir, FONTS.dir, font)).get(13) ?? "";
  if (!stated.includes(FONT_LICENCE.stated)) {
    console.error(`${font} does not say it is under the ${FONT_LICENCE.stated}. Find its licence and teach this script its text.`);
    process.exit(1);
  }
  fontNotices.set(stated, [...(fontNotices.get(stated) ?? []), font]);
}

const bundler = BUNDLER.map(({ name, from }) => {
  const modules = from ? modulesOf(packageDir(path.join(pkgDir, "node_modules"), from), false) : path.join(pkgDir, "node_modules");
  const i = info(packageDir(modules, name));
  // A licence file that goes on to list what the tool itself is built from: only its own licence, the part before that list, applies to its helpers.
  const cut = i.text?.search(/^# Licenses of bundled dependencies$/m) ?? -1;
  return cut > 0 ? { ...i, text: i.text.slice(0, cut).trim() } : i;
});

const list = [...bundled.values()].sort(byName);
const lines = [
  "# Third-party notices",
  "",
  "Generated by `scripts/notices.mjs`. Do not edit by hand.",
  "",
  "`@micadocs/desk` has no runtime dependencies outside `@micadocs`. The",
  "browser app it serves is built from the repository's own packages and from",
  "the packages below, whose licence texts follow. The bundler adds a few",
  "helpers of its own to the built files, and the app carries the fonts listed",
  "after them. The development dependencies are used to build and test the",
  "package and, the bundler's helpers apart, are not part of it.",
  "",
  "## Development dependencies",
  "",
  "| Package | Version | Licence |",
  "|---|---|---|",
  ...dev.sort(byName).map((d) => `| ${d.name} | ${d.version} | ${d.license} |`),
  "",
  "## Bundled into the browser app",
  "",
  "| Package | Version | Licence |",
  "|---|---|---|",
  ...list.map((d) => `| ${d.name} | ${d.version} | ${d.license} |`),
  "",
  "## Added by the bundler",
  "",
  "The built files hold a few short helpers that the bundler writes into them,",
  "for loading the app's other files.",
  "",
  "| Package | Version | Licence |",
  "|---|---|---|",
  ...bundler.map((d) => `| ${d.name} | ${d.version} | ${d.license} |`),
  "",
  "## Fonts in the browser app",
  "",
  `The app typesets math in the fonts of the \`${fontSource.name}\` package, version ${fontSource.version}. The build`,
  "copies them as they are, in one format. The fonts are not under the licence",
  `of that package's code (${fontSource.license}): each font file names its own licence in its`,
  `naming table, and every one names the ${FONT_LICENCE.name}.`,
  "What each file says is copied below, and the licence's text follows.",
  "",
];
for (const [stated, files] of fontNotices) {
  lines.push(...files.map((f) => `- ${f}`), "", "```text", stated, "```", "");
}
lines.push(`### ${FONT_LICENCE.name}`, "", "```text", FONT_LICENCE.text, "```", "", "## Licence texts", "");
for (const d of [...list, ...bundler]) {
  const body = d.text === ownLicence ? inOwnLicenceFile(d.license) : (d.text ?? `Licence: ${d.license} (no licence file in the package)`);
  lines.push(`### ${d.name} ${d.version}`, "");
  if (d.license.split(/[\s()]+/).includes(SOURCE_STATEMENT.licence)) {
    if (!d.repository || !d.text) {
      console.error(`${d.name} ${d.version} is under the ${SOURCE_STATEMENT.name}, which asks for a statement of where its source is, and the package does not give ${d.repository ? "its licence text" : "a repository"}.`);
      process.exit(1);
    }
    lines.push(
      `\`${d.name}\` ${d.version} is included in the browser app unmodified. It is distributed under the`,
      `${SOURCE_STATEMENT.name}, whose text follows. Its source code is available under`,
      `that licence from the package's repository, <${d.repository}>,`,
      `and from the npm registry as \`${d.name}@${d.version}\`.`,
      "",
    );
  }
  lines.push("```text", body, "```", "");
  // A package under the repository's own licence file has its licence there, and its notice is not repeated here either.
  if (d.notice && d.text !== ownLicence) lines.push(`The notice file of ${d.name}, which covers the whole of that package and not only the part in the bundle:`, "", "```text", d.notice, "```", "");
}
const text = lines.join("\n");

if (process.argv.includes("--check")) {
  const current = fs.existsSync(out) ? fs.readFileSync(out, "utf8") : "";
  if (current !== text) {
    console.error("THIRD-PARTY-NOTICES.md is out of date: run node scripts/notices.mjs");
    process.exit(1);
  }
  process.stdout.write(`notices: ok (${dev.length} development, ${bundled.size} bundled, ${bundler.length} from the bundler, ${fonts.length} fonts)\n`);
} else {
  fs.writeFileSync(out, text);
  process.stdout.write(`notices: wrote ${dev.length} development, ${bundled.size} bundled, ${bundler.length} from the bundler, ${fonts.length} fonts\n`);
}
