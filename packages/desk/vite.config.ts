// SPDX-License-Identifier: MIT
/**
 * Builds the browser app. `--mode server` writes the app the local server
 * serves to dist/app. `--mode hosted` writes the browser build, static
 * files with relative paths so they can be served from any sub-path, to
 * dist/hosted.
 *
 * `--mode frame` comes first: it builds the diagram frame's script as one
 * classic file to dist/frame, and the two builds above each take a copy of
 * it, with the frame's document, as files of their own.
 *
 * Everything the page loads is a file of the build: the scripts, the style
 * sheets, the math fonts, the chart worker and the diagram frame. Nothing
 * is inlined and nothing points at another origin.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, type Alias, type Plugin, type UserConfig } from "vite";

/**
 * The app runs the command's `check` in the browser. `@micadocs/cli/ops`
 * points at that one module, and the Node modules its workspace helpers
 * import point at a stand-in that is never called (src/app/node-stub.ts).
 */
export function browserAliases(): Alias[] {
  const ops = fileURLToPath(import.meta.resolve("@micadocs/cli/ops"));
  const stub = fileURLToPath(new URL("./src/app/node-stub.ts", import.meta.url));
  return [
    { find: /^@micadocs\/cli\/ops$/, replacement: path.join(path.dirname(ops), "check.js") },
    { find: /^@micadocs\/core\/node$/, replacement: stub },
    { find: /^node:(fs\/promises|path|os)$/, replacement: stub },
  ];
}

/**
 * The math typesetter's style sheet names every font in three formats. Each
 * browser the app runs in reads the first, WOFF2, so the other two sources
 * are dropped from every `@font-face` rule before the build copies fonts.
 */
const woff2Only = {
  postcssPlugin: "micadocs-desk-woff2-only",
  Declaration: {
    src(decl: { value: string; parent?: { type?: string; name?: string } }): void {
      if (decl.parent?.type !== "atrule" || decl.parent.name !== "font-face") return;
      const kept = decl.value.split(",").filter((source) => !/\.(?:woff|ttf)\)/.test(source));
      if (kept.length > 0) decl.value = kept.join(",");
    },
  },
};

/** What the app's build and the browser tests' build share. */
export function browserBuild(): Pick<UserConfig, "resolve" | "css" | "worker"> {
  return {
    resolve: { alias: browserAliases() },
    css: { postcss: { plugins: [woff2Only] } },
    // The chart worker is a module worker: one file of its own, on the page's origin.
    worker: { format: "es" },
  };
}

/** The installed package a file belongs to, as `name@version`, or null for a file that is in no package. */
function packageOf(file: string, known: Map<string, string | null>): string | null {
  const dir = path.dirname(file);
  const seen = known.get(dir);
  if (seen !== undefined) return seen;
  let found: string | null = null;
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")) as { name?: unknown; version?: unknown };
    if (typeof manifest.name === "string" && typeof manifest.version === "string") found = `${manifest.name}@${manifest.version}`;
  } catch {
    // No manifest here, or one that only sets a module type: the package is further up.
  }
  if (found === null && path.dirname(dir) !== dir) found = packageOf(dir, known);
  known.set(dir, found);
  return found;
}

/**
 * Writes down what a build was made of, as `file`: every package a module
 * of the build was read from, as `name@version`, and every module the
 * bundler added that is not a file at all (`helpers`). The page's build and
 * the chart worker's build both report here. A test holds the list against
 * THIRD-PARTY-NOTICES.md, so that a package cannot reach the built app
 * without its licence being listed.
 */
function recordPackages(file: string): { page: Plugin; worker: Plugin } {
  const packages = new Set<string>();
  const helpers = new Set<string>();
  const known = new Map<string, string | null>();
  const collect = (ids: Iterable<string>): void => {
    for (const id of ids) {
      const name = (id.split("?")[0] as string).replaceAll("\0", "");
      const real = path.isAbsolute(name) && fs.existsSync(name) ? fs.realpathSync(name) : null;
      if (real === null) helpers.add(name);
      else packages.add(packageOf(real, known) ?? real);
    }
  };
  const plugin = (name: string, last: boolean): Plugin => ({
    name,
    generateBundle(_options, bundle) {
      // Every module the build read, and every module of a written file: the second names what the bundler itself adds.
      collect(this.getModuleIds());
      for (const chunk of Object.values(bundle)) if (chunk.type === "chunk") collect(chunk.moduleIds);
    },
    closeBundle() {
      if (!last) return;
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, `${JSON.stringify({ packages: [...packages].sort(), helpers: [...helpers].sort() }, null, 2)}\n`);
    },
  });
  return { page: plugin("micadocs-desk-record-packages", true), worker: plugin("micadocs-desk-record-worker-packages", false) };
}

const here = (relative: string): string => fileURLToPath(new URL(relative, import.meta.url));

/**
 * Adds the diagram frame to a build: its document (app/frame) and its
 * script (dist/frame, built by `--mode frame`), side by side at the top of
 * the build. The script's name holds a hash of its bytes, so a copy a
 * browser kept is never taken for a newer one, and the document names it.
 */
function diagramFrame(): Plugin {
  return {
    name: "micadocs-desk-diagram-frame",
    generateBundle() {
      const script = fs.readFileSync(here("./dist/frame/diagram-frame.js"));
      const name = `diagram-frame-${createHash("sha256").update(script).digest("hex").slice(0, 12)}.js`;
      const page = fs.readFileSync(here("./app/frame/diagram-frame.html"), "utf8");
      if (!page.includes('src="./diagram-frame.js"')) throw new Error("the diagram frame's document does not name its script");
      this.emitFile({ type: "asset", fileName: name, source: script });
      this.emitFile({ type: "asset", fileName: "diagram-frame.html", source: page.replace('src="./diagram-frame.js"', `src="./${name}"`) });
    },
  };
}

export default defineConfig(({ mode }) => {
  const shared = browserBuild();
  if (mode === "frame") {
    const record = recordPackages(here("./dist/bundle-frame.json"));
    return {
      publicDir: false,
      logLevel: "warn",
      resolve: shared.resolve,
      plugins: [record.page],
      build: {
        outDir: here("./dist/frame"),
        emptyOutDir: true,
        sourcemap: false,
        target: "es2022",
        reportCompressedSize: false,
        // One classic script with everything in it: the frame's document has no origin to fetch modules with.
        lib: { entry: here("./src/app/diagram-frame.ts"), formats: ["iife"], name: "micadocsDiagramFrame", fileName: () => "diagram-frame.js" },
      },
    };
  }
  const target = mode === "server" ? "local" : "hosted";
  const record = recordPackages(fileURLToPath(new URL(`./dist/bundle-${target}.json`, import.meta.url)));
  return {
    root: fileURLToPath(new URL(`./app/${target}`, import.meta.url)),
    base: "./",
    publicDir: false,
    logLevel: "warn",
    ...shared,
    plugins: [record.page, diagramFrame()],
    worker: { ...shared.worker, plugins: () => [record.worker] },
    build: {
      outDir: fileURLToPath(new URL(`./dist/${target === "local" ? "app" : "hosted"}`, import.meta.url)),
      emptyOutDir: true,
      sourcemap: false,
      target: "es2022",
      assetsInlineLimit: 0,
      modulePreload: { polyfill: false },
      reportCompressedSize: false,
    },
  };
});
