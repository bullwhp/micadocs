// SPDX-License-Identifier: MIT
// @vitest-environment jsdom
/** The link editor: what it works on, the change it makes, and its tooltip in a mounted view. */
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { EditorSelection, EditorState, type SelectionRange } from "@codemirror/state";
import { EditorView, runScopeHandlers } from "@codemirror/view";
import { afterEach, describe, expect, it } from "vitest";
import { buildLinkTransaction, computeLinkEditorState, linkEditorExtension, openLinkEditor } from "../../src/extensions/linkEditor.js";
import { must } from "../support/at.js";
import "../support/layout.js";

function stateFor(doc: string, selection: SelectionRange): EditorState {
  return EditorState.create({ doc, selection, extensions: [markdown({ base: markdownLanguage })] });
}

describe("computeLinkEditorState", () => {
  it("is a new link at the cursor when nothing is selected and no link is around it", () => {
    const state = stateFor("hello world", EditorSelection.cursor(0));
    expect(computeLinkEditorState(state)).toEqual({ kind: "insert", textFrom: 0, textTo: 0, initialUrl: "" });
  });

  it("is a new link over the selection", () => {
    const state = stateFor("click here", EditorSelection.range(0, 10));
    expect(computeLinkEditorState(state)).toEqual({ kind: "insert", textFrom: 0, textTo: 10, initialUrl: "" });
  });

  it("is an edit of the link the cursor is inside", () => {
    const state = stateFor("[hello](http://old.example) tail", EditorSelection.cursor(3));
    expect(computeLinkEditorState(state)).toEqual({
      kind: "edit",
      linkFrom: 0,
      linkTo: 27,
      textFrom: 1,
      textTo: 6,
      urlFrom: 8,
      urlTo: 26,
      initialUrl: "http://old.example",
    });
  });

  it("is nothing for a link node with no address", () => {
    expect(computeLinkEditorState(stateFor("see [note] here", EditorSelection.cursor(6)))).toBeNull();
  });
});

describe("buildLinkTransaction", () => {
  it("makes the selected text a new link", () => {
    const state = stateFor("click here", EditorSelection.range(0, 10));
    const link = computeLinkEditorState(state)!;
    const insert = "[click here](http://example.com)";
    expect(buildLinkTransaction(state, link, "http://example.com")).toEqual({
      changes: { from: 0, to: 10, insert },
      selection: { anchor: insert.length },
    });
  });

  it("uses the address as the link's text when nothing was selected", () => {
    const state = stateFor("hello world", EditorSelection.cursor(0));
    const link = computeLinkEditorState(state)!;
    const insert = "[http://example.com](http://example.com)";
    expect(buildLinkTransaction(state, link, "http://example.com")).toEqual({
      changes: { from: 0, to: 0, insert },
      selection: { anchor: insert.length },
    });
  });

  it("does nothing for an empty address and no existing link", () => {
    const state = stateFor("hello world", EditorSelection.cursor(0));
    expect(buildLinkTransaction(state, computeLinkEditorState(state)!, "")).toBeNull();
  });

  it("replaces only the address of an existing link", () => {
    const state = stateFor("[hello](http://old.example) tail", EditorSelection.cursor(3));
    expect(buildLinkTransaction(state, computeLinkEditorState(state)!, "http://new.example")).toEqual({
      changes: { from: 8, to: 26, insert: "http://new.example" },
    });
  });

  it("does nothing when the address is left as it was", () => {
    const state = stateFor("[hello](http://old.example) tail", EditorSelection.cursor(3));
    expect(buildLinkTransaction(state, computeLinkEditorState(state)!, "http://old.example")).toBeNull();
  });

  it("removes the link and keeps its text when the address is cleared", () => {
    const state = stateFor("[hello](http://old.example) tail", EditorSelection.cursor(3));
    expect(buildLinkTransaction(state, computeLinkEditorState(state)!, "")).toEqual({
      changes: { from: 0, to: 27, insert: "hello" },
    });
  });
});

