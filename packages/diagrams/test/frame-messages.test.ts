// SPDX-License-Identifier: MIT
// What the page takes from the diagram frame, what the frame takes from the
// page, and which policy counts as closing a frame's document off.
import { describe, expect, it } from "vitest";
import { checkedAnswer, checkedHello, checkedRequest, closesOffFetching, FRAME_MARK, isConnect, MAX_FRAME_MESSAGE_CHARS, MAX_FRAME_SOURCE_CHARS, MAX_FRAME_SVG_CHARS } from "../src/frame-messages.js";

const THEME = { dark: false, background: "#fff", surface: "#f6f4fa", text: "#211f26", border: "#d5d0e0", primary: "#6e56cf", subtle: "#efeaf8" };
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" id="mica-diagram-4"></svg>';

describe("a hello and its answer", () => {
  it("is a hello only in its one shape", () => {
    expect(checkedHello({ mark: FRAME_MARK, kind: "hello", closed: true })).toEqual({ mark: FRAME_MARK, kind: "hello", closed: true });
    expect(checkedHello({ mark: FRAME_MARK, kind: "hello", closed: false })?.closed).toBe(false);
    for (const other of [
      null,
      "hello",
      [],
      { mark: FRAME_MARK, kind: "hello" },
      { mark: FRAME_MARK, kind: "hello", closed: "yes" },
      { mark: FRAME_MARK, kind: "hello", closed: true, more: 1 },
      { mark: "another", kind: "hello", closed: true },
      { mark: FRAME_MARK, kind: "connect", closed: true },
      new (class Hello {
        mark = FRAME_MARK;
        kind = "hello";
        closed = true;
      })(),
    ]) {
      expect(checkedHello(other), JSON.stringify(other)).toBeNull();
    }
  });

  it("is a connect only in its one shape", () => {
    expect(isConnect({ mark: FRAME_MARK, kind: "connect" })).toBe(true);
    for (const other of [null, {}, { mark: FRAME_MARK }, { mark: FRAME_MARK, kind: "hello" }, { mark: FRAME_MARK, kind: "connect", port: 1 }]) expect(isConnect(other)).toBe(false);
  });
});

describe("an answer from the frame", () => {
  it("is a drawing, as text, for the request it answers", () => {
    expect(checkedAnswer({ id: 4, ok: true, kind: "render", svg: SVG }, 4, "render")).toEqual({ id: 4, ok: true, kind: "render", svg: SVG });
    expect(checkedAnswer({ id: 5, ok: true, kind: "fonts" }, 5, "fonts")).toEqual({ id: 5, ok: true, kind: "fonts" });
  });

  it("is a refusal with a short message and perhaps a line", () => {
    const refusal = { id: 4, ok: false, message: "Parse error", line: 3, transient: false };
    expect(checkedAnswer(refusal, 4, "render")).toEqual(refusal);
    expect(checkedAnswer({ ...refusal, line: null, transient: true }, 4, "render")).toEqual({ ...refusal, line: null, transient: true });
    expect(checkedAnswer({ ...refusal, message: "m".repeat(MAX_FRAME_MESSAGE_CHARS) }, 4, "fonts")?.ok).toBe(false);
  });

  it.each([
    ["nothing", null],
    ["text", SVG],
    ["a list", [SVG]],
    ["an answer to another request", { id: 5, ok: true, kind: "render", svg: SVG }],
    ["an answer of another kind", { id: 4, ok: true, kind: "fonts" }],
    ["a drawing with a key too many", { id: 4, ok: true, kind: "render", svg: SVG, label: "x" }],
    ["a drawing with a key missing", { id: 4, ok: true, svg: SVG }],
    ["a drawing that is not text", { id: 4, ok: true, kind: "render", svg: [SVG] }],
    ["a drawing that is empty", { id: 4, ok: true, kind: "render", svg: "" }],
    ["a drawing over the size", { id: 4, ok: true, kind: "render", svg: "x".repeat(MAX_FRAME_SVG_CHARS + 1) }],
    ["a truth that is not one", { id: 4, ok: 1, kind: "render", svg: SVG }],
    ["a refusal with a long message", { id: 4, ok: false, message: "m".repeat(MAX_FRAME_MESSAGE_CHARS + 1), line: null, transient: false }],
    ["a refusal whose message is not text", { id: 4, ok: false, message: ["x"], line: null, transient: false }],
    ["a refusal with a line that is no line", { id: 4, ok: false, message: "x", line: 0, transient: false }],
    ["a refusal with a line that is a fraction", { id: 4, ok: false, message: "x", line: 1.5, transient: false }],
    ["a refusal with a line that is text", { id: 4, ok: false, message: "x", line: "3", transient: false }],
    ["a refusal with a key too many", { id: 4, ok: false, message: "x", line: null, transient: false, svg: SVG }],
    ["a refusal that does not say whether to try again", { id: 4, ok: false, message: "x", line: null }],
    ["an object of some class", Object.assign(Object.create({ inherited: 1 }) as object, { id: 4, ok: true, kind: "render", svg: SVG })],
  ])("takes no %s", (_name, data) => {
    expect(checkedAnswer(data, 4, "render")).toBeNull();
  });

  it("takes no drawing in answer to fonts", () => {
    expect(checkedAnswer({ id: 4, ok: true, kind: "render", svg: SVG }, 4, "fonts")).toBeNull();
  });
});

