// SPDX-License-Identifier: MIT
/**
 * Suggesting in the document, in both builds as built (run `pnpm build`
 * first): with suggest mode on, what is typed or deleted becomes a
 * suggestion in the text, in a paragraph and in a table cell; pointing at a
 * suggestion in the document makes its thread the current one, where it is
 * accepted or rejected. No policy is broken and nothing is asked of another
 * origin.
 */
import type { Locator, Page } from "playwright-core";
import { afterAll, describe, expect, it } from "vitest";
import { closeBrowser } from "./browser.js";
import { BUILDS, openFolder, type OpenFolder } from "./builds.js";

const PLAN = ["# Plan", "", "The launch moves to the second week of May.", "", "Teams: ten teams.", "", "| Team | Done |", "| --- | --- |", "| North | 4 |", "", "The end.", ""].join("\n");

afterAll(async () => {
  await closeBrowser();
});

describe.each(BUILDS)("suggesting in the document, in the $name build", ({ build }) => {
  let f: OpenFolder;
  afterAll(async () => {
    await f?.close();
  });

  /** The text of Plan.md with every suggestion's markers written as `[+…]` and `[-…]`, so a test reads without tokens. */
  async function plan(): Promise<string> {
    const text = (await f.read("Plan.md")) ?? "";
    return text
      .replace(/(?:&#8288;)?<!--mica:s\+:[\w-]+-->/g, "[+")
      .replace(/(?:&#8288;)?<!--mica:s-:[\w-]+-->/g, "[-")
      .replace(/<!--\/mica:s:[\w-]+-->/g, "]");
  }

  /**
   * Save, and wait until the app says it did. The app takes no second write
   * while one is finishing, the last save's included, so the keys are
   * pressed until this save is taken. A save with nothing to write changes
   * nothing, and typing has replaced what the last save said.
   */
  const save = async (): Promise<void> => {
    await expect
      .poll(
        async () => {
          await f.w.page.keyboard.press("ControlOrMeta+s");
          return f.w.page.locator(".doc-state").innerText();
        },
        { timeout: 15_000, interval: 200 },
      )
      .toBe("Saved Plan.md");
  };

  it("turns typing into a suggested insertion once suggest mode is on", async () => {
    f = await openFolder(build, { "Plan.md": PLAN });
    await f.open("Plan");
    const page = f.w.page;
    const mode = page.getByRole("button", { name: "Suggest as you type" });
    expect(await mode.getAttribute("aria-pressed")).toBe("false");
    await mode.click();
    expect(await mode.getAttribute("aria-pressed")).toBe("true");
    await page.locator(".cm-line", { hasText: "The launch moves to" }).click();
    await page.keyboard.press("End");
    await page.keyboard.type(" Dates are firm.");
    const inserted = page.locator(".cm-content .cm-suggest-ins");
    await expect.poll(async () => inserted.allInnerTexts()).toEqual([" Dates are firm."]);
    // The markers are in the text and hidden in the editor.
    expect(await page.locator(".cm-content").first().innerText()).not.toContain("mica:");
    await save();
    expect(await plan()).toBe(PLAN.replace("of May.", "of May.[+ Dates are firm.]"));
    const card = page.locator("article.thread", { hasText: "Suggested insertion" });
    await card.waitFor();
    expect(await card.locator(".proposal ins").evaluate((el) => el.textContent)).toBe(" Dates are firm.");
    // The reading view shows the document as it stands, without the suggestion.
    expect(await page.locator(".preview-body").innerText()).not.toContain("Dates are firm.");
  });

  it("rejects it from the document: a press on the suggestion makes its thread the current one", async () => {
    const page = f.w.page;
    const card = page.locator("article.thread", { hasText: "Suggested insertion" });
    await page.locator(".cm-line", { hasText: "The end." }).click();
    await expect.poll(async () => card.getAttribute("aria-current")).toBeNull();
    await page.locator(".cm-content .cm-suggest-ins").click();
    await expect.poll(async () => card.getAttribute("aria-current")).toBe("true");
    await card.getByRole("button", { name: "Reject" }).click();
    await card.waitFor({ state: "detached" });
    await expect.poll(async () => f.read("Plan.md")).toBe(PLAN);
    expect(await page.locator(".cm-content .cm-suggest-ins").count()).toBe(0);
  });

  it("keeps deleted text as a suggested deletion, and accepts it from the document", async () => {
    const page = f.w.page;
    // Select "ten " with the keyboard, after "Teams: ", and delete it.
    await page.locator(".cm-line", { hasText: "Teams:" }).click();
    await page.keyboard.press("Home");
    for (let i = 0; i < "Teams: ".length; i++) await page.keyboard.press("ArrowRight");
    for (let i = 0; i < "ten ".length; i++) await page.keyboard.press("Shift+ArrowRight");
    await page.keyboard.press("Delete");
    const deleted = page.locator(".cm-content .cm-suggest-del");
    await expect.poll(async () => deleted.evaluateAll((all) => all.map((el) => el.textContent))).toEqual(["ten "]);
    await save();
    expect(await plan()).toBe(PLAN.replace("ten teams", "[-ten ]teams"));
    const card = page.locator("article.thread", { hasText: "Suggested deletion" });
    await card.waitFor();
    await page.locator(".cm-line", { hasText: "The end." }).click();
    await deleted.click();
    await expect.poll(async () => card.getAttribute("aria-current")).toBe("true");
    await card.getByRole("button", { name: "Accept" }).click();
    await card.waitFor({ state: "detached" });
    await expect.poll(async () => f.read("Plan.md")).toBe(PLAN.replace("ten teams", "teams"));
    expect(await page.locator(".cm-content").first().innerText()).toContain("Teams: teams.");
  });

  it("suggests inside a table cell too, where the cell's own editor draws the suggestion", async () => {
    const page = f.w.page;
    const table = page.locator(".cm-content table.cm-table");
    await table.locator("td", { hasText: /^4$/ }).click();
    const cell = table.locator("td.cm-table-cell-active .cm-table-cell-editor .cm-content");
    await cell.waitFor();
    await page.keyboard.press("ControlOrMeta+End");
    await page.keyboard.type("2");
    await expect.poll(async () => cell.locator(".cm-suggest-ins").allInnerTexts()).toEqual(["2"]);
    expect(await cell.innerText()).toBe("42");
    await page.keyboard.press("Escape");
    // The cell, drawn again from the document, shows the same suggestion.
    await expect.poll(async () => table.locator("td ins.suggest-ins-reading").allInnerTexts()).toEqual(["2"]);
    await save();
    expect(await plan()).toBe(PLAN.replace("ten teams", "teams").replace("| North | 4 |", "| North | 4[+2] |"));
  });

  it("edits directly again once suggest mode is off", async () => {
    const page = f.w.page;
    const mode = page.getByRole("button", { name: "Suggest as you type" });
    await mode.click();
    expect(await mode.getAttribute("aria-pressed")).toBe("false");
    await page.locator(".cm-line", { hasText: "The end." }).click();
    await page.keyboard.press("End");
    await page.keyboard.type(" Really.");
    await save();
    expect(await plan()).toBe(PLAN.replace("ten teams", "teams").replace("| North | 4 |", "| North | 4[+2] |").replace("The end.", "The end. Really."));
  });

  it("asked no other origin, broke no policy and threw nothing", () => {
    expect(f.w.foreign).toEqual([]);
    expect(f.w.violations).toEqual([]);
    expect(f.w.errors).toEqual([]);
  });
});

const TEAMS = ["# Teams", "", "| Team | Done |", "| --- | --- |", "| North | 4 |", "| South | 7 |", "", "The end.", ""].join("\n");

/** What the app says when a change to a table's rows or columns is refused while suggesting. */
const REFUSED =
  'While suggesting, nothing is changed that reaches past one table cell: a suggestion can only change the text inside a cell. So a table\'s rows and columns cannot be added, removed, moved, aligned or resized, and an edit cannot run from one cell into another. Turn off "Suggest as you type" to change the table itself.';

/** One way a person changes a table's rows or columns. */
interface Kind {
  name: string;
  act(page: Page, table: Locator): Promise<void>;
}

/** A row of the menu a context click opens in the table's last cell. */
const fromMenu = (name: string, row: string): Kind => ({
  name,
  async act(page, table) {
    await table.locator("td", { hasText: /^7$/ }).click({ button: "right" });
    const menu = page.getByRole("menu");
    await menu.getByRole("menuitem", { name: row, exact: true }).click();
    await menu.waitFor({ state: "detached" });
  },
});

/** Every kind of change to rows and columns the table offers: its menu's rows, a key, the bars beside it and a drag on a border. */
const KINDS: Kind[] = [
  fromMenu("adding a row from the menu", "Insert row below"),
  fromMenu("adding a column from the menu", "Insert column left"),
  fromMenu("moving a row", "Move row up"),
  fromMenu("moving a column", "Move column left"),
  fromMenu("aligning a column", "Align column center"),
  fromMenu("deleting a row", "Delete row"),
  fromMenu("deleting a column", "Delete column"),
  fromMenu("deleting the table", "Delete table"),
  {
    name: "Tab in the last cell, which adds a row",
    async act(page, table) {
      await table.locator("td", { hasText: /^7$/ }).click();
      await table.locator(".cm-table-cell-editor").waitFor();
      await page.keyboard.press("Tab");
    },
  },
  {
    name: "the bar that adds a row",
    async act(page, table) {
      await table.hover();
      await page.locator(".cm-content .cm-table-add-row").click({ force: true });
    },
  },
  {
    name: "the bar that adds a column",
    async act(page, table) {
      await table.hover();
      await page.locator(".cm-content .cm-table-add-col").click({ force: true });
    },
  },
  {
    name: "dragging a column's border to resize it",
    async act(page, table) {
      const first = await table.locator("th").first().boundingBox();
      if (!first) throw new Error("the table is not drawn");
      const y = first.y + first.height / 2;
      await page.mouse.move(first.x + first.width, y);
      await page.mouse.down();
      await page.mouse.move(first.x + first.width + 60, y, { steps: 4 });
      await page.mouse.up();
    },
  },
];

describe.each(BUILDS)("a table's rows and columns while suggesting, in the $name build", ({ build }) => {
  let f: OpenFolder;
  afterAll(async () => {
    await f?.close();
  });

  const table = (): Locator => f.w.page.locator(".cm-content table.cm-table");
  const saveButton = (): Locator => f.w.page.getByRole("button", { name: "Save", exact: true });
  /** The table as drawn: each row's cells with their alignment, and the widths the document states. */
  const drawn = (): Promise<string> =>
    table().evaluate((el) =>
      JSON.stringify([
        [...el.querySelectorAll("tr")].map((row) => [...row.children].map((cell) => `${cell.textContent}${[...cell.classList].filter((c) => c.includes("align")).join(" ")}`)),
        [...el.querySelectorAll("col")].map((col) => (col as HTMLElement).style.width),
      ]),
    );
  /** Empty the status line, so the next thing the app says is not mistaken for the last. */
  const quiet = (): Promise<void> => f.w.page.locator(".doc-state").evaluate((el) => void (el.textContent = ""));
  /** Leave the table: no cell stays open and no menu. */
  const leave = async (): Promise<void> => {
    await f.w.page.keyboard.press("Escape");
    await f.w.page.locator(".cm-line", { hasText: "The end." }).click();
    await expect.poll(async () => table().locator(".cm-table-cell-editor").count(), { timeout: 15_000 }).toBe(0);
  };
  let before = "";

  it("opens a document with a table and turns suggest mode on", async () => {
    f = await openFolder(build, { "Teams.md": TEAMS });
    await f.w.page.setViewportSize({ width: 1600, height: 1000 });
    await f.open("Teams");
    await table().waitFor();
    before = await drawn();
    expect(JSON.parse(before)[0]).toEqual([
      ["Team", "Done"],
      ["North", "4"],
      ["South", "7"],
    ]);
    await f.w.page.getByRole("button", { name: "Suggest as you type" }).click();
  });

  it.each(KINDS)("refuses $name, says why, and leaves the table as it was", async ({ act }) => {
    await quiet();
    await act(f.w.page, table());
    await expect.poll(async () => f.w.page.locator(".doc-state").innerText(), { timeout: 15_000 }).toBe(REFUSED);
    await leave();
    // Not one character of the document changed: nothing to save, and the table is drawn as before.
    expect(await drawn()).toBe(before);
    expect(await saveButton().isDisabled()).toBe(true);
    expect(await table().locator("ins, del, .cm-suggest-ins, .cm-suggest-del").count()).toBe(0);
  });

  it("still takes a suggestion inside one cell, and the file's table keeps its rows and columns", async () => {
    const page = f.w.page;
    await table().locator("td", { hasText: /^7$/ }).click();
    await table().locator(".cm-table-cell-editor").waitFor();
    await page.keyboard.press("ControlOrMeta+End");
    await page.keyboard.type("0");
    await leave();
    await page.keyboard.press("ControlOrMeta+s");
    const suggested = async (): Promise<string> => ((await f.read("Teams.md")) ?? "").replace(/<!--mica:s\+:[\w-]+-->/, "[+").replace(/<!--\/mica:s:[\w-]+-->/, "]");
    await expect.poll(suggested, { timeout: 15_000 }).toBe(TEAMS.replace("| South | 7 |", "| South | 7[+0] |"));
    // Rejecting it gives the file back as it was, for the tests below. The press is repeated until the app,
    // which takes no second write while the save is finishing, has taken it.
    const reject = page.locator("article.thread", { hasText: "Suggested insertion" }).getByRole("button", { name: "Reject" });
    await expect
      .poll(
        async () => {
          if ((await reject.count()) > 0) await reject.click({ timeout: 1000 }).catch(() => {});
          return f.read("Teams.md");
        },
        { timeout: 15_000, interval: 250 },
      )
      .toBe(TEAMS);
    await expect.poll(async () => drawn(), { timeout: 15_000 }).toBe(before);
  });

  it.each(KINDS)("does $name as an ordinary edit once suggest mode is off, and undoes it", async ({ name, act }) => {
    const page = f.w.page;
    const mode = page.getByRole("button", { name: "Suggest as you type" });
    if ((await mode.getAttribute("aria-pressed")) === "true") await mode.click();
    await quiet();
    await act(page, table());
    await saveButton().and(page.locator(":enabled")).waitFor();
    expect(await page.locator(".doc-state").innerText()).toBe("Unsaved changes");
    if (name !== "deleting the table") expect(await drawn()).not.toBe(before);
    else expect(await table().count()).toBe(0);
    // One undo takes it back, whichever control made the change.
    await page.keyboard.press("Escape");
    await page.locator(".cm-line", { hasText: "The end." }).click();
    await page.keyboard.press("ControlOrMeta+z");
    await saveButton().and(page.locator(":disabled")).waitFor();
    await expect.poll(async () => drawn(), { timeout: 15_000 }).toBe(before);
  });

  it("left the file as it was, asked no other origin, broke no policy and threw nothing", async () => {
    expect(await f.read("Teams.md")).toBe(TEAMS);
    expect(f.w.foreign).toEqual([]);
    expect(f.w.violations).toEqual([]);
    expect(f.w.errors).toEqual([]);
  });
});
