// SPDX-License-Identifier: MIT
// @vitest-environment jsdom
/** How the app opens addresses, inserts rendered HTML and names its Trusted Types policies. */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DocImages } from "../src/app/doc-images.js";
import { appEditorHost, openInNewTab } from "../src/app/editor-host.js";
import { FolderLinks } from "../src/app/folder-links.js";
import { MICA_LINK_NOTE, MICA_LINK_TEXT, MICA_URL, micaLink } from "../src/app/mica-link.js";
import { HTML_POLICY, WORKER_POLICY, type TrustedRules } from "../src/app/trusted.js";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.doUnmock("@micadocs/diagrams");
  vi.resetModules();
  document.head.replaceChildren();
  document.body.replaceChildren();
});

/** A stand-in for the browser's Trusted Types that records each policy's rules. */
function fakeTrustedTypes(): Map<string, TrustedRules> {
  const policies = new Map<string, TrustedRules>();
  vi.stubGlobal("trustedTypes", {
    createPolicy(name: string, rules: TrustedRules) {
      policies.set(name, rules);
      return {
        createHTML: (input: string) => (rules.createHTML as (i: string) => string)(input),
        createScriptURL: (input: string) => (rules.createScriptURL as (i: string) => string)(input),
      };
    },
  });
  return policies;
}

describe("opening an address", () => {
  it("opens a web address in a new tab with no opener and no referrer", () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    openInNewTab("https://example.com/a?b=1#c");
    expect(open).toHaveBeenCalledWith("https://example.com/a?b=1#c", "_blank", "noopener,noreferrer");
  });

  it("opens nothing that is not an absolute http or https address", () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    for (const url of ["javascript:alert(1)", "java\tscript:alert(1)", " javascript:alert(1)", "data:text/html,x", "file:///etc/passwd", "blob:https://example.com/x", "//example.com", "/path", "notes/Doc.md", "mica://doc/abc", ""]) {
      openInNewTab(url);
    }
    expect(open).not.toHaveBeenCalled();
  });

  it("gives the editor a host that opens beside the app instead of leaving it, and answers from the folder", () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    const openDocument = vi.fn();
    let path: string | null = null;
    const links = new FolderLinks(async () => null, () => {});
    links.setTree({ root: "", folders: [{ id: "notes", name: "notes", parent: "" }], docs: [{ id: "Other.md", name: "Other.md", folder: "" }], files: [] });
    const host = appEditorHost({ links, images: new DocImages({ read: async () => null }, () => {}), path: () => path, openDocument });
    host.openLink("https://example.com/");
    expect(open).toHaveBeenCalledWith("https://example.com/", "_blank", "noopener,noreferrer");
    // The page itself stays where it is: an address the editor asks for opens beside it.
    expect(open).toHaveBeenCalledTimes(1);
    expect(host.documentUrl?.()).toBeNull();
    const link = { kind: "path" as const, raw: "[x](Other.md)", start: 0, end: 13, key: "Other.md", target: "Other.md", fragment: null };
    expect(typeof host.links === "function" && host.links(link)).toBeNull();
    path = "notes/My plan.md";
    expect(host.documentUrl?.()).toBe("/notes/My%20plan.md");
    expect(typeof host.links === "function" && host.links({ ...link, key: "../Other.md", target: "../Other.md" })).toMatchObject({ status: "resolved", docId: "Other.md" });
    host.openDocument?.("Other.md", "part", { newTab: true });
    expect(openDocument).toHaveBeenCalledWith("Other.md", "part");
  });
});

