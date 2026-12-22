// SPDX-License-Identifier: MIT
/**
 * The page's side of the diagram frame: a renderer that never loads the
 * diagram library into the page.
 *
 * The library lays a diagram out in a live document, and a browser asks for
 * whatever that document's styles and elements name, before any sanitizer
 * sees the result. So the layout is done in a document that can ask for
 * nothing: a frame with `sandbox="allow-scripts"` and nothing more, whose
 * document the host serves with a content security policy that loads
 * nothing (`frame-server.ts` is its inside, and checks both for itself).
 * The page sends a source and the theme, and gets back the SVG as text,
 * which it treats as it always treated the library's output: as hostile
 * text for the sanitizer.
 *
 * - One frame serves every diagram of the page, one at a time.
 * - The frame says hello to the page; the page answers with one end of a
 *   channel, and everything else goes over the channel. A hello counts only
 *   from the frame's own window, and only from a document with no origin.
 * - A frame that says its document is not closed off is not used.
 * - An answer is taken only in the shape and size `frame-messages.ts`
 *   allows. Anything else ends the frame, and so does a draw that takes too
 *   long, a frame that loads a second document, or changed settings. The
 *   next diagram starts a new one.
 * - There is no drawing in the page as a fallback. A frame that cannot
 *   start leaves the diagram a code block with a message.
 */
import { DiagramSyntaxError, DiagramTransientError } from "./errors.js";
import { readFaceCount, workerFontFaces } from "./font.js";
import { checkedAnswer, checkedHello, FRAME_MARK, type FrameAnswer, type FrameConnect, type FrameRequest } from "./frame-messages.js";
import type { DiagramRenderer, DiagramTheme } from "./registry.js";
import { configuredDiagramFrame, settingsRevision } from "./settings.js";

/** How long a new frame has to load its document and script and say hello. */
export const DIAGRAM_FRAME_START_MS = 30_000;
/** How long a frame whose document has loaded has to say hello: its script looks at its own document first. */
export const DIAGRAM_FRAME_HELLO_MS = 8_000;
/** How long a frame that could not start is left alone before another is tried. */
export const DIAGRAM_FRAME_RETRY_MS = 30_000;
/** How long one diagram has to be drawn. The first of a kind also loads that kind's part of the library. */
export const DIAGRAM_FRAME_TIMEOUT_MS = 20_000;

const NOT_STARTED = "The diagram frame could not start, so diagrams are not drawn here.";
const NOT_CLOSED = "The diagram frame's document is not closed off, so diagrams are not drawn here.";

class FrameFailed extends Error {}
class FrameTimeout extends Error {}

interface Running {
  element: HTMLIFrameElement;
  port: MessagePort;
  revision: number;
  /** How many of the host's font faces the frame was handed. */
  faces: number;
  /** Ends the frame, for whoever is waiting on it. */
  fail: ((error: Error) => void) | null;
}

let running: Running | null = null;
let starting: Promise<Running> | null = null;
let nextId = 0;

function drop(frame: Running): void {
  frame.port.close();
  frame.element.remove();
  if (running === frame) running = null;
  frame.fail?.(new FrameFailed());
}

/** One request over the channel, answered in a shape that is allowed, or the frame is ended. */
function ask(frame: Running, request: FrameRequest, transfer: Transferable[], ms: number): Promise<FrameAnswer> {
  return new Promise<FrameAnswer>((resolve, reject) => {
    const done = () => {
      clearTimeout(timer);
      frame.port.onmessage = null;
      frame.fail = null;
    };
    const timer = setTimeout(() => {
      done();
      drop(frame);
      reject(new FrameTimeout());
    }, ms);
    frame.fail = (error) => {
      done();
      reject(error);
    };
    frame.port.onmessage = (event: MessageEvent<unknown>) => {
      const answer = checkedAnswer(event.data, request.id, request.kind);
      done();
      if (answer) {
        resolve(answer);
        return;
      }
      // An answer in no known shape: this frame is not one to keep asking.
      drop(frame);
      reject(new FrameFailed());
    };
    frame.port.postMessage(request, transfer);
  });
}

