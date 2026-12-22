// SPDX-License-Identifier: MIT
/**
 * The local server: the storage contract over HTTP, and every security rule
 * it promises, each tested from outside, as a browser or another page would
 * reach it.
 */
import crypto from "node:crypto";
import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { readApprovals, openWorkspace } from "@micadocs/cli/ops";
import { afterEach, describe, expect, it, vi } from "vitest";
import { folderProblem, main, parseArgs, startProblem, UsageError } from "../src/server/cli.js";
import { HTML_POLICY, WORKER_POLICY } from "../src/app/trusted.js";
import { APP_POLICY, FRAME_HEADER_POLICY, startDesk } from "../src/server/server.js";
import { FRAME_POLICY } from "../src/shared/frame.js";
import { openerFor } from "../src/server/open.js";
import { httpStorage } from "../src/storage/http.js";
import { FRAME_SCRIPT, fakeApp, running, tempDir, type Running } from "./server-helpers.js";
import { contractCases, type Factory } from "./storage-contract.js";

const open: Running[] = [];
afterEach(async () => {
  for (const r of open.splice(0)) await r.stop();
});

async function start(files: Record<string, string | Uint8Array> = {}): Promise<Running> {
  const r = await running(files);
  open.push(r);
  return r;
}

/** A raw request, to set headers fetch will not let us set, such as Host. */
function raw(r: Running, options: { path: string; method?: string; headers?: Record<string, string>; body?: string; noHost?: boolean }): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  const { port } = new URL(r.desk.origin);
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port: Number(port), path: options.path, method: options.method ?? "GET", headers: options.headers ?? {}, setHost: !options.noHost }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (c: string) => (body += c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
    });
    req.on("error", reject);
    req.end(options.body);
  });
}

const httpBackend: Factory = async () => {
  const r = await start();
  return {
    storage: httpStorage(r.desk.origin, (url, init) => r.fetch(url, init)),
    async seed(p, data) {
      const file = path.join(r.folder, ...p.split("/"));
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, data);
    },
  };
};

describe("storage contract: HTTP backend against the local server", () => {
  for (const c of contractCases) {
    it(c.name, async () => {
      await c.run(await httpBackend());
    });
  }
});

describe("the address and the secret", () => {
  it("listens on 127.0.0.1 only, and the secret has at least 128 bits", async () => {
    const r = await start();
    expect(new URL(r.desk.origin).hostname).toBe("127.0.0.1");
    const key = new URL(r.desk.url).searchParams.get("key") ?? "";
    expect(key.length * 6).toBeGreaterThanOrEqual(128);
    expect(/^[A-Za-z0-9_-]+$/.test(key)).toBe(true);
  });

  it("exchanges the secret once for an HttpOnly, SameSite=Strict cookie", async () => {
    const r = await start();
    // `running` already used the secret once.
    const again = await fetch(r.desk.url, { redirect: "manual" });
    expect(again.status).toBe(403);
    expect(again.headers.get("set-cookie")).toBeNull();
    const res = await raw(r, { path: "/api/session", headers: { host: new URL(r.desk.origin).host, cookie: r.cookie } });
    expect(res.status).toBe(200);
  });

  it("sets the cookie with HttpOnly and SameSite=Strict", async () => {
    const r = await start();
    const other = await running();
    open.push(other);
    const res = await fetch(other.desk.url, { redirect: "manual" });
    expect(res.status).toBe(403); // `running` consumed it; check the cookie it got instead.
    expect(r.cookie.startsWith("micadocs_desk=")).toBe(true);
    const fresh = await (await import("../src/server/server.js")).startDesk({ folder: r.folder, appDir: path.join(r.scratch, "app"), configDir: r.configDir });
    try {
      const ex = await fetch(fresh.url, { redirect: "manual" });
      const cookie = ex.headers.get("set-cookie") ?? "";
      expect(cookie).toMatch(/; HttpOnly/);
      expect(cookie).toMatch(/; SameSite=Strict/);
      expect(cookie).not.toMatch(/Domain=/i);
    } finally {
      await fresh.close();
    }
  });

  it("refuses a wrong secret and every request without the cookie", async () => {
    const r = await start({ "Doc.md": "x" });
    expect((await fetch(`${r.desk.origin}/?key=wrong`, { redirect: "manual" })).status).toBe(403);
    expect((await fetch(`${r.desk.origin}/api/list?path=`)).status).toBe(401);
    expect((await fetch(`${r.desk.origin}/api/file?path=Doc.md`)).status).toBe(401);
    expect((await fetch(`${r.desk.origin}/`)).status).toBe(401);
    expect((await fetch(`${r.desk.origin}/api/list?path=`, { headers: { cookie: "micadocs_desk=forged" } })).status).toBe(401);
  });
});

