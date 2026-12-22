// SPDX-License-Identifier: MIT
// @vitest-environment jsdom
/** The pure changes behind the insert actions, and the actions on a view. */
import { EditorSelection, EditorState, type SelectionRange, type TransactionSpec } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { describe, expect, it } from "vitest";
import {
  computeBlockquoteToggle,
  computeCalloutInsert,
  computeCodeBlockChange,
  computeFootnoteInsert,
  computeListToggle,
  computeMathBlockChange,
  computeTableInsert,
  computeWireframeInsert,
  insertCallout,
  insertCodeBlock,
  insertFootnote,
  insertMathBlock,
  insertTable,
  insertWireframe,
  toggleBlockquote,
  toggleList,
} from "../../src/extensions/blockInserts.js";

function stateFor(doc: string, selection: EditorSelection | SelectionRange): EditorState {
  return EditorState.create({ doc, selection });
}

function apply(state: EditorState, spec: TransactionSpec): EditorState {
  return state.update(spec).state;
}

describe("computeCodeBlockChange", () => {
  it("always fences, even for a cursor on one line", () => {
    const state = stateFor("hello", EditorSelection.cursor(5));
    expect(apply(state, computeCodeBlockChange(state)).doc.toString()).toBe("hello```\n\n```");
  });

  it("fences a selection in place and leaves it selected inside", () => {
    const state = stateFor("pick me", EditorSelection.range(0, 7));
    const next = apply(state, computeCodeBlockChange(state));
    expect(next.doc.toString()).toBe("```\npick me\n```");
    expect(next.selection.main).toMatchObject({ from: 4, to: 11 });
  });
});

describe("computeMathBlockChange", () => {
  it("wraps a selection in a $$ block", () => {
    const state = stateFor("E=mc^2", EditorSelection.range(0, 6));
    expect(apply(state, computeMathBlockChange(state)).doc.toString()).toBe("$$\nE=mc^2\n$$");
  });

  it("puts each $$ on a line of its own when the selection is in the middle of a line", () => {
    const state = stateFor("so E=mc^2 holds", EditorSelection.range(3, 9));
    const next = apply(state, computeMathBlockChange(state));
    expect(next.doc.toString()).toBe("so \n$$\nE=mc^2\n$$\n holds");
    expect(next.selection.main).toMatchObject({ from: 7, to: 13 });
  });
});

describe("computeWireframeInsert", () => {
  it("adds a wirelith fence on lines of its own, with the starter screen's name selected", () => {
    const state = stateFor("before after", EditorSelection.cursor(6));
    const next = apply(state, computeWireframeInsert(state));
    const text = next.doc.toString();
    expect(text.startsWith('before\n```wirelith\nscreen "New screen"\n')).toBe(true);
    expect(text.endsWith("```\n after")).toBe(true);
    expect(next.sliceDoc(next.selection.main.from, next.selection.main.to)).toBe("New screen");
  });

  it("replaces nothing, and adds no line break where the line is already empty", () => {
    const state = stateFor("keep", EditorSelection.range(0, 4));
    expect(apply(state, computeWireframeInsert(state)).doc.toString()).toMatch(/^keep\n```wirelith\n[\s\S]*```$/);
    const empty = stateFor("", EditorSelection.cursor(0));
    expect(apply(empty, computeWireframeInsert(empty)).doc.toString()).toMatch(/^```wirelith\n[\s\S]*\n```$/);
  });
});

describe("computeTableInsert", () => {
  it("makes a table of one row and two columns by default, with the first header cell's placeholder selected", () => {
    const state = stateFor("", EditorSelection.cursor(0));
    const next = apply(state, computeTableInsert(state));
    expect(next.doc.toString()).toBe("| Column 1 | Column 2 |\n| --- | --- |\n|  |  |");
    expect(next.sliceDoc(next.selection.main.from, next.selection.main.to)).toBe("Column 1");
    expect(next.selection.main.from).toBe(2);
  });

  it("makes a table with the given number of rows and columns", () => {
    const state = stateFor("", EditorSelection.cursor(0));
    const next = apply(state, computeTableInsert(state, 3, 4));
    expect(next.doc.toString()).toBe(
      "| Column 1 | Column 2 | Column 3 | Column 4 |\n" + "| --- | --- | --- | --- |\n" + "|  |  |  |  |\n" + "|  |  |  |  |\n" + "|  |  |  |  |",
    );
    expect(next.selection.main.from).toBe(2);
    expect(next.selection.main.to).toBe(2 + "Column 1".length);
  });

  it("makes a table of one column", () => {
    const state = stateFor("", EditorSelection.cursor(0));
    expect(apply(state, computeTableInsert(state, 2, 1)).doc.toString()).toBe("| Column 1 |\n| --- |\n|  |\n|  |");
  });

  it("replaces the selection", () => {
    const state = stateFor("hello world", EditorSelection.range(0, 5));
    expect(apply(state, computeTableInsert(state, 1, 2)).doc.toString()).toBe("| Column 1 | Column 2 |\n| --- | --- |\n|  |  | world");
  });

  it.each([
    ["a block quote", "> ", "> "],
    ["a quote in a quote", ">> ", ">> "],
    ["a list item", "- ", "  "],
    ["a numbered list item", "12. ", "    "],
    ["a list item in a quote", "> - ", ">   "],
    ["a quote in a list item", "- > ", "  > "],
    ["an indented line", "  ", "  "],
  ])("starts every line of a table written in %s as the header's line starts, a list marker as spaces", (_name, first, rest) => {
    const state = stateFor(`before\n\n${first}`, EditorSelection.cursor(`before\n\n${first}`.length));
    const next = apply(state, computeTableInsert(state));
    expect(next.doc.toString()).toBe(`before\n\n${first}| Column 1 | Column 2 |\n${rest}| --- | --- |\n${rest}|  |  |`);
    expect(next.sliceDoc(next.selection.main.from, next.selection.main.to)).toBe("Column 1");
  });

  it("writes the rows at the left edge where the table does not start the line's own text", () => {
    const state = stateFor("> said: ", EditorSelection.cursor(8));
    expect(apply(state, computeTableInsert(state)).doc.toString()).toBe("> said: | Column 1 | Column 2 |\n| --- | --- |\n|  |  |");
    const dash = stateFor("-x", EditorSelection.cursor(2));
    expect(apply(dash, computeTableInsert(dash)).doc.toString()).toBe("-x| Column 1 | Column 2 |\n| --- | --- |\n|  |  |");
  });
});

