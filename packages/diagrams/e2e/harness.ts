// SPDX-License-Identifier: MIT
/**
 * What the browser tests stand on: the test page built with a bundler, as a
 * host's own build would do it; a static server on 127.0.0.1; and a headless
 * browser whose every page records requests, content security policy
 * violations and uncaught errors.
 */
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright-core";
import { build } from "vite";

/** The pages the tests open, and the documents they give the diagram frame. */
const PAGES = [
  "index.html",
  "open.html",
  "trusted.html",
  "trusted-default.html",
  "framed.html",
  "frame.html",
  "frame-unchecked.html",
  "frame-open.html",
  "frame-loose.html",
  "frame-double.html",
];

/** Build the pages of e2e/pages into a temporary folder. */
export async function buildPages(): Promise<string> {
  const out = await fs.mkdtemp(path.join(os.tmpdir(), "diagrams-e2e-"));
  const root = fileURLToPath(new URL("./pages", import.meta.url));
  await build({
    configFile: false,
    root,
    base: "./",
    logLevel: "error",
    publicDir: false,
    worker: { format: "es" },
    build: {
      outDir: out,
      emptyOutDir: true,
      assetsInlineLimit: 0,
      modulePreload: false,
      target: "es2022",
      chunkSizeWarningLimit: 100_000,
      rollupOptions: { input: PAGES.map((page) => path.join(root, page)) },
    },
  });
  return out;
}

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
};

export interface Served {
  origin: string;
  /** The path of every request that reached the server. */
  hits: string[];
  close(): Promise<void>;
}

/** A second address for one of the folder's files, sent with response headers of its own. */
export interface Alias {
  file: string;
  headers: Record<string, string>;
}

/** Serve one folder as it is, and nothing outside it. `aliases` gives a file further addresses, by path. */
export async function serveFolder(root: string, aliases: Record<string, Alias> = {}): Promise<Served> {
  const base = await fs.realpath(root);
  const hits: string[] = [];
  const server = http.createServer((req, res) => {
    void (async () => {
      let rel = decodeURIComponent(new URL(req.url ?? "/", "http://127.0.0.1").pathname);
      hits.push(rel);
      const alias = Object.hasOwn(aliases, rel) ? aliases[rel]! : null;
      if (alias) rel = alias.file;
      if (rel.endsWith("/")) rel += "index.html";
      const file = path.resolve(base, `.${rel}`);
      if (!file.startsWith(base + path.sep)) {
        res.writeHead(404).end();
        return;
      }
      try {
        const body = await fs.readFile(file);
        res.writeHead(200, {
          "content-type": TYPES[path.extname(file)] ?? "application/octet-stream",
          "x-content-type-options": "nosniff",
          // What a host sends for its script files, so that the diagram frame, which has no origin, may load its own.
          ...(path.extname(file) === ".js" ? { "access-control-allow-origin": "*" } : {}),
          ...(alias?.headers ?? {}),
        });
        res.end(body);
      } catch {
        res.writeHead(404).end();
      }
    })();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  return {
    origin: `http://127.0.0.1:${port}`,
    hits,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

export interface Listener {
  origin: string;
  /** The path of every request that reached it. */
  hits: string[];
  close(): Promise<void>;
}

/** A second server on 127.0.0.1, at another port and so another origin, that keeps the path of whatever asks it for anything. */
export async function listen(): Promise<Listener> {
  const hits: string[] = [];
  const server = http.createServer((req, res) => {
    hits.push(req.url ?? "");
    res.writeHead(204, { "access-control-allow-origin": "*" }).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  return {
    origin: `http://127.0.0.1:${port}`,
    hits,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

export interface Watched {
  page: Page;
  /** Every request the page made, by path. A frame's requests are among them. */
  requests: string[];
  /** The requests a frame inside the page made, by path. */
  framed: string[];
  /** URLs of requests to another origin: every one the browser began, whether or not it was sent. */
  foreign: string[];
  /** URLs of requests the browser refused before they were sent: by a content security policy, or because the document that asked has no origin. */
  refused: string[];
  /** Directives the page broke. One a frame inside the page broke starts with `frame: `. */
  violations: string[];
  errors: string[];
}

let shared: Browser | null = null;

/** The browser: the one the test tooling installed, or the one MICADOCS_E2E_BROWSER names. */
async function browser(): Promise<Browser> {
  const executablePath = process.env.MICADOCS_E2E_BROWSER || undefined;
  shared ??= await chromium.launch({ headless: true, executablePath });
  return shared;
}

export async function closeBrowser(): Promise<void> {
  await shared?.close();
  shared = null;
}

export async function watchedPage(origin: string): Promise<Watched> {
  const context = await (await browser()).newContext({ bypassCSP: false });
  const page = await context.newPage();
  const watched: Watched = { page, requests: [], framed: [], foreign: [], refused: [], violations: [], errors: [] };
  page.on("requestfailed", (req) => {
    if (/^(?:csp|origin)$|BLOCKED_BY_CSP/.test(req.failure()?.errorText ?? "")) watched.refused.push(req.url().slice(0, 80));
  });
  page.on("request", (req) => {
    const url = req.url();
    if (url.startsWith("blob:")) return;
    if (url.startsWith("data:") || new URL(url).origin !== origin) watched.foreign.push(url.slice(0, 80));
    else {
      watched.requests.push(new URL(url).pathname);
      if (req.frame() !== page.mainFrame()) watched.framed.push(new URL(url).pathname);
    }
  });
  page.on("pageerror", (err) => watched.errors.push(err.message));
  await page.exposeFunction("__violation", (directive: string) => watched.violations.push(directive));
  await page.addInitScript(() => {
    document.addEventListener("securitypolicyviolation", (e) => {
      (window as unknown as { __violation(d: string): void }).__violation(`${window === window.top ? "" : "frame: "}${e.effectiveDirective} ${e.blockedURI}`);
    });
  });
  return watched;
}
