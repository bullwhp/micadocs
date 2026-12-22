// SPDX-License-Identifier: MIT
// @vitest-environment jsdom
/** The app around the editor: what opens for editing, the two views of a document, links, images and the theme. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { canEdit } from "../src/app/app.js";
import type { Host } from "../src/app/host.js";
import { ReviewApp } from "../src/app/review-app.js";
import { fileStore } from "../src/storage/file-store.js";
import { handleStorage } from "../src/storage/handle.js";
import { fakeRoot, seedFake } from "./fake-handles.js";

// The editor measures text after drawing; jsdom has no layout, so ranges report none.
const empty = () => Object.assign([], { item: () => null }) as unknown as DOMRectList;
Range.prototype.getClientRects ??= empty;
Range.prototype.getBoundingClientRect ??= () => new DOMRect();

const README = "# Readme\n\nSee [the launch](notes/Launch.md#dates), [[Launch]], [the data](notes/data.csv) and [nothing](Gone.md).\n\n![logo](img/logo.png)\n";
const LAUNCH = "# Launch\n\n## Dates\n\nThe launch moves to the second week of May.\n\n![logo](../img/logo.png)\n";

let app: ReviewApp | null = null;

afterEach(() => {
  app?.stop();
  app = null;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
  delete document.documentElement.dataset.theme;
  delete document.documentElement.dataset.themeChoice;
  localStorage.clear();
});

async function start(extra: Partial<Host> = {}) {
  const root = fakeRoot();
  await seedFake(root, "Readme.md", README);
  await seedFake(root, "notes/Launch.md", LAUNCH);
  await seedFake(root, "notes/data.csv", "team,done\nNorth,4\n");
  await seedFake(root, "notes/.mica/k3J9qzPl2Xa1/extra.md", "# Inside a sidecar\n");
  await seedFake(root, "img/logo.png", new Uint8Array([137, 80, 78, 71]));
  const storage = handleStorage(root);
  const el = document.createElement("div");
  document.body.append(el);
  app = new ReviewApp({ mode: "hosted", storage, folderName: "folder", getName: async () => "Ines Okafor", setName: async () => {}, ...extra }, el);
  await app.start();
  return { app, storage, store: fileStore(storage), el };
}

const reading = (el: HTMLElement): HTMLElement => el.querySelector(".preview-pane .mica-reading-view") as HTMLElement;
const click = (node: Element): boolean => node.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
/** Type at the end of the document, as a person does. */
function type(a: ReviewApp, text: string): void {
  const view = a.editor!.view;
  view.dispatch({ changes: { from: view.state.doc.length, insert: text }, userEvent: "input.type" });
}

describe("what opens for editing", () => {
  it("is a Markdown document the file policy lets the app write, and nothing else", () => {
    expect(canEdit("Readme.md")).toBe(true);
    expect(canEdit("notes/Launch.MD")).toBe(true);
    for (const path of ["notes/data.csv", "notes.txt", "page.html", "Doc.mdx", "img/logo.png", ".git/notes.md", "notes/.mica/manifest.md", ""]) {
      expect(canEdit(path), path).toBe(false);
    }
  });

  it("opens a Markdown document for editing, and saves a person's change", async () => {
    const { app, store } = await start();
    expect(await app.openDocument("notes/Launch.md")).toBe(true);
    expect(app.editor!.view.state.readOnly).toBe(false);
    type(app, "Owner: Ines.\n");
    expect(app.isDirty()).toBe(true);
    expect(await app.save()).toBe(true);
    expect(await store.readText("notes/Launch.md")).toBe(`${LAUNCH}Owner: Ines.\n`);
  });

  it("opens any other file read-only: no typing, no save, no comment, nothing written", async () => {
    const { app, store, el } = await start();
    expect(await app.openDocument("notes/data.csv")).toBe(true);
    const view = app.editor!.view;
    expect(view.state.readOnly).toBe(true);
    expect(view.contentDOM.getAttribute("contenteditable")).toBe("false");
    expect(view.contentDOM.getAttribute("aria-label")).toBe("Text of notes/data.csv");
    expect(el.querySelector(".doc-state")?.textContent).toContain("read-only");
    type(app, "South,7\n");
    expect(app.editor!.text()).toBe("team,done\nNorth,4\n");
    expect(app.isDirty()).toBe(false);
    expect(await app.save()).toBe(false);
    expect((el.querySelector(".doc-tools button") as HTMLButtonElement).disabled).toBe(true);
    expect(await app.comment()).toBe(false);
    expect(await app.suggest()).toBe(false);
    expect(el.querySelector(".banner")?.textContent).toContain("read-only");
    expect(document.querySelector("dialog")).toBeNull();
    expect(await store.readText("notes/data.csv")).toBe("team,done\nNorth,4\n");
    expect(await store.list("notes/.mica")).toEqual(["k3J9qzPl2Xa1"]);
  });

  it("makes the editor editable again for the next Markdown document", async () => {
    const { app } = await start();
    await app.openDocument("notes/data.csv");
    await app.openDocument("Readme.md");
    expect(app.editor!.view.state.readOnly).toBe(false);
    expect(app.editor!.view.contentDOM.getAttribute("aria-label")).toBe("Source of Readme.md");
    type(app, "More.\n");
    expect(app.isDirty()).toBe(true);
  });
});