describe("a request to the frame", () => {
  const render = { id: 1, kind: "render", source: "flowchart LR\n  A --> B", theme: THEME, renderId: "mica-diagram-12", width: 1264 };
  const face = { data: new Uint8Array([0x77, 0x4f, 0x46, 0x32]).buffer, style: "normal", weight: "400 700", unicodeRange: null };

  it("is a diagram to draw, or the host's font", () => {
    expect(checkedRequest(render)).toEqual(render);
    expect(checkedRequest({ id: 2, kind: "fonts", family: "Mica Diagram", faces: [face] })).toMatchObject({ id: 2, kind: "fonts", family: "Mica Diagram" });
  });

  it.each([
    ["no number", { ...render, id: "1" }],
    ["a source over the size", { ...render, source: "x".repeat(MAX_FRAME_SOURCE_CHARS + 1) }],
    ["a source that is not text", { ...render, source: 5 }],
    ["an id for the drawing that is not one of the package's", { ...render, renderId: 'x" onload="1' }],
    ["a theme with a key missing", { ...render, theme: { ...THEME, subtle: undefined } }],
    ["a theme with a key too many", { ...render, theme: { ...THEME, more: "#000" } }],
    ["a theme colour that is not text", { ...render, theme: { ...THEME, text: 5 } }],
    ["a theme colour of great length", { ...render, theme: { ...THEME, text: "x".repeat(65) } }],
    ["a width that is no width", { ...render, width: -1 }],
    ["a key too many", { ...render, check: false }],
    ["another kind", { ...render, kind: "evaluate" }],
    ["fonts with no face", { id: 2, kind: "fonts", family: "F", faces: [] }],
    ["a face that is not bytes", { id: 2, kind: "fonts", family: "F", faces: [{ ...face, data: "https://fonts.example/a.woff2" }] }],
    ["a face with another style", { id: 2, kind: "fonts", family: "F", faces: [{ ...face, style: "oblique" }] }],
  ])("is not one with %s", (_name, data) => {
    expect(checkedRequest(data)).toBeNull();
  });
});

describe("a policy that closes a frame's document off", () => {
  it.each([
    "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'",
    "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; sandbox allow-scripts",
    "DEFAULT-SRC 'none' ; SCRIPT-SRC 'self' ; style-src 'unsafe-inline' ; base-uri 'none'; form-action 'none'; frame-ancestors 'self'",
    "default-src 'none'; script-src https://static.example/diagrams/; style-src 'unsafe-inline'; img-src 'none'; connect-src 'none'",
    "default-src 'none'; script-src 'self'; style-src-elem 'unsafe-inline'; style-src-attr 'unsafe-inline'",
    "default-src 'none'",
  ])("is %s", (policy) => {
    expect(closesOffFetching(policy)).toBe(true);
  });

  it.each([
    ["no policy", ""],
    ["no default", "script-src 'self'; style-src 'unsafe-inline'"],
    ["a default that loads from the document's own site", "default-src 'self'; script-src 'self'"],
    ["a default with two values", "default-src 'none' https://a.example"],
    ["pictures let in", "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; img-src https:"],
    ["pictures let in from data", "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; img-src data:"],
    ["fonts let in", "default-src 'none'; script-src 'self'; font-src data:"],
    ["fetching let in", "default-src 'none'; script-src 'self'; connect-src 'self'"],
    ["frames let in", "default-src 'none'; script-src 'self'; frame-src 'self'"],
    ["style sheets from the document's own site", "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'"],
    ["style sheets from anywhere", "default-src 'none'; script-src 'self'; style-src *"],
    ["style elements from an address", "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; style-src-elem https://a.example"],
    ["scripts written in the document", "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'unsafe-inline'"],
    ["scripts built from text", "default-src 'none'; script-src 'self' 'unsafe-eval'"],
    ["scripts from anywhere", "default-src 'none'; script-src *"],
    ["scripts from a whole scheme", "default-src 'none'; script-src https:"],
    ["scripts from any host of a site", "default-src 'none'; script-src https://*.example"],
    ["scripts from data", "default-src 'none'; script-src 'self' data:"],
    ["handlers written on elements", "default-src 'none'; script-src 'self'; script-src-attr 'unsafe-inline'"],
    ["a second default that a browser does not read", "default-src 'self'; default-src 'none'"],
  ])("is not one with %s", (_name, policy) => {
    expect(closesOffFetching(policy)).toBe(false);
  });
});
