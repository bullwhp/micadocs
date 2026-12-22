// SPDX-License-Identifier: MIT
/**
 * The app: the folder's documents, the open document in the editor and in
 * the reading view beside it, and saving. Everything goes through the
 * host's storage.
 */
import type { ViewUpdate } from "@codemirror/view";
import type { EditorHost } from "@micadocs/editor";
import { isMarkdownName, mayWrite } from "../shared/policy.js";
import { decodeText } from "../storage/file-store.js";
import { isStorageError } from "../storage/types.js";
import { ask, prompt } from "./dialogs.js";
import { DocImages } from "./doc-images.js";
import { h, replace } from "./dom.js";
import { appEditorHost } from "./editor-host.js";
import { createEditor, type Editor, type EditorOptions } from "./editor.js";
import { FolderLinks } from "./folder-links.js";
import type { Host } from "./host.js";
import { micaLink } from "./mica-link.js";
import { getPref, setPref } from "./prefs.js";
import { ReadingView } from "./reading.js";
import { OpenDocument } from "./session.js";
import { readFolder, type FolderNode, type TreeNode } from "./tree.js";

/** How often the open document is checked for changes by other programs, while the page is visible. */
export const POLL_MS = 2000;
/** The longest name the app accepts, as the command does. */
export const MAX_NAME = 200;

type Theme = "system" | "light" | "dark";

/**
 * True when the app may change the file at `path`: a Markdown document the
 * file policy lets it write. Anything else opens read-only.
 */
export function canEdit(path: string): boolean {
  return isMarkdownName(path) && mayWrite(path);
}

export class App {
  readonly host: Host;
  readonly root: HTMLElement;
  doc: OpenDocument | null = null;
  editor: Editor | null = null;
  private name: string | null = null;
  private dirty = false;
  /** True when the open file may not be changed: the editor takes no edits and nothing is written to it. */
  protected readOnly = false;
  /** True while a write is under way; polling and other writes wait. */
  protected busy = false;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private previewTimer: ReturnType<typeof setTimeout> | null = null;
  private answersTimer: ReturnType<typeof setTimeout> | null = null;
  private conflictShown = false;
  private readonly systemDark = globalThis.matchMedia?.("(prefers-color-scheme: dark)") ?? null;
  private readonly onSystemTheme = (): void => this.applyTheme(this.theme());

  /** Answers for links between the folder's documents. */
  protected readonly links: FolderLinks;
  /** The open document's images, as object URLs. */
  private readonly images: DocImages;
  /** What the editor and the reading view ask the app for. */
  readonly editorHost: EditorHost;
  private readonly reading: ReadingView;

  readonly els = {
    files: h("nav", { class: "files", "aria-label": "Documents" }),
    title: h("h2", { class: "doc-title", id: "doc-title" }, "No document open"),
    state: h("span", { class: "doc-state", "aria-live": "polite" }),
    save: h("button", { type: "button", disabled: true, title: "Save (Ctrl+S)" }, "Save"),
    previewToggle: h("button", { type: "button", "aria-pressed": "true" }, "Preview"),
    banner: h("div", { class: "banner", role: "alert", hidden: true }),
    editorPane: h("div", { class: "editor-pane" }),
    previewPane: h("section", { class: "preview-pane", "aria-label": "Preview", tabindex: "0" }),
    tools: h("div", { class: "doc-tools" }),
    side: h("aside", { class: "side", "aria-label": "Review" }),
    nameButton: h("button", { type: "button", class: "name-button" }),
    themeButton: h("button", { type: "button", class: "theme-button" }),
    live: h("div", { class: "visually-hidden", "aria-live": "polite" }),
    empty: h("div", { class: "empty" }),
  };

  constructor(host: Host, root: HTMLElement) {
    this.host = host;
    this.root = root;
    const storage = host.storage;
    this.links = new FolderLinks(
      async (path) => {
        const data = await storage.read(path);
        return data ? decodeText(data.bytes) : null;
      },
      () => this.answersChanged(),
    );
    this.images = new DocImages(storage, () => this.answersChanged());
    const openDocument = (path: string, fragment: string | null): void => void this.followLink(path, fragment);
    this.editorHost = appEditorHost({ links: this.links, images: this.images, path: () => this.doc?.path ?? null, openDocument });
    this.reading = new ReadingView({ host: this.editorHost, openDocument });
    replace(this.els.empty, h("p", {}, "Choose a document on the left."), micaLink(this.editorHost));
    replace(this.els.previewPane, this.reading.root);
  }

