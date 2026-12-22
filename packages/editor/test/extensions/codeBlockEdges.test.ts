// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";
import { EditorSelection, EditorState } from "@codemirror/state";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { syntaxTree } from "@codemirror/language";
import type { SyntaxNode } from "@lezer/common";
import { computeFenceAutoClose, computeFenceExit, computeFenceLineEscape, computeFenceOnType } from "../../src/extensions/codeBlockEdges.js";

// The Markdown language is needed: every rule reads the syntax tree.
function stateFor(doc: string, at: number) {
  return EditorState.create({
    doc,
    selection: EditorSelection.cursor(at),
    extensions: [markdown({ base: markdownLanguage })],
  });
}

function apply(state: EditorState, spec: NonNullable<ReturnType<typeof computeFenceAutoClose>>) {
  return state.update(spec).state;
}

/**
 * Whether the cursor of `state` is inside a fenced code block. This is what
 * the rules are for: a document can read right while the caret is still
 * trapped in the block.
 */
function cursorInFence(state: EditorState): boolean {
  let node = syntaxTree(state).resolveInner(state.selection.main.head, -1) as SyntaxNode | null;
  while (node) {
    if (node.name === "FencedCode") {
      return true;
    }
    node = node.parent;
  }
  return false;
}

/** Every fenced block of `state`, each with whether it has its closing fence. An unclosed one runs to the end of the document. */
function fencedBlocks(state: EditorState): { closed: boolean }[] {
  const blocks: { closed: boolean }[] = [];
  syntaxTree(state).iterate({
    enter(ref) {
      if (ref.name === "FencedCode") {
        blocks.push({ closed: ref.node.getChildren("CodeMark").length === 2 });
      }
    },
  });
  return blocks;
}

