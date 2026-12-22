// SPDX-License-Identifier: MIT
/**
 * The page the browser tests drive. It imports the built package, as a host
 * would, and puts what the tests call on `window`.
 *
 * On a page whose `<html>` carries `data-trusted-types`, it also does what a
 * host does under Trusted Types: it starts the chart worker through a policy
 * of its own, and with the value `default` it installs a `default` policy
 * that passes one thing only. Every policy made and every string the
 * `default` policy was asked about is kept for the tests to read.
 */
import {
  clearDiagramCache,
  configureDiagrams,
  DIAGRAM_STYLES,
  diagramResultOf,
  diagramToPng,
  hydrateDiagrams,
  LIGHT_DIAGRAM_THEME,
  renderDiagram,
  sanitizeDiagramSvg,
  standaloneDiagramSvg,
} from "../../dist/index.js";
import chartWorkerAddress from "../../dist/chart-worker.js?worker&url";

/** What the browser's policy factory gives a page. A trusted value is typed as the string the page's interfaces declare. */
interface PolicyFactory {
  createPolicy(
    name: string,
    rules: Partial<Record<"createHTML" | "createScript" | "createScriptURL", (input: string, type: string, sink: string) => string | null>>,
  ): { createScriptURL(input: string): string };
}

/** A plain string the browser asked the `default` policy about. */
interface Asked {
  type: string;
  sink: string;
  markup: boolean;
  passed: boolean;
}

const mode = document.documentElement.dataset.trustedTypes;
const factory = (window as unknown as { trustedTypes?: PolicyFactory }).trustedTypes;
const policies: string[] = [];
const asked: Asked[] = [];
let hostWorker: (() => Worker) | null = null;

if (mode && factory) {
  // Keep the name of every policy anything on the page makes, or tries to.
  const create = factory.createPolicy.bind(factory);
  factory.createPolicy = (name, rules) => {
    policies.push(name);
    return create(name, rules);
  };

  // The host's own policy: it turns one string into a script address, the chart worker's.
  const address = new URL(chartWorkerAddress, location.href).href;
  const host = factory.createPolicy("test-page", {
    createScriptURL(input) {
      if (input !== address) throw new TypeError("only the chart worker is started");
      return input;
    },
  });
  hostWorker = () => new Worker(host.createScriptURL(address), { type: "module" });
  configureDiagrams({ chartWorker: hostWorker });

  if (mode === "default") {
    // The narrowest rule that lets the diagram library write its style
    // sheet: a string with no `<` in it, set as an element's content, can
    // only ever become text. Everything else is refused.
    const rule = (input: string, type: string, sink: string): string | null => {
      const passed = type === "TrustedHTML" && sink === "Element innerHTML" && !input.includes("<");
      asked.push({ type, sink, markup: input.includes("<"), passed });
      return passed ? input : null;
    };
    factory.createPolicy("default", { createHTML: rule, createScript: rule, createScriptURL: rule });
  }
}

// A page that names a frame has its diagrams laid out there, as a host sets it up once.
const framed = document.documentElement.dataset.frame;
if (framed) configureDiagrams({ diagramFrame: new URL(framed, location.href) });

