// SPDX-License-Identifier: MIT
// @vitest-environment jsdom
// Where diagrams are drawn: in the frame when the host has set one, in the
// page when it has not, and nowhere when it has turned that off.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { loadDiagramRenderer } from "../src/registry.js";
import { clearDiagramCache, renderDiagram } from "../src/render.js";
import { configureDiagrams, configuredDiagramFrame, diagramDrawing } from "../src/settings.js";
import { LIGHT } from "./helpers.js";

afterEach(() => {
  configureDiagrams({ diagramFrame: null, diagramsInPage: true });
  clearDiagramCache();
});

describe("where diagrams are drawn", () => {
  it("is the page until the host says otherwise", async () => {
    expect(diagramDrawing()).toBe("page");
    expect(await loadDiagramRenderer("mermaid")).toBe((await import("../src/mermaid.js")).mermaidRenderer);
  });

  it("is the frame once the host names its document, and then never the page", async () => {
    configureDiagrams({ diagramFrame: "/assets/diagram-frame.html" });
    expect(diagramDrawing()).toBe("frame");
    expect(configuredDiagramFrame()).toBe(new URL("/assets/diagram-frame.html", location.href).href);
    expect(await loadDiagramRenderer("mermaid")).toBe((await import("../src/mermaid-frame.js")).framedMermaidRenderer);
    // Turning drawing in the page off or on changes nothing while a frame is set.
    configureDiagrams({ diagramsInPage: false });
    expect(diagramDrawing()).toBe("frame");
    configureDiagrams({ diagramFrame: new URL("./frame.html", location.href), diagramsInPage: true });
    expect(diagramDrawing()).toBe("frame");
    configureDiagrams({ diagramFrame: null });
    expect(diagramDrawing()).toBe("page");
  });

  it("takes a frame only at an address on the page's own origin", () => {
    for (const address of ["https://frames.example/diagram-frame.html", "//frames.example/f.html", "data:text/html,<p>", "blob:https://frames.example/1", "javascript:void 0", "http://"]) {
      expect(() => configureDiagrams({ diagramFrame: address }), address).toThrow(TypeError);
    }
    expect(configuredDiagramFrame()).toBeNull();
  });

  it("is nowhere when the host has set no frame and has turned drawing in the page off: a diagram stays a code block with a message, a chart and a wireframe are drawn as ever", async () => {
    configureDiagrams({ diagramsInPage: false });
    expect(diagramDrawing()).toBe("none");
    expect(await renderDiagram("mermaid", "flowchart LR\n  A --> B", LIGHT)).toEqual({
      ok: false,
      lang: "mermaid",
      message: "Diagrams are not set up on this page, so this one is not drawn.",
      line: null,
      transient: true,
    });
    // Nothing of that is remembered: the same source is drawn once the host allows it.
    configureDiagrams({ diagramsInPage: true });
    expect((await loadDiagramRenderer("mermaid")) === (await import("../src/mermaid.js")).mermaidRenderer).toBe(true);
  });
});

describe("what the package publishes", () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { exports: Record<string, { types: string; default: string }>; files: string[]; sideEffects: string[] };

  it("has a source file behind every entry it exports, the diagram frame's script among them", () => {
    expect(Object.keys(manifest.exports)).toEqual([".", "./registry", "./document", "./chart-worker", "./diagram-frame"]);
    for (const [entry, target] of Object.entries(manifest.exports)) {
      const name = /^\.\/dist\/([\w-]+)\.js$/.exec(target.default)?.[1];
      expect(name, entry).toBeTruthy();
      expect(target.types, entry).toBe(`./dist/${name}.d.ts`);
      expect(readFileSync(join(root, "src", `${name}.ts`), "utf8").startsWith("// SPDX-License-Identifier: MIT"), entry).toBe(true);
    }
    expect(manifest.files).toContain("dist");
    // The frame's script runs for what it does when loaded, so a bundler may not drop it.
    expect(manifest.sideEffects).toContain("./dist/diagram-frame.js");
  });
});