describe("computeFenceLineEscape", () => {
  it("sends text typed at the end of a doc-final closing fence below the block", () => {
    const doc = "Hello\n\n```js\ncode\n```";
    const state = stateFor(doc, doc.length);
    const spec = computeFenceLineEscape(state, doc.length, doc.length, "X");
    expect(spec).not.toBeNull();
    const next = apply(state, spec!);
    expect(next.doc.toString()).toBe("Hello\n\n```js\ncode\n```\nX");
    expect(next.selection.main.head).toBe(doc.length + 2);
    expect(cursorInFence(next)).toBe(false);
  });

  it("leaves the fence intact, which typing in place would not", () => {
    // Typed in place, the line stops being a closing fence and the block takes the rest of the document.
    const doc = "Hello\n\n```js\ncode\n```";
    const broken = stateFor(doc, doc.length).update({ changes: { from: doc.length, insert: "X" } }).state;
    expect(cursorInFence(broken)).toBe(true);
  });

  it("applies to a mid-document closing fence too", () => {
    const doc = "```js\ncode\n```\nafter";
    const at = 14;
    const state = stateFor(doc, at);
    const next = apply(state, computeFenceLineEscape(state, at, at, "X")!);
    expect(next.doc.toString()).toBe("```js\ncode\n```\nX\nafter");
    expect(cursorInFence(next)).toBe(false);
  });

  it("mirrors a tilde fence the same way", () => {
    const doc = "~~~\ncode\n~~~";
    const state = stateFor(doc, doc.length);
    const next = apply(state, computeFenceLineEscape(state, doc.length, doc.length, "X")!);
    expect(next.doc.toString()).toBe("~~~\ncode\n~~~\nX");
    expect(cursorInFence(next)).toBe(false);
  });

  it("falls through for the fence character itself: ```` closes a ``` block", () => {
    const doc = "```js\ncode\n```";
    const state = stateFor(doc, doc.length);
    expect(computeFenceLineEscape(state, doc.length, doc.length, "`")).toBeNull();
  });

  it("falls through at the end of the opening fence line, which is the info string", () => {
    const doc = "```js\ncode\n```";
    const state = stateFor(doc, 5);
    expect(computeFenceLineEscape(state, 5, 5, "x")).toBeNull();
  });

  it("falls through mid-fence, where the user is editing the fence itself", () => {
    const doc = "```js\ncode\n```";
    const state = stateFor(doc, doc.length - 1);
    expect(computeFenceLineEscape(state, doc.length - 1, doc.length - 1, "X")).toBeNull();
  });

  it("falls through at the end of a code line inside the block", () => {
    const doc = "```js\ncode\n```";
    expect(computeFenceLineEscape(stateFor(doc, 10), 10, 10, "X")).toBeNull();
  });

  // A closing fence may carry trailing blanks and still close the block.
  it("escapes at the end of a fence line with a trailing space", () => {
    const doc = "```js\ncode\n``` ";
    const state = stateFor(doc, doc.length);
    const next = apply(state, computeFenceLineEscape(state, doc.length, doc.length, "X")!);
    expect(next.doc.toString()).toBe("```js\ncode\n``` \nX");
    expect(cursorInFence(next)).toBe(false);
  });

  it("escapes with the caret parked before the trailing space", () => {
    const doc = "```js\ncode\n``` ";
    const state = stateFor(doc, 14);
    const next = apply(state, computeFenceLineEscape(state, 14, 14, "X")!);
    expect(next.doc.toString()).toBe("```js\ncode\n``` \nX");
    expect(cursorInFence(next)).toBe(false);
  });

  it("treats a trailing tab the same as a space", () => {
    const doc = "```js\ncode\n```\t";
    const state = stateFor(doc, doc.length);
    const next = apply(state, computeFenceLineEscape(state, doc.length, doc.length, "X")!);
    expect(next.doc.toString()).toBe("```js\ncode\n```\t\nX");
    expect(cursorInFence(next)).toBe(false);
  });

  it("redirects a backtick once whitespace separates it from the marker", () => {
    const doc = "```js\ncode\n``` ";
    const state = stateFor(doc, doc.length);
    const next = apply(state, computeFenceLineEscape(state, doc.length, doc.length, "`")!);
    expect(next.doc.toString()).toBe("```js\ncode\n``` \n`");
    expect(cursorInFence(next)).toBe(false);
  });

  it("falls through for a replacement, a newline, and an empty insert", () => {
    const doc = "```js\ncode\n```";
    const state = stateFor(doc, doc.length);
    expect(computeFenceLineEscape(state, doc.length - 3, doc.length, "X")).toBeNull();
    expect(computeFenceLineEscape(state, doc.length, doc.length, "\n")).toBeNull();
    expect(computeFenceLineEscape(state, doc.length, doc.length, "")).toBeNull();
  });

  it("falls through outside any fenced block", () => {
    const doc = "just a paragraph";
    const state = stateFor(doc, doc.length);
    expect(computeFenceLineEscape(state, doc.length, doc.length, "X")).toBeNull();
  });

  it("takes an insert of several characters (an input method commit or a one-line paste) as a unit", () => {
    const doc = "```\ncode\n```";
    const state = stateFor(doc, doc.length);
    const next = apply(state, computeFenceLineEscape(state, doc.length, doc.length, "more text")!);
    expect(next.doc.toString()).toBe("```\ncode\n```\nmore text");
    expect(cursorInFence(next)).toBe(false);
  });
});