describe("Host and Origin", () => {
  it("refuses any request whose Host is not its own address and port", async () => {
    const r = await start({ "Doc.md": "x" });
    const { port } = new URL(r.desk.origin);
    for (const host of [`localhost:${port}`, "127.0.0.1", `evil.example:${port}`, `127.0.0.1:${Number(port) + 1}`, `[::1]:${port}`]) {
      const res = await raw(r, { path: "/api/file?path=Doc.md", headers: { host, cookie: r.cookie } });
      expect(res.status, host).toBe(421);
    }
    // With no Host at all, Node's parser refuses the request before the server sees it.
    expect([400, 421]).toContain((await raw(r, { path: "/api/file?path=Doc.md", headers: { cookie: r.cookie }, noHost: true })).status);
    const key = new URL(r.desk.url).search;
    expect((await raw(r, { path: `/${key}`, headers: { host: `evil.example:${port}` } })).status).toBe(421);
  });

  it("refuses a change whose Origin is not its own, or that has none", async () => {
    const r = await start({ "Doc.md": "x" });
    const host = new URL(r.desk.origin).host;
    for (const origin of ["http://evil.example", "http://localhost:1", "null", undefined]) {
      const headers: Record<string, string> = { host, cookie: r.cookie, "content-type": "application/octet-stream" };
      if (origin !== undefined) headers.origin = origin;
      const res = await raw(r, { path: "/api/append?path=.mica/k/comments/comments.jsonl", method: "POST", headers, body: "x\n" });
      expect(res.status, String(origin)).toBe(403);
    }
    expect(await fs.readdir(r.folder)).toEqual(["Doc.md"]);
  });

  it("refuses a cross-site request even with the cookie", async () => {
    const r = await start({ "Doc.md": "x" });
    const res = await r.fetch("/api/file?path=Doc.md", { headers: { "sec-fetch-site": "cross-site" } });
    expect(res.status).toBe(403);
  });
});

/** A policy as its directives: name to sources. */
function directives(policy: string): Record<string, string> {
  return Object.fromEntries(
    policy.split(";").map((d) => {
      const [name, ...sources] = d.trim().split(/\s+/);
      return [name as string, sources.join(" ")];
    }),
  );
}

describe("the browser build's page", () => {
  it("carries the server's policy, less the one directive a page cannot set for itself", async () => {
    const html = await fs.readFile(new URL("../app/hosted/index.html", import.meta.url), "utf8");
    const policy = /http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(html)?.[1] ?? "";
    const { "frame-ancestors": _frames, ...served } = directives(APP_POLICY);
    expect(directives(policy)).toEqual({ ...served, "manifest-src": "'self'" });
  });
});

