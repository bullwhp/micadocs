// SPDX-License-Identifier: MIT
/**
 * The package's own rules: no runtime dependency outside @micadocs, every
 * development dependency pinned to an exact version with a licence that
 * allows MIT distribution, the notices file up to date, and every package
 * a build is made of listed in it under a licence the app may be
 * distributed with. The last reads what the build wrote down about itself,
 * so run `pnpm build` first.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { describe, expect, it } from "vitest";

const pkgDir = new URL("..", import.meta.url);
const pkg = JSON.parse(fs.readFileSync(new URL("package.json", pkgDir), "utf8")) as {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  files?: string[];
};

const ALLOWED_LICENCES = new Set(["MIT", "ISC", "BSD-2-Clause", "BSD-3-Clause", "Apache-2.0", "0BSD"]);

/** Licences a bundled package may also be under: a dedication to the public domain asks nothing of a copy. */
const ALLOWED_IN_BUNDLE = new Set([...ALLOWED_LICENCES, "Unlicense"]);

/**
 * Bundled packages whose licence is none of the above, each with the
 * licence it must still have. They are named in the README's licence
 * section, and adding one here is a decision, not a fix.
 */
const KNOWN_EXCEPTIONS: Record<string, string> = {
  // Some diagrams are laid out with it. Its text is in the notices file.
  elkjs: "EPL-2.0 OR GPL-3.0-or-later",
};

/** The modules the bundler writes into the built files itself, and the package each comes from. */
const BUNDLER_HELPERS: Record<string, string> = { "rolldown/runtime.js": "rolldown", "vite/preload-helper.js": "vite" };

/** True when a licence expression offers at least one allowed licence. Only `OR` is understood: anything else must match as it is. */
function allowed(expression: string): boolean {
  return expression
    .replace(/^\((.*)\)$/, "$1")
    .split(" OR ")
    .some((licence) => ALLOWED_IN_BUNDLE.has(licence.trim()));
}

interface Noticed {
  name: string;
  version: string;
  licence: string;
}

/** The rows of one table of the notices file, by its heading. */
function noticed(notices: string, heading: string): Noticed[] {
  const start = notices.indexOf(`## ${heading}\n`);
  expect(start, heading).toBeGreaterThan(-1);
  const end = notices.indexOf("\n## ", start + 1);
  return [...notices.slice(start, end).matchAll(/^\| (\S+) \| (\d\S*) \| (.+) \|$/gm)].map((m) => ({ name: m[1] as string, version: m[2] as string, licence: m[3] as string }));
}

/** What the notices file has under a package's heading: `before` its licence text, and the `text` itself. */
function entryOf(notices: string, d: Noticed): { before: string; text: string } {
  const heading = `### ${d.name} ${d.version}\n\n`;
  const start = notices.indexOf(heading);
  expect(start, `${d.name} ${d.version}`).toBeGreaterThan(-1);
  const fence = notices.indexOf("```text\n", start);
  expect(fence, `${d.name} ${d.version}`).toBeGreaterThan(-1);
  const before = notices.slice(start + heading.length, fence);
  // Nothing but a statement about this package stands between its heading and its licence text.
  expect(before, `${d.name} ${d.version}`).not.toContain("\n### ");
  return { before, text: notices.slice(fence, notices.indexOf("\n```\n", fence)) };
}

/** The licence text printed under a package's heading in the notices file. */
function textOf(notices: string, d: Noticed): string {
  return entryOf(notices, d).text;
}