describe("computeFootnoteInsert", () => {
  it("puts [^1] at the cursor and its line at the end", () => {
    const state = stateFor("Some text here", EditorSelection.cursor(9));
    const next = apply(state, computeFootnoteInsert(state));
    expect(next.doc.toString()).toBe("Some text[^1] here\n\n[^1]: ");
    expect(next.selection.main.head).toBe(next.doc.length);
  });

  it("numbers a second footnote after the highest one there is", () => {
    const state = stateFor("First[^1] and second here\n\n[^1]: first note", EditorSelection.cursor(13));
    expect(apply(state, computeFootnoteInsert(state)).doc.toString()).toBe("First[^1] and[^2] second here\n\n[^1]: first note\n\n[^2]: ");
  });

  it("adds no extra blank line when the document already ends with one", () => {
    const state = stateFor("Text[^1]\n\n[^1]: note\n\n", EditorSelection.cursor(8));
    expect(apply(state, computeFootnoteInsert(state)).doc.toString()).toBe("Text[^1][^2]\n\n[^1]: note\n\n[^2]: ");
  });
});

describe("computeCalloutInsert", () => {
  it("makes an empty Note callout, with the cursor on its body line", () => {
    const state = stateFor("", EditorSelection.cursor(0));
    const next = apply(state, computeCalloutInsert(state));
    expect(next.doc.toString()).toBe("> [!NOTE]\n> ");
    expect(next.selection.main.head).toBe(next.doc.length);
  });

  it.each(["tip", "important", "warning", "caution"] as const)("writes the %s marker", (type) => {
    const state = stateFor("", EditorSelection.cursor(0));
    expect(apply(state, computeCalloutInsert(state, type)).doc.toString()).toBe(`> [!${type.toUpperCase()}]\n> `);
  });

  it("wraps every selected line, and keeps a blank line inside as a bare quote mark", () => {
    const doc = "one\n\ntwo";
    const state = stateFor(doc, EditorSelection.range(0, doc.length));
    expect(apply(state, computeCalloutInsert(state, "warning")).doc.toString()).toBe("> [!WARNING]\n> one\n>\n> two");
  });

  it("wraps the cursor's own line and keeps the lines around it out of the quote", () => {
    const state = stateFor("before\nrisk\nafter", EditorSelection.cursor(8));
    expect(apply(state, computeCalloutInsert(state, "caution")).doc.toString()).toBe("before\n\n> [!CAUTION]\n> risk\n\nafter");
  });

  it("does not take in the line a selection only ends at the start of", () => {
    const state = stateFor("a\nb\nc", EditorSelection.range(0, 4));
    expect(apply(state, computeCalloutInsert(state, "tip")).doc.toString()).toBe("> [!TIP]\n> a\n> b\n\nc");
  });
});

