// SPDX-License-Identifier: MIT
// A document with no drawn fence loads none of the drawing libraries: from
// the main entry point they are reachable only through a dynamic import(),
// and the charting libraries only from the worker's own entry point.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = join(dirname(fileURLToPath(import.meta.url)), "..", "src");

const STATIC_RE = /^\s*(?:import|export)\s[^;]*?\sfrom\s+"([^"]+)";|^\s*import\s+"([^"]+)";/gm;
const TYPE_ONLY_RE = /^\s*(?:import|export)\s+type\s/;
const DYNAMIC_RE = /import\(\s*"([^"]+)"\s*\)/g;

interface Reach {
  packages: Set<string>;
  dynamic: Set<string>;
}

/** Every package `entry` loads by following static imports only, and every module it imports dynamically. */
function reach(entry: string): Reach {
  const seen = new Set<string>();
  const out: Reach = { packages: new Set(), dynamic: new Set() };
  const visit = (file: string) => {
    if (seen.has(file)) return;
    seen.add(file);
    const text = readFileSync(join(SRC, file), "utf8");
    for (const match of text.matchAll(STATIC_RE)) {
      if (TYPE_ONLY_RE.test(match[0])) continue;
      const specifier = match[1] ?? match[2]!;
      if (specifier.startsWith("./")) visit(specifier.slice(2).replace(/\.js$/, ".ts"));
      else out.packages.add(specifier);
    }
    for (const match of text.matchAll(DYNAMIC_RE)) out.dynamic.add(match[1]!);
  };
  visit(entry);
  return out;
}

describe("what loading an entry point brings with it", () => {
  it("the main entry: the sanitizer's library and the marker functions, and nothing that draws", () => {
    const main = reach("index.ts");
    expect([...main.packages].sort()).toEqual(["@micadocs/core/markers", "dompurify"]);
    expect([...main.dynamic].sort()).toEqual(["./chart.js", "./mermaid-frame.js", "./mermaid.js", "./wireframe.js"]);
  });

  it("the registry entry brings nothing at all, so a Markdown renderer can ask it which fences to mark", () => {
    expect([...reach("registry.ts").packages]).toEqual([]);
  });

  it("each renderer brings only its own library", () => {
    // The diagram renderer's check of a source asks the sanitizer's library what a character reference stands for. The main entry has loaded that library already.
    expect([...reach("mermaid.ts").packages].sort()).toEqual(["dompurify", "mermaid"]);
    // The page's half of the diagram frame holds no drawing library at all; the frame's own script holds the diagram library and no other.
    expect([...reach("mermaid-frame.ts").packages]).toEqual([]);
    expect([...reach("mermaid-frame.ts").dynamic]).toEqual([]);
    expect([...reach("diagram-frame.ts").packages].sort()).toEqual(["dompurify", "mermaid"]);
    expect([...reach("diagram-frame.ts").dynamic]).toEqual([]);
    expect([...reach("wireframe.ts").packages]).toEqual(["@wirelith/core"]);
    // The page's half of a chart holds no charting library at all.
    expect([...reach("chart.ts").packages]).toEqual([]);
  });

  it("the charting libraries are reachable only from the worker's entry", () => {
    expect([...reach("chart-worker.ts").packages].sort()).toEqual(["vega", "vega-interpreter", "vega-lite"]);
    for (const entry of ["index.ts", "document.ts", "chart.ts", "mermaid.ts", "wireframe.ts"]) {
      const packages = reach(entry).packages;
      for (const name of ["vega", "vega-lite", "vega-interpreter"]) expect(packages.has(name), `${entry} loads ${name}`).toBe(false);
    }
  });

  it("the Markdown parser comes only with the document entry", () => {
    expect(reach("document.ts").packages.has("@lezer/markdown")).toBe(true);
    expect(reach("index.ts").packages.has("@lezer/markdown")).toBe(false);
  });

  it("the worker installs its canvas stand-in before the charting library starts", () => {
    const text = readFileSync(join(SRC, "chart-worker.ts"), "utf8");
    const imports = [...text.matchAll(STATIC_RE)].filter((match) => !TYPE_ONLY_RE.test(match[0])).map((match) => match[1] ?? match[2]);
    expect(imports[0]).toBe("./chart-worker-canvas.js");
  });
});
