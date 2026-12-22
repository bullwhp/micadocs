// SPDX-License-Identifier: MIT
// @vitest-environment jsdom
import { extractSource } from "@wirelith/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearDiagramCache, renderDiagram, type DrawnDiagram } from "../src/render.js";
import { createDiagramToolbar } from "../src/toolbar.js";
import { WIREFRAME_STARTER_SOURCE } from "../src/wireframe-source.js";
import { LIGHT } from "./helpers.js";

async function drawnWireframe(): Promise<DrawnDiagram> {
  const result = await renderDiagram("wirelith", WIREFRAME_STARTER_SOURCE, LIGHT);
  if (!result.ok) throw new Error(result.message);
  return result;
}

const actions = (bar: HTMLElement) => Array.from(bar.querySelectorAll("button")).map((button) => button.dataset.action);
const button = (bar: HTMLElement, action: string) => bar.querySelector<HTMLButtonElement>(`button[data-action="${action}"]`)!;

beforeEach(clearDiagramCache);
afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = "";
});

describe("createDiagramToolbar", () => {
  it("names itself and its buttons, and marks the ones that need a drawing", () => {
    const bar = createDiagramToolbar({ lang: "mermaid", source: () => "flowchart LR", result: () => null });
    expect(bar.className).toBe("diagram-actions");
    expect(bar.getAttribute("role")).toBe("toolbar");
    expect(bar.getAttribute("aria-label")).toBe("Mermaid diagram");
    expect(actions(bar)).toEqual(["copy", "svg", "png"]);
    expect(button(bar, "copy").getAttribute("aria-label")).toBe("Copy diagram source");
    expect(button(bar, "copy").dataset.needsRender).toBeUndefined();
    expect(button(bar, "svg").dataset.needsRender).toBe("true");
    expect(button(bar, "png").className).toBe("diagram-action");
  });

  it("has a full-screen button only when the host can show one, and a data button only for a chart", () => {
    const target = { source: () => "", result: () => null };
    expect(actions(createDiagramToolbar({ lang: "vega-lite", ...target }))).toEqual(["copy", "svg", "png", "data"]);
    expect(actions(createDiagramToolbar({ lang: "wirelith", ...target }, { onExpand: () => undefined }))).toEqual(["copy", "expand", "svg", "png"]);
  });

  it("shows a word on a button unless the host gave an icon, which is set as path data", () => {
    const bar = createDiagramToolbar({ lang: "mermaid", source: () => "", result: () => null }, { icons: { copy: "M0 0h24v24H0z" }, classPrefix: "cm-diagram" });
    expect(bar.className).toBe("cm-diagram-actions");
    expect(button(bar, "copy").querySelector("svg path")!.getAttribute("d")).toBe("M0 0h24v24H0z");
    expect(button(bar, "copy").textContent).toBe("");
    expect(button(bar, "svg").textContent).toBe("SVG");
    const odd = createDiagramToolbar({ lang: "mermaid", source: () => "", result: () => null }, { classPrefix: 'x" onclick="alert(1)' });
    expect(odd.className).toBe("diagram-actions");
  });

  it("copies the source as the document has it, and says so only when it happened", async () => {
    vi.useFakeTimers();
    const copyText = vi.fn(async () => true);
    const bar = createDiagramToolbar({ lang: "mermaid", source: () => "flowchart LR\n  A --> B", result: () => null }, { copyText });
    button(bar, "copy").click();
    await vi.advanceTimersByTimeAsync(0);
    expect(copyText).toHaveBeenCalledWith("flowchart LR\n  A --> B");
    expect(button(bar, "copy").dataset.state).toBe("copied");
    expect(button(bar, "copy").textContent).toBe("Copied");
    await vi.advanceTimersByTimeAsync(3000);
    expect(button(bar, "copy").dataset.state).toBeUndefined();
    expect(button(bar, "copy").textContent).toBe("Copy");
    copyText.mockResolvedValueOnce(false);
    button(bar, "copy").click();
    await vi.advanceTimersByTimeAsync(0);
    expect(button(bar, "copy").dataset.state).toBe("failed");
    expect(button(bar, "copy").dataset.tooltip).toBe("Couldn't copy");
  });

  it("does nothing for a drawing that is not there", () => {
    const save = vi.fn();
    const onExpand = vi.fn();
    const bar = createDiagramToolbar({ lang: "mermaid", source: () => "x", result: () => null }, { save, onExpand });
    button(bar, "svg").click();
    button(bar, "png").click();
    button(bar, "expand").click();
    expect(save).not.toHaveBeenCalled();
    expect(onExpand).not.toHaveBeenCalled();
  });

  it("hands the host a fresh copy to show full screen", async () => {
    const result = await drawnWireframe();
    const onExpand = vi.fn();
    const bar = createDiagramToolbar({ lang: "wirelith", source: () => WIREFRAME_STARTER_SOURCE, result: () => result }, { onExpand });
    button(bar, "expand").click();
    expect(onExpand).toHaveBeenCalledTimes(1);
    const [svg, given, label] = onExpand.mock.calls[0]!;
    expect(svg).not.toBe(result.svg);
    expect((svg as SVGSVGElement).id).not.toBe(result.svg.id);
    expect(given).toBe(result);
    expect(label).toBe("Wirelith wireframe");
  });

  it("saves a wireframe as an SVG file that carries its source", async () => {
    const result = await drawnWireframe();
    const saved: Array<{ blob: Blob; name: string }> = [];
    const bar = createDiagramToolbar(
      { lang: "wirelith", source: () => WIREFRAME_STARTER_SOURCE, result: () => result },
      { save: (blob, name) => saved.push({ blob, name }) },
    );
    button(bar, "svg").click();
    await vi.waitFor(() => expect(saved).toHaveLength(1));
    expect(saved[0]!.name).toBe("wirelith-wireframe.svg");
    expect(saved[0]!.blob.type).toBe("image/svg+xml");
    expect(extractSource(await saved[0]!.blob.text())).toBe(WIREFRAME_STARTER_SOURCE);
  });

  it("opens a chart's data from its button", () => {
    const result = { ok: true, lang: "vega-lite", svg: document.createElementNS("http://www.w3.org/2000/svg", "svg"), width: 10, height: 10, background: "#fff", label: "Sales", table: { columns: ["region"], rows: [["North"]] } } as DrawnDiagram;
    const bar = createDiagramToolbar({ lang: "vega-lite", source: () => "{}", result: () => result });
    document.body.appendChild(bar);
    button(bar, "data").click();
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain("Sales — data");
    expect(dialog.querySelector("td")!.textContent).toBe("North");
  });
});