describe("the diagram frame's document", () => {
  it("carries the frame's policy and not the page's, enforced, with one script that is not a module", async () => {
    const html = await fs.readFile(new URL("../app/frame/diagram-frame.html", import.meta.url), "utf8");
    const metas = [...html.matchAll(/<meta http-equiv="([^"]+)" content="([^"]+)"/g)].map((m) => [m[1], m[2]]);
    expect(metas).toEqual([["Content-Security-Policy", FRAME_POLICY]]);
    // Nothing loads, from anywhere; no fetch of any kind is opened again; a script comes from the document's own site only.
    expect(directives(FRAME_POLICY)).toEqual({ "default-src": "'none'", "script-src": "'self'", "style-src": "'unsafe-inline'" });
    expect(FRAME_POLICY).not.toBe(APP_POLICY);
    expect(FRAME_POLICY).not.toContain("unsafe-eval");
    expect(FRAME_POLICY).not.toMatch(/https?:|\*|data:|blob:/);
    // What the local server adds in its header only narrows the document further.
    expect(directives(FRAME_HEADER_POLICY)).toEqual({ ...directives(FRAME_POLICY), sandbox: "allow-scripts", "frame-ancestors": "'self'" });
    // One script, of the document's own site, and no inline script or handler.
    expect([...html.matchAll(/<script\b[^>]*>/g)].map((m) => m[0])).toEqual(['<script src="./diagram-frame.js">']);
    expect(html).not.toMatch(/\son\w+=|<style|<link|<img|<iframe/i);
  });

  it("is the same file in both builds, beside its one script, whose name holds a hash of its bytes", async () => {
    const built = async (dir: string): Promise<{ html: string; script: string }> => {
      const root = new URL(`../dist/${dir}/`, import.meta.url);
      const html = await fs.readFile(new URL("diagram-frame.html", root), "utf8").catch(() => null);
      expect(html, `dist/${dir}/diagram-frame.html is missing: run pnpm build first`).not.toBeNull();
      const script = /<script src="\.\/(diagram-frame-[0-9a-f]{12}\.js)"><\/script>/.exec(html as string)?.[1] ?? "";
      const bytes = await fs.readFile(new URL(script, root));
      expect(script).toBe(`diagram-frame-${crypto.createHash("sha256").update(bytes).digest("hex").slice(0, 12)}.js`);
      // A classic script in one piece: it imports nothing and exports nothing.
      expect(bytes.toString("utf8")).not.toMatch(/^\s*(import|export)\s/m);
      return { html: html as string, script };
    };
    const local = await built("app");
    const browser = await built("hosted");
    expect(browser).toEqual(local);
    expect(local.html).toContain(`<meta http-equiv="Content-Security-Policy" content="${FRAME_POLICY}" />`);
    expect(local.html).not.toContain('type="module"');
  });
});

