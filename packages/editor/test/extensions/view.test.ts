// SPDX-License-Identifier: MIT
// @vitest-environment jsdom
/** The extensions mounted in a real view: their key bindings, input handling and decorations. */
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { EditorSelection, EditorState, type Extension } from "@codemirror/state";
import { EditorView, runScopeHandlers } from "@codemirror/view";
import { afterEach, describe, expect, it, vi } from "vitest";
import { codeBlockEdgesExtension } from "../../src/extensions/codeBlockEdges.js";
import { commentShortcutExtension } from "../../src/extensions/commentShortcut.js";
import { selectBlockExtension } from "../../src/extensions/selectBlock.js";
import { textPatternsPlugin } from "../../src/extensions/textPatterns.js";

const views: EditorView[] = [];

function mount(doc: string, extensions: Extension, cursor = doc.length): EditorView {
  const parent = document.createElement("div");
  document.body.appendChild(parent);
  const state = EditorState.create({ doc, selection: EditorSelection.cursor(cursor), extensions: [markdown({ base: markdownLanguage }), extensions] });
  const view = new EditorView({ parent, state });
  views.push(view);
  return view;
}

afterEach(() => {
  for (const view of views.splice(0)) {
    view.destroy();
    view.dom.parentElement?.remove();
  }
});

/** Send a key to the view's key bindings. Returns whether one handled it. */
function press(view: EditorView, init: KeyboardEventInit): boolean {
  return runScopeHandlers(view, new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }), "editor");
}

/** Type `text` at the cursor the way the editor does: input handlers first, then a plain insertion. */
function type(view: EditorView, text: string): void {
  const { from, to } = view.state.selection.main;
  const insert = () => view.state.update({ changes: { from, to, insert: text }, selection: { anchor: from + text.length }, userEvent: "input.type" });
  if (!view.state.facet(EditorView.inputHandler).some((handler) => handler(view, from, to, text, insert))) {
    view.dispatch(insert());
  }
}

describe("commentShortcutExtension", () => {
  it("calls back on Ctrl-Alt-m, with the editor the key was pressed in, and says the key was handled", () => {
    const onComment = vi.fn();
    const view = mount("Text", commentShortcutExtension(onComment));
    expect(press(view, { key: "m", code: "KeyM", keyCode: 77, ctrlKey: true, altKey: true })).toBe(true);
    expect(onComment).toHaveBeenCalledTimes(1);
    expect(onComment).toHaveBeenCalledWith(view);
  });

  it("finds the key where Alt changes the character typed", () => {
    const onComment = vi.fn();
    const view = mount("Text", commentShortcutExtension(onComment));
    expect(press(view, { key: "µ", code: "KeyM", keyCode: 77, ctrlKey: true, altKey: true })).toBe(true);
    expect(onComment).toHaveBeenCalledTimes(1);
  });

  it("leaves other chords alone", () => {
    const onComment = vi.fn();
    const view = mount("Text", commentShortcutExtension(onComment));
    expect(press(view, { key: "m", code: "KeyM", keyCode: 77, ctrlKey: true })).toBe(false);
    expect(press(view, { key: "m", code: "KeyM", keyCode: 77, altKey: true })).toBe(false);
    expect(press(view, { key: "n", code: "KeyN", keyCode: 78, ctrlKey: true, altKey: true })).toBe(false);
    expect(onComment).not.toHaveBeenCalled();
  });
});

describe("selectBlockExtension", () => {
  it("selects the block on the first Ctrl-a and the document on the second", () => {
    const doc = "First paragraph.\n\nSecond paragraph.";
    const view = mount(doc, selectBlockExtension, 20);
    expect(press(view, { key: "a", code: "KeyA", keyCode: 65, ctrlKey: true })).toBe(true);
    expect([view.state.selection.main.from, view.state.selection.main.to]).toEqual([18, 35]);
    expect(press(view, { key: "a", code: "KeyA", keyCode: 65, ctrlKey: true })).toBe(true);
    expect([view.state.selection.main.from, view.state.selection.main.to]).toEqual([0, doc.length]);
  });
});

describe("codeBlockEdgesExtension", () => {
  it("sends text typed after a closing fence below the block", () => {
    const view = mount("```js\ncode\n```", codeBlockEdgesExtension);
    type(view, "X");
    expect(view.state.doc.toString()).toBe("```js\ncode\n```\nX");
  });

  it("closes a fence on its third backtick", () => {
    const view = mount("``", codeBlockEdgesExtension);
    type(view, "`");
    expect(view.state.doc.toString()).toBe("```\n\n```");
    expect(view.state.selection.main.head).toBe(4);
  });

  it("leaves ordinary typing to the editor", () => {
    const view = mount("Text", codeBlockEdgesExtension);
    type(view, "!");
    expect(view.state.doc.toString()).toBe("Text!");
  });

  it("closes a newly typed opening fence on Return", () => {
    const view = mount("```js", codeBlockEdgesExtension);
    expect(press(view, { key: "Enter", code: "Enter", keyCode: 13 })).toBe(true);
    expect(view.state.doc.toString()).toBe("```js\n\n```");
  });

  it("closes a fence opened in a list item or a quote inside it, so code typed next is in the block", () => {
    const item = mount("- ```js", codeBlockEdgesExtension);
    expect(press(item, { key: "Enter", code: "Enter", keyCode: 13 })).toBe(true);
    type(item, "code");
    expect(item.state.doc.toString()).toBe("- ```js\n  code\n  ```");
    const quote = mount("> ```", codeBlockEdgesExtension);
    expect(press(quote, { key: "Enter", code: "Enter", keyCode: 13 })).toBe(true);
    type(quote, "code");
    expect(quote.state.doc.toString()).toBe("> ```\n> code\n> ```");
  });

  it("closes an unclosed last block on Return from its blank last line", () => {
    const view = mount("```js\ncode\n", codeBlockEdgesExtension);
    expect(press(view, { key: "Enter", code: "Enter", keyCode: 13 })).toBe(true);
    expect(view.state.doc.toString()).toBe("```js\ncode\n```\n");
  });

  it("passes Return on where no rule applies", () => {
    const view = mount("```js\ncode\n```", codeBlockEdgesExtension, 8);
    expect(press(view, { key: "Enter", code: "Enter", keyCode: 13 })).toBe(false);
    expect(view.state.doc.toString()).toBe("```js\ncode\n```");
  });
});

describe("textPatternsPlugin", () => {
  const classes = (view: EditorView): string[] => {
    const found: string[] = [];
    view.plugin(textPatternsPlugin)?.decorations.between(0, view.state.doc.length, (_from, _to, deco) => {
      found.push((deco.spec as { class?: string }).class ?? "hidden");
    });
    return found;
  };

  it("decorates what is on screen and follows the selection", () => {
    const view = mount("Some ==marked== text", textPatternsPlugin, 0);
    expect(classes(view)).toEqual(["hidden", "cm-live-highlight", "hidden"]);
    view.dispatch({ selection: { anchor: 9 } });
    expect(classes(view)).toEqual(["cm-live-mark", "cm-live-highlight", "cm-live-mark"]);
  });

  it("follows the document", () => {
    const view = mount("plain", textPatternsPlugin, 0);
    expect(classes(view)).toEqual([]);
    view.dispatch({ changes: { from: 5, insert: " %%note%%" } });
    expect(classes(view)).toEqual(["cm-live-comment-mark", "cm-live-comment", "cm-live-comment-mark"]);
  });
});