  async start(): Promise<void> {
    const e = this.els;
    const theme = (getPref("theme") as Theme | null) ?? "system";
    this.applyTheme(theme);
    this.systemDark?.addEventListener?.("change", this.onSystemTheme);
    e.themeButton.addEventListener("click", () => {
      const order: Theme[] = ["system", "light", "dark"];
      const next = order[(order.indexOf(this.theme()) + 1) % order.length] as Theme;
      setPref("theme", next);
      this.applyTheme(next);
    });
    e.nameButton.addEventListener("click", () => void this.askName(true));
    e.save.addEventListener("click", () => void this.save());
    e.previewToggle.addEventListener("click", () => this.setPreview(e.previewToggle.getAttribute("aria-pressed") !== "true"));

    const leave = this.host.leave ? h("button", { type: "button", onclick: () => this.host.leave?.() }, "Close folder") : null;
    replace(
      this.root,
      h(
        "div",
        { class: "app" },
        h("header", { class: "topbar" }, h("h1", {}, "Mica Docs review"), h("span", { class: "folder-name", title: "The folder under review" }, this.host.folderName), h("span", { class: "spacer" }), e.nameButton, e.themeButton, leave),
        e.files,
        h(
          "main",
          { class: "work", "aria-labelledby": "doc-title" },
          h("div", { class: "doc-bar" }, e.title, e.state, h("span", { class: "spacer" }), e.tools, e.save, e.previewToggle),
          e.banner,
          h("div", { class: "panes" }, e.editorPane, e.previewPane),
        ),
        e.side,
        e.live,
      ),
    );
    this.setPreview(getPref("preview") !== "hidden");
    replace(e.editorPane, e.empty);

    this.name = await this.host.getName().catch(() => null);
    this.showName();

    document.addEventListener("keydown", (ev) => {
      if ((ev.ctrlKey || ev.metaKey) && !ev.altKey && ev.key.toLowerCase() === "s") {
        ev.preventDefault();
        void this.save();
      }
    });
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") void this.poll();
    });
    this.pollTimer = setInterval(() => void this.poll(), POLL_MS);
    await this.refreshTree();
  }

  stop(): void {
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.pollTimer = null;
    if (this.previewTimer) clearTimeout(this.previewTimer);
    if (this.answersTimer) clearTimeout(this.answersTimer);
    this.systemDark?.removeEventListener?.("change", this.onSystemTheme);
    this.reading.dispose();
    this.images.close();
    this.editor?.destroy();
  }

  // -------------------------------------------------------------------------
  // Messages
  // -------------------------------------------------------------------------

  /** Tell the person something, politely, through the live region. */
  say(message: string): void {
    this.els.live.textContent = "";
    this.els.live.textContent = message;
    this.els.state.textContent = message;
  }

  /** A failure in words. Never includes file content. */
  failure(err: unknown, what: string): void {
    const code = isStorageError(err) ? err.code : ((err as { code?: string })?.code ?? "error");
    const message = err instanceof Error ? err.message : String(err);
    this.showBanner(`${what} failed (${code}). ${message}`);
  }

  showBanner(message: string, ...actions: { label: string; run: () => void }[]): void {
    const b = this.els.banner;
    replace(
      b,
      h("p", {}, message),
      ...actions.map((a) => h("button", { type: "button", onclick: a.run }, a.label)),
      h("button", { type: "button", class: "banner-close", "aria-label": "Dismiss", onclick: () => this.hideBanner() }, "×"),
    );
    b.hidden = false;
  }

  hideBanner(): void {
    this.els.banner.hidden = true;
    replace(this.els.banner);
  }

  // -------------------------------------------------------------------------
  // Theme and name
  // -------------------------------------------------------------------------

  /** The person's choice. */
  private theme(): Theme {
    return (document.documentElement.dataset.themeChoice as Theme | undefined) ?? "system";
  }

  isDark(): boolean {
    const t = this.theme();
    return t === "system" ? (this.systemDark?.matches ?? false) : t === "dark";
  }

  /**
   * The root element carries the choice as `data-theme-choice` and the theme
   * in effect, `light` or `dark`, as `data-theme`: the app's sheet, the
   * editor package's sheets and the drawings all read the second.
   */
  private applyTheme(theme: Theme): void {
    const root = document.documentElement;
    root.dataset.themeChoice = theme;
    const dark = this.isDark();
    const changed = root.dataset.theme !== (dark ? "dark" : "light");
    root.dataset.theme = dark ? "dark" : "light";
    this.els.themeButton.textContent = `Theme: ${theme}`;
    this.els.themeButton.setAttribute("aria-label", `Theme: ${theme}. Change theme`);
    this.editor?.setDark(dark);
    if (changed && this.doc) this.reading.retheme();
  }

  private showName(): void {
    this.els.nameButton.textContent = this.name ? `You: ${this.name}` : "Set your name";
    this.els.nameButton.setAttribute("aria-label", this.name ? `Your name is ${this.name}. Change it` : "Set your name");
  }

  /** Ask for the person's name and remember it. Returns it, or null when they cancel. */
  async askName(change = false): Promise<string | null> {
    if (this.name && !change) return this.name;
    const value = await prompt({
      title: change ? "Change your name" : "Your name",
      label: "Name written into the files",
      value: this.name ?? "",
      hint: "Your comments and decisions carry this name, exactly as you type it. Anyone can write any name into a file, so the app shows names as written, not as verified.",
      submit: "Use this name",
      validate: (v) => (v.trim().length > MAX_NAME ? `Use at most ${MAX_NAME} characters.` : null),
    });
    if (value === null) return this.name;
    this.name = value.trim();
    try {
      await this.host.setName(this.name);
    } catch {
      this.say("Your name is kept for this visit only: it could not be stored.");
    }
    this.showName();
    // Which threads are the person's own goes by their name.
    this.editor?.refreshStatus();
    return this.name;
  }

  /** The name to write with, asking the first time. Null when the person declines. */
  async actorName(): Promise<string | null> {
    return this.name ?? (await this.askName());
  }

  // -------------------------------------------------------------------------
  // Documents
  // -------------------------------------------------------------------------

  async refreshTree(): Promise<void> {
    try {
      const { tree, links } = await readFolder(this.host.storage);
      this.links.setTree(links);
      replace(this.els.files, tree.children.length === 0 ? h("p", { class: "empty" }, "No Markdown documents in this folder.") : this.treeList(tree));
      this.answersChanged();
    } catch (err) {
      this.failure(err, "Listing the folder");
    }
  }

  private treeList(node: FolderNode): HTMLElement {
    const item = (n: TreeNode): HTMLElement => {
      if (n.kind === "folder") {
        return h("li", {}, h("details", { open: true }, h("summary", {}, n.name), this.treeList(n)));
      }
      const current = this.doc?.path === n.path;
      return h(
        "li",
        {},
        h("button", { type: "button", class: "doc-link", "data-path": n.path, "aria-current": current ? "page" : undefined, onclick: () => void this.openDocument(n.path) }, n.name.replace(/\.md$/i, "")),
      );
    };
    return h("ul", {}, ...node.children.map(item));
  }

  private markCurrent(): void {
    for (const b of this.els.files.querySelectorAll<HTMLButtonElement>("button.doc-link")) {
      if (b.dataset.path === this.doc?.path) b.setAttribute("aria-current", "page");
      else b.removeAttribute("aria-current");
    }
  }

  /**
   * A link to a document of the folder was followed, in the editor or in
   * the reading view. Only a Markdown document opens; a section is shown
   * once the document is.
   */
  private async followLink(path: string, fragment: string | null): Promise<void> {
    if (!isMarkdownName(path)) {
      this.say(`${path} is not a Markdown document, so it does not open here.`);
      return;
    }
    if (this.doc?.path !== path && !(await this.openDocument(path))) return;
    if (fragment) this.goToSection(fragment);
  }

  /** Show the section a fragment names, in both views. */
  goToSection(fragment: string): void {
    this.editor?.showSection(fragment);
    if (!this.els.previewPane.hidden) this.reading.goTo(fragment);
  }

  /**
   * Open a file of the folder. A Markdown document the app may write opens
   * for editing; any other file opens read-only.
   */
  async openDocument(path: string): Promise<boolean> {
    if (this.dirty && this.doc && this.doc.path !== path) {
      const choice = await ask("Unsaved changes", `${this.doc.path} has changes that are not saved.`, [
        { value: "save", label: "Save them", primary: true },
        { value: "discard", label: "Discard them" },
        { value: "stay", label: "Stay here" },
      ]);
      if (choice === "save") {
        if (!(await this.save())) return false;
      } else if (choice !== "discard") {
        return false;
      }
    }
    let doc: OpenDocument;
    try {
      doc = await OpenDocument.open(this.host.storage, path);
    } catch (err) {
      this.failure(err, `Opening ${path}`);
      return false;
    }
    this.doc = doc;
    this.dirty = false;
    this.readOnly = !canEdit(doc.path);
    this.conflictShown = false;
    this.hideBanner();
    this.els.title.textContent = path;
    // The images of the document before this one are freed, and its neighbours' texts are read again when a link asks.
    this.images.open(doc.path);
    this.links.forget();
    const shown = { label: `${this.readOnly ? "Text" : "Source"} of ${path}`, editable: !this.readOnly };
    if (!this.editor) {
      this.els.empty.remove();
      this.editor = createEditor({
        parent: this.els.editorPane,
        text: doc.text,
        ...shown,
        host: this.editorHost,
        dark: this.isDark(),
        onChange: (u) => this.onEditorChange(u),
        onThreadSelected: (token) => this.onThreadSelected(token),
        status: (token) => this.threadStatus(token),
        review: this.reviewHost(),
      });
    } else {
      this.editor.load(doc.text, shown);
    }
    this.els.save.disabled = true;
    this.markCurrent();
    this.say(this.readOnly ? `Opened ${path}, read-only: the app changes only Markdown documents.` : `Opened ${path}`);
    this.renderPreviewNow();
    await this.documentLoaded();
    return true;
  }

  /** Called after a document is opened or reloaded. Review features extend this. */
  protected async documentLoaded(): Promise<void> {}

  /** Called after the person's text was saved. */
  protected async afterSave(): Promise<void> {}

  /** Called when the cursor enters or leaves a thread. */
  protected onThreadSelected(_token: string | null): void {}

  /** A thread's status, for drawing. */
  protected threadStatus(_token: string): "open" | "resolved" | "accepted" | "rejected" | undefined {
    return undefined;
  }

  /** What the editor's review layer asks of the app. Review features answer; without them nothing is asked. */
  protected reviewHost(): EditorOptions["review"] {
    return undefined;
  }

  /** The person's name as it stands, or null before they gave one. */
  protected personName(): string | null {
    return this.name;
  }

  private onEditorChange(u: ViewUpdate): void {
    if (!u.docChanged || !this.doc || !this.editor) return;
    this.dirty = this.editor.text() !== this.doc.text;
    this.els.save.disabled = !this.dirty;
    this.els.state.textContent = this.dirty ? "Unsaved changes" : "Saved";
    this.schedulePreview();
  }

  isDirty(): boolean {
    return this.dirty;
  }

  private schedulePreview(): void {
    if (this.previewTimer) clearTimeout(this.previewTimer);
    this.previewTimer = setTimeout(() => this.renderPreviewNow(), 250);
  }

  /** Render the reading view from the editor's text, so the two views show the same document. */
  renderPreviewNow(): void {
    if (this.previewTimer) clearTimeout(this.previewTimer);
    this.previewTimer = null;
    if (!this.doc || !this.editor) return;
    const text = this.editor.text();
    // A link to a section of the open document is checked against the text as it is now.
    this.links.setText(this.doc.path, text);
    if (this.els.previewPane.hidden) return;
    try {
      this.reading.show(text);
    } catch {
      // The editor still holds the document. The message is fixed: an error from rendering could quote the text.
      this.showBanner("The reading view could not be drawn for this document. The editor still works.");
    }
  }

  /**
   * An answer about a link or an image changed: a neighbour's text was
   * read, an image arrived, the folder was listed again. Both views are
   * drawn again, once for a burst of answers.
   */
  private answersChanged(): void {
    if (this.answersTimer) return;
    this.answersTimer = setTimeout(() => {
      this.answersTimer = null;
      this.editor?.refreshPreview();
      this.renderPreviewNow();
    }, 30);
  }

  private setPreview(on: boolean): void {
    this.els.previewPane.hidden = !on;
    this.els.previewToggle.setAttribute("aria-pressed", on ? "true" : "false");
    this.els.previewToggle.textContent = on ? "Hide preview" : "Show preview";
    this.root.querySelector(".panes")?.classList.toggle("split", on);
    setPref("preview", on ? "split" : "hidden");
    if (on) this.renderPreviewNow();
  }

  /** Put new text in the editor after the file changed, keeping it clean. */
  showText(text: string): void {
    if (!this.editor || !this.doc) return;
    this.editor.setText(text);
    this.dirty = this.editor.text() !== this.doc.text;
    this.els.save.disabled = !this.dirty;
    this.renderPreviewNow();
  }

  // -------------------------------------------------------------------------
  // Saving (spec 8.5)
  // -------------------------------------------------------------------------

  /** Save the open document. True when it was written. */
  async save(): Promise<boolean> {
    if (!this.doc || !this.editor || this.busy || this.readOnly) return false;
    if (!this.dirty) return true;
    if (!(await this.actorName())) {
      this.say("Not saved: a name is needed before the first write.");
      return false;
    }
    this.busy = true;
    try {
      const text = this.editor.text();
      const outcome = await this.doc.save(text);
      if (outcome.ok) {
        this.dirty = this.editor.text() !== this.doc.text;
        this.els.save.disabled = !this.dirty;
        this.say(`Saved ${this.doc.path}`);
        this.hideBanner();
        await this.afterSave();
        return true;
      }
      await this.conflict(outcome.reason);
      return false;
    } catch (err) {
      this.failure(err, "Saving");
      return false;
    } finally {
      this.busy = false;
    }
  }

  /**
   * The file changed (or went away) since it was loaded, and the person has
   * changes. Nothing was written. They choose: reload the file, or keep their
   * text as a copy and then reload.
   */
  async conflict(reason: "changed" | "missing"): Promise<void> {
    if (!this.doc || !this.editor) return;
    const path = this.doc.path;
    const choice = await ask(
      reason === "changed" ? "The document changed on disk" : "The document is gone",
      reason === "changed"
        ? `Another program changed ${path} after you opened it, so your changes were not saved. Reload it, or keep your text as a copy beside it and reload.`
        : `${path} no longer exists, so your changes were not saved. You can keep your text as a copy.`,
      [
        { value: "copy", label: "Keep mine as a copy", primary: true },
        ...(reason === "changed" ? [{ value: "reload" as const, label: "Reload and lose my changes" }] : []),
        { value: "cancel", label: "Decide later" },
      ],
    );
    if (choice === "copy") {
      try {
        const copy = await this.doc.keepCopy(this.editor.text());
        this.say(`Your text was kept as ${copy}, without its review markers.`);
        await this.refreshTree();
        if (reason === "changed") await this.reloadFromDisk();
      } catch (err) {
        this.failure(err, "Keeping a copy");
      }
    } else if (choice === "reload") {
      await this.reloadFromDisk();
    } else {
      this.showBanner(`${path} changed on disk; your changes are not saved.`, { label: "Resolve", run: () => void this.conflict(reason) });
    }
  }

  async reloadFromDisk(): Promise<void> {
    if (!this.doc || !this.editor) return;
    try {
      await this.doc.reload();
    } catch (err) {
      this.failure(err, "Reloading");
      return;
    }
    this.editor.load(this.doc.text, { label: `${this.readOnly ? "Text" : "Source"} of ${this.doc.path}`, editable: !this.readOnly });
    this.links.forget();
    this.dirty = false;
    this.conflictShown = false;
    this.els.save.disabled = true;
    this.hideBanner();
    this.renderPreviewNow();
    this.say(`Reloaded ${this.doc.path}`);
    await this.documentLoaded();
  }

  // -------------------------------------------------------------------------
  // Changes made by other programs
  // -------------------------------------------------------------------------

  /** Check the open document, and whatever review features watch, for changes. */
  async poll(): Promise<void> {
    if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
    if (!this.doc || this.busy) return;
    try {
      if (await this.doc.changedOnDisk()) {
        if (!this.dirty) {
          await this.reloadFromDisk();
          this.say(`${this.doc.path} was changed by another program and has been reloaded.`);
        } else if (!this.conflictShown) {
          this.conflictShown = true;
          this.showBanner(`${this.doc.path} was changed by another program. Your changes are not saved yet.`, {
            label: "Choose what to do",
            run: () => void this.conflict("changed"),
          });
        }
        return;
      }
      await this.pollExtra();
    } catch {
      // A failed check is tried again at the next tick.
    }
  }

  /** Review features check their own files here. */
  protected async pollExtra(): Promise<void> {}
}
