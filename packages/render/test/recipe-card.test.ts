// SPDX-License-Identifier: MIT
// @vitest-environment jsdom
/**
 * The recipe card: what it decides to show from the block and from what a
 * host adds, and that every string reaches the page as text.
 */
import { describe, expect, it, vi } from "vitest";
import {
  EXTRA_RECIPE_NOTE,
  RECIPE_FOLDER_SCOPE_WORDS,
  RECIPE_INVALID_TITLE,
  RECIPE_READ_FIRST,
  RECIPE_RUNS_ON_WORDS,
  buildExtraRecipeNote,
  notifyLine,
  readDocRecipe,
  recipeCardView,
  renderRecipeCard,
  type ParsedRecipe,
  type RecipeCardHandlers,
  type RecipeCardHost,
  type RecipeCardInput,
} from "../src/index.js";

const parse = (lines: string[]): ParsedRecipe => readDocRecipe(["```mica-recipe", ...lines, "```", ""].join("\n")).recipe!;

const BODY = ["every: mon", "by: 08:45", "timezone: America/New_York", "---", 'Update "Open items".', "Leave the rest alone.", "Third line."];
const RECIPE = parse(BODY);

function view(overrides: Partial<RecipeCardInput> = {}) {
  return recipeCardView({ recipe: RECIPE, expanded: false, ...overrides });
}

const handlers = () => ({ act: vi.fn(), toggleExpanded: vi.fn(), overflowChanged: vi.fn(), navigate: vi.fn() }) satisfies RecipeCardHandlers;
const labels = (v: ReturnType<typeof view>): string[] => v.buttons.map((button) => button.label);

/** What an app that tracks approvals might add. */
const APPROVE: RecipeCardHost = {
  state: "waiting",
  chip: { label: "Waiting for approval", tone: "warning" },
  notices: [{ text: "Not running. Read the instructions, then approve it." }],
  buttons: [
    { action: "approve", label: "Approve", primary: true, needsWholeText: true, busyLabel: "Approving…" },
    { action: "edit", label: "Edit recipe" },
  ],
};

describe("the card from the block alone", () => {
  it("says the schedule, what a run does and the instructions, with no chip and no button", () => {
    const v = view();
    expect(v.state).toBe("ready");
    expect(v.running).toBe(false);
    expect(v.title).toBe("Every Monday, ready by 8:45 am ET");
    expect(v.chip).toBeNull();
    expect(v.meta).toEqual([]);
    expect(v.owner).toBe("");
    expect(v.does).toEqual(["Edits this document directly."]);
    expect(v.notices).toEqual([]);
    expect(v.instructions).toEqual({ text: 'Update "Open items".\nLeave the rest alone.\nThird line.', clamped: true, toggle: false });
    expect(v.buttons).toEqual([]);
  });

  it("says how a run makes its changes, where it reaches and whom it tells", () => {
    const head = (extra: string): ParsedRecipe => parse(["every: mon", "by: 08:45", ...extra.split("\n"), "---", "Go."]);
    expect(view({ recipe: head("changes: suggest") }).does).toEqual(["Leaves its changes as suggestions for you to accept."]);
    expect(view({ recipe: head("scope: folder") }).does).toEqual(["Edits this document directly.", RECIPE_FOLDER_SCOPE_WORDS]);
    const told = head("notify: me, Ana@Example.com");
    expect(view({ recipe: told }).does[1]).toBe("Also tells: its owner, ana@example.com.");
    expect(view({ recipe: told, host: { viewerOwns: true } }).does[1]).toBe("Also tells: you, ana@example.com.");
    expect(notifyLine(["me"], true)).toBe("Also tells: you.");
  });

  it("a block that cannot run says why, and says nothing about what a run does", () => {
    const broken = parse(["every: hourly", "by: 08:45", "---", "Do it."]);
    const v = view({ recipe: broken });
    expect(v.state).toBe("invalid");
    expect(v.title).toBe(RECIPE_INVALID_TITLE);
    expect(v.does).toEqual([]);
    expect(v.notices).toEqual([{ text: '"every" must be day, weekday, one or more of mon to sun, or month-day 1 to 28.', tone: "warning" }]);
    expect(v.instructions?.text).toBe("Do it.");
  });

  it("a block closed with --- instead of its fence says it runs on, not that it is too long", () => {
    const runOn = parse(["every: tue", "by: 09:00", "---", "Check my mail.", "---", "", "# Tracker", ...Array.from({ length: 120 }, (_, i) => `| ${i} | a row of the document's own table |`)]);
    const v = view({ recipe: runOn, expanded: true });
    expect(v.notices.map((n) => n.text)).toContain(RECIPE_RUNS_ON_WORDS);
    expect(v.notices.map((n) => n.text).join(" ")).not.toContain("4,000");
    const long = view({ recipe: parse(["every: tue", "by: 09:00", "---", "x".repeat(4001)]), expanded: true });
    expect(long.notices.map((n) => n.text)).toContain("The instructions are longer than 4,000 characters.");
  });
});

