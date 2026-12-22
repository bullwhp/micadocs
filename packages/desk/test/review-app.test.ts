// SPDX-License-Identifier: MIT
// @vitest-environment jsdom
import { markers, review, threads, type FileStore } from "@micadocs/core";
import { afterEach, describe, expect, it } from "vitest";
import type { Host } from "../src/app/host.js";
import { ReviewApp } from "../src/app/review-app.js";
import type { RecipeHost, RecipeStateData } from "../src/shared/recipe-state.js";
import { fileStore } from "../src/storage/file-store.js";
import { handleStorage } from "../src/storage/handle.js";
import type { Storage } from "../src/storage/types.js";
import { fakeRoot, seedFake } from "./fake-handles.js";

const LAUNCH = "# Launch\n\nThe launch moves to the second week of May.\n\nSee [the budget](Budget.md).\n";
const RECIPE = "# Weekly\n\n```mica-recipe\nevery: fri\nby: 16:00\nchanges: suggest\n---\nSummarise what changed this week.\n```\n";

// The editor measures text after drawing; jsdom has no layout, so ranges report none.
const empty = () => Object.assign([], { item: () => null }) as unknown as DOMRectList;
Range.prototype.getClientRects ??= empty;
Range.prototype.getBoundingClientRect ??= () => new DOMRect();

let app: ReviewApp | null = null;

afterEach(() => {
  app?.stop();
  app = null;
  document.body.replaceChildren();
});

async function start(extra: Partial<Host> = {}) {
  const root = fakeRoot();
  await seedFake(root, "Launch.md", LAUNCH);
  await seedFake(root, "Weekly.md", RECIPE);
  const storage = handleStorage(root);
  const el = document.createElement("div");
  document.body.append(el);
  app = new ReviewApp({ mode: "hosted", storage, folderName: "folder", getName: async () => "Ines Okafor", setName: async () => {}, ...extra }, el);
  await app.start();
  return { app, storage, store: fileStore(storage), el };
}

/** Answer the open text dialog. */
function fill(value: string): void {
  const dialog = document.querySelector("dialog");
  if (!dialog) throw new Error("no dialog open");
  const field = dialog.querySelector("textarea, input") as HTMLTextAreaElement;
  field.value = value;
  (dialog.querySelector("form") as HTMLFormElement).requestSubmit();
}

/** Press a button of the open dialog. */
function press(label: string): void {
  const button = [...document.querySelectorAll("dialog button")].find((b) => b.textContent === label) as HTMLButtonElement | undefined;
  if (!button) throw new Error(`no ${label} button`);
  button.click();
}

function button(scope: ParentNode, label: string): HTMLButtonElement {
  const b = [...scope.querySelectorAll("button")].find((x) => x.textContent === label);
  if (!b) throw new Error(`no ${label} button`);
  return b as HTMLButtonElement;
}

const settle = () => new Promise((r) => setTimeout(r, 0));

