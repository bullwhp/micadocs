// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";
import { lineSyntax, openingSyntax, outOfOpeningSyntax, shareOpeningSyntax } from "../../src/extensions/openingSyntax.js";

describe("openingSyntax", () => {
  it.each([
    ["## Plan", 3, true],
    ["> > - [ ] Task", 10, false],
    ["  continued", 2, false],
    ["12) Item", 4, false],
    ["#hashtag", 0, false],
    ["-not a list", 0, false],
    ["Plain text", 0, false],
  ])("%j opens with %i characters of syntax", (line, length, heading) => {
    expect(openingSyntax(line)).toEqual({ length, heading, thematic: false });
  });

  it("reads a thematic break after containers", () => {
    expect(openingSyntax("> ***").thematic).toBe(true);
  });
});

describe("outOfOpeningSyntax", () => {
  it("leaves the lines another rule owns alone: a fence content line keeps its range", () => {
    const text = "```\n- not a list\n```\n";
    const lines = lineSyntax(text, { spans: [], fences: [{ open: 0, close: text.lastIndexOf("```") }] });
    expect(outOfOpeningSyntax(lines, 4, 16)).toEqual({ from: 4, to: 16 });
  });

  it("without the fence named, the same line is a list item", () => {
    const text = "```\n- not a list\n```\n";
    expect(outOfOpeningSyntax(lineSyntax(text), 4, 16)).toEqual({ from: 6, to: 16 });
  });

  it("a point on a thematic break moves to the end of the content before it", () => {
    const text = "Before.\n\n---\n\nAfter.\n";
    const at = text.indexOf("---");
    expect(outOfOpeningSyntax(lineSyntax(text), at, at)).toEqual({ from: 7, to: 7 });
  });
});

describe("shareOpeningSyntax", () => {
  it("leaves syntax both sides share outside", () => {
    const text = "> Orders close at noon.\n";
    expect(shareOpeningSyntax(text, lineSyntax(text), 0, 23, "> Orders close at one.")).toEqual({ from: 2, to: 23, insert: "Orders close at one." });
  });

  it("an end after the next item's marker keeps the break and marker outside", () => {
    const text = "- Bread\n- Rolls\n";
    expect(shareOpeningSyntax(text, lineSyntax(text), 2, 10, "Buns\n- ")).toEqual({ from: 2, to: 7, insert: "Buns" });
  });

  it("a line of syntax alone keeps its syntax out, as a pure insertion", () => {
    const text = "- \n- Rolls\n";
    expect(shareOpeningSyntax(text, lineSyntax(text), 0, 2, "- Bread")).toEqual({ from: 2, to: 2, insert: "Bread" });
  });

  it("trailing white space before the break does not block the trim", () => {
    const text = "Bread  \n- Rolls\n";
    expect(shareOpeningSyntax(text, lineSyntax(text), 0, 10, "Buns\n- ")).toEqual({ from: 0, to: 7, insert: "Buns" });
  });

  it("an empty task box is syntax", () => {
    expect(openingSyntax("- [ ]")).toEqual({ length: 5, heading: false, thematic: false });
  });

  it("a change to the syntax itself comes back as given", () => {
    const text = "# Launch week\n";
    expect(shareOpeningSyntax(text, lineSyntax(text), 0, 13, "## Launch week")).toEqual({ from: 0, to: 13, insert: "## Launch week" });
  });
});
