// SPDX-License-Identifier: MIT
// @vitest-environment jsdom
/**
 * The recipe card in the editor: the first closed recipe fence is a card, a
 * later one stays code with a note, the host answers the card's state and
 * is handed its buttons, and the two commands that edit text do only that.
 */
import { history, undo } from "@codemirror/commands";
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { Compartment, EditorSelection, EditorState, type Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { markers } from "@micadocs/core";
import { RECIPE_READ_FIRST, RECIPE_TEMPLATE, readDocRecipe, recipeTemplate } from "@micadocs/render";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { blockHostFacet, type RecipeBlockContext, type RecipeBlockHost, type RecipeCardState } from "../../src/blocks/host.js";
import {
  RECIPE_CLOSE_LABEL,
  closeRunOnRecipe,
  computeRecipeDecorations,
  insertRecipe,
  recipeBlocks,
  recipeCaretTarget,
  recipeFences,
  recipeSourceField,
  toggleRecipeSource,
} from "../../src/blocks/recipeBlocks.js";
import { at, must } from "../support/at.js";

const FENCE = "```mica-recipe\nevery: mon\nby: 08:45\n---\nUpdate the open items.\n```";

/** A host that keeps one answer for the card and tells its listeners when the answer changes. */
function recipeHost(initial: RecipeCardState | null = null, canWrite?: boolean) {
  let answer = initial;
  const listeners = new Set<() => void>();
  const host = {
    ...(canWrite === undefined ? {} : { canWrite }),
    cardState: vi.fn((_context: RecipeBlockContext) => answer),
    act: vi.fn((_action: string, _context: RecipeBlockContext) => {}),
    subscribe: (changed: () => void) => {
      listeners.add(changed);
      return () => listeners.delete(changed);
    },
    navigate: vi.fn((_to: string) => {}),
  } satisfies RecipeBlockHost;
  return {
    host,
    listeners,
    answer(next: RecipeCardState | null) {
      answer = next;
      for (const changed of [...listeners]) changed();
    },
  };
}

const APPROVE: RecipeCardState = {
  state: "waiting",
  chip: { label: "Waiting for approval", tone: "neutral" },
  buttons: [{ action: "approve", label: "Approve", primary: true, needsWholeText: true, busyLabel: "Approving…" }],
};

function stateFor(doc: string, selection = 0, extensions: Extension[] = []) {
  const state = EditorState.create({
    doc,
    selection: EditorSelection.cursor(selection),
    extensions: [markdown({ base: markdownLanguage }), recipeBlocks(), ...extensions],
  });
  ensureSyntaxTree(state, state.doc.length, 5000);
  return state;
}

function decorations(state: EditorState) {
  const out: Array<{ from: number; to: number; kind: string }> = [];
  computeRecipeDecorations(state).between(0, state.doc.length, (from, to, deco) => {
    const widget = deco.spec.widget as { kind?: string } | undefined;
    if (widget) {
      out.push({ from, to, kind: widget.kind ?? "note" });
    }
  });
  return out;
}

const views: EditorView[] = [];

function mount(doc: string, options: { host?: RecipeBlockHost; cursor?: number; extensions?: Extension[] } = {}): EditorView {
  const parent = document.createElement("div");
  document.body.appendChild(parent);
  const state = EditorState.create({
    doc,
    selection: EditorSelection.cursor(options.cursor ?? doc.length),
    extensions: [markdown({ base: markdownLanguage }), recipeBlocks(options.host ? { recipes: options.host } : undefined), ...(options.extensions ?? [])],
  });
  ensureSyntaxTree(state, state.doc.length, 5000);
  const view = new EditorView({ state, parent });
  views.push(view);
  return view;
}

const button = (view: EditorView, action: string) => view.dom.querySelector<HTMLButtonElement>(`button[data-action="${action}"]`);
const card = (view: EditorView) => must(view.dom.querySelector<HTMLElement>(".mica-recipe-card"), "the card");

afterEach(() => {
  for (const view of views.splice(0)) {
    view.destroy();
    view.dom.parentElement?.remove();
  }
  vi.restoreAllMocks();
});

describe("recipe fences in the editor", () => {
  it("draws the first closed recipe fence as a card over its whole lines", () => {
    const doc = `${FENCE}\n\n# Plan\n`;
    expect(decorations(stateFor(doc, doc.length))).toEqual([{ from: 0, to: FENCE.length, kind: "block" }]);
  });

  it("reads the block as it stands: a pending suggestion inside it reads as rejected", () => {
    const token = "abcdef1234";
    const suggested = `${markers.openMarker("s+", token)} everything${markers.closeMarker("s", token)}`;
    const doc = `\`\`\`mica-recipe\nevery: mon\nby: 08:45\n---\nUpdate${suggested}.\n\`\`\`\n`;
    expect(recipeFences(stateFor(doc))[0]?.current).toBe("every: mon\nby: 08:45\n---\nUpdate.");
  });

  it("a second recipe fence stays code, with a note under it", () => {
    const doc = `${FENCE}\n\nText\n\n${FENCE}\n`;
    const second = doc.lastIndexOf("```mica-recipe");
    const found = decorations(stateFor(doc, doc.indexOf("Text")));
    expect(found).toHaveLength(2);
    expect(found[1]).toMatchObject({ kind: "note", from: second + FENCE.length });
  });

  it("an unclosed fence, another language and a quoted fence inside a longer fence are not cards", () => {
    expect(decorations(stateFor("```mica-recipe\nevery: mon\n"))).toEqual([]);
    expect(decorations(stateFor("```mica-recipes\nx\n```\n"))).toEqual([]);
    expect(decorations(stateFor(`\`\`\`\`markdown\n${FENCE}\n\`\`\`\`\n`))).toEqual([]);
  });

  it("a recipe fence inside a list item or a quote is not the document's recipe, as the format has it", () => {
    const inList = "- ```mica-recipe\n  every: mon\n  by: 08:45\n  ---\n  Update the open items.\n  ```\n\nAfter";
    const inQuote = "> ```mica-recipe\n> every: mon\n> by: 08:45\n> ---\n> Update the open items.\n> ```\n\nAfter";
    for (const doc of [inList, inQuote]) {
      expect(decorations(stateFor(doc, doc.length))).toEqual([]);
      expect(readDocRecipe(doc).recipe).toBeNull();
    }
    // One below it that sits in the document is the recipe, and is the card.
    const both = `${inList}\n\n${FENCE}\n\nEnd`;
    expect(decorations(stateFor(both, both.length))).toEqual([{ from: both.indexOf(FENCE), to: both.indexOf(FENCE) + FENCE.length, kind: "block" }]);
    expect(readDocRecipe(both).blocks).toBe(1);
  });

  it("Edit recipe shows the source with the card under it, and follows the fence as text moves", () => {
    let state = stateFor(`Intro\n\n${FENCE}\n`);
    const from = state.doc.toString().indexOf("```mica-recipe");
    state = state.update({ effects: toggleRecipeSource.of(from) }).state;
    expect(decorations(state).map((item) => item.kind)).toEqual(["preview"]);
    state = state.update({ changes: { from: 0, insert: "More\n\n" } }).state;
    ensureSyntaxTree(state, state.doc.length, 5000);
    expect(state.field(recipeSourceField)).toEqual([state.doc.toString().indexOf("```mica-recipe")]);
  });

  it("the caret inside the block shows its source", () => {
    const doc = `${FENCE}\n\nAfter`;
    expect(decorations(stateFor(doc, doc.indexOf("Update"))).map((item) => item.kind)).toEqual(["preview"]);
  });
});

describe("the card with no host", () => {
  it("is the read-only card: what the block says, and no button but the editor's own", () => {
    const view = mount(`${FENCE}\n\n# Plan\n`);
    const root = card(view);
    expect(root.dataset.recipeState).toBe("ready");
    expect(root.querySelector(".mica-recipe-card__title")?.textContent).toMatch(/Monday/);
    expect(root.querySelector(".mica-recipe-card__instructions-text")?.textContent).toBe("Update the open items.");
    expect(root.querySelector(".mica-recipe-card__chip")).toBeNull();
    expect(Array.from(root.querySelectorAll("button")).map((node) => node.dataset.action)).toEqual(["edit"]);
  });

  it("has no button at all in a read-only editor", () => {
    const view = mount(`${FENCE}\n\n# Plan\n`, { extensions: [EditorState.readOnly.of(true)] });
    expect(card(view).querySelectorAll("button")).toHaveLength(0);
  });

  it("says why a block that cannot run cannot", () => {
    const view = mount("```mica-recipe\nevery: someday\nby: 08:45\n---\nGo.\n```\n\n# Plan\n");
    expect(card(view).dataset.recipeState).toBe("invalid");
    expect(card(view).querySelector(".mica-recipe-card__notice--warning")?.textContent).toMatch(/"every" must be/);
  });
});

describe("the card with a host", () => {
  it("draws what the host answers, and tells the host which block it is drawing", () => {
    const { host } = recipeHost({ ...APPROVE, owner: "Run by Priya Raman", meta: [{ text: "Last ran yesterday" }] });
    const doc = `${FENCE}\n\n# Plan\n`;
    const view = mount(doc, { host });
    const root = card(view);
    expect(root.dataset.recipeState).toBe("waiting");
    expect(root.querySelector(".mica-recipe-card__chip")?.textContent).toBe("Waiting for approval");
    expect(root.querySelector(".mica-recipe-card__owner")?.textContent).toBe("Run by Priya Raman");
    expect(root.querySelector(".mica-recipe-card__meta")?.textContent).toBe("Last ran yesterday");
    expect(Array.from(root.querySelectorAll("button")).map((node) => node.dataset.action)).toEqual(["approve", "edit"]);
    const context = at(at(host.cardState.mock.calls, 0), 0);
    expect(context.doc.toString()).toBe(doc);
    expect(context.block).toBe("every: mon\nby: 08:45\n---\nUpdate the open items.");
    expect(context.recipe).toMatchObject({ ok: true, instructions: "Update the open items." });
    expect(context.canWrite).toBe(true);
  });

  it("hands the host each of its buttons that is pressed, and keeps its own", () => {
    const { host } = recipeHost(APPROVE);
    const view = mount(`${FENCE}\n\n# Plan\n`, { host });
    must(button(view, "approve"), "Approve").click();
    expect(host.act).toHaveBeenCalledTimes(1);
    expect(at(host.act.mock.calls, 0)[0]).toBe("approve");
    expect(at(host.act.mock.calls, 0)[1]).toMatchObject({ block: "every: mon\nby: 08:45\n---\nUpdate the open items.", canWrite: true });
    must(button(view, "edit"), "Edit recipe").click();
    expect(host.act).toHaveBeenCalledTimes(1);
    expect(view.state.doc.toString()).toBe(`${FENCE}\n\n# Plan\n`);
  });

  it("leaves out a host button that takes one of the card's own names", () => {
    const { host } = recipeHost({ buttons: [{ action: "edit", label: "Rewrite" }, { action: "close", label: "Shut" }, { action: "pause", label: "Pause" }] });
    const view = mount(`${FENCE}\n\n# Plan\n`, { host });
    expect(Array.from(card(view).querySelectorAll("button")).map((node) => node.textContent)).toEqual(["Pause", "Edit recipe"]);
  });

  it("shows the action in flight and holds every button while it runs", () => {
    const { host, answer } = recipeHost(APPROVE);
    const view = mount(`${FENCE}\n\n# Plan\n`, { host });
    answer({ ...APPROVE, busy: "approve" });
    expect(button(view, "approve")?.textContent).toBe("Approving…");
    expect(Array.from(card(view).querySelectorAll("button")).every((node) => node.disabled)).toBe(true);
  });

  it("asks the editor to measure again when the card is drawn again at a new size", () => {
    const { host, answer } = recipeHost(null);
    const view = mount(`${FENCE}\n\n# Plan\n`, { host });
    expect(button(view, "approve")).toBeNull();
    // The heights must be read again, not only laid out again: the card asks for a content measure as it redraws.
    const viewState = (view as unknown as { viewState: { mustMeasureContent: unknown } }).viewState;
    const asked: unknown[] = [];
    vi.spyOn(view, "requestMeasure").mockImplementation(() => {
      if (button(view, "approve")) {
        asked.push(viewState.mustMeasureContent);
      }
    });
    answer(APPROVE);
    expect(button(view, "approve")).not.toBeNull();
    expect(asked).toContain(true);
  });

  it("a block past five lines waits for Show more before a button that needs the whole text, and an edit cuts it again", () => {
    const long = "```mica-recipe\nevery: day\nby: 08:00\n---\nOne.\nTwo.\nThree.\nFour.\nFive.\nSix.\n```";
    const { host } = recipeHost({ ...APPROVE, buttons: [...(APPROVE.buttons ?? []), { action: "pause", label: "Pause" }] });
    const view = mount(`${long}\n\n# Plan\n`, { host });
    const toggle = () => view.dom.querySelector<HTMLButtonElement>(".mica-recipe-card__more");
    expect(button(view, "approve")?.disabled).toBe(true);
    expect(card(view).textContent).toContain(RECIPE_READ_FIRST);
    // A button that commits to nothing never waits.
    expect(button(view, "pause")?.disabled).toBe(false);
    must(button(view, "approve"), "Approve").click();
    expect(host.act).not.toHaveBeenCalled();

    must(toggle(), "Show more").click();
    expect(button(view, "approve")?.disabled).toBe(false);
    expect(toggle()?.textContent).toBe("Show less");
    expect(card(view).textContent).not.toContain(RECIPE_READ_FIRST);

    const six = view.state.doc.toString().indexOf("Six.");
    view.dispatch({ changes: { from: six, insert: "Then " } });
    ensureSyntaxTree(view.state, view.state.doc.length, 5000);
    view.dispatch({});
    expect(view.dom.querySelector(".mica-recipe-card__instructions-text")?.textContent).toContain("Then Six.");
    expect(button(view, "approve")?.disabled).toBe(true);
    expect(toggle()?.textContent).toBe("Show more");
  });

  it("with the raw block open beside the card, the whole text counts as read", () => {
    const long = "```mica-recipe\nevery: day\nby: 08:00\n---\nOne.\nTwo.\nThree.\nFour.\nFive.\nSix.\n```";
    const { host } = recipeHost(APPROVE);
    const view = mount(`${long}\n\n# Plan\n`, { host });
    expect(button(view, "approve")?.disabled).toBe(true);
    must(button(view, "edit"), "Edit recipe").click();
    expect(view.dom.querySelector(".cm-recipe-block--preview")).not.toBeNull();
    expect(button(view, "approve")?.disabled).toBe(false);
  });

  it("never lets a block that does not parse be approved, read or not", () => {
    const { host } = recipeHost(APPROVE);
    const view = mount("```mica-recipe\nevery: someday\nby: 08:45\n---\nGo.\n```\n\n# Plan\n", { host });
    expect(button(view, "approve")?.disabled).toBe(true);
  });

  it("Edit recipe opens the source with the caret in it, and Done editing closes it and moves the caret out", () => {
    const doc = `${FENCE}\n\n# Plan\n`;
    const view = mount(doc);
    must(button(view, "edit"), "Edit recipe").click();
    expect(view.state.field(recipeSourceField)).toEqual([0]);
    expect(view.state.selection.main.head).toBe(doc.indexOf("every: mon") + "every: mon".length);
    expect(view.dom.querySelector(".cm-recipe-block--preview")).not.toBeNull();
    expect(button(view, "edit")?.textContent).toBe("Done editing");
    must(button(view, "edit"), "Done editing").click();
    expect(view.state.field(recipeSourceField)).toEqual([]);
    expect(view.state.selection.main.head).toBe(FENCE.length + 1);
    expect(view.dom.querySelector(".cm-recipe-block--block")).not.toBeNull();
    expect(view.state.doc.toString()).toBe(doc);
  });

  it("gives a person who may not change the document the host's buttons and none of its own", () => {
    const { host } = recipeHost({ buttons: [{ action: "follow", label: "Follow" }] }, false);
    const view = mount(`${FENCE}\n\n# Plan\n`, { host });
    expect(Array.from(card(view).querySelectorAll("button")).map((node) => node.dataset.action)).toEqual(["follow"]);
    expect(at(at(host.cardState.mock.calls, 0), 0).canWrite).toBe(false);
  });

  it("sends a link on the card to the host, and nowhere without one", () => {
    const linked: RecipeCardState = { notices: [{ text: "Not checked in.", link: { label: "Set it up", to: "/settings/runs" } }] };
    const { host } = recipeHost(linked);
    const view = mount(`${FENCE}\n\n# Plan\n`, { host });
    const link = must(card(view).querySelector<HTMLAnchorElement>("a.mica-recipe-card__link"), "the link");
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    link.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
    expect(host.navigate).toHaveBeenCalledWith("/settings/runs");

    const silent = mount(`${FENCE}\n\n# Plan\n`, { host: { cardState: () => linked } });
    const second = new MouseEvent("click", { bubbles: true, cancelable: true });
    must(card(silent).querySelector<HTMLAnchorElement>("a.mica-recipe-card__link"), "the link").dispatchEvent(second);
    expect(second.defaultPrevented).toBe(true);
  });

  it("stops listening to the host when the card goes away", () => {
    const { host, listeners } = recipeHost(APPROVE);
    const view = mount(`${FENCE}\n\n# Plan\n`, { host });
    expect(listeners.size).toBe(1);
    views.splice(views.indexOf(view), 1);
    view.destroy();
    expect(listeners.size).toBe(0);
  });

  it("follows a host that is replaced, and an editor that becomes read-only", () => {
    const first = recipeHost(APPROVE);
    const second = recipeHost({ buttons: [{ action: "pause", label: "Pause" }] });
    const hostSlot = new Compartment();
    const lock = new Compartment();
    const view = mount(`${FENCE}\n\n# Plan\n`, { extensions: [hostSlot.of(blockHostFacet.of({ recipes: first.host })), lock.of(EditorState.readOnly.of(false))] });
    const actions = () => Array.from(card(view).querySelectorAll("button")).map((node) => node.dataset.action);
    expect(actions()).toEqual(["approve", "edit"]);
    view.dispatch({ effects: hostSlot.reconfigure(blockHostFacet.of({ recipes: second.host })) });
    expect(actions()).toEqual(["pause", "edit"]);
    expect(first.listeners.size).toBe(0);
    expect(second.listeners.size).toBe(1);
    view.dispatch({ effects: lock.reconfigure(EditorState.readOnly.of(true)) });
    expect(actions()).toEqual(["pause"]);
  });
});

describe("a card that goes away", () => {
  /** Stands for the browser's observer of an element's size, which the test page lacks. One is live from `observe` to `disconnect`. */
  class Watcher {
    static live = new Map<Watcher, Element>();
    observe(target: Element): void {
      Watcher.live.set(this, target);
    }
    unobserve(): void {}
    disconnect(): void {
      Watcher.live.delete(this);
    }
  }
  /** The live observers that watch a card's text. The editor itself watches its own elements with others. */
  const watching = () => [...Watcher.live.values()].filter((target) => target.classList.contains("mica-recipe-card__instructions-text")).length;
  // Past five lines the card's text is cut, and the card watches its height.
  const long = "```mica-recipe\nevery: day\nby: 08:00\n---\nOne.\nTwo.\nThree.\nFour.\nFive.\nSix.\n```";

  beforeEach(() => {
    Watcher.live.clear();
    vi.stubGlobal("ResizeObserver", Watcher);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("leaves no observer and no listener behind when the editor is destroyed", () => {
    const { host, listeners } = recipeHost(APPROVE);
    const view = mount(`${long}\n\n# Plan\n`, { host });
    expect(watching()).toBe(1);
    expect(listeners.size).toBe(1);
    views.splice(views.indexOf(view), 1);
    view.destroy();
    view.dom.parentElement?.remove();
    expect(watching()).toBe(0);
    expect(Watcher.live.size).toBe(0);
    expect(listeners.size).toBe(0);
  });

  it("leaves none behind when its block is deleted", () => {
    const { host, listeners } = recipeHost(APPROVE);
    const view = mount(`${long}\n\n# Plan\n`, { host });
    expect(watching()).toBe(1);
    view.dispatch({ changes: { from: 0, to: long.length } });
    ensureSyntaxTree(view.state, view.state.doc.length, 5000);
    view.dispatch({});
    expect(view.dom.querySelector(".mica-recipe-card")).toBeNull();
    expect(watching()).toBe(0);
    expect(listeners.size).toBe(0);
  });

  it("keeps one observer, not one for each time the card is drawn", () => {
    const { host, answer } = recipeHost(APPROVE);
    mount(`${long}\n\n# Plan\n`, { host });
    answer({ ...APPROVE, owner: "Run by Priya Raman" });
    answer(APPROVE);
    expect(watching()).toBe(1);
  });
});

describe("adding a recipe", () => {
  it("puts the template at the top of the document", () => {
    const view = mount("# Plan\n", { cursor: 0 });
    expect(insertRecipe(view, true)).toBe("inserted");
    expect(view.state.doc.toString()).toBe(`${RECIPE_TEMPLATE}\n# Plan\n`);
  });

  it("with the folder choice, writes scope: folder into the block, which parses as a folder recipe", () => {
    const view = mount("# Plan\n", { cursor: 0 });
    expect(insertRecipe(view, true, { folder: true })).toBe("inserted");
    const text = view.state.doc.toString();
    expect(text).toBe(`${recipeTemplate({ folder: true })}\n# Plan\n`);
    expect(text).toContain("by: 08:45\nscope: folder\n---");
    expect(readDocRecipe(text).recipe).toMatchObject({ ok: true, recipe: { scope: "folder" } });
  });

  it("writes the suggest and notify choices into the block", () => {
    const view = mount("# Plan\n", { cursor: 0 });
    expect(insertRecipe(view, true, { suggest: true, notify: ["me", "ines@example.com"] })).toBe("inserted");
    expect(readDocRecipe(view.state.doc.toString()).recipe).toMatchObject({ ok: true, recipe: { changes: "suggest", notify: ["me", "ines@example.com"] } });
  });

  it("is refused without write access or in a read-only editor", () => {
    const view = mount("# Plan\n", { cursor: 0 });
    expect(insertRecipe(view, false)).toBe("refused");
    expect(view.state.doc.toString()).toBe("# Plan\n");
    const locked = mount("# Plan\n", { cursor: 0, extensions: [EditorState.readOnly.of(true)] });
    expect(insertRecipe(locked, true)).toBe("refused");
    expect(locked.state.doc.toString()).toBe("# Plan\n");
  });

  it("then offers the card's main button: it takes focus once the host has answered with one", () => {
    const { host, answer } = recipeHost(null);
    const view = mount("# Plan\n", { host, cursor: 0 });
    expect(insertRecipe(view, true)).toBe("inserted");
    ensureSyntaxTree(view.state, view.state.doc.length, 5000);
    view.dispatch({});
    expect(document.activeElement?.getAttribute("data-action")).not.toBe("approve");
    answer(APPROVE);
    expect(document.activeElement?.getAttribute("data-action")).toBe("approve");
    // Only once: a later answer does not take focus back.
    view.contentDOM.focus();
    answer({ ...APPROVE, owner: "Run by Priya Raman" });
    expect(document.activeElement?.getAttribute("data-action")).not.toBe("approve");
  });

  it("no longer offers the focus once the person has typed on: a button that took it would be pressed by their next key", () => {
    const { host, answer } = recipeHost(null);
    const view = mount("# Plan\n", { host, cursor: 0 });
    expect(insertRecipe(view, true)).toBe("inserted");
    ensureSyntaxTree(view.state, view.state.doc.length, 5000);
    view.dispatch({});
    view.contentDOM.focus();
    const end = view.state.doc.length;
    view.dispatch({ changes: { from: end, insert: "More of the plan." }, selection: { anchor: end + 17 }, userEvent: "input.type" });
    answer(APPROVE);
    expect(button(view, "approve")).not.toBeNull();
    expect(document.activeElement?.getAttribute("data-action")).not.toBe("approve");
    // Nor on any later answer.
    answer({ ...APPROVE, owner: "Run by Priya Raman" });
    expect(document.activeElement?.getAttribute("data-action")).not.toBe("approve");
  });

  it("no longer offers the focus once the person has moved the selection", () => {
    const { host, answer } = recipeHost(null);
    const view = mount("# Plan\n", { host, cursor: 0 });
    expect(insertRecipe(view, true)).toBe("inserted");
    ensureSyntaxTree(view.state, view.state.doc.length, 5000);
    view.dispatch({ selection: { anchor: view.state.doc.length } });
    answer(APPROVE);
    expect(button(view, "approve")).not.toBeNull();
    expect(document.activeElement?.getAttribute("data-action")).not.toBe("approve");
  });

  it("a document that already has a recipe keeps it", () => {
    const view = mount(`# Plan\n\n${FENCE}\n`, { cursor: 0 });
    expect(insertRecipe(view, true)).toBe("exists");
    expect(view.state.doc.toString()).toBe(`# Plan\n\n${FENCE}\n`);
  });

  it("a recipe with no closing fence yet is the document's recipe too, and no second block is put above it", () => {
    const doc = "# Plan\n\n```mica-recipe\nevery: mon\nby: 08:45\n---\nUpdate the open items.\n";
    expect(readDocRecipe(doc).blocks).toBe(1);
    const view = mount(doc, { cursor: 0 });
    expect(recipeFences(view.state)).toEqual([]);
    expect(insertRecipe(view, true)).toBe("exists");
    expect(view.state.doc.toString()).toBe(doc);
  });

  it("finds a recipe the syntax tree has not reached yet", () => {
    const doc = `${Array.from({ length: 4000 }, (_, i) => `Paragraph ${i} of a long document.\n`).join("\n")}\n${FENCE}\n`;
    const parent = document.createElement("div");
    document.body.appendChild(parent);
    const view = new EditorView({ parent, state: EditorState.create({ doc, extensions: [markdown({ base: markdownLanguage }), recipeBlocks()] }) });
    views.push(view);
    // The tree stops short of the recipe, so a search of the tree alone finds none.
    expect(syntaxTree(view.state).length).toBeLessThan(doc.indexOf("```mica-recipe"));
    expect(recipeFences(view.state)).toEqual([]);
    expect(insertRecipe(view, true)).toBe("exists");
    expect(view.state.doc.toString()).toBe(doc);
  });
});

describe("recipeCaretTarget: where to put the caret to edit the recipe", () => {
  const rows = Array.from({ length: 120 }, (_, i) => `| ${i} | a row of the document's own table, read as instructions |`);

  it("the stray --- line of a block that runs on", () => {
    const doc = ["# Doc", "```mica-recipe", "every: mon", "by: 08:45", "---", "Check it.", "---", ...rows, "```", "After."].join("\n");
    const state = stateFor(doc);
    const target = recipeCaretTarget(state);
    expect(target).toBe(state.doc.line(7).from);
    expect(state.doc.lineAt(target ?? 0).text).toBe("---");
  });

  it("the opening fence for any other refused block, and for an unclosed one", () => {
    const refused = "# Doc\n```mica-recipe\nevery: someday\nby: 08:45\n---\nGo.\n```\n";
    expect(recipeCaretTarget(stateFor(refused))).toBe(refused.indexOf("```mica-recipe"));
    const unclosed = "# Doc\n```mica-recipe\nevery: mon\nby: 08:45\n---\nGo.\n";
    expect(recipeCaretTarget(stateFor(unclosed))).toBe(unclosed.indexOf("```mica-recipe"));
  });

  it("null without a recipe block", () => {
    expect(recipeCaretTarget(stateFor("# Doc\n\n---\n"))).toBeNull();
  });
});

describe("closeRunOnRecipe: the repair, as one ordinary edit", () => {
  const rows = Array.from({ length: 120 }, (_, i) => `| ${i} | a row of the document's own table, read as instructions |`);
  const DOC = ["# Doc", "```mica-recipe", "every: mon", "by: 08:45", "---", "Check the tracker.", "---", "", ...rows, "```text", "A prompt.", "```", "After."].join("\n");

  it("writes the stray --- again as the opener's fence, leaving a block that parses, and undoes in one step", () => {
    const view = mount(DOC, { cursor: 0, extensions: [history()] });
    expect(readDocRecipe(DOC).recipe?.ok).toBe(false);
    expect(closeRunOnRecipe(view)).toBe(true);
    const after = view.state.doc.toString();
    expect(after.split("\n")[6]).toBe("```");
    expect(readDocRecipe(after).recipe).toMatchObject({ ok: true, instructions: "Check the tracker." });
    // The rest of the document is the document again, untouched.
    expect(after.endsWith(["", ...rows, "```text", "A prompt.", "```", "After."].join("\n"))).toBe(true);
    expect(view.state.selection.main.head).toBe(view.state.doc.line(7).to);

    expect(undo(view)).toBe(true);
    expect(view.state.doc.toString()).toBe(DOC);
  });

  it("is typed input, so an editor that treats typing specially sees it as typing", () => {
    const events: (string | undefined)[] = [];
    const view = mount(DOC, { cursor: 0, extensions: [EditorState.transactionExtender.of((tr) => (tr.docChanged && events.push(tr.isUserEvent("input.type") ? "input.type" : undefined), null))] });
    expect(closeRunOnRecipe(view, { scroll: false })).toBe(true);
    expect(events).toEqual(["input.type"]);
  });

  it("matches a longer or tilde opener", () => {
    const tilde = DOC.replace("```mica-recipe", "~~~~mica-recipe").replace("```text", "~~~~text").replace(/\n```\nAfter/, "\n~~~~\nAfter");
    const view = mount(tilde, { cursor: 0 });
    expect(closeRunOnRecipe(view)).toBe(true);
    expect(view.state.doc.toString().split("\n")[6]).toBe("~~~~");
  });

  it("changes nothing read-only, or with no such line", () => {
    const readOnly = mount(DOC, { cursor: 0, extensions: [EditorState.readOnly.of(true)] });
    expect(closeRunOnRecipe(readOnly)).toBe(false);
    expect(readOnly.state.doc.toString()).toBe(DOC);
    const valid = "```mica-recipe\nevery: mon\nby: 08:45\n---\nGo.\n---\nMore.\n```\n";
    const ok = mount(valid, { cursor: 0 });
    expect(closeRunOnRecipe(ok)).toBe(false);
    expect(ok.state.doc.toString()).toBe(valid);
  });

  it("is offered on the card of a block that runs on, to a person who may write, and one press repairs it", () => {
    // The table's rows make the block too long to run, which is what a block that runs on usually looks like.
    const doc = ["```mica-recipe", "every: mon", "by: 08:45", "---", "Check the tracker.", "---", "", ...rows, "```text", "A prompt.", "```", "After."].join("\n");
    const locked = mount(doc, { extensions: [EditorState.readOnly.of(true)] });
    expect(button(locked, "close")).toBeNull();
    const denied = mount(doc, { host: { canWrite: false } });
    expect(button(denied, "close")).toBeNull();

    const view = mount(doc);
    const close = must(button(view, "close"), "Close the recipe here");
    expect(close.textContent).toBe(RECIPE_CLOSE_LABEL);
    close.click();
    const after = view.state.doc.toString();
    expect(after.split("\n")[5]).toBe("```");
    expect(readDocRecipe(after).recipe).toMatchObject({ ok: true, instructions: "Check the tracker." });
  });

  it("is not offered for a block refused for any other reason", () => {
    const view = mount("```mica-recipe\nevery: someday\nby: 08:45\n---\nGo.\n```\n\n# Plan\n");
    expect(button(view, "close")).toBeNull();
  });
});
