// SPDX-License-Identifier: MIT
/**
 * A stand-in for the diagram frame that answers the page wrongly, one way
 * for each `mode` in its address. It says hello as a closed frame would and
 * takes the channel, so the tests can see what the page does with an answer
 * it should not take.
 */
const MARK = "micadocs-diagram-frame";
const query = new URLSearchParams(location.search);
const mode = query.get("mode");
const SVG = (id: string, inside: string) => `<svg xmlns="http://www.w3.org/2000/svg" id="${id}" width="120" height="40" viewBox="0 0 120 40">${inside}</svg>`;

addEventListener("message", (event) => {
  const port = event.ports[0];
  if (event.source !== parent || !port) return;
  port.onmessage = (asked: MessageEvent<{ id: number; kind: string; renderId: string }>) => {
    const { id, renderId } = asked.data;
    const drawing = SVG(renderId, "<text x='4' y='20'>from the stand-in</text>");
    if (mode === "honest") port.postMessage({ id, ok: true, kind: "render", svg: drawing });
    else if (mode === "extra-key") port.postMessage({ id, ok: true, kind: "render", svg: drawing, more: 1 });
    else if (mode === "other-number") port.postMessage({ id: id + 1, ok: true, kind: "render", svg: drawing });
    else if (mode === "other-kind") port.postMessage({ id, ok: true, kind: "fonts" });
    else if (mode === "too-large") port.postMessage({ id, ok: true, kind: "render", svg: SVG(renderId, "x".repeat(8_000_001)) });
    else if (mode === "long-message") port.postMessage({ id, ok: false, message: "m".repeat(301), line: null, transient: false });
    else if (mode === "not-text") port.postMessage({ id, ok: true, kind: "render", svg: [drawing] });
    else if (mode === "to-the-window") parent.postMessage({ id, ok: true, kind: "render", svg: drawing }, "*");
    else if (mode === "moves") location.replace("./frame-double.html?mode=silent");
    else if (mode === "markup") {
      // What a frame gone wrong might send: the page must still treat it as hostile text.
      port.postMessage({ id, ok: true, kind: "render", svg: SVG(renderId, `<script>parent.postMessage("ran", "*")</script><image href="${query.get("at")}/double-image" width="10" height="10"/><a href="javascript:void 0"><text x="4" y="20" onclick="void 0" style="fill:url(${query.get("at")}/double-style)">kept</text></a>`) });
    }
    // "silent" answers nothing.
  };
});
parent.postMessage({ mark: MARK, kind: "hello", closed: query.get("closed") !== "no" }, "*");
