// SPDX-License-Identifier: MIT
import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { cellTaskState, cellTaskToggleChange, taskToggleChange } from "../src/index.js";

/** Apply the toggle as a reader clicked it. `lineText` is the line as the page drew it, the live one by default. */
function apply(source: string, line: number, wasChecked: boolean, lineText?: string): string | null {
  const state = EditorState.create({ doc: source });
  const rendered = lineText ?? (line >= 1 && line <= state.doc.lines ? state.doc.line(line).text : "");
  const change = taskToggleChange(state.doc, line, wasChecked, rendered);
  return change ? state.update({ changes: change }).state.doc.toString() : null;
}

describe("taskToggleChange", () => {
  it("ticks an open box and unticks a ticked one, changing one character", () => {
    expect(apply("- [ ] a", 1, false)).toBe("- [x] a");
    expect(apply("- [x] a", 1, true)).toBe("- [ ] a");
    expect(apply("- [X] a", 1, true)).toBe("- [ ] a");
  });

  it("changes the line it was given and leaves every other character alone", () => {
    const doc = "# Title\n\n- [ ] one\n- [x] two\n- [ ] three\n";
    expect(apply(doc, 4, true)).toBe("# Title\n\n- [ ] one\n- [ ] two\n- [ ] three\n");
    expect(apply(doc, 5, false)).toBe("# Title\n\n- [ ] one\n- [x] two\n- [x] three\n");
  });

  it("handles every bullet, ordered markers, nesting and quotes", () => {
    expect(apply("* [ ] a", 1, false)).toBe("* [x] a");
    expect(apply("+ [ ] a", 1, false)).toBe("+ [x] a");
    expect(apply("1. [ ] a", 1, false)).toBe("1. [x] a");
    expect(apply("12) [ ] a", 1, false)).toBe("12) [x] a");
    expect(apply("- a\n    - [ ] deep", 2, false)).toBe("- a\n    - [x] deep");
    expect(apply("> - [ ] quoted", 1, false)).toBe("> - [x] quoted");
    expect(apply("> > - [ ] twice", 1, false)).toBe("> > - [x] twice");
  });

  it("refuses when the reader saw a different state", () => {
    expect(apply("- [x] a", 1, false)).toBeNull();
    expect(apply("- [ ] a", 1, true)).toBeNull();
  });

  it("refuses when a line was added above, so a different item with the same state now sits on the line", () => {
    const rendered = "- [ ] first\n- [ ] second";
    const live = "- [ ] new top\n- [ ] first\n- [ ] second";
    expect(apply(live, 2, false, rendered.split("\n")[1])).toBeNull();
    // Likewise after a deletion above: line 1 is now what was line 2.
    expect(apply("- [ ] second", 1, false, "- [ ] first")).toBeNull();
  });

  it("refuses when the line was edited since it was drawn, even to another task item", () => {
    expect(apply("- [ ] reworded", 1, false, "- [ ] original")).toBeNull();
  });

  it("refuses when the line is no longer a task item", () => {
    expect(apply("- plain item", 1, false)).toBeNull();
    expect(apply("text [ ] here", 1, false)).toBeNull();
    expect(apply("- [] nope", 1, false)).toBeNull();
    expect(apply("- [y] nope", 1, false)).toBeNull();
    expect(apply("- [ ]glued", 1, false)).toBeNull();
  });

  it("refuses a line outside the document, or a value that is not a line number", () => {
    expect(apply("- [ ] a", 2, false, "- [ ] a")).toBeNull();
    expect(apply("- [ ] a", 0, false, "- [ ] a")).toBeNull();
    expect(apply("- [ ] a", -1, false, "- [ ] a")).toBeNull();
    expect(apply("- [ ] a", 1.5, false, "- [ ] a")).toBeNull();
    expect(apply("- [ ] a", Number.NaN, false, "- [ ] a")).toBeNull();
  });

  it("accepts an empty item at the end of the line", () => {
    expect(apply("- [ ]", 1, false)).toBe("- [x]");
  });
});