describe("the link to hosted Mica", () => {
  it("is one plain link with a sentence beside it, opened in a new tab with no opener and no referrer", () => {
    const openLink = vi.fn();
    const fetched = vi.fn();
    vi.stubGlobal("fetch", fetched);
    const p = micaLink({ openLink });
    document.body.append(p);
    const anchors = p.querySelectorAll("a");
    expect(anchors.length).toBe(1);
    const a = anchors[0] as HTMLAnchorElement;
    expect(MICA_URL).toBe("https://micadocs.com");
    expect(a.getAttribute("href")).toBe("https://micadocs.com");
    expect(a.textContent).toBe("Open this folder in Mica");
    expect(MICA_LINK_TEXT).toBe("Open this folder in Mica");
    expect(a.getAttribute("target")).toBe("_blank");
    expect(a.getAttribute("rel")).toBe("noopener noreferrer");
    expect(a.getAttribute("referrerpolicy")).toBe("no-referrer");
    expect(p.textContent).toBe(`Open this folder in Mica. ${MICA_LINK_NOTE}`);
    expect(MICA_LINK_NOTE).toBe("Hosted Mica opens the same files and adds what needs a server, such as sharing and live co-editing.");
    const followed = a.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    expect(followed).toBe(false);
    // The address the host is handed has nothing added: no path, no query, no fragment.
    expect(openLink).toHaveBeenCalledTimes(1);
    expect(openLink).toHaveBeenCalledWith("https://micadocs.com/");
    expect(fetched).not.toHaveBeenCalled();
    expect(p.querySelector("img, script, iframe, link")).toBeNull();
  });
});