describe("responses", () => {
  it("send the app's policy, nosniff and no cross-origin headers", async () => {
    const r = await start({ "Doc.md": "x" });
    const page = await r.fetch("/");
    expect(page.status).toBe(200);
    const csp = page.headers.get("content-security-policy") ?? "";
    expect(csp).toBe(APP_POLICY);
    // The whole policy, directive by directive: a change to any of them is a change to this test.
    expect(directives(csp)).toEqual({
      "default-src": "'none'",
      "script-src": "'self'",
      "style-src": "'self'",
      "style-src-elem": "'self' 'unsafe-inline'",
      "style-src-attr": "'unsafe-inline'",
      "img-src": "'self' blob:",
      "connect-src": "'self'",
      "font-src": "'self'",
      "base-uri": "'none'",
      "form-action": "'none'",
      "frame-ancestors": "'none'",
      "object-src": "'none'",
      "worker-src": "'self'",
      "frame-src": "'self'",
      "require-trusted-types-for": "'script'",
      "trusted-types": "micadocs-desk-render micadocs-desk-worker micadocs-render micadocs-diagrams micadocs-editor",
    });
    // Inline style is the only thing allowed inline. No script is, nothing is evaluated, and no other origin is named.
    expect(csp).not.toContain("unsafe-eval");
    expect(csp).not.toContain("unsafe-hashes");
    expect(csp).not.toMatch(/https?:|wss?:|\*|data:/);
    for (const [name, sources] of Object.entries(directives(csp))) {
      if (name !== "style-src-elem" && name !== "style-src-attr") expect(sources, name).not.toContain("unsafe-inline");
    }
    // The Trusted Types policies the page may create: the app's two, and one for each package it draws with.
    // Each name may be used once. There is no default rule, and none for the diagram library, which runs in
    // the diagram frame and never in the page.
    expect(directives(csp)["trusted-types"]?.split(" ")).toEqual([HTML_POLICY, WORKER_POLICY, "micadocs-render", "micadocs-diagrams", "micadocs-editor"]);
    // The one thing the page may frame is a document of this origin.
    expect(directives(csp)["frame-src"]).toBe("'self'");
    expect(csp).not.toContain("allow-duplicates");
    for (const res of [page, await r.fetch("/assets/app.js"), await r.fetch("/api/list?path="), await r.fetch("/nothing"), await fetch(`${r.desk.origin}/api/list?path=`)]) {
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
      expect(res.headers.get("content-security-policy")).toBeTruthy();
      for (const name of res.headers.keys()) {
        expect(name.startsWith("access-control-"), name).toBe(false);
        expect(name.startsWith("cross-origin-"), name).toBe(false);
      }
    }
  });

  it("serve the diagram frame's document at an address of the server's own making, under the frame's policy and never the app's", async () => {
    const r = await start();
    const session = (await (await r.fetch("/api/session")).json()) as { diagramFrame: string };
    expect(session.diagramFrame).toMatch(/^\/frame\/[\w-]{43}\/diagram-frame\.html$/);
    const dir = session.diagramFrame.slice(0, session.diagramFrame.lastIndexOf("/") + 1);
    // The frame's document has no origin, so the browser sends no cookie with its requests: these are plain ones.
    const doc = await fetch(`${r.desk.origin}${session.diagramFrame}`);
    expect(doc.status).toBe(200);
    expect(doc.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(await doc.text()).toContain(FRAME_SCRIPT);
    // The policy is enforced, not only reported: nothing loads by default, scripts come from this origin only,
    // styles are those written in the document, and the document has no origin wherever it is opened.
    expect(FRAME_POLICY).toBe("default-src 'none'; script-src 'self'; style-src 'unsafe-inline'");
    expect(FRAME_HEADER_POLICY).toBe(`${FRAME_POLICY}; sandbox allow-scripts; frame-ancestors 'self'`);
    expect(doc.headers.get("content-security-policy")).toBe(FRAME_HEADER_POLICY);
    expect(doc.headers.get("content-security-policy-report-only")).toBeNull();
    expect(doc.headers.get("x-frame-options")).toBe("SAMEORIGIN");
    const script = await fetch(`${r.desk.origin}${dir}${FRAME_SCRIPT}`);
    expect(script.status).toBe(200);
    expect(script.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
    expect(script.headers.get("content-security-policy")).not.toBe(APP_POLICY);
    for (const res of [doc, script]) {
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(res.headers.get("referrer-policy")).toBe("no-referrer");
      // Reading the frame's files opens no session, and no other origin is let read them.
      expect(res.headers.get("set-cookie")).toBeNull();
      for (const name of res.headers.keys()) {
        expect(name.startsWith("access-control-"), name).toBe(false);
        expect(name.startsWith("cross-origin-"), name).toBe(false);
      }
    }
    expect((await fetch(`${r.desk.origin}${session.diagramFrame}`, { method: "HEAD" })).headers.get("content-security-policy")).toBe(FRAME_HEADER_POLICY);
  });

  it("serve nothing else at the frame's address, nothing at a wrong one, and the frame's files nowhere else", async () => {
    const r = await start({ "Doc.md": "x" });
    const { diagramFrame } = (await (await r.fetch("/api/session")).json()) as { diagramFrame: string };
    const dir = diagramFrame.slice(0, diagramFrame.lastIndexOf("/") + 1);
    const key = dir.split("/")[2] as string;
    // Only the frame's two files, by their own names.
    for (const name of ["", "index.html", "assets/app.js", "assets/math.woff2", "diagram-frame.html/x", "diagram-frame-0123456789ab.js.map", "diagram-frame-0123456789AB.js", "diagram-frame.js", "api/list?path=", "%2e%2e/index.html"]) {
      for (const send of [fetch, r.fetch]) expect((await send(`${r.desk.origin}${dir}${name}`)).status, name).toBe(404);
    }
    expect((await raw(r, { path: `${dir}../index.html` })).status).toBe(404);
    // A key that is wrong, in any way, serves nothing, with a session or without.
    const wrong = [key.slice(0, -1), `${key}x`, key.toUpperCase() === key ? key.toLowerCase() : key.toUpperCase(), "", "x", r.cookie.split("=")[1] as string];
    for (const k of wrong) {
      for (const send of [fetch, r.fetch]) {
        expect((await send(`${r.desk.origin}/frame/${k}/diagram-frame.html`)).status, k).toBe(404);
        expect((await send(`${r.desk.origin}/frame/${k}/${FRAME_SCRIPT}`)).status, k).toBe(404);
      }
    }
    // The files are read and never written, and the address is no way round the rule that a change comes from the app.
    for (const method of ["POST", "PUT", "DELETE"]) {
      expect((await fetch(`${r.desk.origin}${diagramFrame}`, { method })).status, method).toBe(403);
      expect((await r.fetch(diagramFrame, { method })).status, method).toBe(404);
    }
    // As files of the page they do not exist: the frame's document is never served under the app's policy.
    for (const p of ["/diagram-frame.html", `/${FRAME_SCRIPT}`]) expect((await r.fetch(p)).status, p).toBe(404);
    // The address opens nothing else: everything of the folder still needs the session.
    expect((await fetch(`${r.desk.origin}/api/list?path=`)).status).toBe(401);
    expect((await fetch(`${r.desk.origin}/api/session`)).status).toBe(401);
    // The server still answers only at its own address.
    expect((await raw(r, { path: diagramFrame, headers: { host: "example.com" } })).status).toBe(421);
    // Each start of the server makes a new address.
    const again = await start();
    const other = (await (await again.fetch("/api/session")).json()) as { diagramFrame: string };
    expect(other.diagramFrame).not.toBe(diagramFrame);
  });

  it("serve the app's fonts and worker as files of this origin, under the app's policy", async () => {
    const r = await start();
    const font = await r.fetch("/assets/math.woff2");
    expect(font.status).toBe(200);
    expect(font.headers.get("content-type")).toBe("font/woff2");
    expect(font.headers.get("content-security-policy")).toBe(APP_POLICY);
    // A worker is a script of the app like any other, so it runs under the same policy.
    const script = await r.fetch("/assets/app.js");
    expect(script.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
    expect(script.headers.get("content-security-policy")).toBe(APP_POLICY);
    // A file of a type the server does not know is not served at all.
    expect((await r.fetch("/assets/math.ttf")).status).toBe(404);
  });

  it("never serve a file from the folder as a page", async () => {
    const r = await start({ "page.html": "<script>alert(1)</script>", "Doc.md": "<script>x</script>" });
    for (const p of ["page.html", "Doc.md"]) {
      const res = await r.fetch(`/api/file?path=${p}`);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("application/octet-stream");
      expect(res.headers.get("content-disposition")).toBe("attachment");
      expect(res.headers.get("content-security-policy")).toContain("sandbox");
    }
    // Static files come only from the app, never the folder.
    expect((await r.fetch("/page.html")).status).toBe(404);
    expect((await r.fetch("/Doc.md")).status).toBe(404);
  });
});

describe("staying inside the folder", () => {
  it("refuses path traversal in every form", async () => {
    const r = await start({ "Doc.md": "x" });
    await fs.writeFile(path.join(r.scratch, "secret.md"), "SECRET-CONTENT");
    for (const p of ["../secret.md", "a/../../secret.md", "/etc/passwd", "%2e%2e/secret.md", "..%2fsecret.md", "a\\..\\..\\secret.md"]) {
      const res = await r.fetch(`/api/file?path=${p}`);
      expect([400, 403, 404], p).toContain(res.status);
      expect(await res.text()).not.toContain("SECRET-CONTENT");
    }
    const put = await r.fetch(`/api/file?path=${encodeURIComponent("../escape.md")}&expected=`, { method: "PUT", body: "x" });
    expect(put.status).toBe(403);
    await expect(fs.stat(path.join(r.scratch, "escape.md"))).rejects.toThrow();
  });

  it("does not follow a symbolic link out of the root, for reading, listing or writing", async () => {
    const r = await start({ "Doc.md": "x" });
    const outside = path.join(r.scratch, "outside");
    await fs.mkdir(outside);
    await fs.writeFile(path.join(outside, "Secret.md"), "outside text");
    await fs.symlink(path.join(outside, "Secret.md"), path.join(r.folder, "Link.md"));
    await fs.symlink(outside, path.join(r.folder, "linked"));
    expect((await r.fetch("/api/file?path=Link.md")).status).toBe(403);
    expect((await r.fetch("/api/file?path=linked/Secret.md")).status).toBe(403);
    expect((await r.fetch("/api/list?path=linked")).status).toBe(403);
    const names = ((await (await r.fetch("/api/list?path=")).json()) as { entries: { name: string }[] }).entries.map((e) => e.name);
    expect(names).toEqual(["Doc.md"]);
    expect((await r.fetch("/api/file?path=Link.md&expected=", { method: "PUT", body: "y" })).status).toBe(403);
    expect((await r.fetch("/api/file?path=linked/New.md&expected=", { method: "PUT", body: "y" })).status).toBe(403);
    expect((await r.fetch("/api/append?path=linked/.mica/k/comments/comments.jsonl", { method: "POST", body: "y" })).status).toBe(403);
    expect(await fs.readFile(path.join(outside, "Secret.md"), "utf8")).toBe("outside text");
    expect(await fs.readdir(outside)).toEqual(["Secret.md"]);
  });

  it("does not write through a link even inside the root", async () => {
    const r = await start({ "Doc.md": "x", "notes.txt": "keep" });
    await fs.symlink(path.join(r.folder, "notes.txt"), path.join(r.folder, "Alias.md"));
    const st = (await (await r.fetch("/api/stat?path=Alias.md")).json()) as { stat: { version: string } };
    const res = await r.fetch(`/api/file?path=Alias.md&expected=${st.stat.version}`, { method: "PUT", body: "changed" });
    expect(res.status).toBe(403);
    expect(await fs.readFile(path.join(r.folder, "notes.txt"), "utf8")).toBe("keep");
  });

  it("writes only Markdown documents and sidecar files, and deletes nothing", async () => {
    const r = await start({ "Doc.md": "x" });
    for (const p of ["notes.txt", "index.html", "Page.mdx", "script.js", ".git/config", ".mica/manifest.json", "a/.hidden/Doc.md"]) {
      const res = await r.fetch(`/api/file?path=${encodeURIComponent(p)}&expected=`, { method: "PUT", body: "x" });
      expect(res.status, p).toBe(403);
    }
    expect((await r.fetch("/api/file?path=Doc.md", { method: "DELETE" })).status).toBe(404);
    expect(await fs.readdir(r.folder)).toEqual(["Doc.md"]);
  });

  it("enforces the size bounds of spec 7.5 before reading", async () => {
    const big = new Uint8Array(2 * 1024 * 1024 + 1).fill(0x41);
    const r = await start({ ".mica/k/comments/comments.jsonl": big });
    const res = await r.fetch("/api/file?path=.mica/k/comments/comments.jsonl");
    expect(res.status).toBe(413);
    expect(((await res.json()) as { error: string }).error).toBe("too_large");
    expect((await r.fetch("/api/file?path=Big.md&expected=", { method: "PUT", body: new Uint8Array(4 * 1024 * 1024 + 1) })).status).toBe(413);
    expect((await r.fetch("/api/file?path=Huge.md&expected=", { method: "PUT", body: new Uint8Array(6 * 1024 * 1024) })).status).toBe(413);
  });
});

describe("the configuration directory", () => {
  it("keeps the name there and nowhere in the folder", async () => {
    const r = await start({ "Doc.md": "x" });
    expect(((await (await r.fetch("/api/name")).json()) as { name: string | null }).name).toBeNull();
    const put = await r.fetch("/api/name", { method: "PUT", body: JSON.stringify({ name: "Ines Okafor" }), headers: { "content-type": "application/json" } });
    expect(put.status).toBe(200);
    expect(((await (await r.fetch("/api/name")).json()) as { name: string }).name).toBe("Ines Okafor");
    expect(JSON.parse(await fs.readFile(path.join(r.configDir, "desk.json"), "utf8"))).toEqual({ name: "Ines Okafor" });
    expect(await fs.readdir(r.folder)).toEqual(["Doc.md"]);
    expect((await r.fetch("/api/name", { method: "PUT", body: JSON.stringify({ name: " " }) })).status).toBe(400);
  });

  it("approves a recipe with the command's own records and reports its runs", async () => {
    const doc = "# Weekly\n\n```mica-recipe\nevery: mon\nby: 08:45\ntimezone: Europe/Paris\n---\nUpdate the open items.\n```\n";
    const r = await start({ "Weekly.md": doc });
    const before = (await (await r.fetch("/api/recipe?path=Weekly.md")).json()) as { info: { status: string; hash: string }; due: { approved: string | null } };
    expect(before.info.status).toBe("not_approved");
    const res = await r.fetch("/api/recipe/approve", { method: "POST", body: JSON.stringify({ path: "Weekly.md", name: "Ines Okafor" }), headers: { "content-type": "application/json" } });
    expect(res.status).toBe(200);
    const after = (await res.json()) as { info: { status: string; hash: string }; due: { next: string | null; approved: string | null } };
    expect(after.info.status).toBe("approved");
    expect(after.due.next).toMatch(/Z$/);
    const ws = await openWorkspace(r.folder, { configDir: r.configDir });
    const approvals = await readApprovals(ws);
    expect(approvals.map((a) => [a.document, a.hash, a.actor.name])).toEqual([["Weekly.md", after.info.hash, "Ines Okafor"]]);
    expect(approvals[0]?.actor.via).toBeUndefined();
    await fs.writeFile(
      path.join(r.configDir, "runs.jsonl"),
      `${JSON.stringify({ root: ws.root, document: "Weekly.md", hash: after.info.hash, for: "2026-12-07T07:45:00.000Z", start: "2026-12-07T07:46:00.000Z", end: "2026-12-07T07:47:00.000Z", outcome: "failed", actor: { name: "Ines Okafor" }, violation: "timeout" })}\n`,
    );
    const runs = (await (await r.fetch("/api/recipe?path=Weekly.md")).json()) as { last: { outcome: string; violation: string } };
    expect(runs.last).toMatchObject({ outcome: "failed", violation: "timeout" });
    expect(await fs.readdir(r.folder)).toEqual(["Weekly.md"]);
  });

  it("refuses a recipe request for a path outside the folder", async () => {
    const r = await start({ "Doc.md": "x" });
    expect((await r.fetch("/api/recipe?path=../x.md")).status).toBe(403);
    expect((await r.fetch("/api/recipe?path=nothing.md")).status).toBe(404);
  });
});

describe("the command", () => {
  it("reads its arguments", () => {
    expect(parseArgs([])).toMatchObject({ folder: ".", port: 0, open: true });
    expect(parseArgs(["notes", "--port", "4100", "--no-open"])).toMatchObject({ folder: "notes", port: 4100, open: false });
    expect(parseArgs(["--port=5000"]).port).toBe(5000);
    expect(() => parseArgs(["--port", "80"])).toThrow(UsageError);
    expect(() => parseArgs(["a", "b"])).toThrow(UsageError);
    expect(() => parseArgs(["--shell"])).toThrow(UsageError);
  });

  it("says plainly when the folder is missing, is a file, or cannot be reached", async () => {
    const dir = await tempDir("desk-cli-");
    await fs.writeFile(path.join(dir, "Notes.md"), "# Notes\n");
    expect(await folderProblem(dir)).toBeNull();
    expect(await folderProblem(path.join(dir, "Missing"))).toBe(`there is no folder at ${path.join(dir, "Missing")}`);
    expect(await folderProblem(path.join(dir, "Notes.md"))).toBe(
      `${path.join(dir, "Notes.md")} is a file, not a folder: give the folder that holds your documents`,
    );
    expect(await folderProblem(path.join(dir, "Notes.md", "inside"))).toBe(`there is no folder at ${path.join(dir, "Notes.md", "inside")}`);
  });

  it("exits 1 with the reason, and starts nothing, when the folder cannot be reviewed", async () => {
    const dir = await tempDir("desk-cli-");
    const written: string[] = [];
    const spy = vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
      written.push(String(chunk));
      return true;
    });
    try {
      expect(await main([path.join(dir, "Missing"), "--no-open"])).toBe(1);
    } finally {
      spy.mockRestore();
    }
    expect(written).toEqual([`micadocs-desk: there is no folder at ${path.join(dir, "Missing")}\n`]);
  });

  it("says when the port is taken, and how to choose another", async () => {
    const dir = await tempDir("desk-cli-");
    const app = await fakeApp(dir);
    const taken = http.createServer();
    await new Promise<void>((resolve) => taken.listen(0, "127.0.0.1", resolve));
    const port = (taken.address() as { port: number }).port;
    try {
      const err = await startDesk({ folder: dir, port, appDir: app, configDir: dir }).then(
        (desk) => desk.close().then(() => null),
        (e: unknown) => e,
      );
      expect(startProblem(err, port)).toBe(
        `port ${port} is already in use: choose another with --port, or leave --port out to use a free one`,
      );
    } finally {
      await new Promise<void>((resolve) => taken.close(() => resolve()));
    }
    expect(startProblem(Object.assign(new Error("x"), { code: "EMFILE" }), 0)).toBe("could not start (EMFILE)");
  });

  it("opens the browser with the platform's opener and the address as one argument", () => {
    const url = "http://127.0.0.1:4100/?key=abc&x=$(touch /tmp/x)";
    expect(openerFor("darwin", url)).toEqual({ command: "open", args: [url] });
    expect(openerFor("linux", url)).toEqual({ command: "xdg-open", args: [url] });
    expect(openerFor("win32", url)).toEqual({ command: "rundll32", args: ["url.dll,FileProtocolHandler", url] });
  });
});