describe("the review panels", () => {
  it("lay out three labelled tabs that keyboard users can move between", async () => {
    const { el } = await start();
    const tabs = [...el.querySelectorAll('[role="tab"]')] as HTMLButtonElement[];
    expect(tabs.map((t) => t.textContent)).toEqual(["Threads", "Problems", "Recipe"]);
    expect(tabs.map((t) => t.getAttribute("aria-selected"))).toEqual(["true", "false", "false"]);
    tabs[0]!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    expect(tabs[1]!.getAttribute("aria-selected")).toBe("true");
    expect((el.querySelector("#panel-problems") as HTMLElement).hidden).toBe(false);
    expect((el.querySelector("#panel-threads") as HTMLElement).hidden).toBe(true);
  });

  it("comments on the selection, replies and resolves, from the panel", async () => {
    const { app, el, store } = await start();
    await app.openDocument("Launch.md");
    const at = LAUNCH.indexOf("second week");
    app.editor!.select(at, at + "second week".length);
    const done = app.comment();
    fill("Is this final?");
    expect(await done).toBe(true);
    expect(markers.strip(app.editor!.text())).toBe(LAUNCH);
    expect(app.editor!.text()).not.toBe(LAUNCH);
    expect(app.isDirty()).toBe(false);
    expect(await store.readText("Launch.md")).toBe(app.editor!.text());
    const card = el.querySelector("article.thread") as HTMLElement;
    expect(card.querySelector(".comment-body")?.textContent).toBe("Is this final?");
    expect(card.querySelector(".who")?.textContent).toBe("Ines Okafor");
    expect(card.querySelector("blockquote")?.textContent).toBe("second week");

    const replied = app.reply(card.dataset.token!);
    fill("Yes.");
    expect(await replied).toBe(true);
    const card2 = el.querySelector("article.thread") as HTMLElement;
    expect([...card2.querySelectorAll(".comment-body")].map((b) => b.textContent)).toEqual(["Is this final?", "Yes."]);

    button(card2, "Resolve").click();
    await expect.poll(() => el.querySelector("article.thread")).toBeNull();
    expect(el.querySelector("#panel-threads .empty")?.textContent).toBe("No open threads.");
  });

  it("suggests a replacement and accepts it", async () => {
    const { app, el, store } = await start();
    await app.openDocument("Launch.md");
    const at = LAUNCH.indexOf("second");
    app.editor!.select(at, at + "second".length);
    const done = app.suggest();
    fill("third");
    expect(await done).toBe(true);
    const card = el.querySelector("article.thread") as HTMLElement;
    expect(card.querySelector(".proposal")?.textContent).toBe("Replace second with third");
    button(card, "Accept").click();
    await expect.poll(async () => store.readText("Launch.md")).toBe(LAUNCH.replace("second", "third"));
  });

  it("saves the person's edits before an action, so nothing they typed is lost", async () => {
    const { app, store } = await start();
    await app.openDocument("Launch.md");
    app.editor!.setText(`${LAUNCH}Owner: Ines.\n`);
    // setText keeps the editor clean for loads; mark it as a person's edit.
    app.editor!.view.dispatch({ changes: { from: app.editor!.view.state.doc.length, insert: "More.\n" } });
    expect(app.isDirty()).toBe(true);
    const at = LAUNCH.indexOf("May");
    app.editor!.select(at, at + 3);
    const done = app.comment();
    fill("Firm?");
    expect(await done).toBe(true);
    const disk = (await store.readText("Launch.md")) ?? "";
    expect(markers.strip(disk)).toBe(`${LAUNCH}Owner: Ines.\nMore.\n`);
  });

  it("refuses an action when the file changed underneath, and offers a reload", async () => {
    const { app, el, store } = await start();
    await app.openDocument("Launch.md");
    await store.writeText("Launch.md", `${LAUNCH}Theirs.\n`);
    app.editor!.select(0, 3);
    const done = app.comment();
    fill("Hm");
    expect(await done).toBe(false);
    expect(await store.readText("Launch.md")).toBe(`${LAUNCH}Theirs.\n`);
    const banner = el.querySelector(".banner") as HTMLElement;
    expect(banner.hidden).toBe(false);
    expect(banner.textContent).toContain("nothing was written");
    button(banner, "Reload").click();
    await expect.poll(() => app.editor!.text()).toBe(`${LAUNCH}Theirs.\n`);
  });

  it("shows what check reports for the open document", async () => {
    const { app, el } = await start();
    await app.openDocument("Launch.md");
    expect((await app.check())?.problems.map((p) => p.code)).toEqual(["broken_link"]);
    const items = () => [...el.querySelectorAll("#panel-problems li.finding")].map((i) => i.textContent);
    await expect.poll(items).toEqual(["Launch.md, line 5A link leads to a file that is not there."]);
    expect(el.querySelector("#tab-problems")?.textContent).toBe("Problems (1)");
  });

  it("draws nothing from a check once the app has stopped", async () => {
    const { app, el } = await start();
    await app.openDocument("Launch.md");
    const panel = el.querySelector("#panel-problems") as HTMLElement;
    // A check that is still running when the app stops, and one that is waiting to start.
    const running = app.check();
    app.stop();
    const before = panel.innerHTML;
    await running;
    await new Promise((r) => setTimeout(r, 450));
    expect(panel.innerHTML).toBe(before);
  });

  it("shows a recipe read-only in the browser build, and says why", async () => {
    const { app, el } = await start();
    await app.openDocument("Weekly.md");
    (el.querySelector("#tab-recipe") as HTMLButtonElement).click();
    const panel = el.querySelector("#panel-recipe") as HTMLElement;
    expect(panel.querySelector(".recipe-when")?.textContent).toBe("Every Friday, at 16:00 (UTC).");
    expect(panel.textContent).toContain("a browser has nowhere outside the folder to keep one");
    expect(panel.textContent).toContain("In a checkout of the project, after pnpm install && pnpm build: node packages/desk/bin/micadocs-desk path/to/folder");
    expect(panel.textContent).not.toContain("npx");
    expect(panel.textContent).toContain("The app never runs a recipe.");
    expect([...panel.querySelectorAll("button")].map((b) => b.textContent)).toEqual([]);
  });

  it("approves a recipe through the local server's records, asking first", async () => {
    let approved = false;
    const calls: string[] = [];
    const state = (): RecipeStateData => ({
      info: { status: approved ? "approved" : "not_approved", line: 3, hash: "h", reason: null },
      due: approved ? { due: false, for: null, next: "2026-12-11T16:00:00Z", lastRun: null, approved: "2026-12-07T10:00:00Z", reason: null } : null,
      last: null,
    });
    const recipes: RecipeHost = {
      state: async (p) => (calls.push(`state ${p}`), state()),
      approve: async (p, name) => {
        calls.push(`approve ${p} ${name}`);
        approved = true;
        return state();
      },
    };
    const { app, el } = await start({ mode: "local", recipes });
    await app.openDocument("Weekly.md");
    (el.querySelector("#tab-recipe") as HTMLButtonElement).click();
    const panel = el.querySelector("#panel-recipe") as HTMLElement;
    await expect.poll(() => panel.querySelector(".recipe-status")?.textContent).toBe("Not approved. It will not run until it is approved.");
    expect(panel.textContent).toContain("It has not run yet.");
    button(panel, "Approve this recipe").click();
    await settle();
    press("Approve");
    await expect.poll(() => panel.querySelector(".recipe-status")?.textContent).toBe("Approved on this computer.");
    expect(panel.textContent).toContain("Next due:");
    expect(calls).toContain("approve Weekly.md Ines Okafor");
  });
});

