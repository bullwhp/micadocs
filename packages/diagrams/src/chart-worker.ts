// SPDX-License-Identifier: MIT
/**
 * The chart worker: draws one Vega-Lite chart as an SVG string, off the main
 * thread. A host's bundler points at this file to build the worker.
 *
 * The page runs the chart policy first, gives every job a few seconds, and
 * terminates this worker when one overruns. Only the SVG string goes back,
 * and the page sanitizes it like any other drawing.
 *
 * - No `eval`: expressions run through an interpreter.
 * - No fetch, no window, no navigation: the loader refuses everything.
 * - No DOM renderer.
 * - Text is measured in the host's font when the page sends one, so labels
 *   sit where the page will draw them.
 */
// Keep this import first: it must run before the charting library starts up.
import { releaseCanvasShim } from "./chart-worker-canvas.js";
import { drawChart } from "./chart-render.js";
import type { ChartWorkerRequest, ChartWorkerResponse } from "./chart-messages.js";

releaseCanvasShim();

let fontsReady: Promise<boolean> = Promise.resolve(false);

async function loadFonts(request: Extract<ChartWorkerRequest, { kind: "fonts" }>): Promise<boolean> {
  const set = (globalThis as unknown as { fonts?: FontFaceSet }).fonts;
  if (!set || typeof FontFace === "undefined") return false;
  try {
    await Promise.all(
      request.faces.map(async (face) => {
        const font = new FontFace(request.family, face.data, {
          style: face.style,
          weight: face.weight,
          ...(face.unicodeRange ? { unicodeRange: face.unicodeRange } : {}),
        });
        set.add(font);
        await font.load();
      }),
    );
    return true;
  } catch {
    return false;
  }
}

async function render(request: Extract<ChartWorkerRequest, { kind: "render" }>): Promise<ChartWorkerResponse> {
  await fontsReady;
  try {
    const drawn = await drawChart(request.spec, request.config);
    return { kind: "rendered", id: request.id, ...drawn };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { kind: "failed", id: request.id, message };
  }
}

async function measure(request: Extract<ChartWorkerRequest, { kind: "measure" }>): Promise<ChartWorkerResponse> {
  await fontsReady;
  const context = typeof OffscreenCanvas === "function" ? new OffscreenCanvas(1, 1).getContext("2d") : null;
  if (!context) return { kind: "measured", id: request.id, widths: [] };
  context.font = request.font;
  return { kind: "measured", id: request.id, widths: request.texts.map((text) => context.measureText(text).width) };
}

const post = (message: ChartWorkerResponse) => (self as unknown as { postMessage(message: unknown): void }).postMessage(message);

self.onmessage = async (event: MessageEvent<ChartWorkerRequest>) => {
  const request = event.data;
  if (request.kind === "fonts") {
    fontsReady = loadFonts(request);
    post({ kind: "fonts", ok: await fontsReady });
  } else if (request.kind === "render") {
    post(await render(request));
  } else if (request.kind === "measure") {
    post(await measure(request));
  }
};
