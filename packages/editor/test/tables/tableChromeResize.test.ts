// SPDX-License-Identifier: MIT
/** Dragging a table's right edge: how the last column's new width is shared out among the others. */
import { describe, expect, it } from "vitest";
import { resizeLastColumn } from "../../src/tables/tableChrome.js";
import { at } from "../support/at.js";

const sum = (widths: number[]) => widths.reduce((total, w) => total + w, 0);

describe("resizeLastColumn", () => {
  it("widens the last column and shrinks the others in proportion, keeping the total", () => {
    const out = resizeLastColumn([200, 100, 100], 200, 36);
    expect(sum(out)).toBeCloseTo(400);
    expect(out[2]).toBeCloseTo(200);
    // The first two keep their two to one.
    expect(at(out, 0) / at(out, 1)).toBeCloseTo(2);
    expect(out[0]).toBeCloseTo(133.33, 1);
  });

  it("narrows the last column, and the others grow in proportion", () => {
    const out = resizeLastColumn([100, 100, 200], 100, 36);
    expect(out).toEqual([150, 150, 100]);
  });

  it("never takes the last column below the minimum, nor past what leaves every other column its minimum", () => {
    expect(resizeLastColumn([100, 100, 100], -50, 36)[2]).toBe(36);
    const wide = resizeLastColumn([100, 100, 100], 1000, 36);
    expect(wide[2]).toBeCloseTo(300 - 72);
    expect(wide[0]).toBeCloseTo(36);
    expect(wide[1]).toBeCloseTo(36);
  });

  it("holds a narrow column at the minimum and lets the wide ones give up the rest", () => {
    const out = resizeLastColumn([40, 260, 100], 200, 36);
    expect(sum(out)).toBeCloseTo(400);
    expect(out[0]).toBe(36);
    expect(out[1]).toBeCloseTo(164);
    expect(out[2]).toBe(200);
  });

  it("leaves a table with one column alone", () => {
    expect(resizeLastColumn([300], 500, 36)).toEqual([300]);
  });
});