describe("computeFenceAutoClose", () => {
  it("closes a freshly typed trailing fence and leaves the caret inside", () => {
    const doc = "Hello\n\n```js";
    const state = stateFor(doc, doc.length);
    const next = apply(state, computeFenceAutoClose(state)!);
    expect(next.doc.toString()).toBe("Hello\n\n```js\n\n```");
    expect(next.selection.main.head).toBe(doc.length + 1);
    expect(cursorInFence(next)).toBe(true);
  });

  it("mirrors the opening fence run length rather than assuming three", () => {
    const doc = "````";
    const state = stateFor(doc, doc.length);
    const next = apply(state, computeFenceAutoClose(state)!);
    expect(next.doc.toString()).toBe("````\n\n````");
  });

  it("falls through once the block has code below the opening fence", () => {
    const doc = "```js\ncode";
    expect(computeFenceAutoClose(stateFor(doc, 5))).toBeNull();
    expect(computeFenceAutoClose(stateFor(doc, doc.length))).toBeNull();
  });

  it("falls through for an already-closed block", () => {
    const doc = "```js\ncode\n```";
    expect(computeFenceAutoClose(stateFor(doc, 5))).toBeNull();
  });

  it("falls through when the block already spans more than its opening line", () => {
    const doc = "```js\n\nafter";
    expect(computeFenceAutoClose(stateFor(doc, 5))).toBeNull();
  });

  // A closing fence at the line's start is outside a list item or a quote: it
  // closes nothing, and opens a second block that takes the rest of the document.
  it.each([
    ["a list item", "- ```", "- ```\n  \n  ```"],
    ["a numbered item", "1. ```js", "1. ```js\n   \n   ```"],
    ["a quote", "> ```", "> ```\n> \n> ```"],
    ["an item in a quote", "> - ```", "> - ```\n>   \n>   ```"],
    ["a line of its own in an item", "- item\n\n  ```", "- item\n\n  ```\n  \n  ```"],
  ])("closes a fence opened in %s inside it, with the caret where code goes", (_where, doc, closed) => {
    const state = stateFor(doc, doc.length);
    const next = apply(state, computeFenceAutoClose(state)!);
    expect(next.doc.toString()).toBe(closed);
    expect(fencedBlocks(next)).toEqual([{ closed: true }]);
    // The caret is on the line between the fences, after what that line opens with.
    const line = next.doc.lineAt(next.selection.main.head);
    expect(line.number).toBe(next.doc.lines - 1);
    expect(next.selection.main.head).toBe(line.to);
    // Code typed there is inside the block.
    const head = next.selection.main.head;
    const typed = next.update({ changes: { from: head, insert: "code" }, selection: { anchor: head + 4 } }).state;
    expect(fencedBlocks(typed)).toEqual([{ closed: true }]);
    expect(cursorInFence(typed)).toBe(true);
  });

  it("falls through for a multi-cursor selection", () => {
    const state = EditorState.create({
      doc: "```js\n\n```ts",
      selection: EditorSelection.create([EditorSelection.cursor(5), EditorSelection.cursor(12)], 1),
      extensions: [markdown({ base: markdownLanguage })],
    });
    expect(computeFenceAutoClose(state)).toBeNull();
    expect(computeFenceExit(state)).toBeNull();
    expect(computeFenceLineEscape(state, 12, 12, "X")).toBeNull();
  });
});

describe("computeFenceExit", () => {
  it("closes an unclosed trailing block and puts the caret below it", () => {
    const doc = "Hello\n\n```js\ncode\n";
    const state = stateFor(doc, doc.length);
    const next = apply(state, computeFenceExit(state)!);
    expect(next.doc.toString()).toBe("Hello\n\n```js\ncode\n```\n");
    expect(next.selection.main.head).toBe(next.doc.length);
    expect(cursorInFence(next)).toBe(false);
  });

  it("consumes an indented blank line rather than leaving stray whitespace", () => {
    const doc = "```\ncode\n   ";
    const state = stateFor(doc, doc.length);
    const next = apply(state, computeFenceExit(state)!);
    expect(next.doc.toString()).toBe("```\ncode\n```\n");
    expect(cursorInFence(next)).toBe(false);
  });

  it.each([
    ["a blank last line", "- ```js\n  code\n"],
    ["an indented last line", "- ```js\n  code\n  "],
  ])("closes a block opened in a list item inside the item, from %s", (_what, doc) => {
    const state = stateFor(doc, doc.length);
    const next = apply(state, computeFenceExit(state)!);
    expect(next.doc.toString()).toBe("- ```js\n  code\n  ```\n");
    expect(fencedBlocks(next)).toEqual([{ closed: true }]);
    expect(next.selection.main.head).toBe(next.doc.length);
    expect(cursorInFence(next)).toBe(false);
  });

  it("falls through on a line with real code on it", () => {
    const doc = "```js\ncode";
    expect(computeFenceExit(stateFor(doc, doc.length))).toBeNull();
  });

  it("falls through on the opening fence line, which auto-close owns", () => {
    const doc = "```js";
    expect(computeFenceExit(stateFor(doc, doc.length))).toBeNull();
  });

  it("falls through when the caret is above the last line of the document", () => {
    const doc = "```js\n\ncode";
    expect(computeFenceExit(stateFor(doc, 6))).toBeNull();
  });

  it("falls through for a closed block, whose Return already exits", () => {
    const doc = "```js\ncode\n```";
    expect(computeFenceExit(stateFor(doc, doc.length))).toBeNull();
  });
});

describe("Return inside a closed trailing block is untouched by any rule", () => {
  it("leaves the default binding to add a code line, and to exit past the fence", () => {
    const doc = "Hello\n\n```js\ncode\n```";
    for (const at of [17, doc.length]) {
      const state = stateFor(doc, at);
      expect(computeFenceAutoClose(state)).toBeNull();
      expect(computeFenceExit(state)).toBeNull();
    }
  });
});

