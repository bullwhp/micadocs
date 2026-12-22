// SPDX-License-Identifier: MIT
/**
 * The inside of the diagram frame: it draws what the page asks for and
 * hands back the SVG as text.
 *
 * The diagram library lays a diagram out in a live document, and a browser
 * asks for whatever that document's styles and elements name. So the
 * library is given a document that can ask for nothing: one the host serves
 * with the `sandbox` attribute on its frame, which leaves it no origin to
 * act for, and with a content security policy that loads nothing. Whatever
 * a diagram's source says, a request cannot leave such a document.
 *
 * This module does not take that on trust. Before it draws anything it
 * looks at its own document: the origin must be an opaque one, and a policy
 * in force must close off fetching (`closesOffFetching`). It finds the
 * policy by asking for a picture that touches no network and reading the
 * policy from the browser's report of the refusal. A document that is not
 * closed off says so in its hello and draws nothing.
 *
 * It talks only to the window that holds it, and only if that window is on
 * the site this document was served from.
 */
import { DiagramSyntaxError, DiagramTransientError } from "./errors.js";
import { ensureDiagramFont } from "./font.js";
import { checkedRequest, closesOffFetching, FRAME_MARK, isConnect, MAX_FRAME_MESSAGE_CHARS, type FrameAnswer, type FrameHello, type FrameRequest } from "./frame-messages.js";
import type { DiagramRenderer } from "./registry.js";
import { configureDiagrams } from "./settings.js";

/** A picture of one point, written out in its own address: asking for it reaches no network. */
const PROBE = "data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==";
/** How long the browser is given to refuse the picture. */
const PROBE_MS = 3_000;

/**
 * Whether this document can fetch nothing: its origin is opaque, and a
 * policy in force lets nothing be loaded.
 */
function closedOff(): Promise<boolean> {
  if (self.origin !== "null") return Promise.resolve(false);
  return new Promise((resolve) => {
    let settled = false;
    const settle = (answer: boolean) => {
      if (settled) return;
      settled = true;
      document.removeEventListener("securitypolicyviolation", onRefusal);
      clearTimeout(timer);
      resolve(answer);
    };
    // Each policy in force reports its own refusal. One that closes off fetching is enough: a second policy can only refuse more.
    // A policy that only reports refuses nothing, so its report counts for nothing: the picture loads and says so.
    const onRefusal = (event: SecurityPolicyViolationEvent) => {
      if (event.disposition === "enforce" && event.blockedURI === "data" && closesOffFetching(event.originalPolicy)) settle(true);
    };
    const timer = setTimeout(() => settle(false), PROBE_MS);
    document.addEventListener("securitypolicyviolation", onRefusal);
    const probe = new Image();
    // A picture that loads means there is no policy against loading one.
    probe.onload = () => settle(false);
    probe.src = PROBE;
  });
}

function failure(id: number, error: unknown): FrameAnswer {
  if (error instanceof DiagramSyntaxError) {
    return { id, ok: false, message: error.message.slice(0, MAX_FRAME_MESSAGE_CHARS), line: error.line, transient: error instanceof DiagramTransientError };
  }
  return { id, ok: false, message: "This diagram could not be drawn.", line: null, transient: false };
}

/**
 * Serve the window that holds this document: say hello, take the channel it
 * answers with, and draw each request with `renderer`, one at a time.
 */
export function serveDiagramFrame(renderer: DiagramRenderer): void {
  const host = window.parent;
  if (host === window) return;
  // The site this document was served from. A page anywhere else is not answered.
  const site = new URL(location.href).origin;
  if (site === "null") return;

  let closed = false;
  let port: MessagePort | null = null;
  let work: Promise<void> = Promise.resolve();

  const answer = async (request: FrameRequest): Promise<FrameAnswer> => {
    if (!closed) return { id: request.id, ok: false, message: "This diagram was not drawn: its frame is not closed off.", line: null, transient: true };
    try {
      if (request.kind === "fonts") {
        configureDiagrams({ font: { family: request.family, faces: request.faces.map((face) => ({ source: face.data, style: face.style, weight: face.weight, ...(face.unicodeRange ? { unicodeRange: face.unicodeRange } : {}) })) } });
        await ensureDiagramFont();
        return { id: request.id, ok: true, kind: "fonts" };
      }
      // Some kinds of diagram fill the element they are drawn in, which in the page is its body.
      document.body.style.width = `${request.width}px`;
      const drawn = await renderer.renderSvg(request.source, request.theme, request.renderId);
      return { id: request.id, ok: true, kind: "render", svg: typeof drawn === "string" ? drawn : drawn.svg };
    } catch (error) {
      return failure(request.id, error);
    }
  };

  const onRequest = (event: MessageEvent<unknown>) => {
    const request = checkedRequest(event.data);
    // Something that is no request gets no answer: the page's own clock ends its wait.
    if (!request) return;
    work = work.then(async () => {
      const reply = await answer(request);
      port?.postMessage(reply);
    });
  };

  window.addEventListener("message", (event) => {
    if (port || event.source !== host || event.origin !== site) return;
    if (!isConnect(event.data) || event.ports.length !== 1) return;
    port = event.ports[0]!;
    port.onmessage = onRequest;
  });

  const start = async () => {
    document.documentElement.style.margin = "0";
    document.body.style.margin = "0";
    closed = await closedOff();
    host.postMessage({ mark: FRAME_MARK, kind: "hello", closed } satisfies FrameHello, site);
  };
  if (document.body) void start();
  else document.addEventListener("DOMContentLoaded", () => void start(), { once: true });
}