const api = {
  /** Have diagrams laid out in the frame whose document is at `address`, in the page, or nowhere, from now on. */
  drawDiagramsIn(where: { frame: string } | "page" | "nowhere") {
    if (typeof where === "object") configureDiagrams({ diagramFrame: new URL(where.frame, location.href) });
    else configureDiagrams({ diagramFrame: null, diagramsInPage: where === "page" });
    clearDiagramCache();
  },
  /** Give drawings a font of the host's, as WOFF2 bytes in base64, or take it away. */
  font(base64: string | null) {
    configureDiagrams({ font: base64 === null ? null : { family: "Test Face", faces: [{ source: Uint8Array.from(atob(base64), (char) => char.charCodeAt(0)) }] } });
    clearDiagramCache();
  },
  /** What this page's own document has loaded, by path, and the frames in it. A frame's own loads are not among them. */
  loaded() {
    return {
      paths: performance.getEntriesByType("resource").map((entry) => new URL(entry.name).pathname),
      frames: Array.from(document.querySelectorAll("iframe")).map((frame) => ({ sandbox: frame.getAttribute("sandbox"), shown: getComputedStyle(frame).visibility !== "hidden" })),
    };
  },
  /** Put placeholders in the page as a Markdown renderer would, draw them, and report each block's state. */
  async draw(fences: Array<{ lang: string; source: string }>) {
    const root = document.getElementById("root")!;
    // Built node by node: under Trusted Types this page has no policy for markup of its own.
    root.replaceChildren(
      ...fences.map((fence) => {
        const pre = document.createElement("pre");
        pre.dataset.diagram = fence.lang;
        const code = document.createElement("code");
        code.textContent = fence.source;
        pre.append(code);
        return pre;
      }),
    );
    await hydrateDiagrams(root, { theme: LIGHT_DIAGRAM_THEME, lazy: false });
    return Array.from(root.querySelectorAll<HTMLElement>("pre")).map((pre) => {
      const result = diagramResultOf(pre);
      const view = pre.querySelector(".diagram-view");
      return {
        state: pre.dataset.diagramState,
        error: pre.querySelector(".diagram-error")?.textContent ?? null,
        label: view?.getAttribute("aria-label") ?? null,
        text: view?.textContent ?? "",
        tags: Array.from(new Set(Array.from(view?.querySelectorAll("*") ?? []).map((el) => el.localName))).sort(),
        data: Array.from(new Set(Array.from(view?.querySelectorAll("*") ?? []).flatMap((el) => el.getAttributeNames().filter((name) => name.startsWith("data-"))))).sort(),
        rootRules: (view?.querySelector("svg > style")?.textContent ?? "").split("\n").filter((rule) => /^#[\w-]+ \{/.test(rule)),
        width: result?.ok ? result.width : 0,
        height: result?.ok ? result.height : 0,
        box: view?.querySelector("svg")?.getBoundingClientRect().width ?? 0,
      };
    });
  },
  /** The first bytes of a PNG of `source`, and the standalone SVG it was made from. */
  async image(lang: "mermaid" | "vega-lite" | "wirelith", source: string) {
    const result = await renderDiagram(lang, source, LIGHT_DIAGRAM_THEME, { width: 640 });
    if (!result.ok) return { error: result.message };
    const png = new Uint8Array(await (await diagramToPng(result, 1)).arrayBuffer());
    return { signature: Array.from(png.slice(0, 8)), bytes: png.length, svg: await standaloneDiagramSvg(result) };
  },
  /**
   * Sanitize a renderer's raw markup as the package does and put it in the
   * page as a drawn block, under the package's own style sheet or under
   * none, with a paragraph after it. `force` is set on the drawing's root
   * once it is in the page, as a style the sanitizer let through would be.
   * Reports what the page then shows.
   */
  place(markup: string, rootId: string, options: { styles: boolean; force?: Record<string, string> }) {
    const root = document.getElementById("root")!;
    document.getElementById("diagram-styles")?.remove();
    if (options.styles) {
      const sheet = document.createElement("style");
      sheet.id = "diagram-styles";
      sheet.textContent = DIAGRAM_STYLES;
      document.head.append(sheet);
    }
    const clean = sanitizeDiagramSvg(markup, rootId);
    if (!clean) {
      root.replaceChildren();
      return null;
    }
    const block = document.createElement("pre");
    block.className = "diagram-block";
    block.dataset.diagramState = "rendered";
    const view = document.createElement("div");
    view.className = "diagram-view";
    view.append(clean.svg);
    block.append(view);
    const after = document.createElement("p");
    after.textContent = "after the drawing";
    root.replaceChildren(block, after);
    for (const [name, value] of Object.entries(options.force ?? {})) clean.svg.style.setProperty(name, value);
    const style = getComputedStyle(clean.svg);
    // A point of the page far from the block: the bottom right corner of the window.
    const far = document.elementFromPoint(window.innerWidth - 4, window.innerHeight - 4);
    return {
      css: clean.svg.querySelector("style")?.textContent ?? "",
      position: style.position,
      zIndex: style.zIndex,
      afterShown: getComputedStyle(after).display !== "none" && after.getBoundingClientRect().height > 0,
      coversFarCorner: far !== null && clean.svg.contains(far),
    };
  },
  /** Who starts the chart worker from now on: the package itself, or this page through its own policy. */
  startWorkerFrom(who: "package" | "page") {
    configureDiagrams({ chartWorker: who === "page" ? hostWorker : null });
  },
  /** The policies made on this page, by name and in order, and what the `default` policy was asked. */
  trusted() {
    return { policies: [...policies], asked: [...asked] };
  },
};

(window as unknown as { __diagrams: typeof api }).__diagrams = api;