describe("the card with what a host adds", () => {
  it("shows the host's state, chip, lines, owner, notices and buttons", () => {
    const v = view({
      host: {
        state: "active",
        running: true,
        chip: { label: "Running", tone: "success" },
        meta: [{ text: "Next run tomorrow" }, { text: "Review", link: "/review" }],
        owner: "Runs for Ada.",
        notices: [{ text: "Its runner has not checked in.", link: { label: "Set it up", to: "/settings" }, tone: "warning" }],
        buttons: [{ action: "pause", label: "Pause" }],
      },
    });
    expect(v).toMatchObject({ state: "active", running: true, chip: { label: "Running", tone: "success" }, owner: "Runs for Ada." });
    expect(v.meta).toEqual([{ text: "Next run tomorrow" }, { text: "Review", link: "/review" }]);
    expect(v.notices[0]).toMatchObject({ text: "Its runner has not checked in.", tone: "warning" });
    expect(labels(v)).toEqual(["Pause"]);
  });

  it("keeps the state and the chip's tone to their closed shapes", () => {
    expect(view({ host: { state: 'x" onclick="y' } }).state).toBe("ready");
    expect(view({ host: { state: "Has Spaces" } }).state).toBe("ready");
    expect(view({ host: { chip: { label: "x", tone: "danger evil" as never } } }).chip).toBeNull();
  });

  it("a block that cannot run keeps a committing button off, expanded or not", () => {
    const broken = parse(["every: hourly", "by: 08:45", "---", "Do it."]);
    for (const expanded of [false, true]) {
      const v = view({ recipe: broken, expanded, host: APPROVE });
      expect(v.buttons[0]).toMatchObject({ action: "approve", disabled: true });
      expect(v.buttons[1]).toEqual({ action: "edit", label: "Edit recipe" });
      expect(v.notices.map((n) => n.text)).not.toContain(RECIPE_READ_FIRST);
    }
  });
});

