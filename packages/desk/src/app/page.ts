// SPDX-License-Identifier: MIT
/**
 * What the page gives the editor and the reading view besides the app's own
 * script: the content style sheet, the worker that draws charts and the
 * frame diagrams are laid out in. All are files of the build, on the page's
 * own origin.
 *
 * `setupPage` is called once, by the entry point, before the app starts.
 * Without it (in a unit test, say) the app still runs: nothing is linked,
 * and a chart stays a code block with a note.
 *
 * The diagram library never runs in the page. It lays a diagram out in a
 * live document, and a browser asks for whatever that document names, so
 * the app gives it a document that can ask for nothing: the diagram frame
 * (src/shared/frame.ts). Until the frame's address is known, and wherever
 * the frame cannot start, a diagram stays a code block with a note.
 */
import { configureDiagrams } from "@micadocs/diagrams";
import { WORKER_POLICY, trustedPolicy } from "./trusted.js";

export interface PageAssets {
  /** The address of the content style sheet (`content.css`, as built). */
  styles: string;
  /** The address of the built chart worker. */
  chartWorker: string;
  /** The address of the diagram frame's document, where it is known when the page starts. */
  diagramFrame?: string;
}

let styles: string | null = null;

/** A function that starts the chart worker from its one address. */
function chartWorkerStarter(address: string): () => Worker {
  const url = new URL(address, document.baseURI);
  if (url.origin !== location.origin) throw new Error("the chart worker is not on the page's own origin");
  // Under `require-trusted-types-for 'script'` a worker cannot be started from
  // a string. This policy turns one string into a script address: the worker's.
  const policy = trustedPolicy(WORKER_POLICY, {
    createScriptURL(input) {
      if (input !== url.href) throw new TypeError("only the chart worker is started");
      return input;
    },
  });
  return () => new Worker(policy ? policy.createScriptURL(url.href) : url.href, { type: "module", name: "charts" });
}

/** Link the content style sheet in the page and tell the diagrams where their worker and their frame are. */
export function setupPage(assets: PageAssets): void {
  if (styles !== null) return;
  styles = assets.styles;
  linkStyles(document);
  // Never in the page: without a frame a diagram is not drawn at all.
  configureDiagrams({ chartWorker: chartWorkerStarter(assets.chartWorker), diagramsInPage: false });
  if (assets.diagramFrame !== undefined) setDiagramFrame(assets.diagramFrame);
}

/**
 * Say where the diagram frame's document is: an address on the page's own
 * origin, which the diagrams package checks. The local app learns it from
 * its server, after the page has started.
 */
export function setDiagramFrame(address: string): void {
  configureDiagrams({ diagramFrame: address });
}

/**
 * Link the content style sheet under `root`: the page, or a shadow root,
 * where the page's own link does not reach. It is the same file both times,
 * so the browser fetches it once. `loaded` is called when the sheet applies.
 */
export function linkStyles(root: Document | ShadowRoot, loaded?: () => void): void {
  if (styles === null) return;
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = styles;
  if (loaded) link.addEventListener("load", loaded, { once: true });
  ("head" in root ? root.head : root).append(link);
}