describe("rendered HTML", () => {
  it("has one way into the page: no other line of the app's code hands the browser markup, or evaluates a string", () => {
    const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../src");
    const sinks = /\.innerHTML\s*=|\.outerHTML\s*=|insertAdjacentHTML|new DOMParser|createContextualFragment|document\.write|\.srcdoc\s*=|setHTMLUnsafe|\beval\(|new Function\(|setAttribute\(\s*["']on/;
    const found: string[] = [];
    for (const name of fs.readdirSync(dir, { recursive: true }) as string[]) {
      if (!name.endsWith(".ts")) continue;
      fs.readFileSync(path.join(dir, name), "utf8")
        .split("\n")
        .forEach((line, i) => {
          if (sinks.test(line) && !/^\s*(\*|\/\/|\/\*)/.test(line)) found.push(`${name.replace(/\\/g, "/")}:${i + 1}: ${line.trim()}`);
        });
    }
    expect(found.length).toBe(1);
    expect(found[0]).toMatch(/^app\/rendered-html\.ts:\d+: container\.innerHTML = asHtml\(html\);$/);
  });


  it("is inserted by one function that takes Markdown, never HTML", async () => {
    const { renderInto } = await import("../src/app/rendered-html.js");
    const box = document.createElement("div");
    const found = renderInto(box, "# Title\n\n<script>window.__ran = 1</script>\n\n$x$\n", { math: true, allowHtml: true });
    expect(box.querySelector("h1")?.textContent).toBe("Title");
    expect(box.querySelector("script")).toBeNull();
    expect(found).toEqual({ math: 1, diagrams: [], recipes: 0, images: [], anchorKey: null });
    expect("html" in found).toBe(false);
  });

  it("passes through a policy that knows only the string being inserted", async () => {
    const policies = fakeTrustedTypes();
    const { renderInto } = await import("../src/app/rendered-html.js");
    const box = document.createElement("div");
    renderInto(box, "Some **bold** text.\n", {});
    expect(box.querySelector("strong")?.textContent).toBe("bold");
    expect([...policies.keys()]).toEqual([HTML_POLICY]);
    expect(HTML_POLICY).toBe("micadocs-desk-render");
    const rules = policies.get(HTML_POLICY) as TrustedRules;
    // Outside an insertion the policy passes nothing, not even what it passed a moment ago.
    expect(() => rules.createHTML?.(box.innerHTML)).toThrow(TypeError);
    expect(() => rules.createHTML?.("<img src=x onerror=alert(1)>")).toThrow(TypeError);
    expect(() => rules.createHTML?.("")).toThrow(TypeError);
    expect(rules.createScriptURL).toBeUndefined();
    renderInto(box, "Again.\n", {});
    expect(box.textContent?.trim()).toBe("Again.");
  });
});

describe("the page's other policies", () => {
  it("makes no default policy, and keeps the diagram library out of the page", async () => {
    const policies = fakeTrustedTypes();
    vi.stubGlobal("Worker", class {});
    const configured: unknown[] = [];
    vi.doMock("@micadocs/diagrams", () => ({ configureDiagrams: (settings: unknown) => configured.push(settings) }));
    const { setDiagramFrame, setupPage } = await import("../src/app/page.js");
    setupPage({ styles: "./assets/content.css", chartWorker: "./assets/chart-worker.js" });
    // Before the frame's address is known, a diagram is drawn nowhere: never in the page.
    expect(configured).toEqual([{ chartWorker: expect.any(Function), diagramsInPage: false }]);
    setDiagramFrame("/frame/key/diagram-frame.html");
    expect(configured.slice(1)).toEqual([{ diagramFrame: "/frame/key/diagram-frame.html" }]);
    // A string that reaches a parser with no named policy behind it has no rule to pass it: the browser refuses it.
    expect(policies.has("default")).toBe(false);
    expect(await import("../src/app/trusted.js")).not.toHaveProperty("installDefaultPolicy");
  });

  it("tells the diagrams where their frame is when the page starts, where the build knows it", async () => {
    fakeTrustedTypes();
    vi.stubGlobal("Worker", class {});
    const configured: unknown[] = [];
    vi.doMock("@micadocs/diagrams", () => ({ configureDiagrams: (settings: unknown) => configured.push(settings) }));
    const { setupPage } = await import("../src/app/page.js");
    setupPage({ styles: "./assets/content.css", chartWorker: "./assets/chart-worker.js", diagramFrame: "./diagram-frame.html" });
    expect(configured).toEqual([{ chartWorker: expect.any(Function), diagramsInPage: false }, { diagramFrame: "./diagram-frame.html" }]);
  });

  it("starts the chart worker from its one address, on the page's own origin", async () => {
    const policies = fakeTrustedTypes();
    const started: { url: string; options: WorkerOptions }[] = [];
    vi.stubGlobal(
      "Worker",
      class {
        constructor(url: string, options: WorkerOptions) {
          started.push({ url, options });
        }
        postMessage(): void {}
        terminate(): void {}
        addEventListener(): void {}
        removeEventListener(): void {}
      },
    );
    const { setupPage } = await import("../src/app/page.js");
    setupPage({ styles: "./assets/content.css", chartWorker: "./assets/chart-worker.js" });
    expect(WORKER_POLICY).toBe("micadocs-desk-worker");
    expect([...policies.keys()]).toEqual([WORKER_POLICY]);
    const rules = policies.get(WORKER_POLICY) as TrustedRules;
    const address = new URL("./assets/chart-worker.js", document.baseURI).href;
    expect(rules.createScriptURL?.(address)).toBe(address);
    for (const other of ["https://example.com/worker.js", "data:text/javascript,1", "blob:x", `${address}?x`, "./assets/other.js"]) {
      expect(() => rules.createScriptURL?.(other), other).toThrow(TypeError);
    }
    expect(rules.createHTML).toBeUndefined();
    // The page links the content style sheet once, however often it is set up.
    setupPage({ styles: "./assets/content.css", chartWorker: "./assets/chart-worker.js" });
    const sheets = [...document.head.querySelectorAll('link[rel="stylesheet"]')];
    expect(sheets.map((l) => l.getAttribute("href"))).toEqual(["./assets/content.css"]);
  });

  it("goes without a policy the page's own policy does not allow, leaving the browser to refuse the string", async () => {
    vi.stubGlobal("trustedTypes", {
      createPolicy() {
        throw new TypeError("not allowed by the page's policy");
      },
    });
    const { trustedPolicy } = await import("../src/app/trusted.js");
    expect(trustedPolicy("anything", {})).toBeNull();
  });

  it("refuses a chart worker on another origin", async () => {
    const { setupPage } = await import("../src/app/page.js");
    expect(() => setupPage({ styles: "./assets/content.css", chartWorker: "https://example.com/chart-worker.js" })).toThrow("own origin");
  });
});
