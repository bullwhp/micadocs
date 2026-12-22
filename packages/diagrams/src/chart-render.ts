// SPDX-License-Identifier: MIT
/**
 * Compile and draw one Vega-Lite spec as an SVG string. This is the pure half
 * of the chart worker, kept apart so that tests can run exactly this code
 * without a worker. A page never imports it: only the worker's chunk carries
 * the charting libraries.
 *
 * - No `eval`: expressions are run by an interpreter over their parsed tree
 *   (`ast: true`), which is the only path there is.
 * - No fetch, no window, no navigation: a loader whose every method refuses.
 * - No DOM renderer: `renderer: "none"`, then `toSVG()`.
 */
import { loader as vegaLoader, parse, View, type Config as VegaConfig } from "vega";
import { expressionInterpreter } from "vega-interpreter";
import { compile, type TopLevelSpec } from "vega-lite";

const refuse = () => Promise.reject(new Error("Charts load nothing: data must be inline."));

/** A loader in which every way to reach outside the spec answers with a refusal. */
export function lockedLoader() {
  const locked = vegaLoader();
  locked.load = refuse;
  locked.sanitize = refuse;
  locked.http = refuse;
  locked.file = refuse;
  return locked;
}

export interface DrawnChart {
  svg: string;
  width: number;
  height: number;
}

/** Draw `spec` with the host's `config` under the spec's own. Rejects with the compiler's or the runtime's error. */
export async function drawChart(spec: Record<string, unknown>, config: Record<string, unknown>): Promise<DrawnChart> {
  const vegaSpec = compile(spec as unknown as TopLevelSpec, { config }).spec;
  const runtime = parse(vegaSpec, undefined as unknown as VegaConfig, { ast: true });
  const view = new View(runtime, { expr: expressionInterpreter, renderer: "none", loader: lockedLoader() });
  try {
    const svg = await view.toSVG();
    // The root's own size: the view reports a width of 0 for a faceted or concatenated layout.
    const size = (name: string) => Number(new RegExp(`^<svg[^>]*\\s${name}="([\\d.]+)"`).exec(svg)?.[1] ?? 0);
    return { svg, width: size("width"), height: size("height") };
  } finally {
    view.finalize();
  }
}