describe("computeListToggle", () => {
  it("gives every selected line a bullet, with the cursor at the end of the last line", () => {
    const state = stateFor("one\ntwo\nthree", EditorSelection.range(0, 13));
    const next = apply(state, computeListToggle(state, "bullet"));
    expect(next.doc.toString()).toBe("- one\n- two\n- three");
    expect(next.selection.main.head).toBe(next.doc.length);
  });

  it("takes the bullets off again when every selected line has one", () => {
    const state = stateFor("- one\n- two", EditorSelection.range(0, 11));
    const next = apply(state, computeListToggle(state, "bullet"));
    expect(next.doc.toString()).toBe("one\ntwo");
    expect(next.selection.main.head).toBe(next.doc.length);
  });

  it("numbers the lines of an ordered list in order", () => {
    const state = stateFor("one\ntwo\nthree", EditorSelection.range(0, 13));
    expect(apply(state, computeListToggle(state, "ordered")).doc.toString()).toBe("1. one\n2. two\n3. three");
  });

  it("turns a bullet list into a task list without piling up markers", () => {
    const state = stateFor("- one\n- two", EditorSelection.range(0, 11));
    expect(apply(state, computeListToggle(state, "task")).doc.toString()).toBe("- [ ] one\n- [ ] two");
  });

  it("converts the cursor's line when nothing is selected", () => {
    const state = stateFor("plain line", EditorSelection.cursor(3));
    expect(apply(state, computeListToggle(state, "bullet")).doc.toString()).toBe("- plain line");
  });

  it("starts a list on a lone empty line", () => {
    const state = stateFor("", EditorSelection.cursor(0));
    expect(apply(state, computeListToggle(state, "bullet")).doc.toString()).toBe("- ");
  });

  it("leaves blank lines between paragraphs alone and numbers across them", () => {
    const state = stateFor("a\n\nb\nc", EditorSelection.range(0, 6));
    expect(apply(state, computeListToggle(state, "ordered")).doc.toString()).toBe("1. a\n\n2. b\n3. c");
  });

  it("takes markers off even with a blank line inside the selection", () => {
    const state = stateFor("- a\n\n- b", EditorSelection.range(0, 8));
    const next = apply(state, computeListToggle(state, "bullet"));
    expect(next.doc.toString()).toBe("a\n\nb");
    expect(next.selection.main.head).toBe(next.doc.length);
  });

  it("keeps the indent in front of the marker, adding and removing", () => {
    const add = stateFor("  a\n    b", EditorSelection.range(0, 9));
    expect(apply(add, computeListToggle(add, "bullet")).doc.toString()).toBe("  - a\n    - b");
    const remove = stateFor("  - a\n    - b", EditorSelection.range(0, 13));
    expect(apply(remove, computeListToggle(remove, "bullet")).doc.toString()).toBe("  a\n    b");
  });

  it("does not touch the line a selection only ends at the start of", () => {
    const state = stateFor("a\nb", EditorSelection.range(0, 2));
    expect(apply(state, computeListToggle(state, "bullet")).doc.toString()).toBe("- a\nb");
  });

  it("reads a task item as a task and not as a plain bullet", () => {
    const state = stateFor("- [ ] a\n- [x] b", EditorSelection.range(0, 15));
    expect(apply(state, computeListToggle(state, "bullet")).doc.toString()).toBe("- a\n- b");
    expect(apply(state, computeListToggle(state, "task")).doc.toString()).toBe("a\nb");
  });
});

describe("computeBlockquoteToggle", () => {
  it("gives every selected line a > mark", () => {
    const state = stateFor("one\ntwo", EditorSelection.range(0, 7));
    const next = apply(state, computeBlockquoteToggle(state));
    expect(next.doc.toString()).toBe("> one\n> two");
    expect(next.selection.main.head).toBe(next.doc.length);
  });

  it("takes the marks off again when every selected line has one", () => {
    const state = stateFor("> one\n> two", EditorSelection.range(0, 11));
    const next = apply(state, computeBlockquoteToggle(state));
    expect(next.doc.toString()).toBe("one\ntwo");
    expect(next.selection.main.head).toBe(next.doc.length);
  });
});

describe("the insert actions on a view", () => {
  function viewFor(doc: string, readOnly = false): EditorView {
    return new EditorView({ parent: document.body, state: EditorState.create({ doc, extensions: [EditorState.readOnly.of(readOnly)] }) });
  }

  it("apply their change to the view", () => {
    const run = (action: (view: EditorView) => void, doc = "text"): string => {
      const view = viewFor(doc);
      try {
        action(view);
        return view.state.doc.toString();
      } finally {
        view.destroy();
      }
    };
    expect(run(insertCodeBlock)).toBe("```\n\n```text");
    expect(run(insertMathBlock)).toBe("$$\n\n$$\ntext");
    expect(run(insertWireframe)).toMatch(/^```wirelith\n[\s\S]*```\ntext$/);
    expect(run((view) => insertTable(view, 1, 1))).toBe("| Column 1 |\n| --- |\n|  |text");
    expect(run(insertFootnote)).toBe("[^1]text\n\n[^1]: ");
    expect(run((view) => insertCallout(view, "tip"))).toBe("> [!TIP]\n> text");
    expect(run((view) => toggleList(view, "task"))).toBe("- [ ] text");
    expect(run(toggleBlockquote)).toBe("> text");
  });

  it("leave a read-only editor as it is", () => {
    for (const action of [insertCodeBlock, insertMathBlock, insertWireframe, insertTable, insertFootnote, insertCallout, toggleBlockquote]) {
      const view = viewFor("text", true);
      action(view);
      expect(view.state.doc.toString()).toBe("text");
      view.destroy();
    }
    const view = viewFor("text", true);
    toggleList(view, "bullet");
    expect(view.state.doc.toString()).toBe("text");
    view.destroy();
  });
});