describe("suggesting in the document", () => {
  /** Type `text` at the cursor, as a person does. */
  function type(text: string): void {
    const view = app!.editor!.view;
    view.dispatch({ changes: { from: view.state.selection.main.head, insert: text }, userEvent: "input.type" });
  }

  /** The lines of the one comments file beside Launch.md. */
  async function lines(store: FileStore): Promise<{ kind: string; thread: string; actor: { name: string }; quote?: string; heading?: string; shape?: string }[]> {
    const found = await threads.findSidecar(store, "Launch.md");
    if (found.status !== "found") return [];
    const text = (await store.readText(found.sidecar.commentsPath)) ?? "";
    return text.split("\n").filter(Boolean).map((l) => JSON.parse(l));
  }

  const mode = (el: HTMLElement): HTMLButtonElement => button(el.querySelector(".doc-tools") as HTMLElement, "Suggest as you type");

  it("turns what is typed into a suggestion, and gives it a record under the person's name when the text is saved", async () => {
    const { app, el, store } = await start();
    await app.openDocument("Launch.md");
    expect(mode(el).getAttribute("aria-pressed")).toBe("false");
    mode(el).click();
    expect(mode(el).getAttribute("aria-pressed")).toBe("true");
    const at = LAUNCH.indexOf("second");
    app.editor!.select(at, at);
    type("very ");
    // The document itself is not changed: taking the markers out with their new text gives it back.
    const token = markers.scan(app.editor!.text()).tokens[0] as string;
    expect(markers.reject(app.editor!.text(), token)).toBe(LAUNCH);
    expect(app.isDirty()).toBe(true);
    expect(await lines(store)).toEqual([]);

    expect(await app.save()).toBe(true);
    expect(await store.readText("Launch.md")).toBe(app.editor!.text());
    expect(await lines(store)).toEqual([expect.objectContaining({ kind: "anchor", thread: token, actor: { name: "Ines Okafor" }, quote: "very ", heading: "Launch", shape: "insert" })]);
    const card = el.querySelector("article.thread") as HTMLElement;
    expect(card.dataset.token).toBe(token);
    expect(card.querySelector(".thread-head span")?.textContent).toBe("Suggested insertion");
    expect(card.querySelector(".proposal")?.textContent).toBe("Insert very ");
    // A second save writes no second record.
    type("much ");
    expect(await app.save()).toBe(true);
    expect((await lines(store)).map((l) => l.kind)).toEqual(["anchor"]);
  });

  it("decides a typed suggestion from the document: the cursor in it makes its card the current one", async () => {
    const { app, el, store } = await start();
    await app.openDocument("Launch.md");
    app.setSuggesting(true);
    const at = LAUNCH.indexOf("second ");
    app.editor!.view.dispatch({ changes: { from: at, to: at + "second ".length }, userEvent: "delete.selection" });
    expect(await app.save()).toBe(true);
    const token = markers.scan(app.editor!.text()).tokens[0] as string;
    expect(markers.shape(app.editor!.text(), token)).toMatchObject({ kind: "delete", deleted: "second " });
    app.editor!.select(0, 0);
    await settle();
    const card = (): HTMLElement => el.querySelector(`article.thread[data-token="${token}"]`) as HTMLElement;
    expect(card().getAttribute("aria-current")).toBeNull();

    // Pointing at the suggestion in the text selects its card, where it is decided.
    expect(app.editor!.showThread(token)).toBe(true);
    await settle();
    expect(card().getAttribute("aria-current")).toBe("true");
    expect(card().querySelector(".proposal")?.textContent).toBe("Delete second ");
    button(card(), "Accept").click();
    await expect.poll(async () => store.readText("Launch.md")).toBe(LAUNCH.replace("second ", ""));
    expect(app.editor!.text()).toBe(LAUNCH.replace("second ", ""));
    expect(app.isDirty()).toBe(false);
    await expect.poll(async () => (await lines(store)).map((l) => l.kind)).toEqual(["anchor", "accept", "resolve"]);
  });

  it("rejects a typed suggestion, which leaves the document as it was", async () => {
    const { app, el, store } = await start();
    await app.openDocument("Launch.md");
    app.setSuggesting(true);
    const at = LAUNCH.indexOf("second");
    app.editor!.select(at, at);
    type("very ");
    expect(await app.save()).toBe(true);
    const token = markers.scan(app.editor!.text()).tokens[0] as string;
    button(el.querySelector(`article.thread[data-token="${token}"]`) as HTMLElement, "Reject").click();
    await expect.poll(async () => store.readText("Launch.md")).toBe(LAUNCH);
    expect(app.editor!.text()).toBe(LAUNCH);
    await expect.poll(async () => (await lines(store)).map((l) => l.kind)).toEqual(["anchor", "reject", "resolve"]);
  });

  it("lets a person type inside their own suggestion, and refuses inside someone else's", async () => {
    const { app, el, store } = await start();
    // A suggestion made under another name, as any tool of the format writes one.
    const at = LAUNCH.indexOf("second");
    const made = await review.addSuggestion({ store, conflictCopies: "ignore" }, { path: "Launch.md", text: LAUNCH }, { name: "Tomas Lind" }, { start: at, end: at }, "very ");
    await app.openDocument("Launch.md");
    const before = app.editor!.text();
    app.setSuggesting(true);
    const inside = before.indexOf("very ") + 2;
    app.editor!.select(inside, inside);
    type("x");
    expect(app.editor!.text()).toBe(before);
    expect(el.querySelector(".doc-state")?.textContent).toBe("While suggesting, an edit cannot go inside someone else's suggestion or across the edge of one. Decide that suggestion first.");

    // Under the name the suggestion was made with, the same keys make the insertion longer.
    const renamed = app.askName(true);
    fill("Tomas Lind");
    await renamed;
    app.editor!.select(inside, inside);
    type("x");
    expect(markers.shape(app.editor!.text(), made.thread)).toMatchObject({ kind: "insert", inserted: "vexry " });
    expect(markers.scan(app.editor!.text()).tokens).toEqual([made.thread]);
  });

  it("asks for one comment when the shortcut is pressed in the editor", async () => {
    const { app } = await start();
    await app.openDocument("Launch.md");
    const at = LAUNCH.indexOf("May");
    app.editor!.select(at, at + 3);
    app.editor!.view.contentDOM.dispatchEvent(new KeyboardEvent("keydown", { key: "m", code: "KeyM", ctrlKey: true, altKey: true, bubbles: true, composed: true, cancelable: true }));
    await settle();
    expect(document.querySelectorAll("dialog").length).toBe(1);
    expect(document.querySelector("dialog h2")?.textContent).toBe("Comment on the selection");
    press("Cancel");
  });

  it("offers no suggest mode in a file the app may not change, and keeps the choice for the next document", async () => {
    const root = fakeRoot();
    await seedFake(root, "Launch.md", LAUNCH);
    await seedFake(root, "data.csv", "team,done\nNorth,4\n");
    const el = document.createElement("div");
    document.body.append(el);
    app = new ReviewApp({ mode: "hosted", storage: handleStorage(root), folderName: "folder", getName: async () => "Ines Okafor", setName: async () => {} }, el);
    await app.start();
    expect(mode(el).disabled).toBe(true);
    await app.openDocument("Launch.md");
    expect(mode(el).disabled).toBe(false);
    mode(el).click();
    await app.openDocument("data.csv");
    expect(mode(el).disabled).toBe(true);
    type("South,7\n");
    expect(app.editor!.text()).toBe("team,done\nNorth,4\n");
    // Back in a document, the mode is as the person left it.
    await app.openDocument("Launch.md");
    expect(mode(el).disabled).toBe(false);
    expect(mode(el).getAttribute("aria-pressed")).toBe("true");
    type("Draft. ");
    expect(markers.scan(app.editor!.text()).tokens).toHaveLength(1);
    expect(markers.strip(app.editor!.text())).toBe(`Draft. ${LAUNCH}`);
  });

  /**
   * The app on a folder whose writes a test can hold back or fail: `gate`
   * is awaited before a write to `Launch.md`, and while `failing.on` is
   * true every write beside the document, where the comments are kept,
   * throws. `comments` is awaited before the next line of comments is appended.
   */
  async function startOn(control: { gate?: Promise<void>; started?: () => void; failing?: { on: boolean }; comments?: { gate: Promise<void>; started(): void } }) {
    const root = fakeRoot();
    await seedFake(root, "Launch.md", LAUNCH);
    await seedFake(root, "Weekly.md", RECIPE);
    const inner = handleStorage(root);
    const storage: Storage = {
      ...inner,
      async write(path, data, expected) {
        if (path.includes(".mica/") && control.failing?.on) throw new Error("the disk is full");
        if (path === "Launch.md" && control.gate) {
          control.started?.();
          await control.gate;
        }
        return inner.write(path, data, expected);
      },
      async append(path, text) {
        if (control.failing?.on) throw new Error("the disk is full");
        if (control.comments) {
          const held = control.comments;
          control.comments = undefined;
          held.started();
          await held.gate;
        }
        return inner.append(path, text);
      },
    };
    const el = document.createElement("div");
    document.body.append(el);
    app = new ReviewApp({ mode: "hosted", storage, folderName: "folder", getName: async () => "Ines Okafor", setName: async () => {} }, el);
    await app.start();
    return { app, el, store: fileStore(inner) };
  }

  /** What the app shows about a record that could not be written, or null when it shows nothing of the kind. */
  function told(el: HTMLElement): string | null {
    const shown = [...el.querySelectorAll<HTMLElement>(".banner")].find((b) => !b.hidden && (b.textContent ?? "").includes("could not be written"));
    return shown?.querySelector("p")?.textContent ?? null;
  }
  const NOT_WRITTEN =
    "Your text is saved, but the record of what you suggested in Launch.md could not be written. That did not work (error). Until it is, the suggestion is in the document with no name beside it. The app tries again every few seconds while this folder stays open.";

  /** Open Launch.md, type one suggestion in suggest mode and save it while the comments cannot be written. Answers its token. */
  async function saveWithoutRecord(app: ReviewApp): Promise<string> {
    await app.openDocument("Launch.md");
    app.setSuggesting(true);
    app.editor!.select(LAUNCH.indexOf("second"), LAUNCH.indexOf("second"));
    type("very ");
    expect(await app.save()).toBe(true);
    return markers.scan(app.editor!.text()).tokens[0] as string;
  }

  it("records a suggestion typed while a save is under way, with the save that writes it", async () => {
    let release = (): void => {};
    let started = (): void => {};
    const inFlight = new Promise<void>((resolve) => (started = resolve));
    const control: { gate?: Promise<void>; started?: () => void } = {};
    const { app, store } = await startOn(control);
    await app.openDocument("Launch.md");
    app.setSuggesting(true);
    app.editor!.select(LAUNCH.indexOf("second"), LAUNCH.indexOf("second"));
    type("very ");
    const first = markers.scan(app.editor!.text()).tokens[0] as string;

    // The save takes its copy of the text, and its write is held back.
    control.gate = new Promise<void>((resolve) => (release = resolve));
    control.started = started;
    const saving = app.save();
    await inFlight;
    // The editor still takes typing: a second suggestion, which the text being written does not hold.
    app.editor!.select(0, 0);
    type("Draft. ");
    const second = markers.scan(app.editor!.text()).tokens.find((t) => t !== first) as string;
    expect(second).toBeTruthy();
    release();
    expect(await saving).toBe(true);
    control.gate = undefined;
    expect((await lines(store)).map((l) => l.thread)).toEqual([first]);
    expect(await store.readText("Launch.md")).not.toContain(second);

    // The next save writes the second suggestion, and its record with it.
    expect(app.isDirty()).toBe(true);
    expect(await app.save()).toBe(true);
    expect(await store.readText("Launch.md")).toContain(second);
    expect(await lines(store)).toEqual([
      expect.objectContaining({ kind: "anchor", thread: first, shape: "insert", quote: "very " }),
      expect.objectContaining({ kind: "anchor", thread: second, shape: "insert", quote: "Draft. ", actor: { name: "Ines Okafor" } }),
    ]);
  });

  it("writes a record that failed as soon as it can, without another save, and says so", async () => {
    const failing = { on: true };
    const { app, el, store } = await startOn({ failing });
    await app.openDocument("Launch.md");
    app.setSuggesting(true);
    app.editor!.select(LAUNCH.indexOf("second"), LAUNCH.indexOf("second"));
    type("very ");
    expect(await app.save()).toBe(true);
    const token = markers.scan(app.editor!.text()).tokens[0] as string;
    // The text is saved with the suggestion in it. The record is not written, and the person is told what is true.
    expect(await store.readText("Launch.md")).toContain(token);
    expect(await lines(store)).toEqual([]);
    expect(told(el)).toBe(NOT_WRITTEN);
    expect(app.isDirty()).toBe(false);

    // Still failing: the next check tries, and writes nothing.
    await app.poll();
    expect(await lines(store)).toEqual([]);
    // Once the comments can be written, the next check writes the record. No save is needed, and none is possible: the text is clean.
    failing.on = false;
    await app.poll();
    expect(await lines(store)).toEqual([expect.objectContaining({ kind: "anchor", thread: token, actor: { name: "Ines Okafor" }, quote: "very ", shape: "insert" })]);
    expect(told(el)).toBeNull();
    expect(el.querySelector(".doc-state")?.textContent).toBe("The record of what you suggested is written now.");
    // And only once.
    await app.poll();
    expect((await lines(store)).map((l) => l.kind)).toEqual(["anchor"]);
  });

  it("still writes a failed record after the person has gone to another document or reloaded this one", async () => {
    const failing = { on: true };
    const { app, store } = await startOn({ failing });
    await app.openDocument("Launch.md");
    app.setSuggesting(true);
    app.editor!.select(LAUNCH.indexOf("second"), LAUNCH.indexOf("second"));
    type("very ");
    expect(await app.save()).toBe(true);
    const token = markers.scan(app.editor!.text()).tokens[0] as string;
    expect(await lines(store)).toEqual([]);

    await app.reloadFromDisk();
    await app.openDocument("Weekly.md");
    failing.on = false;
    await app.poll();
    expect(await lines(store)).toEqual([expect.objectContaining({ kind: "anchor", thread: token, actor: { name: "Ines Okafor" }, shape: "insert" })]);
  });

  it("stops waiting on a failed record once the file no longer holds the suggestion, and stops saying it failed", async () => {
    const failing = { on: true };
    const { app, el, store } = await startOn({ failing });
    await saveWithoutRecord(app);
    expect(told(el)).toBe(NOT_WRITTEN);
    // Another program takes the suggestion out of the file.
    await store.writeText("Launch.md", LAUNCH);
    failing.on = false;
    await app.poll();
    expect(app.editor!.text()).toBe(LAUNCH);
    await app.poll();
    expect(await lines(store)).toEqual([]);
    expect(told(el)).toBeNull();
    // Nothing was written, so nothing is said to have been.
    expect(el.querySelector(".doc-state")?.textContent).not.toBe("The record of what you suggested is written now.");
  });

  it("keeps a suggestion typed into a document that was opened again while its older record was being written", async () => {
    const failing = { on: true };
    const control: Parameters<typeof startOn>[0] = { failing };
    const { app, store } = await startOn(control);
    const first = await saveWithoutRecord(app);
    await app.openDocument("Weekly.md");
    failing.on = false;

    // The check starts writing the record for Launch.md, which is not the open document, and its write is held back.
    let release = (): void => {};
    let started = (): void => {};
    const writing = new Promise<void>((resolve) => (started = resolve));
    control.comments = { gate: new Promise<void>((resolve) => (release = resolve)), started };
    const checking = app.poll();
    await writing;
    // Meanwhile the person goes back to Launch.md and types another suggestion.
    await app.openDocument("Launch.md");
    app.editor!.select(0, 0);
    type("Draft. ");
    const second = markers.scan(app.editor!.text()).tokens.find((t) => t !== first) as string;
    expect(second).toBeTruthy();
    release();
    await checking;
    expect((await lines(store)).map((l) => l.thread)).toEqual([first]);

    // The new suggestion was not taken for gone: the save that writes it gives it its record.
    expect(await app.save()).toBe(true);
    expect(await store.readText("Launch.md")).toContain(second);
    expect((await lines(store)).map((l) => [l.kind, l.thread])).toEqual([
      ["anchor", first],
      ["anchor", second],
    ]);
  });

  it("goes on saying a record failed while more than one comments folder claims the document, and writes nothing", async () => {
    const failing = { on: true };
    const { app, el, store } = await startOn({ failing });
    const token = await saveWithoutRecord(app);
    expect(told(el)).toBe(NOT_WRITTEN);
    failing.on = false;
    // Two comments folders now claim the document: nothing may be written until a person keeps one.
    for (const key of ["first", "second"]) {
      await store.writeText(`.mica/${key}/manifest.json`, JSON.stringify({ aquamark: "0.1", key, document: "Launch.md" }));
      await store.writeText(`.mica/${key}/comments/comments.jsonl`, "");
    }
    await app.refreshThreads();
    await app.poll();
    await app.poll();
    for (const key of ["first", "second"]) expect(await store.readText(`.mica/${key}/comments/comments.jsonl`)).toBe("");
    // Being put off is not being written: the notice stays, and nothing claims success.
    expect(told(el)).toBe(NOT_WRITTEN);
    expect(el.querySelector(".doc-state")?.textContent).not.toBe("The record of what you suggested is written now.");

    // Once one folder is left claiming it, the record is written there and the notice goes.
    await store.writeText(".mica/second/manifest.json", JSON.stringify({ aquamark: "0.1", key: "second", document: "Other.md" }));
    await app.poll();
    expect(JSON.parse(((await store.readText(".mica/first/comments/comments.jsonl")) ?? "").trim())).toMatchObject({ kind: "anchor", thread: token, actor: { name: "Ines Okafor" } });
    expect(told(el)).toBeNull();
    expect(el.querySelector(".doc-state")?.textContent).toBe("The record of what you suggested is written now.");
  });

  it("retries a record while the open document waits on a change made to its file by another program", async () => {
    const failing = { on: true };
    const { app, el, store } = await startOn({ failing });
    const token = await saveWithoutRecord(app);
    failing.on = false;
    // Unsaved text in the editor, and the file changed underneath it: the check stops there for the document itself.
    app.setSuggesting(false);
    app.editor!.select(0, 0);
    type("Mine. ");
    const theirs = `${(await store.readText("Launch.md")) ?? ""}Theirs.\n`;
    await store.writeText("Launch.md", theirs);
    await app.poll();
    expect(el.querySelector(".banner")?.textContent).toContain("was changed by another program");
    expect(await store.readText("Launch.md")).toBe(theirs);
    // The record does not wait for the person to settle that: the file still holds the suggestion.
    expect(await lines(store)).toEqual([expect.objectContaining({ kind: "anchor", thread: token, actor: { name: "Ines Okafor" } })]);
    expect(told(el)).toBeNull();
  });

  it("goes on saying a record failed after the person opens another document or reloads", async () => {
    const failing = { on: true };
    const { app, el, store } = await startOn({ failing });
    await saveWithoutRecord(app);
    expect(told(el)).toBe(NOT_WRITTEN);
    await app.openDocument("Weekly.md");
    expect(told(el)).toBe(NOT_WRITTEN);
    await app.poll();
    expect(told(el)).toBe(NOT_WRITTEN);
    await app.openDocument("Launch.md");
    await app.reloadFromDisk();
    await app.poll();
    expect(told(el)).toBe(NOT_WRITTEN);
    // Any other message the app shows does not take its place.
    app.showBanner("Something else.");
    expect(told(el)).toBe(NOT_WRITTEN);
    app.hideBanner();
    expect(told(el)).toBe(NOT_WRITTEN);
    expect(await lines(store)).toEqual([]);
    failing.on = false;
    await app.poll();
    expect(told(el)).toBeNull();
    expect((await lines(store)).map((l) => l.kind)).toEqual(["anchor"]);
  });

  it("leaves the failure notice untouched while what it says has not changed, so it is announced once", async () => {
    const failing = { on: true };
    const { app, el } = await startOn({ failing });
    await saveWithoutRecord(app);
    const notice = [...el.querySelectorAll<HTMLElement>(".banner")].find((b) => !b.hidden && (b.textContent ?? "").includes("could not be written")) as HTMLElement;
    expect(notice.getAttribute("role")).toBe("alert");
    const said = notice.querySelector("p");
    // Every change inside an alert may be read out again, so any change at all is counted.
    const seen: MutationRecord[] = [];
    const changes = new MutationObserver((records) => void seen.push(...records));
    changes.observe(notice, { childList: true, subtree: true, characterData: true, attributes: true });
    const changed = (): number => seen.push(...changes.takeRecords());
    await app.poll();
    await app.poll();
    await app.openDocument("Weekly.md");
    await app.poll();
    expect(changed()).toBe(0);
    expect(notice.querySelector("p")).toBe(said);
    expect(told(el)).toBe(NOT_WRITTEN);
    // It is rewritten when there is something else to say, and emptied when there is nothing.
    failing.on = false;
    await app.poll();
    expect(changed()).toBeGreaterThan(0);
    expect(notice.hidden).toBe(true);
    expect(notice.textContent).toBe("");
    changes.disconnect();
  });

  it("says of a refused edit that runs from one table cell into another what is true of it", async () => {
    const root = fakeRoot();
    const text = "| Team | Done |\n| --- | --- |\n| North | 4 |\n\nThe end.\n";
    await seedFake(root, "Teams.md", text);
    const el = document.createElement("div");
    document.body.append(el);
    app = new ReviewApp({ mode: "hosted", storage: handleStorage(root), folderName: "folder", getName: async () => "Ines Okafor", setName: async () => {} }, el);
    await app.start();
    await app.openDocument("Teams.md");
    app.setSuggesting(true);
    // Typing over a selection that starts in one cell and ends in the next.
    app.editor!.view.dispatch({ changes: { from: text.indexOf("North") + 2, to: text.indexOf("4 |") + 1, insert: "x" }, userEvent: "input.type" });
    expect(app.editor!.text()).toBe(text);
    const said = el.querySelector(".doc-state")?.textContent ?? "";
    expect(said).toContain("an edit cannot run from one cell into another");
    expect(said).toContain("rows and columns cannot be added, removed, moved, aligned or resized");
    expect(said).toContain('Turn off "Suggest as you type" to change the table itself.');
  });
});