describe("cellTaskState", () => {
  it("reads a box at the start of a trimmed cell, followed by a space, a tab or the end", () => {
    expect(cellTaskState("[ ]")).toBe(false);
    expect(cellTaskState("[x]")).toBe(true);
    expect(cellTaskState("[X] done")).toBe(true);
    expect(cellTaskState("[ ]\tnote")).toBe(false);
  });

  it("is null for anything else", () => {
    for (const text of ["", "[]", "[  ]", "[x](url)", "[x][ref]", "[x]glued", "\\[ ]", "`[ ]`", "done [ ]", "[y]"]) {
      expect(cellTaskState(text)).toBeNull();
    }
  });
});

describe("cellTaskToggleChange", () => {
  const DOC = "intro\n\n| # | Done |\n| --- | --- |\n| 1 | [ ] |\n| 2 | [x] Shipped |\n";

  /** The live inner range of `cellText` on `line`, as an editor finds it from the row and column. */
  function cellOn(state: EditorState, line: number, cellText: string): { innerFrom: number; innerTo: number } {
    const { from, text } = state.doc.line(line);
    const at = text.indexOf(cellText);
    return { innerFrom: from + at, innerTo: from + at + cellText.length };
  }

  function applyCell(source: string, line: number, cellText: string, wasChecked: boolean, lineText?: string): string | null {
    const state = EditorState.create({ doc: source });
    const change = cellTaskToggleChange(state.doc, cellOn(state, line, cellText), line, wasChecked, lineText ?? state.doc.line(line).text);
    return change ? state.update({ changes: change }).state.doc.toString() : null;
  }

  it("changes only the character between the brackets", () => {
    expect(applyCell(DOC, 5, "[ ]", false)).toBe(DOC.replace("| 1 | [ ] |", "| 1 | [x] |"));
    expect(applyCell(DOC, 6, "[x] Shipped", true)).toBe(DOC.replace("| 2 | [x] Shipped |", "| 2 | [ ] Shipped |"));
  });

  it("refuses a stale view: the row changed, the state differs, or the cell no longer starts with a box", () => {
    expect(applyCell(DOC, 5, "[ ]", false, "| 1 | [ ] | old |")).toBeNull();
    expect(applyCell(DOC, 5, "[ ]", true)).toBeNull();
    expect(applyCell(DOC.replace("| 1 | [ ] |", "| 1 | todo [ ] |"), 5, "todo [ ]", false)).toBeNull();
  });

  it("refuses a missing cell, a cell off the row's line, or a line out of range", () => {
    const state = EditorState.create({ doc: DOC });
    const row = state.doc.line(5).text;
    expect(cellTaskToggleChange(state.doc, null, 5, false, row)).toBeNull();
    expect(cellTaskToggleChange(state.doc, cellOn(state, 6, "[x] Shipped"), 5, true, row)).toBeNull();
    expect(cellTaskToggleChange(state.doc, cellOn(state, 5, "[ ]"), 0, false, row)).toBeNull();
    expect(cellTaskToggleChange(state.doc, cellOn(state, 5, "[ ]"), 99, false, row)).toBeNull();
  });

  it("works over a plain object that reads lines, with no editor at all", () => {
    const text = "| a |\n| --- |\n| [ ] |";
    const lines = text.split("\n");
    const starts = lines.map((_, i) => lines.slice(0, i).reduce((sum, line) => sum + line.length + 1, 0));
    const doc = {
      lines: lines.length,
      line: (n: number) => ({ from: starts[n - 1]!, to: starts[n - 1]! + lines[n - 1]!.length, text: lines[n - 1]! }),
      sliceString: (from: number, to: number) => text.slice(from, to),
    };
    const from = starts[2]! + 2;
    expect(cellTaskToggleChange(doc, { innerFrom: from, innerTo: from + 3 }, 3, false, "| [ ] |")).toEqual({ from: from + 1, to: from + 2, insert: "x" });
  });
});