describe("five lines, then Show more", () => {
  const LONG_BODY = ["every: day", "by: 08:00", "---", "One.", "Two.", "Three.", "Four.", "Five.", "Six."];
  const LONG = parse(LONG_BODY);
  const longView = (overrides: Partial<RecipeCardInput> = {}) => view({ recipe: LONG, host: APPROVE, ...overrides });

  it("five lines fit with no toggle; a sixth is cut, with Show more", () => {
    const five = parse(LONG_BODY.slice(0, -1));
    expect(view({ recipe: five }).instructions).toMatchObject({ clamped: true, toggle: false });
    expect(longView().instructions).toMatchObject({ clamped: true, toggle: true });
    expect(longView({ expanded: true }).instructions).toMatchObject({ clamped: false, toggle: true });
  });

  it("a short block that wraps past the cut counts as long once measured", () => {
    expect(view({ overflows: true }).instructions).toMatchObject({ toggle: true });
  });

  it("nobody approves unread: a committing button waits for Show more, and the card says so", () => {
    const cut = longView();
    expect(cut.buttons[0]).toMatchObject({ label: "Approve", disabled: true });
    expect(cut.notices.map((item) => item.text)).toContain(RECIPE_READ_FIRST);
    const read = longView({ expanded: true });
    expect(read.buttons[0]).toMatchObject({ label: "Approve", disabled: false });
    expect(read.notices.map((item) => item.text)).not.toContain(RECIPE_READ_FIRST);
    const measured = view({ host: APPROVE, overflows: true });
    expect(measured.buttons[0]).toMatchObject({ label: "Approve", disabled: true });
    expect(view({ host: APPROVE }).buttons[0]).toMatchObject({ label: "Approve", disabled: false });
  });

  it("a button that commits to nothing never waits", () => {
    const v = longView({ host: { buttons: [{ action: "pause", label: "Pause" }, { action: "approve", label: "Take over", needsWholeText: true }] } });
    expect(v.buttons.map((item) => [item.label, item.disabled])).toEqual([
      ["Pause", undefined],
      ["Take over", true],
    ]);
  });

  it("the raw block open beside the card is the whole text in view", () => {
    expect(longView({ sourceVisible: true }).buttons[0]).toMatchObject({ label: "Approve", disabled: false });
  });

  it("with no committing button there is the toggle but no read-first line", () => {
    const v = view({ recipe: LONG });
    expect(v.instructions?.toggle).toBe(true);
    expect(v.notices.map((item) => item.text)).not.toContain(RECIPE_READ_FIRST);
    // One the host already disabled is not waiting on the reader either.
    const off = view({ recipe: LONG, host: { buttons: [{ action: "approve", label: "Approve", needsWholeText: true, disabled: true }] } });
    expect(off.notices.map((item) => item.text)).not.toContain(RECIPE_READ_FIRST);
  });

  it("draws Show more and Show less with aria-expanded pointing at the text", () => {
    const root = document.createElement("div");
    const h = handlers();
    renderRecipeCard(root, longView(), h);
    const text = root.querySelector<HTMLElement>(".mica-recipe-card__instructions-text");
    const toggle = root.querySelector<HTMLButtonElement>(".mica-recipe-card__more");
    expect(text?.classList.contains("mica-recipe-card__instructions-text--clamped")).toBe(true);
    expect(text?.classList.contains("mica-recipe-card__instructions-text--faded")).toBe(true);
    expect(toggle?.textContent).toBe("Show more");
    expect(toggle?.getAttribute("aria-expanded")).toBe("false");
    expect(toggle?.getAttribute("aria-controls")).toBe(text?.id);
    toggle?.click();
    expect(h.toggleExpanded).toHaveBeenCalledOnce();

    renderRecipeCard(root, longView({ expanded: true }), h);
    const less = root.querySelector<HTMLButtonElement>(".mica-recipe-card__more");
    expect(less?.textContent).toBe("Show less");
    expect(less?.getAttribute("aria-expanded")).toBe("true");
    expect(root.querySelector(".mica-recipe-card__instructions-text--clamped")).toBeNull();
  });

  it("a block that fits draws no toggle and no fade", () => {
    const root = document.createElement("div");
    renderRecipeCard(root, view(), handlers());
    expect(root.querySelector(".mica-recipe-card__more")).toBeNull();
    expect(root.querySelector(".mica-recipe-card__instructions-text--faded")).toBeNull();
  });
});

