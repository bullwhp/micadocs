// SPDX-License-Identifier: MIT
// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

const render = vi.hoisted(() => ({
  renderDiagram: vi.fn(),
  diagramToPng: vi.fn(),
}));
vi.mock("../src/render.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/render.js")>();
  return { ...actual, renderDiagram: render.renderDiagram, diagramToPng: render.diagramToPng };
});

const { collectDiagramPngs, MAX_EXPORT_DIAGRAMS } = await import("../src/document.js");
const { diagramSourceKey } = await import("../src/source.js");

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

function drawn(width = 320, height = 120) {
  return { ok: true, lang: "mermaid", svg: document.createElementNS("http://www.w3.org/2000/svg", "svg"), width, height, background: "#ffffff" };
}

beforeEach(() => {
  render.renderDiagram.mockReset();
  render.diagramToPng.mockReset();
  render.renderDiagram.mockImplementation(async (_lang: string, source: string) =>
    source.includes("broken") ? { ok: false, lang: "mermaid", message: "Parse error", line: 2 } : drawn(),
  );
  render.diagramToPng.mockImplementation(async () => new Blob([PNG], { type: "image/png" }));
});

describe("collectDiagramPngs", () => {
  it("gives one PNG per distinct drawn fence, keyed by the source hash, base64", async () => {
    const markdown = "```mermaid\nflowchart LR\n  A --> B\n```\n\n```mermaid\nflowchart LR\n  A --> B\n```\n\n```mermaid\nbroken\n```\n";
    const out = await collectDiagramPngs(markdown);
    expect(out).toEqual([{ key: await diagramSourceKey("flowchart LR\n  A --> B"), png: btoa(String.fromCharCode(...PNG)), scale: 2 }]);
    // Drawn for the page, not the screen: light, at a printed column's width.
    expect(render.renderDiagram.mock.calls[0]![2]).toMatchObject({ dark: false });
    expect(render.renderDiagram.mock.calls[0]![3]).toEqual({ width: 640 });
  });

  it("a fence that fails for a passing reason does not use up its key: the same source later still draws", async () => {
    render.renderDiagram.mockImplementationOnce(async () => ({
      ok: false,
      lang: "mermaid",
      message: "Diagrams could not load. Check your connection.",
      line: null,
      transient: true,
    }));
    const fence = "```mermaid\nflowchart LR\n  A --> B\n```\n";
    const out = await collectDiagramPngs(`${fence}\n${fence}\n${fence}`);
    expect(out.map((image) => image.key)).toEqual([await diagramSourceKey("flowchart LR\n  A --> B")]);
    // The third copy is not drawn again: the key has its image.
    expect(render.renderDiagram).toHaveBeenCalledTimes(2);
    expect(render.diagramToPng).toHaveBeenCalledTimes(1);
  });

  it("a fence that fails in one language does not hide the same source in another", async () => {
    const source = '{"data": {"values": [{"a": 1}]}, "mark": "bar"}';
    render.renderDiagram.mockImplementation(async (lang: string) =>
      lang === "vega-lite" ? { ...drawn(), lang } : { ok: false, lang, message: "Parse error", line: 1 },
    );
    const out = await collectDiagramPngs(`\`\`\`mermaid\n${source}\n\`\`\`\n\n\`\`\`vega-lite\n${source}\n\`\`\`\n`);
    expect(out.map((image) => image.key)).toEqual([await diagramSourceKey(source)]);
    expect(render.renderDiagram.mock.calls.map((call) => call[0])).toEqual(["mermaid", "vega-lite"]);
  });

  it("does not try again what is known not to draw, or not to fit, for the same language and source", async () => {
    const broken = "```mermaid\nbroken\n```\n";
    expect(await collectDiagramPngs(`${broken}\n${broken}\n${broken}`)).toEqual([]);
    expect(render.renderDiagram).toHaveBeenCalledTimes(1);
    // Too large even when shrunk: rasterized for the first copy only.
    render.diagramToPng.mockImplementation(async () => new Blob([new Uint8Array(5 * 1024 * 1024)], { type: "image/png" }));
    const big = "```mermaid\nflowchart LR\n  big\n```\n";
    expect(await collectDiagramPngs(big)).toEqual([]);
    const once = render.diagramToPng.mock.calls.length;
    render.diagramToPng.mockClear();
    expect(await collectDiagramPngs(`${big}\n${big}\n${big}`)).toEqual([]);
    expect(render.diagramToPng).toHaveBeenCalledTimes(once);
    // So is a drawing whose image could not be made.
    render.diagramToPng.mockReset();
    render.diagramToPng.mockRejectedValue(new Error("PNG encoding failed"));
    expect(await collectDiagramPngs(`${big}\n${big}`)).toEqual([]);
    expect(render.diagramToPng).toHaveBeenCalledTimes(1);
  });

  it("a document without a drawn fence gives nothing and renders nothing", async () => {
    expect(await collectDiagramPngs("# Plain\n\n```js\nx\n```")).toEqual([]);
    expect(render.renderDiagram).not.toHaveBeenCalled();
  });

  it("stays within the limits: count, and a PNG too large even when shrunk is left out", async () => {
    const many = Array.from({ length: MAX_EXPORT_DIAGRAMS + 5 }, (_, i) => `\`\`\`mermaid\nflowchart LR\n  N${i}\n\`\`\``).join("\n\n");
    expect(await collectDiagramPngs(many)).toHaveLength(MAX_EXPORT_DIAGRAMS);
    expect(await collectDiagramPngs(many, { maxDiagrams: 3 })).toHaveLength(3);
    render.diagramToPng.mockImplementation(async () => new Blob([new Uint8Array(5 * 1024 * 1024)], { type: "image/png" }));
    expect(await collectDiagramPngs("```mermaid\nflowchart LR\n  big\n```")).toEqual([]);
  });

  it("says the scale it drew at when the side limit forced less than 2x", async () => {
    render.renderDiagram.mockImplementationOnce(async () => drawn(16_000, 400));
    const out = await collectDiagramPngs("```mermaid\nflowchart LR\n  wide\n```");
    expect(out[0]!.scale).toBe(0.5);
    expect(render.diagramToPng.mock.calls[0]![1]).toBe(0.5);
  });

  it("reads the source without comment markers", async () => {
    const out = await collectDiagramPngs("```mermaid\nflowchart LR\n  A --> <!--mica:c:abc12345-->B<!--/mica:c:abc12345-->\n```");
    expect(out[0]!.key).toBe(await diagramSourceKey("flowchart LR\n  A --> B"));
  });
});
