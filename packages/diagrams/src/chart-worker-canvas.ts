// SPDX-License-Identifier: MIT
/**
 * Imported first by the chart worker, before the charting library. That
 * library measures text with a canvas it creates while its modules start up,
 * through `document.createElement("canvas")`. A worker has no `document`, so
 * it would fall back to guessing every label's width from its character
 * count, which is far enough off to push axis titles and legends visibly out
 * of place. This module gives it an `OffscreenCanvas` for that one call. The
 * worker removes the stand-in once the library has loaded, so nothing later
 * mistakes the worker for a page.
 */
const scope = globalThis as unknown as { document?: unknown; OffscreenCanvas?: typeof OffscreenCanvas };

let installed = false;

if (scope.document === undefined && typeof scope.OffscreenCanvas === "function") {
  scope.document = {
    createElement(tag: string): OffscreenCanvas | null {
      return tag === "canvas" ? new OffscreenCanvas(1, 1) : null;
    },
  };
  installed = true;
}

/** Remove the stand-in `document`, if this module put it there. */
export function releaseCanvasShim(): void {
  if (installed) {
    delete scope.document;
    installed = false;
  }
}
