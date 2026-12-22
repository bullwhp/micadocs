// SPDX-License-Identifier: MIT
/** A table's edits as text changes: finding a cell, Tab, Return, the escaped pipe, and inserting and deleting rows, columns and the table. */
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import { EditorSelection, EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import {
  computeDeleteColumn,
  computeDeleteRow,
  computeDeleteTable,
  computeInsertColumn,
  computeInsertRow,
  computeMoveColumn,
  computeMoveRow,
  computeSetColumnAlign,
  computeTablePipeEscape,
  computeTableReturn,
  computeTableTab,
  locateCell,
  type TableEdit,
} from "../../src/tables/tableEditing.js";
import { must } from "../support/at.js";

function stateFor(doc: string, selection?: number | { anchor: number; head: number }): EditorState {
  return EditorState.create({
    doc,
    selection:
      selection === undefined
        ? undefined
        : typeof selection === "number"
          ? EditorSelection.cursor(selection)
          : EditorSelection.range(selection.anchor, selection.head),
    extensions: [markdown({ base: markdownLanguage })],
  });
}

function apply(state: EditorState, spec: TableEdit | null): EditorState {
  return state.update(must(spec, "an edit")).state;
}

/** The cell at `pos`, which the test knows is in one. */
function cellAt(state: EditorState, pos: number) {
  return must(locateCell(state, pos), "a cell");
}

const TABLE = "| A | B |\n| --- | --- |\n| 1 | 2 |";

describe("locateCell", () => {
  it("finds a position inside a header cell", () => {
    const state = stateFor(TABLE, 2);
    const loc = cellAt(state, 2);
    expect(loc.rowIndex).toBe(0);
    expect(loc.colIndex).toBe(0);
  });

  it("finds a position inside a data cell", () => {
    const state = stateFor(TABLE, TABLE.indexOf("2"));
    const loc = cellAt(state, TABLE.indexOf("2"));
    expect(loc.rowIndex).toBe(1);
    expect(loc.colIndex).toBe(1);
  });

  it("answers null on the delimiter row", () => {
    const state = stateFor(TABLE, TABLE.indexOf("---"));
    expect(locateCell(state, TABLE.indexOf("---"))).toBeNull();
  });

  it("answers null outside any table", () => {
    const doc = `Intro\n\n${TABLE}`;
    const state = stateFor(doc, 0);
    expect(locateCell(state, 0)).toBeNull();
  });
});

describe("computeTableTab", () => {
  it("moves forward to the next cell and selects all of it", () => {
    const state = stateFor(TABLE, 2);
    const next = apply(state, computeTableTab(state, true));
    // A cell's span takes in the padding before its text.
    expect(next.selection.main.from).toBe(TABLE.indexOf("B") - 1);
    expect(next.doc.sliceString(next.selection.main.from, next.selection.main.to)).toBe(" B ");
  });

  it("goes from the last cell of a row to the first cell of the next row, past the delimiter row", () => {
    const state = stateFor(TABLE, TABLE.indexOf("B"));
    const next = apply(state, computeTableTab(state, true));
    expect(next.doc.sliceString(next.selection.main.from, next.selection.main.to)).toBe(" 1 ");
  });

  it("adds a row when pressed in the last cell of the last row", () => {
    const state = stateFor(TABLE, TABLE.lastIndexOf("2"));
    const next = apply(state, computeTableTab(state, true));
    expect(next.doc.toString()).toBe("| A | B |\n| --- | --- |\n| 1 | 2 |\n|  |  |");
    const loc = cellAt(next, next.selection.main.head);
    expect(loc.rowIndex).toBe(2);
    expect(loc.colIndex).toBe(0);
  });

  it("moves backward to the previous cell", () => {
    const state = stateFor(TABLE, TABLE.indexOf("B"));
    const next = apply(state, computeTableTab(state, false));
    expect(next.doc.sliceString(next.selection.main.from, next.selection.main.to)).toBe(" A ");
  });

  it("goes from the first cell of a row back to the last cell of the row before", () => {
    const state = stateFor(TABLE, TABLE.indexOf("1"));
    const next = apply(state, computeTableTab(state, false));
    expect(next.doc.sliceString(next.selection.main.from, next.selection.main.to)).toBe(" B ");
  });

  it("does nothing going backward from the header's first cell", () => {
    const state = stateFor(TABLE, 2);
    expect(computeTableTab(state, false)).toBeNull();
  });

  it("answers null with more than one selection range", () => {
    // Without this facet a state keeps only the main range of a selection.
    const state = EditorState.create({
      doc: TABLE,
      selection: EditorSelection.create([EditorSelection.cursor(2), EditorSelection.cursor(TABLE.indexOf("B"))]),
      extensions: [markdown({ base: markdownLanguage }), EditorState.allowMultipleSelections.of(true)],
    });
    expect(state.selection.ranges).toHaveLength(2);
    expect(computeTableTab(state, true)).toBeNull();
  });

  it("answers null when the cursor is outside any table", () => {
    const state = stateFor("plain text", 0);
    expect(computeTableTab(state, true)).toBeNull();
  });
});

describe("computeTableReturn", () => {
  it("writes <br> at the cursor inside a cell", () => {
    const pos = TABLE.indexOf("A") + 1;
    const state = stateFor(TABLE, pos);
    const next = apply(state, computeTableReturn(state));
    expect(next.doc.sliceString(pos, pos + 4)).toBe("<br>");
    expect(next.selection.main.head).toBe(pos + 4);
  });

  it("leaves the delimiter row alone", () => {
    const state = stateFor(TABLE, TABLE.indexOf("---"));
    expect(computeTableReturn(state)).toBeNull();
  });

  it("leaves text outside any table alone", () => {
    const state = stateFor("plain text", 3);
    expect(computeTableReturn(state)).toBeNull();
  });

  it("replaces a selection inside one cell, as Tab leaves it, with <br>", () => {
    const state = stateFor(TABLE, { anchor: 2, head: 3 });
    const next = apply(state, computeTableReturn(state));
    expect(next.doc.toString()).toBe("| <br> | B |\n| --- | --- |\n| 1 | 2 |");
  });

  it("leaves a selection over two cells alone", () => {
    const state = stateFor(TABLE, { anchor: 2, head: TABLE.indexOf("B") });
    expect(computeTableReturn(state)).toBeNull();
  });

  it("leaves a selection from one table into the same row and column of another alone", () => {
    // Rows and columns are numbered within each table, so the two ends match
    // on both numbers. Only the tables themselves tell them apart.
    const second = "| X | Y |\n| --- | --- |\n| 3 | 4 |";
    const doc = `${TABLE}\n\nSeparator.\n\n${second}`;
    const state = stateFor(doc, { anchor: doc.indexOf("A"), head: doc.indexOf("X") });
    expect(computeTableReturn(state)).toBeNull();
  });
});

describe("computeTablePipeEscape", () => {
  it("writes a typed | inside a cell as \\|", () => {
    const pos = TABLE.indexOf("A") + 1;
    const state = stateFor(TABLE, pos);
    const next = apply(state, computeTablePipeEscape(state, pos, pos, "|"));
    expect(next.doc.sliceString(pos, pos + 2)).toBe("\\|");
  });

  it("replaces a selection inside one cell, as Tab leaves it, with \\|", () => {
    const state = stateFor(TABLE, { anchor: 2, head: 3 });
    const next = apply(state, computeTablePipeEscape(state, 2, 3, "|"));
    expect(next.doc.toString()).toBe("| \\| | B |\n| --- | --- |\n| 1 | 2 |");
  });

  it("leaves every character but a bare | alone", () => {
    const pos = TABLE.indexOf("A") + 1;
    const state = stateFor(TABLE, pos);
    expect(computeTablePipeEscape(state, pos, pos, "x")).toBeNull();
  });

  it("leaves the delimiter row alone", () => {
    const pos = TABLE.indexOf("---");
    const state = stateFor(TABLE, pos);
    expect(computeTablePipeEscape(state, pos, pos, "|")).toBeNull();
  });

  it("leaves text outside any table alone", () => {
    const state = stateFor("plain text", 3);
    expect(computeTablePipeEscape(state, 3, 3, "|")).toBeNull();
  });

  it("leaves a selection over two cells alone", () => {
    const state = stateFor(TABLE, { anchor: 2, head: TABLE.indexOf("B") });
    expect(computeTablePipeEscape(state, 2, TABLE.indexOf("B"), "|")).toBeNull();
  });

  it("leaves a selection from one table into the same row and column of another alone", () => {
    const second = "| X | Y |\n| --- | --- |\n| 3 | 4 |";
    const doc = `${TABLE}\n\nSeparator.\n\n${second}`;
    const from = doc.indexOf("A");
    const to = doc.indexOf("X");
    const state = stateFor(doc, { anchor: from, head: to });
    expect(computeTablePipeEscape(state, from, to, "|")).toBeNull();
  });
});

describe("computeInsertRow", () => {
  it("puts a blank row below the header after the delimiter row, never between the two", () => {
    const state = stateFor(TABLE, 2);
    const next = apply(state, computeInsertRow(state, cellAt(state, 2), "below"));
    expect(next.doc.toString()).toBe("| A | B |\n| --- | --- |\n|  |  |\n| 1 | 2 |");
  });

  it("refuses to put a row above the header", () => {
    const state = stateFor(TABLE, 2);
    expect(computeInsertRow(state, cellAt(state, 2), "above")).toBeNull();
  });

  it("puts a blank row above a data row", () => {
    const pos = TABLE.indexOf("1");
    const state = stateFor(TABLE, pos);
    const next = apply(state, computeInsertRow(state, cellAt(state, pos), "above"));
    expect(next.doc.toString()).toBe("| A | B |\n| --- | --- |\n|  |  |\n| 1 | 2 |");
  });

  it("puts a blank row below the last row, at the end of the document", () => {
    const pos = TABLE.indexOf("1");
    const state = stateFor(TABLE, pos);
    const next = apply(state, computeInsertRow(state, cellAt(state, pos), "below"));
    expect(next.doc.toString()).toBe("| A | B |\n| --- | --- |\n| 1 | 2 |\n|  |  |");
  });
});

describe("computeDeleteRow", () => {
  const twoRows = "| A | B |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 |";

  it("deletes a data row and leaves the rest of the table as it was", () => {
    const pos = twoRows.indexOf("1");
    const state = stateFor(twoRows, pos);
    const next = apply(state, computeDeleteRow(state, cellAt(state, pos)));
    expect(next.doc.toString()).toBe("| A | B |\n| --- | --- |\n| 3 | 4 |");
  });

  it("refuses to delete the header by itself", () => {
    const state = stateFor(twoRows, 2);
    expect(computeDeleteRow(state, cellAt(state, 2))).toBeNull();
  });

  it("deletes the whole table with its last data row", () => {
    const pos = TABLE.indexOf("1");
    const state = stateFor(TABLE, pos);
    const next = apply(state, computeDeleteRow(state, cellAt(state, pos)));
    expect(next.doc.toString()).toBe("");
  });

  it("takes the line break before the last line of the document, which has none after it", () => {
    const doc = `Intro\n\n${twoRows}`;
    const pos = doc.lastIndexOf("3");
    const state = stateFor(doc, pos);
    const next = apply(state, computeDeleteRow(state, cellAt(state, pos)));
    expect(next.doc.toString()).toBe(`Intro\n\n${twoRows.slice(0, twoRows.lastIndexOf("\n"))}`);
  });
});

describe("computeDeleteTable", () => {
  it("deletes the table's own lines", () => {
    const doc = `Intro\n\n${TABLE}\n\nOutro`;
    const pos = doc.indexOf("A");
    const state = stateFor(doc, pos);
    const next = apply(state, computeDeleteTable(state, cellAt(state, pos)));
    expect(next.doc.toString()).toBe("Intro\n\n\nOutro");
  });

  it("stops at the end of the document for a table that ends it", () => {
    const doc = `Intro\n\n${TABLE}`;
    const pos = doc.indexOf("A");
    const state = stateFor(doc, pos);
    const next = apply(state, computeDeleteTable(state, cellAt(state, pos)));
    expect(next.doc.toString()).toBe("Intro\n\n");
  });
});

describe("computeInsertColumn", () => {
  it("puts a blank column to the right in every row, the delimiter row included", () => {
    const state = stateFor(TABLE, 2);
    const next = apply(state, computeInsertColumn(state, cellAt(state, 2), "right"));
    expect(next.doc.toString()).toBe("| A | | B |\n| --- | --- | --- |\n| 1 | | 2 |");
  });

  it("puts a blank column to the left", () => {
    const pos = TABLE.indexOf("B");
    const state = stateFor(TABLE, pos);
    const next = apply(state, computeInsertColumn(state, cellAt(state, pos), "left"));
    expect(next.doc.toString()).toBe("| A | | B |\n| --- | --- | --- |\n| 1 | | 2 |");
  });

  it("adds a new last column to the right of the last one", () => {
    const pos = TABLE.indexOf("B");
    const state = stateFor(TABLE, pos);
    const next = apply(state, computeInsertColumn(state, cellAt(state, pos), "right"));
    expect(next.doc.toString()).toBe("| A | B | |\n| --- | --- | --- |\n| 1 | 2 | |");
  });
});

describe("computeDeleteColumn", () => {
  it("deletes a column from every row, the delimiter row included", () => {
    const pos = TABLE.indexOf("B");
    const state = stateFor(TABLE, pos);
    const next = apply(state, computeDeleteColumn(state, cellAt(state, pos)));
    expect(next.doc.toString()).toBe("| A |\n| --- |\n| 1 |");
  });

  it("deletes the first column and keeps the rest", () => {
    const state = stateFor(TABLE, 2);
    const next = apply(state, computeDeleteColumn(state, cellAt(state, 2)));
    expect(next.doc.toString()).toBe("| B |\n| --- |\n| 2 |");
  });

  it("deletes the whole table with its only column", () => {
    const oneColumn = "| A |\n| --- |\n| 1 |";
    const state = stateFor(oneColumn, 2);
    const next = apply(state, computeDeleteColumn(state, cellAt(state, 2)));
    expect(next.doc.toString()).toBe("");
  });
});

// A table inside a block quote or a list item, or one that is indented:
// every line of it starts with something that is not the table's. Each edit
// must leave every line of the table with what its neighbours start with.
describe("edits to a table inside a container", () => {
  interface Container {
    name: string;
    /** What stands before the table in the document. */
    before: string;
    /** What the table's first line starts with, and what each line after it starts with. */
    first: string;
    rest: string;
    /** The node the table is a child of. */
    parent: string;
  }

  const CONTAINERS: Container[] = [
    { name: "a block quote", before: "", first: "> ", rest: "> ", parent: "Blockquote" },
    { name: "a quote in a quote", before: "", first: ">> ", rest: ">> ", parent: "Blockquote" },
    { name: "a callout", before: "> [!NOTE]\n", first: "> ", rest: "> ", parent: "Blockquote" },
    { name: "a list item, as its first block", before: "", first: "- ", rest: "  ", parent: "ListItem" },
    { name: "a numbered list item", before: "", first: "9. ", rest: "   ", parent: "ListItem" },
    { name: "a list item, after a paragraph", before: "- item\n\n", first: "  ", rest: "  ", parent: "ListItem" },
    { name: "a list item in a quote", before: "", first: "> - ", rest: ">   ", parent: "ListItem" },
    { name: "a quote in a list item", before: "", first: "- > ", rest: "  > ", parent: "Blockquote" },
    { name: "the document, indented", before: "", first: "  ", rest: "  ", parent: "Document" },
  ];

  const HEADER = "| A | B |";
  const DELIMITER = "| --- | --- |";
  const AFTER = "\n\nAfter.";

  /** The table's lines under `container`, then a paragraph outside it. */
  const written = (container: Container, rows: string[], after = AFTER): string =>
    container.before + rows.map((row, index) => (index === 0 ? container.first : container.rest) + row).join("\n") + after;

  const ROWS = [HEADER, DELIMITER, "| 1 | 2 |", "| 3 | 4 |"];

  function parsed(doc: string, selection?: number): EditorState {
    const state = stateFor(doc, selection);
    ensureSyntaxTree(state, state.doc.length, 5000);
    return state;
  }

  /** The tables of `state`: each one's parent node and how many rows it has, header included. */
  function tablesOf(state: EditorState): Array<{ parent: string; rows: number }> {
    const found: Array<{ parent: string; rows: number }> = [];
    syntaxTree(state).iterate({
      enter(ref) {
        if (ref.name === "Table") {
          found.push({ parent: ref.node.parent?.name ?? "", rows: ref.node.getChildren("TableRow").length + 1 });
        }
      },
    });
    return found;
  }

  /** Run `edit` at the first place `needle` is written, and check that the result is `rows` in the same container. */
  function expectEdit(container: Container, needle: string, edit: (state: EditorState, pos: number) => TableEdit | null, rows: string[]): EditorState {
    const doc = written(container, ROWS);
    const pos = doc.indexOf(needle, container.before.length);
    const state = parsed(doc, pos);
    const next = apply(state, edit(state, pos));
    expect(next.doc.toString()).toBe(written(container, rows));
    const again = parsed(next.doc.toString());
    // One table still, in the same container, and every row is a row of it.
    expect(tablesOf(again)).toEqual([{ parent: container.parent, rows: rows.length - 1 }]);
    return next;
  }

  describe.each(CONTAINERS)("in $name", (container) => {
    it("is one table of that container to begin with", () => {
      expect(tablesOf(parsed(written(container, ROWS)))).toEqual([{ parent: container.parent, rows: 3 }]);
    });

    it("writes a new row below the header, above a row and below a row with the line's prefix", () => {
      expectEdit(container, "A", (state, pos) => computeInsertRow(state, cellAt(state, pos), "below"), [HEADER, DELIMITER, "|  |  |", "| 1 | 2 |", "| 3 | 4 |"]);
      expectEdit(container, "1", (state, pos) => computeInsertRow(state, cellAt(state, pos), "above"), [HEADER, DELIMITER, "|  |  |", "| 1 | 2 |", "| 3 | 4 |"]);
      expectEdit(container, "1", (state, pos) => computeInsertRow(state, cellAt(state, pos), "below"), [HEADER, DELIMITER, "| 1 | 2 |", "|  |  |", "| 3 | 4 |"]);
      expectEdit(container, "3", (state, pos) => computeInsertRow(state, cellAt(state, pos), "below"), [HEADER, DELIMITER, "| 1 | 2 |", "| 3 | 4 |", "|  |  |"]);
    });

    it("leaves the cursor in the new row's first cell", () => {
      const next = expectEdit(container, "3", (state, pos) => computeInsertRow(state, cellAt(state, pos), "below"), [...ROWS, "|  |  |"]);
      const head = next.selection.main.head;
      const line = next.doc.lineAt(head);
      expect(line.text).toBe(`${container.rest}|  |  |`);
      expect(head - line.from).toBe(container.rest.length + "| ".length);
      expect(locateCell(next, head)).toMatchObject({ rowIndex: 3, colIndex: 0 });
    });

    it("adds a row with Tab in the last cell, and goes to it", () => {
      const next = expectEdit(container, "4", (state) => computeTableTab(state, true), [...ROWS, "|  |  |"]);
      expect(locateCell(next, next.selection.main.head)).toMatchObject({ rowIndex: 3, colIndex: 0 });
    });

    it("writes a new row at the end of the document too", () => {
      const doc = written(container, ROWS, "");
      const pos = doc.lastIndexOf("3");
      const state = parsed(doc, pos);
      const next = apply(state, computeInsertRow(state, cellAt(state, pos), "below"));
      expect(next.doc.toString()).toBe(written(container, [...ROWS, "|  |  |"], ""));
    });

    it("deletes a row with its whole line, and moves a row with its line", () => {
      expectEdit(container, "1", (state, pos) => computeDeleteRow(state, cellAt(state, pos)), [HEADER, DELIMITER, "| 3 | 4 |"]);
      expectEdit(container, "3", (state, pos) => computeDeleteRow(state, cellAt(state, pos)), [HEADER, DELIMITER, "| 1 | 2 |"]);
      expectEdit(container, "3", (state, pos) => computeMoveRow(state, cellAt(state, pos).table, 2, 1), [HEADER, DELIMITER, "| 3 | 4 |", "| 1 | 2 |"]);
    });

    it("inserts, deletes, moves and aligns a column inside each row, leaving what the lines start with alone", () => {
      expectEdit(container, "A", (state, pos) => computeInsertColumn(state, cellAt(state, pos), "right"), ["| A | | B |", "| --- | --- | --- |", "| 1 | | 2 |", "| 3 | | 4 |"]);
      expectEdit(container, "A", (state, pos) => computeInsertColumn(state, cellAt(state, pos), "left"), ["| | A | B |", "| --- | --- | --- |", "| | 1 | 2 |", "| | 3 | 4 |"]);
      expectEdit(container, "A", (state, pos) => computeDeleteColumn(state, cellAt(state, pos)), ["| B |", "| --- |", "| 2 |", "| 4 |"]);
      expectEdit(container, "B", (state, pos) => computeDeleteColumn(state, cellAt(state, pos)), ["| A |", "| --- |", "| 1 |", "| 3 |"]);
      expectEdit(container, "A", (state, pos) => computeMoveColumn(state, cellAt(state, pos).table, 0, 1), ["| B | A |", "| --- | --- |", "| 2 | 1 |", "| 4 | 3 |"]);
      expectEdit(container, "B", (state, pos) => computeSetColumnAlign(state, cellAt(state, pos), "right"), [HEADER, "| --- | ---: |", "| 1 | 2 |", "| 3 | 4 |"]);
    });

    it("deletes the table's lines, keeping a list marker that stands before its first line", () => {
      const doc = written(container, ROWS);
      const pos = doc.indexOf("1", container.before.length);
      const state = parsed(doc, pos);
      const next = apply(state, computeDeleteTable(state, cellAt(state, pos)));
      // With a marker the line stays, and so does the blank line after it; with none the table's lines go whole.
      const marker = /[^>\s]/.test(container.first) ? container.first : "";
      expect(next.doc.toString()).toBe(marker ? `${container.before}${marker}${AFTER}` : `${container.before}\nAfter.`);
      expect(next.selection.main.head).toBe(container.before.length + marker.length);
      expect(tablesOf(parsed(next.doc.toString()))).toEqual([]);
    });
  });

  it("gives a new row what the line beside it starts with, where a table's lines differ", () => {
    // The last row is written with no quote mark, which a block quote allows.
    const doc = "> | A | B |\n>| --- | --- |\n>   | 1 | 2 |\n| 3 | 4 |";
    const below = (needle: string): string => {
      const state = parsed(doc, doc.indexOf(needle));
      return apply(state, computeInsertRow(state, cellAt(state, doc.indexOf(needle)), "below")).doc.toString();
    };
    expect(below("A")).toBe("> | A | B |\n>| --- | --- |\n>|  |  |\n>   | 1 | 2 |\n| 3 | 4 |");
    expect(below("1")).toBe("> | A | B |\n>| --- | --- |\n>   | 1 | 2 |\n>   |  |  |\n| 3 | 4 |");
    expect(below("3")).toBe("> | A | B |\n>| --- | --- |\n>   | 1 | 2 |\n| 3 | 4 |\n|  |  |");
    for (const text of [below("A"), below("1"), below("3")]) expect(tablesOf(parsed(text))).toEqual([{ parent: "Blockquote", rows: 4 }]);
  });

  /** Where each paragraph of `state` stands: the names of the blocks around it, outermost first, and its text. */
  function paragraphsOf(state: EditorState): string[] {
    const found: string[] = [];
    syntaxTree(state).iterate({
      enter(ref) {
        if (ref.name !== "Paragraph") return;
        const around: string[] = [];
        for (let node = ref.node.parent; node && node.name !== "Document"; node = node.parent) around.unshift(node.name);
        found.push(`${around.join(" > ")}: ${state.sliceDoc(ref.from, ref.to)}`);
      },
    });
    return found;
  }

  /** `doc` with the table that holds a cell reading "1" deleted. */
  function withoutTable(doc: string): EditorState {
    const pos = doc.indexOf("| 1 |") + 2;
    const state = parsed(doc, pos);
    expect(tablesOf(state)).toHaveLength(1);
    const next = parsed(apply(state, computeDeleteTable(state, cellAt(state, pos))).doc.toString());
    expect(tablesOf(next)).toEqual([]);
    return next;
  }

  const MARKED = "| A | B |\n  | --- | --- |\n  | 1 | 2 |";

  it.each([
    ["the next item of the list", `- ${MARKED}\n- next`, "- \n- next", ["BulletList > ListItem: next"]],
    ["the next item of a numbered list", `1. | A | B |\n   | --- | --- |\n   | 1 | 2 |\n2. next`, "1. \n2. next", ["OrderedList > ListItem: next"]],
    ["a heading inside the item", `- ${MARKED}\n  # Title`, "- \n  # Title", []],
    ["a list inside the item", `- ${MARKED}\n  - inner\n- next`, "- \n  - inner\n- next", ["BulletList > ListItem > BulletList > ListItem: inner", "BulletList > ListItem: next"]],
    ["the next item of a quoted list", "> - | A | B |\n>   | --- | --- |\n>   | 1 | 2 |\n> - next", "> - \n> - next", ["Blockquote > BulletList > ListItem: next"]],
  ])("deleting a table that a list marker stands before leaves %s on its own line", (_name, doc, text, paragraphs) => {
    const next = withoutTable(doc);
    expect(next.doc.toString()).toBe(text);
    expect(paragraphsOf(next)).toEqual(paragraphs);
  });

  it.each([
    ["after one blank line", `- ${MARKED}\n\n  more of the item\n- next`, "- \n  more of the item\n- next"],
    ["after several blank lines", `- ${MARKED}\n\n  \n\n  more of the item\n- next`, "- \n  more of the item\n- next"],
    ["after a blank line of a quote", "> - | A | B |\n>   | --- | --- |\n>   | 1 | 2 |\n>\n>   more of the item\n> - next", "> - \n>   more of the item\n> - next"],
  ])("keeps what a list item holds %s after a table that is deleted from its first line", (_name, doc, text) => {
    const before = parsed(doc);
    const next = withoutTable(doc);
    expect(next.doc.toString()).toBe(text);
    // The paragraph is in the item it was in, and the next item is still its neighbour.
    expect(paragraphsOf(next)).toEqual(paragraphsOf(before));
    expect(paragraphsOf(next)[0]).toMatch(/ListItem: more of the item$/);
  });

  it.each([
    ["a paragraph after the list", `- ${MARKED}\n\nAfter.`, "- \n\nAfter.", [": After."]],
    ["the next item of a loose list", `- ${MARKED}\n\n- next`, "- \n\n- next", ["BulletList > ListItem: next"]],
    ["nothing", `- ${MARKED}`, "- ", []],
  ])("keeps the blank line between a deleted table's list marker and %s", (_name, doc, text, paragraphs) => {
    const next = withoutTable(doc);
    expect(next.doc.toString()).toBe(text);
    expect(paragraphsOf(next)).toEqual(paragraphs);
  });
});
