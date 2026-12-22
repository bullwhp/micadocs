// SPDX-License-Identifier: MIT
/**
 * The two builds, as built (run `pnpm build` first), each opened on a folder
 * of a test's own files. The local build is the server the command starts,
 * on a temporary folder. The browser build is the static one, built to
 * `dist/hosted`, on the folder it keeps in the browser's own storage.
 */
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startDesk } from "../src/server/server.js";
import { watchedPage, type Watched } from "./browser.js";
import { serveFolder } from "./serve.js";

/** The two builds: `name` is what a test's title calls one, `build` what `openFolder` takes. */
export const BUILDS = [
  { name: "local", build: "local" },
  { name: "browser", build: "hosted" },
] as const;
export type Build = (typeof BUILDS)[number]["build"];

/** How many times the browser reports one diagram frame's check of its own policy: once for each policy the frame's document is under. */
export const FRAME_CHECKS: Record<Build, number> = { local: 2, hosted: 1 };

export interface OpenFolder {
  w: Watched;
  /** Every address the page asked for, in order. */
  requests: string[];
  /** Every address a frame inside the page asked for, its own document included, in order. */
  frameRequests: string[];
  /** Open a document from the file tree, by its name without `.md`. */
  open(name: string): Promise<void>;
  /** A file's text as the folder holds it now, or null. */
  read(path: string): Promise<string | null>;
  close(): Promise<void>;
}

/** The folder the browser build keeps in the browser's own storage. */
const OWN_FOLDER = "micadocs-sample";

/** Start `build` on a folder holding `files` (path to text), with a tall window so every block is in view. */
export async function openFolder(build: Build, files: Record<string, string>): Promise<OpenFolder> {
  const requests: string[] = [];
  const frameRequests: string[] = [];
  const watch = async (origin: string): Promise<Watched> => {
    const w = await watchedPage(origin);
    await w.page.setViewportSize({ width: 1600, height: 3000 });
    w.page.on("request", (req) => {
      requests.push(req.url());
      if (req.frame() !== w.page.mainFrame()) frameRequests.push(req.url());
    });
    return w;
  };
  const open = (w: Watched) => async (name: string) => {
    await w.page.getByRole("button", { name, exact: true }).click();
    await w.page.locator("#doc-title", { hasText: `${name}.md` }).waitFor();
  };

  if (build === "local") {
    const scratch = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "desk-e2e-")));
    const folder = path.join(scratch, "folder");
    for (const [p, text] of Object.entries(files)) {
      await fs.mkdir(path.dirname(path.join(folder, p)), { recursive: true });
      await fs.writeFile(path.join(folder, p), text);
    }
    await fs.mkdir(path.join(scratch, "config"));
    await fs.writeFile(path.join(scratch, "config", "desk.json"), JSON.stringify({ name: "Ines Okafor" }));
    const desk = await startDesk({ folder, appDir: fileURLToPath(new URL("../dist/app", import.meta.url)), configDir: path.join(scratch, "config") });
    const w = await watch(desk.origin);
    await w.page.goto(desk.url);
    await w.page.locator(".files").waitFor();
    return {
      w,
      requests,
      frameRequests,
      open: open(w),
      read: (p) => fs.readFile(path.join(folder, p), "utf8").catch(() => null),
      async close() {
        await w.page.context().close();
        await desk.close();
        await fs.rm(scratch, { recursive: true, force: true });
      },
    };
  }

  const served = await serveFolder(fileURLToPath(new URL("../dist/hosted", import.meta.url)));
  const w = await watch(served.origin);
  await w.page.goto(`${served.origin}/index.html`);
  // The first screen opens Welcome.md of the person's copy, so the folder has one.
  await w.page.evaluate(
    async ({ folder, entries }) => {
      const root = await navigator.storage.getDirectory();
      await root.removeEntry(folder, { recursive: true }).catch(() => {});
      for (const [p, text] of entries) {
        const parts = p.split("/");
        let dir = await root.getDirectoryHandle(folder, { create: true });
        for (const part of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(part, { create: true });
        const out = await (await dir.getFileHandle(parts[parts.length - 1] as string, { create: true })).createWritable();
        await out.write(text);
        await out.close();
      }
      localStorage.setItem("micadocs-desk:name", "Ines Okafor");
    },
    { folder: OWN_FOLDER, entries: Object.entries({ "Welcome.md": "# Welcome\n", ...files }) },
  );
  await w.page.getByRole("button", { name: "Try the sample" }).click();
  await w.page.locator("dialog[open]").getByRole("button", { name: "Continue with my copy" }).click();
  await w.page.locator("#doc-title", { hasText: "Welcome.md" }).waitFor();
  return {
    w,
    requests,
    frameRequests,
    open: open(w),
    read: (p) =>
      w.page.evaluate(
        async ({ folder, parts }) => {
          try {
            let dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(folder);
            for (const part of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(part);
            return await (await (await dir.getFileHandle(parts[parts.length - 1] as string)).getFile()).text();
          } catch {
            return null;
          }
        },
        { folder: OWN_FOLDER, parts: p.split("/") },
      ),
    async close() {
      await w.page.context().close();
      await served.close();
    },
  };
}