describe("the card in the page", () => {
  it("draws a hostile block and hostile host text as text: no element", () => {
    const hostile = '<img src=x onerror="alert(1)"><script>alert(2)</script>{{ 7*7 }}';
    const recipe = parse(["every: day", "by: 07:00", `notify: me`, "---", hostile]);
    const root = document.createElement("div");
    const v = recipeCardView({
      recipe,
      expanded: true,
      host: {
        state: "changed",
        chip: { label: "<b>Changed</b>", tone: "warning" },
        owner: "<b>Eve</b> runs it",
        meta: [{ text: "<i>meta</i>" }, { text: "<u>link</u>", link: "javascript:alert(3)" }],
        notices: [{ text: "<i>nope</i>", tone: "error", link: { label: "<s>go</s>", to: 'x" onclick="alert(4)' } }],
        buttons: [{ action: '"><img src=x>', label: "<em>Approve</em>" }],
      },
    });
    renderRecipeCard(root, v, handlers());
    expect(root.querySelector("img, script, b, i, u, s, em")).toBeNull();
    expect(root.querySelector(".mica-recipe-card__instructions-text")?.textContent).toBe(hostile);
    expect(root.textContent).toContain("<i>nope</i>");
    expect(root.textContent).toContain("<b>Eve</b> runs it");
    expect(root.textContent).toContain("<em>Approve</em>");
    expect(root.innerHTML).not.toContain("<img");
    // An address that is not one to write becomes the inert #.
    expect(Array.from(root.querySelectorAll("a")).map((a) => a.getAttribute("href"))).toEqual(["#", "#"]);
    expect(root.querySelector("[onclick]")).toBeNull();
    // Every element the card made, and nothing a string could have added.
    const allowed = new Set(["DIV", "SPAN", "A", "BUTTON", "svg", "path"]);
    for (const element of Array.from(root.querySelectorAll("*"))) {
      expect(allowed.has(element.tagName), element.tagName).toBe(true);
    }
  });

  it("draws each line of what a run does as text: an address never becomes markup", () => {
    const root = document.createElement("div");
    const recipe = parse(["every: mon", "by: 08:45", "notify: me, a@example.com", "---", "Go."]);
    renderRecipeCard(root, view({ recipe, host: { viewerOwns: true } }), handlers());
    const lines = [...root.querySelectorAll(".mica-recipe-card__does")].map((node) => node.textContent);
    expect(lines).toEqual(["Edits this document directly.", "Also tells: you, a@example.com."]);
    expect(root.querySelectorAll(".mica-recipe-card__does *")).toHaveLength(0);
  });

  it("wires buttons and links to the handlers", () => {
    const root = document.createElement("div");
    const h = handlers();
    renderRecipeCard(
      root,
      view({ host: { running: true, chip: { label: "Running", tone: "success" }, meta: [{ text: "Review", link: "/review" }], buttons: [{ action: "pause", label: "Pause" }, { action: "take-over", label: "Take over" }] } }),
      h,
    );
    root.querySelector<HTMLButtonElement>('button[data-action="pause"]')?.click();
    root.querySelector<HTMLButtonElement>('button[data-action="take-over"]')?.click();
    const anchor = root.querySelector<HTMLAnchorElement>("a.mica-recipe-card__link");
    expect(anchor?.getAttribute("href")).toBe("/review");
    anchor?.click();
    expect(h.act.mock.calls).toEqual([["pause"], ["take-over"]]);
    expect(h.navigate).toHaveBeenCalledWith("/review");
    expect(root.classList.contains("mica-recipe-card--live")).toBe(true);
    expect(root.dataset.recipeState).toBe("ready");
    expect(root.getAttribute("aria-label")).toBe("Recipe: Every Monday, ready by 8:45 am ET");
    expect(root.querySelector(".mica-recipe-card__chip")?.textContent).toBe("Running");
    expect(root.querySelector(".mica-recipe-card__chip")?.className).toBe("mica-recipe-card__chip mica-recipe-card__chip--success");
  });

  it("a disabled button does nothing, and without a navigate handler a link is an ordinary link", () => {
    const root = document.createElement("div");
    const act = vi.fn();
    renderRecipeCard(root, view({ host: { meta: [{ text: "Help", link: "/help" }], buttons: [{ action: "approve", label: "Approve", disabled: true }] } }), {
      act,
      toggleExpanded: vi.fn(),
    });
    root.querySelector<HTMLButtonElement>('button[data-action="approve"]')?.click();
    expect(act).not.toHaveBeenCalled();
    expect(root.querySelector("a")?.getAttribute("href")).toBe("/help");
  });

  it("a card that is not running is quiet; an action in flight says so and every button waits", () => {
    const root = document.createElement("div");
    renderRecipeCard(root, view({ host: APPROVE }), handlers(), "approve");
    expect(root.classList.contains("mica-recipe-card--idle")).toBe(true);
    expect(root.dataset.recipeState).toBe("waiting");
    const approve = root.querySelector<HTMLButtonElement>('button[data-action="approve"]');
    expect(approve?.textContent).toBe("Approving…");
    expect(approve?.disabled).toBe(true);
    expect(root.querySelector<HTMLButtonElement>('button[data-action="edit"]')?.disabled).toBe(true);
  });

  it("drawing again replaces the card instead of adding to it", () => {
    const root = document.createElement("div");
    renderRecipeCard(root, view(), handlers());
    renderRecipeCard(root, view({ host: APPROVE }), handlers());
    expect(root.querySelectorAll(".mica-recipe-card__head")).toHaveLength(1);
    expect(root.querySelectorAll("button")).toHaveLength(2);
  });

  it("the note under a second recipe block is text", () => {
    const note = buildExtraRecipeNote("x");
    expect(note.textContent).toBe(EXTRA_RECIPE_NOTE);
    expect(note.className).toBe("mica-recipe-extra x");
    expect(buildExtraRecipeNote().className).toBe("mica-recipe-extra");
  });
});