describe("the package", () => {
  it("has no runtime dependency outside @micadocs", () => {
    const runtime = { ...pkg.dependencies, ...pkg.peerDependencies, ...pkg.optionalDependencies };
    for (const name of Object.keys(runtime)) expect(name.startsWith("@micadocs/"), name).toBe(true);
  });

  it("pins every development dependency to an exact version", () => {
    for (const [name, range] of Object.entries(pkg.devDependencies ?? {})) {
      if (range.startsWith("workspace:")) continue;
      expect(/^\d+\.\d+\.\d+$/.test(range), `${name}@${range}`).toBe(true);
    }
  });

  it("uses only development dependencies whose licence allows MIT distribution", () => {
    for (const [name, range] of Object.entries(pkg.devDependencies ?? {})) {
      if (range.startsWith("workspace:")) continue;
      const dep = JSON.parse(fs.readFileSync(new URL(`node_modules/${name}/package.json`, pkgDir), "utf8")) as { license?: string; version: string };
      expect(dep.version, name).toBe(range);
      expect(ALLOWED_LICENCES.has(dep.license ?? ""), `${name}: ${dep.license}`).toBe(true);
    }
  });

  it("lists every package each build is made of in the notices, under a licence the app may be distributed with", () => {
    const notices = fs.readFileSync(new URL("THIRD-PARTY-NOTICES.md", pkgDir), "utf8");
    const bundled = noticed(notices, "Bundled into the browser app");
    const bundler = noticed(notices, "Added by the bundler");
    expect(bundled.length).toBeGreaterThan(100);
    const listed = new Set(bundled.map((d) => `${d.name}@${d.version}`));

    // What each build was really made of, as the build wrote it down. The diagram frame's script is a
    // build of its own, copied into both: it holds the diagram library, which the page's scripts no longer load.
    for (const [target, least] of [["local", 100], ["hosted", 100], ["frame", 50]] as const) {
      const file = new URL(`dist/bundle-${target}.json`, pkgDir);
      expect(fs.existsSync(file), `dist/bundle-${target}.json is missing: run pnpm build first`).toBe(true);
      const made = JSON.parse(fs.readFileSync(file, "utf8")) as { packages: string[]; helpers: string[] };
      const foreign = made.packages.filter((p) => !p.startsWith("@micadocs/"));
      expect(foreign.length, target).toBeGreaterThan(least);
      expect(foreign.filter((p) => !listed.has(p)), `in the ${target} build, not in the notices`).toEqual([]);
      // Anything else in the built files is a helper of the bundler's, and the bundler is in the notices too.
      for (const helper of made.helpers) {
        expect(Object.keys(BUNDLER_HELPERS), helper).toContain(helper);
        expect(bundler.map((d) => d.name)).toContain(BUNDLER_HELPERS[helper]);
      }
    }

    // Every licence listed, for the packages and for the bundler: allowed, or a named exception.
    const seen = new Set<string>();
    for (const d of [...bundled, ...bundler]) {
      const exception = KNOWN_EXCEPTIONS[d.name];
      if (exception !== undefined) {
        expect(d.licence, d.name).toBe(exception);
        seen.add(d.name);
      } else if (d.licence.startsWith("not named")) {
        // No licence field: the text printed for it has to be the MIT licence's.
        expect(textOf(notices, d), d.name).toMatch(/Permission is hereby granted, free of charge, to any person obtaining a\s+copy\s+of this software/);
      } else {
        expect(allowed(d.licence), `${d.name}@${d.version}: ${d.licence}`).toBe(true);
      }
      // A copy of the bundle carries each one's licence text.
      expect(textOf(notices, d).length, `${d.name} ${d.version}`).toBeGreaterThan(40);
    }
    expect([...seen].sort()).toEqual(Object.keys(KNOWN_EXCEPTIONS).sort());
  });

  it("states, for every bundled package under the Eclipse Public License, that its source is available and where", () => {
    const notices = fs.readFileSync(new URL("THIRD-PARTY-NOTICES.md", pkgDir), "utf8");
    const bundled = noticed(notices, "Bundled into the browser app");
    const under = bundled.filter((d) => /\bEPL-2\.0\b/.test(d.licence));
    // The one such package the bundle is known to hold, with the address its own package.json gives.
    expect(under.map((d) => d.name)).toEqual(["elkjs"]);
    const repositories: Record<string, string> = { elkjs: "https://github.com/kieler/elkjs" };
    for (const d of under) {
      const { before, text } = entryOf(notices, d);
      const statement = before.replace(/\s+/g, " ").trim();
      expect(statement, d.name).toBe(
        `\`${d.name}\` ${d.version} is included in the browser app unmodified. It is distributed under the Eclipse Public License 2.0, whose text follows. Its source code is available under that licence from the package's repository, <${repositories[d.name]}>, and from the npm registry as \`${d.name}@${d.version}\`.`,
      );
      // And the text that follows is that licence's.
      expect(text).toMatch(/Eclipse Public License - v 2\.0/);
    }
    // No other bundled package carries such a statement: it is not boilerplate.
    for (const d of bundled.filter((d) => !under.includes(d))) expect(entryOf(notices, d).before.trim(), d.name).toBe("");
    // The README's licence section says the same in a sentence.
    const readme = fs.readFileSync(new URL("README.md", pkgDir), "utf8");
    const licence = readme.slice(readme.indexOf("\n## License\n")).replace(/\s+/g, " ");
    for (const d of under) {
      expect(licence, d.name).toContain("included unmodified");
      expect(licence, d.name).toContain(`<${repositories[d.name]}>`);
      expect(licence, d.name).toContain(`\`${d.name}@${d.version}\``);
    }
  });

  it("says what licence the bundled fonts are under, from the font files themselves, with that licence's text", () => {
    const notices = fs.readFileSync(new URL("THIRD-PARTY-NOTICES.md", pkgDir), "utf8");
    const start = notices.indexOf("## Fonts in the browser app\n");
    const fonts = notices.slice(start, notices.indexOf("\n## ", start + 1));
    const files = [...fonts.matchAll(/^- (\S+\.woff2)$/gm)].map((m) => m[1]);
    expect(files.length).toBeGreaterThan(0);
    // The build copies exactly these files, in this one format.
    const shipped = fs.readdirSync(new URL("node_modules/katex/dist/fonts/", pkgDir)).filter((f) => f.endsWith(".woff2"));
    expect(files).toEqual(shipped.sort());
    // Each group of files is followed by what those files say of themselves.
    expect(fonts.match(/This Font Software is licensed under the SIL Open Font License, Version 1\.1\./g)?.length).toBeGreaterThan(0);
    expect(fonts.match(/with Reserved Font Name KaTeX_\w+\./g)?.length).toBe(new Set(shipped.map((f) => f.split("-")[0])).size);
    expect(fonts).toContain("### SIL Open Font License, Version 1.1 (OFL-1.1)");
    for (const part of ["SIL OPEN FONT LICENSE", "Version 1.1 - 26 February 2007", "PERMISSION & CONDITIONS", "TERMINATION", "DISCLAIMER"]) expect(fonts, part).toContain(part);
    expect(fonts).not.toMatch(/under that package's\s+licence \(MIT\)/);
  });

  it("ships an up-to-date notices file", () => {
    expect(pkg.files).toContain("THIRD-PARTY-NOTICES.md");
    const out = execFileSync(process.execPath, ["scripts/notices.mjs", "--check"], { cwd: pkgDir, encoding: "utf8" });
    expect(out).toContain("notices: ok");
  });
});