describe("the link editor's tooltip", () => {
  const views: EditorView[] = [];

  function mount(doc: string, selection: SelectionRange, readOnly = false): EditorView {
    const parent = document.createElement("div");
    document.body.appendChild(parent);
    const view = new EditorView({
      parent,
      state: EditorState.create({
        doc,
        selection,
        extensions: [markdown({ base: markdownLanguage }), linkEditorExtension, EditorState.readOnly.of(readOnly)],
      }),
    });
    views.push(view);
    return view;
  }

  afterEach(() => {
    for (const view of views.splice(0)) {
      view.destroy();
      view.dom.parentElement?.remove();
    }
  });

  const input = (): HTMLInputElement | null => document.querySelector<HTMLInputElement>(".cm-live-link-tooltip input");
  const press = (key: string): void => {
    must(input(), "the field").dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  };

  it("opens on Ctrl-k with an empty field for a new link", () => {
    const view = mount("click here", EditorSelection.range(0, 10));
    const handled = runScopeHandlers(view, new KeyboardEvent("keydown", { key: "k", code: "KeyK", keyCode: 75, ctrlKey: true, bubbles: true, cancelable: true }), "editor");
    expect(handled).toBe(true);
    expect(input()?.value).toBe("");
    expect(input()?.placeholder).toBe("Paste or type a link");
  });

  it("opens with the address of the link the cursor is in", () => {
    const view = mount("[hello](http://old.example) tail", EditorSelection.cursor(3));
    expect(openLinkEditor(view)).toBe(true);
    expect(input()?.value).toBe("http://old.example");
  });

  it("keeps the typed address on Return, trimmed, and closes", () => {
    const view = mount("click here", EditorSelection.range(0, 10));
    openLinkEditor(view);
    must(input(), "the field").value = "  https://example.com/a  ";
    press("Enter");
    expect(view.state.doc.toString()).toBe("[click here](https://example.com/a)");
    expect(input()).toBeNull();
  });

  it("changes nothing on Escape, and closes", () => {
    const view = mount("click here", EditorSelection.range(0, 10));
    openLinkEditor(view);
    must(input(), "the field").value = "https://example.com";
    press("Escape");
    expect(view.state.doc.toString()).toBe("click here");
    expect(input()).toBeNull();
  });

  it("keeps the typed address when the field loses the focus", () => {
    const view = mount("[hello](http://old.example) tail", EditorSelection.cursor(3));
    openLinkEditor(view);
    const field = must(input(), "the field");
    field.value = "http://new.example";
    field.dispatchEvent(new FocusEvent("blur"));
    expect(view.state.doc.toString()).toBe("[hello](http://new.example) tail");
    expect(input()).toBeNull();
  });

  it("writes once when Return is followed by the field's blur", () => {
    const view = mount("see ", EditorSelection.cursor(4));
    openLinkEditor(view);
    const field = must(input(), "the field");
    field.value = "https://example.com";
    press("Enter");
    field.dispatchEvent(new FocusEvent("blur"));
    expect(view.state.doc.toString()).toBe("see [https://example.com](https://example.com)");
  });

  it("writes nothing when the document changes under it and takes it away", () => {
    const view = mount("click here", EditorSelection.range(0, 10));
    openLinkEditor(view);
    const field = must(input(), "the field");
    field.value = "https://example.com";
    view.dispatch({ changes: { from: 0, insert: "Please " } });
    expect(input()).toBeNull();
    field.dispatchEvent(new FocusEvent("blur"));
    expect(view.state.doc.toString()).toBe("Please click here");
  });

  it("does not open for a link with no address, or in a read-only editor", () => {
    expect(openLinkEditor(mount("see [note] here", EditorSelection.cursor(6)))).toBe(false);
    expect(openLinkEditor(mount("click here", EditorSelection.range(0, 10), true))).toBe(false);
    expect(input()).toBeNull();
  });
});
