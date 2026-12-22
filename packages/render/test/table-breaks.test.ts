// SPDX-License-Identifier: MIT
/**
 * A blank line after every table an edit runs text into, held to the shared
 * cases in `fixtures/table-breaks.json`. Each expected text is also checked
 * against the Markdown parser, so the line rules cannot drift from what the
 * parser treats as a table.
 */
import { GFM, parser } from "@lezer/markdown";
import { describe, expect, it } from "vitest";
import { firstStrayLine, replacedLines, separateReplacement, separateTables, startsAKeptLine } from "../src/index.js";
import { loadFixture } from "./helpers.js";

interface BreakCase {
  name: string;
  before: string;
  replaced: string;
  written: string;
  after: string;
  expected: string;
  tables: number;
  keeps_lazy?: boolean;
}

const CASES = loadFixture<{ cases: BreakCase[] }>("table-breaks.json").cases;
const gfm = parser.configure(GFM);

/** The top-level tables the parser finds, each as its body rows' source lines. */
function parsedTables(text: string): string[][] {
  const tables: string[][] = [];
  gfm.parse(text).iterate({
    enter(node) {
      if (node.name === "Table") {
        tables.push(node.node.getChildren("TableRow").map((row) => text.slice(row.from, row.to)));
        return false;
      }
      return undefined;
    },
  });
  return tables;
}

describe("separateTables: the shared cases", () => {
  it("has cases to run", () => {
    expect(CASES.length).toBeGreaterThan(20);
  });

  for (const c of CASES) {
    it(c.name, () => {
      const lo = c.before.length;
      const old = c.before + c.replaced + c.after;
      const replaced = replacedLines(old, lo, lo + c.replaced.length);
      expect(separateTables(c.before + c.written + c.after, lo, lo + c.written.length, startsAKeptLine(old, lo), replaced)).toBe(c.expected);
      expect(c.before + separateReplacement(old, lo, lo + c.replaced.length, c.written) + c.after).toBe(c.expected);
    });

    it(`${c.name}: the parser agrees`, () => {
      const tables = parsedTables(c.expected);
      expect(tables).toHaveLength(c.tables);
      if (!c.keeps_lazy) {
        for (const rows of tables) {
          expect(
            rows.filter((row) => !/(^|[^\\])\|/.test(row)),
            "no row without a pipe",
          ).toEqual([]);
        }
      }
    });
  }
});

describe("separateTables", () => {
  it("changes nothing when run again on its own result", () => {
    for (const c of CASES) {
      expect(separateTables(separateTables(c.expected))).toBe(separateTables(c.expected));
    }
  });

  it("leaves a table inside a code fence alone", () => {
    const text = "```\n| a | b |\n| --- | --- |\nnot a row\n```\n";
    expect(separateTables(text)).toBe(text);
  });
});

describe("firstStrayLine", () => {
  it("finds the first body line that is not a row", () => {
    expect(firstStrayLine(["| 1 | 2 |", "| 3 | 4 |"])).toBe(-1);
    expect(firstStrayLine(["| 1 | 2 |", "a paragraph"])).toBe(1);
    expect(firstStrayLine(["| 1 | 2 |", "---"])).toBe(1);
    expect(firstStrayLine(["| 1 | 2 |", "| x | y |", "| --- | --- |"])).toBe(1);
  });
});