describe("computeFenceOnType", () => {
  it("closes the fence on the third backtick and leaves the caret between the fences", () => {
    const doc = "Hello\n\n``";
    const state = stateFor(doc, doc.length);
    const spec = computeFenceOnType(state, doc.length, doc.length, "`");
    expect(spec).not.toBeNull();
    const next = apply(state, spec!);
    expect(next.doc.toString()).toBe("Hello\n\n```\n\n```");
    expect(next.selection.main.head).toBe(doc.length + 2);
    expect(next.doc.lineAt(next.selection.main.head).text).toBe("");
    expect(cursorInFence(next)).toBe(true);
  });

  it("does not leave an unclosed block swallowing the text below it", () => {
    const doc = "intro\n\n``\n\nbelow the fence";
    const at = 9;
    const state = stateFor(doc, at);
    const next = apply(state, computeFenceOnType(state, at, at, "`")!);
    expect(next.doc.toString()).toBe("intro\n\n```\n\n```\n\nbelow the fence");
    const below = next.doc.toString().indexOf("below");
    let node = syntaxTree(next).resolveInner(below, 1) as SyntaxNode | null;
    while (node && node.name !== "FencedCode") {
      node = node.parent;
    }
    expect(node).toBeNull();
  });

  it("copies up to three spaces of indent onto the closing fence", () => {
    const doc = "  ``";
    const state = stateFor(doc, doc.length);
    const next = apply(state, computeFenceOnType(state, doc.length, doc.length, "`")!);
    expect(next.doc.toString()).toBe("  ```\n\n  ```");
  });

  it("in a list item, indents the line between the fences too, so code typed there stays in the item", () => {
    const doc = "- item\n\n  ``";
    const state = stateFor(doc, doc.length);
    const next = apply(state, computeFenceOnType(state, doc.length, doc.length, "`")!);
    expect(next.doc.toString()).toBe("- item\n\n  ```\n  \n  ```");
    expect(next.selection.main.head).toBe(doc.length + 4);
    const typed = next.update({ changes: { from: next.selection.main.head, insert: "code" } }).state;
    expect(fencedBlocks(typed)).toEqual([{ closed: true }]);
  });

  it("is one transaction, so a single undo restores the typed backticks", () => {
    const doc = "``";
    const state = stateFor(doc, 2);
    const spec = computeFenceOnType(state, 2, 2, "`")!;
    expect(Array.isArray(spec.changes)).toBe(false);
  });

  it("falls through inside a fenced block, where ``` closes it", () => {
    const doc = "```js\ncode\n``";
    const state = stateFor(doc, doc.length);
    expect(computeFenceOnType(state, doc.length, doc.length, "`")).toBeNull();
  });

  it("falls through for anything but a single backtick, a selection or a multi-cursor", () => {
    const doc = "``";
    const state = stateFor(doc, 2);
    expect(computeFenceOnType(state, 2, 2, "x")).toBeNull();
    expect(computeFenceOnType(state, 2, 2, "``")).toBeNull();
    expect(computeFenceOnType(state, 0, 2, "`")).toBeNull();
    const multi = EditorState.create({
      doc,
      selection: EditorSelection.create([EditorSelection.cursor(0), EditorSelection.cursor(2)], 1),
      extensions: [markdown({ base: markdownLanguage }), EditorState.allowMultipleSelections.of(true)],
    });
    expect(computeFenceOnType(multi, 2, 2, "`")).toBeNull();
  });

  it("falls through when the caret is not at the end of the line, or other text is on it", () => {
    expect(computeFenceOnType(stateFor("``x", 2), 2, 2, "`")).toBeNull();
    expect(computeFenceOnType(stateFor("a ``", 4), 4, 4, "`")).toBeNull();
    expect(computeFenceOnType(stateFor("- ``", 4), 4, 4, "`")).toBeNull();
    expect(computeFenceOnType(stateFor("> ``", 4), 4, 4, "`")).toBeNull();
  });

  it("does not apply to four spaces of indent, which is an indented code block", () => {
    expect(computeFenceOnType(stateFor("    ``", 6), 6, 6, "`")).toBeNull();
  });
});
