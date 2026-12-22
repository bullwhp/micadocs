// SPDX-License-Identifier: MIT
/**
 * A table edited as a table, in both builds as built (run `pnpm build`
 * first): it is drawn as a grid in the editor, a cell is edited in place,
 * the document stays the pipe table it was with only that cell's text
 * changed, and markup typed in a cell is text. No policy is broken and
 * nothing is asked of another origin.
 */
import { afterAll, describe, expect, it } from "vitest";
import { closeBrowser } from "./browser.js";
import { BUILDS, openFolder, type OpenFolder } from "./builds.js";
import { FLAG, TABLE } from "./documents.js";

afterAll(async () => {
  await closeBrowser();
});

describe.each(BUILDS)("a table in the $name build", ({ build }) => {
  let f: OpenFolder;
  afterAll(async () => {
    await f?.close();
  });

  /** What a cell typed by a person holds: a pipe, and markup with a handler. */
  const TYPED = `5 | 6 <b onmouseover="window.${FLAG}='typed'">x</b>`;
  /** The same as the document writes it: the pipe escaped, so the row stays one row. */
  const WRITTEN = TYPED.replace("|", "\\|");
  const edited = TABLE.replace("| North $x^2$ | 4 |", `| North $x^2$ | ${WRITTEN} |`);

  it("is drawn as a grid in the editor, with math typeset and a cell's markup shown as text", async () => {
    f = await openFolder(build, { "Table.md": TABLE });
    await f.open("Table");
    const table = f.w.page.locator(".cm-content table.cm-table");
    await table.waitFor();
    expect(await table.locator("tr").count()).toBe(3);
    expect(await table.locator("th").allInnerTexts()).toEqual(["Team", "Done"]);
    await expect.poll(async () => table.locator("td .katex").count()).toBe(1);
    const text = await f.w.page.locator(".cm-content").first().innerText();
    expect(text).not.toContain("---");
    expect(text).toContain("After the table.");
    // The cell that is written in markup is drawn as its text: no element comes of it.
    expect(await table.locator("td", { hasText: "South" }).innerText()).toBe(`South <img src=x onerror="window.${FLAG}='cell'">`);
    expect(await table.locator("img, script, [onerror]").count()).toBe(0);
  });

  it("edits a cell in place and writes only that cell's text, with a typed pipe escaped", async () => {
    const page = f.w.page;
    const table = page.locator(".cm-content table.cm-table");
    await table.locator("td", { hasText: /^4$/ }).click();
    const cell = table.locator("td.cm-table-cell-active .cm-table-cell-editor .cm-content");
    await cell.waitFor();
    expect(await cell.innerText()).toBe("4");
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type(TYPED);
    // Escape leaves the table, and the cell is drawn again from the document's text.
    await page.keyboard.press("Escape");
    await expect.poll(async () => table.locator(".cm-table-cell-editor").count()).toBe(0);
    expect(await table.locator("tr").nth(1).locator("td").nth(1).innerText()).toBe(TYPED);
    expect(await table.locator("b, [onmouseover]").count()).toBe(0);
    await page.keyboard.press("ControlOrMeta+s");
    await expect.poll(async () => f.read("Table.md")).toBe(edited);
  });

  it("shows the edited table in the reading view, where the typed tag is dropped and its text kept", async () => {
    const page = f.w.page;
    const reading = page.locator(".preview-body");
    const cell = reading.locator("table tr").nth(1).locator("td").nth(1);
    await expect.poll(async () => cell.innerText()).toBe("5 | 6 x");
    expect(await reading.locator("table b, table img, table [onmouseover], table [onerror]").count()).toBe(0);
    await cell.hover();
    await page.locator(".cm-content table.cm-table tr").nth(1).locator("td").nth(1).hover();
    expect(await page.evaluate((flag) => (window as unknown as Record<string, unknown>)[flag], FLAG)).toBeUndefined();
  });

  it("undoes a cell's edit with the document's own history", async () => {
    const page = f.w.page;
    const table = page.locator(".cm-content table.cm-table");
    await table.locator("td", { hasText: /^7$/ }).click();
    const cell = table.locator("td.cm-table-cell-active .cm-table-cell-editor .cm-content");
    await cell.waitFor();
    await page.keyboard.press("ControlOrMeta+End");
    await page.keyboard.type("0");
    await expect.poll(async () => cell.innerText()).toBe("70");
    await page.getByRole("button", { name: "Save", exact: true }).and(page.locator(":enabled")).waitFor();
    await page.keyboard.press("ControlOrMeta+z");
    await expect.poll(async () => cell.innerText()).toBe("7");
    await page.getByRole("button", { name: "Save", exact: true }).and(page.locator(":disabled")).waitFor();
    await page.keyboard.press("Escape");
  });

  it("adds a row from the table's menu, which opens and answers inside the editor's shadow root", async () => {
    const page = f.w.page;
    const table = page.locator(".cm-content table.cm-table");
    await table.locator("td", { hasText: /^7$/ }).click({ button: "right" });
    const menu = page.getByRole("menu");
    await menu.waitFor();
    await menu.getByRole("menuitem", { name: "Insert row below" }).click();
    await menu.waitFor({ state: "detached" });
    await expect.poll(async () => table.locator("tr").count()).toBe(4);
    await page.keyboard.press("ControlOrMeta+s");
    // The new row is one line under the one the menu was opened on. No other line of the table is written again.
    await expect.poll(async () => f.read("Table.md")).toBe(edited.replace(" | 7 |\n", " | 7 |\n|  |  |\n"));
  });

  it("ran nothing, asked no other origin, broke no policy and threw nothing", async () => {
    expect(await f.w.page.evaluate((flag) => (window as unknown as Record<string, unknown>)[flag], FLAG)).toBeUndefined();
    expect(f.w.foreign).toEqual([]);
    expect(f.w.violations).toEqual([]);
    expect(f.w.errors).toEqual([]);
  });
});