describe("the two views of a document", () => {
  it("show the same text: the reading view is rendered from the editor's", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const { app, el } = await start();
      await app.openDocument("notes/Launch.md");
      expect(reading(el).querySelector("h1")?.textContent).toBe("Launch");
      type(app, "\n## Added while editing\n");
      await vi.advanceTimersByTimeAsync(400);
      expect([...reading(el).querySelectorAll("h2")].map((h) => h.textContent)).toEqual(["Dates", "Added while editing"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keep the switch between them: the reading view can be hidden and shown again, up to date", async () => {
    const { app, el } = await start();
    await app.openDocument("notes/Launch.md");
    const toggle = [...el.querySelectorAll("button")].find((b) => b.textContent === "Hide preview") as HTMLButtonElement;
    toggle.click();
    expect((el.querySelector(".preview-pane") as HTMLElement).hidden).toBe(true);
    type(app, "\n## Written unseen\n");
    toggle.click();
    expect(toggle.textContent).toBe("Hide preview");
    expect([...reading(el).querySelectorAll("h2")].map((h) => h.textContent)).toContain("Written unseen");
  });

  it("keep the editor working when the reading view cannot be drawn, and say so without quoting the document", async () => {
    const { app, el } = await start();
    await app.openDocument("notes/Launch.md");
    const view = reading(el);
    vi.spyOn(view, "replaceChildren").mockImplementation(() => {});
    Object.defineProperty(view, "innerHTML", {
      configurable: true,
      set() {
        throw new TypeError("This document requires 'TrustedHTML' assignment.");
      },
    });
    expect(await app.openDocument("Readme.md")).toBe(true);
    expect(el.querySelector(".banner")?.textContent).toContain("The reading view could not be drawn for this document. The editor still works.");
    expect(el.querySelector(".banner")?.textContent).not.toContain("Readme");
    expect(app.editor!.text()).toBe(README);
  });

  it("answer a link the same way: a chip in the reading view, resolved against the folder", async () => {
    const { app, el } = await start();
    await app.openDocument("Readme.md");
    const chips = [...reading(el).querySelectorAll("a.doc-chip-reading")];
    expect(chips.map((c) => [c.textContent, c.getAttribute("data-doc-id")])).toEqual([
      ["the launch", "notes/Launch.md"],
      ["Launch", "notes/Launch.md"],
      ["the data", "notes/data.csv"],
    ]);
    expect(reading(el).querySelector(".link-unresolved")?.textContent).toBe("nothing");
    const link = { kind: "path" as const, raw: "[x](notes/Launch.md)", start: 0, end: 20, key: "notes/Launch.md", target: "notes/Launch.md", fragment: null };
    const lookup = app.editorHost.links;
    expect(typeof lookup === "function" && lookup(link)).toMatchObject({ status: "resolved", docId: "notes/Launch.md" });
    expect(app.editorHost.documentUrl?.()).toBe("/Readme.md");
  });
});

describe("following a link", () => {
  it("opens a document of the folder in the app, from the reading view", async () => {
    const { app, el } = await start();
    await app.openDocument("Readme.md");
    expect(click(reading(el).querySelector("a.doc-chip-reading") as Element)).toBe(false);
    await expect.poll(() => app.doc?.path).toBe("notes/Launch.md");
    expect(el.querySelector("#doc-title")?.textContent).toBe("notes/Launch.md");
  });

  it("opens it from the editor's host too, the way a chip in the editor does", async () => {
    const { app } = await start();
    await app.openDocument("Readme.md");
    app.editorHost.openDocument?.("notes/Launch.md", "dates", { newTab: false });
    await expect.poll(() => app.doc?.path).toBe("notes/Launch.md");
  });

  it("does not open a file that is not a Markdown document, and says so", async () => {
    const { app, el } = await start();
    await app.openDocument("Readme.md");
    click(reading(el).querySelectorAll("a.doc-chip-reading")[2] as Element);
    await expect.poll(() => el.querySelector(".doc-state")?.textContent).toBe("notes/data.csv is not a Markdown document, so it does not open here.");
    expect(app.doc?.path).toBe("Readme.md");
  });

  it("asks before leaving unsaved changes, as the file tree does", async () => {
    const { app, el } = await start();
    await app.openDocument("Readme.md");
    type(app, "Unsaved.\n");
    click(reading(el).querySelector("a.doc-chip-reading") as Element);
    await expect.poll(() => document.querySelector("dialog h2")?.textContent).toBe("Unsaved changes");
    ([...document.querySelectorAll("dialog button")].find((b) => b.textContent === "Stay here") as HTMLButtonElement).click();
    await new Promise((r) => setTimeout(r, 0));
    expect(app.doc?.path).toBe("Readme.md");
    expect(app.isDirty()).toBe(true);
  });
});

describe("a document's images", () => {
  it("come from the folder as object URLs, freed when another document opens and when the app stops", async () => {
    const made: string[] = [];
    const revoked: string[] = [];
    vi.spyOn(URL, "createObjectURL").mockImplementation(() => {
      made.push(`blob:test/${made.length}`);
      return made.at(-1) as string;
    });
    vi.spyOn(URL, "revokeObjectURL").mockImplementation((url) => void revoked.push(url));
    const { app, el } = await start();
    await app.openDocument("Readme.md");
    await expect.poll(() => reading(el).querySelector("img")?.getAttribute("src")).toBe("blob:test/0");
    expect(revoked).toEqual([]);
    await app.openDocument("notes/Launch.md");
    expect(revoked).toEqual(["blob:test/0"]);
    await expect.poll(() => reading(el).querySelector("img")?.getAttribute("src")).toBe("blob:test/1");
    app.stop();
    expect(revoked).toEqual(["blob:test/0", "blob:test/1"]);
  });
});

describe("the empty state", () => {
  it("links to hosted Mica once, with one sentence, until a document opens", async () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    const { app, el } = await start();
    const emptyState = el.querySelector(".editor-pane .empty") as HTMLElement;
    expect(emptyState.textContent).toBe("Choose a document on the left.Open this folder in Mica. Hosted Mica opens the same files and adds what needs a server, such as sharing and live co-editing.");
    const links = el.querySelectorAll('a[href^="http"]');
    expect(links.length).toBe(1);
    expect(links[0]?.getAttribute("href")).toBe("https://micadocs.com");
    expect(click(links[0] as Element)).toBe(false);
    expect(open).toHaveBeenCalledWith("https://micadocs.com/", "_blank", "noopener,noreferrer");
    await app.openDocument("Readme.md");
    expect(el.querySelector(".editor-pane .empty")).toBeNull();
    expect(el.querySelector(".mica-link")).toBeNull();
  });
});

describe("the theme", () => {
  it("keeps the person's choice apart from the theme in effect, which every sheet and drawing reads", async () => {
    let systemDark = true;
    const system = {
      get matches() {
        return systemDark;
      },
      addEventListener: () => {},
      removeEventListener: () => {},
    };
    vi.stubGlobal("matchMedia", () => system);
    const { app, el } = await start();
    const root = document.documentElement;
    expect([root.dataset.themeChoice, root.dataset.theme]).toEqual(["system", "dark"]);
    await app.openDocument("Readme.md");
    const mount = app.editor!.view.dom.parentElement as HTMLElement;
    expect(mount.dataset.theme).toBe("dark");
    const button = el.querySelector(".theme-button") as HTMLButtonElement;
    button.click();
    expect([root.dataset.themeChoice, root.dataset.theme, mount.dataset.theme]).toEqual(["light", "light", "light"]);
    button.click();
    expect([root.dataset.themeChoice, root.dataset.theme, mount.dataset.theme]).toEqual(["dark", "dark", "dark"]);
    systemDark = false;
    button.click();
    expect([root.dataset.themeChoice, root.dataset.theme, mount.dataset.theme]).toEqual(["system", "light", "light"]);
  });
});