/** Make the frame, wait for its hello, hand it the channel and the host's font. */
function start(address: string): Promise<Running> {
  const revision = settingsRevision();
  return new Promise<Running>((resolve, reject) => {
    const element = document.createElement("iframe");
    // Scripts, and nothing else: no origin of its own, no forms, no pop-ups, no navigation of the page.
    element.setAttribute("sandbox", "allow-scripts");
    element.setAttribute("aria-hidden", "true");
    element.setAttribute("tabindex", "-1");
    element.setAttribute("referrerpolicy", "no-referrer");
    element.title = "Diagram layout";
    // Laid out, because the library measures text in it, and never seen.
    element.style.cssText = "position:fixed;left:-10000px;top:0;width:800px;height:600px;border:0;visibility:hidden;pointer-events:none";
    let loads = 0;
    let frame: Running | null = null;
    const stop = (error: Error) => {
      clearTimeout(timer);
      removeEventListener("message", onHello);
      element.remove();
      reject(error);
    };
    let timer = setTimeout(() => stop(new FrameFailed()), DIAGRAM_FRAME_START_MS);
    element.addEventListener("load", () => {
      if (++loads === 1) {
        // The document is there. One that is not the frame's, or whose script was refused, never says hello.
        if (!frame) {
          clearTimeout(timer);
          timer = setTimeout(() => stop(new FrameFailed()), DIAGRAM_FRAME_HELLO_MS);
        }
        return;
      }
      // A second document in the frame is not the one the page made it for.
      if (frame) drop(frame);
      else stop(new FrameFailed());
    });
    const onHello = (event: MessageEvent<unknown>) => {
      // Only the frame's own window, and only a document with no origin, as the sandbox leaves it.
      if (event.source !== element.contentWindow || event.origin !== "null") return;
      const hello = checkedHello(event.data);
      if (!hello) return;
      clearTimeout(timer);
      removeEventListener("message", onHello);
      if (!hello.closed) {
        element.remove();
        reject(new DiagramTransientError(NOT_CLOSED));
        return;
      }
      const channel = new MessageChannel();
      // The frame has no origin to name, so this goes to whatever document the window holds. It has drawn nothing yet, and all that follows goes over the channel, which stays with that document.
      element.contentWindow!.postMessage({ mark: FRAME_MARK, kind: "connect" } satisfies FrameConnect, "*", [channel.port2]);
      frame = { element, port: channel.port1, revision, faces: 0, fail: null };
      void sendFont(frame).then(
        () => resolve(frame!),
        (error: Error) => reject(error),
      );
    };
    addEventListener("message", onHello);
    element.src = address;
    (document.body ?? document.documentElement).append(element);
  });
}

/** Hand the host's font to the frame, so labels are measured in it. */
async function sendFont(frame: Running): Promise<void> {
  const font = await workerFontFaces();
  if (!font) return;
  frame.faces = font.faces.length;
  const answer = await ask(
    frame,
    { id: ++nextId, kind: "fonts", family: font.family, faces: font.faces.map((face) => ({ data: face.data, style: face.style === "italic" ? "italic" : "normal", weight: face.weight, unicodeRange: face.unicodeRange })) },
    font.faces.map((face) => face.data),
    DIAGRAM_FRAME_TIMEOUT_MS,
  );
  // Without the font the frame would measure in another one than the page draws in.
  if (!answer.ok) {
    drop(frame);
    throw new FrameFailed();
  }
}

/** Why the last frame could not start, under which settings, and until when no other is tried. */
let failed: { error: Error; revision: number; until: number } | null = null;

/** The frame to draw in: the one that is running, unless the settings changed or it lacks a font face the page has since read. */
async function frameFor(address: string): Promise<Running> {
  if (running && (running.revision !== settingsRevision() || running.faces < readFaceCount())) drop(running);
  if (running) return running;
  // A page of diagrams does not wait out a frame that cannot start once for each of them.
  if (failed && failed.revision === settingsRevision() && performance.now() < failed.until) throw failed.error;
  failed = null;
  const revision = settingsRevision();
  starting ??= start(address)
    .catch((error: Error) => {
      failed = { error, revision, until: performance.now() + DIAGRAM_FRAME_RETRY_MS };
      throw error;
    })
    .finally(() => {
      starting = null;
    });
  running = await starting;
  return running;
}

/** End the frame, if there is one, and forget a failed start. The next diagram starts another. */
export function dropDiagramFrame(): void {
  if (running) drop(running);
  failed = null;
}

export const framedMermaidRenderer: DiagramRenderer = {
  async renderSvg(source: string, theme: DiagramTheme, id: string): Promise<string> {
    const address = configuredDiagramFrame();
    if (!address || typeof document === "undefined") throw new DiagramTransientError(NOT_STARTED);
    let answer: FrameAnswer;
    try {
      const frame = await frameFor(address);
      const width = Math.max(0, Math.min(100_000, Math.round(document.body?.clientWidth ?? 0)));
      answer = await ask(frame, { id: ++nextId, kind: "render", source, theme, renderId: id, width }, [], DIAGRAM_FRAME_TIMEOUT_MS);
    } catch (error) {
      if (error instanceof DiagramSyntaxError) throw error;
      if (error instanceof FrameTimeout) throw new DiagramTransientError(`Took longer than ${DIAGRAM_FRAME_TIMEOUT_MS / 1000} s to draw, so it was stopped.`);
      throw new DiagramTransientError(NOT_STARTED);
    }
    if (answer.ok) {
      if (answer.kind !== "render") throw new DiagramTransientError(NOT_STARTED);
      return answer.svg;
    }
    if (answer.transient) throw new DiagramTransientError(answer.message);
    throw new DiagramSyntaxError(answer.message, answer.line);
  },
};
