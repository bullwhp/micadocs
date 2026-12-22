// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";
import { Annotation, ChangeSet, EditorState } from "@codemirror/state";
import type { ChangeSpec, EditorStateConfig, Transaction } from "@codemirror/state";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { history, undo } from "@codemirror/commands";
import { computeOrderedListRenumber, orderedListRenumberExtension } from "../../src/extensions/listRenumber.js";

// Stands in for the mark a host that syncs the text puts on a transaction that is not this editor's own user's.
const remoteAnnotation = Annotation.define<object>();

// The Markdown language is needed: candidate lists come from the syntax tree.
function stateFor(doc: string, extensions: EditorStateConfig["extensions"] = []) {
  return EditorState.create({ doc, extensions: [markdown({ base: markdownLanguage }), extensions ?? []] });
}

/**
 * Run the pure renumbering over a transaction built from `changes`. Returns
 * the changes it gave (null when nothing should change, which some cases can
 * only assert here) and the text that results.
 */
function renumber(doc: string, changes: ChangeSpec, userEvent = "delete") {
  const tr = stateFor(doc).update({ changes, userEvent });
  const specs = computeOrderedListRenumber(tr.startState, tr.changes, tr.newDoc);
  const text = specs ? ChangeSet.of(specs, tr.newDoc.length).apply(tr.newDoc).toString() : tr.newDoc.toString();
  return { specs, text };
}

/** Delete the one occurrence of `cut` from `doc` and renumber what is left. */
function deleteText(doc: string, cut: string, userEvent = "delete") {
  const from = doc.indexOf(cut);
  expect(from, `fixture does not contain ${JSON.stringify(cut)}`).toBeGreaterThanOrEqual(0);
  expect(doc.indexOf(cut, from + 1), `fixture contains ${JSON.stringify(cut)} more than once`).toBe(-1);
  return renumber(doc, { from, to: from + cut.length }, userEvent);
}

describe("computeOrderedListRenumber: renumbers", () => {
  it("closes the gap when a middle item is deleted", () => {
    expect(deleteText("1. a\n2. b\n3. c\n", "2. b\n").text).toBe("1. a\n2. c\n");
  });

  it("renumbers every item after the deleted one", () => {
    expect(deleteText("1. a\n2. b\n3. c\n4. d\n", "2. b\n").text).toBe("1. a\n2. c\n3. d\n");
  });

  it("renumbers from the list start when the first item is deleted", () => {
    expect(deleteText("1. a\n2. b\n3. c\n", "1. a\n").text).toBe("1. b\n2. c\n");
  });

  it("handles a two-item list, where one delete leaves a single survivor", () => {
    expect(deleteText("1. a\n2. b\n", "1. a\n").text).toBe("1. b\n");
  });

  it("shrinks multi-digit markers back down", () => {
    expect(deleteText("8. a\n9. b\n10. c\n11. d\n", "8. a\n").text).toBe("8. b\n9. c\n10. d\n");
  });

  it("keeps the list on its own starting number rather than rebasing on 1", () => {
    expect(deleteText("5. a\n6. b\n7. c\n", "6. b\n").text).toBe("5. a\n6. c\n");
  });

  it("handles the `)` delimiter", () => {
    expect(deleteText("1) a\n2) b\n3) c\n", "2) b\n").text).toBe("1) a\n2) c\n");
  });

  it("handles a loose list (blank lines between items)", () => {
    expect(deleteText("1. a\n\n2. b\n\n3. c\n", "2. b\n\n").text).toBe("1. a\n\n2. c\n");
  });

  it("handles an indented list", () => {
    expect(deleteText("   1. a\n   2. b\n   3. c\n", "   2. b\n").text).toBe("   1. a\n   2. c\n");
  });

  it("skips an indented continuation paragraph inside an item", () => {
    expect(deleteText("1. a\n   more a\n2. b\n3. c\n", "2. b\n").text).toBe("1. a\n   more a\n2. c\n");
  });

  it("skips a lazy continuation line inside an item", () => {
    expect(deleteText("1. a\nlazy cont\n2. b\n3. c\n4. d\n", "3. c\n").text).toBe("1. a\nlazy cont\n2. b\n3. d\n");
  });

  it("handles a blockquoted list, whose item prefix is `> ` and not whitespace", () => {
    expect(deleteText("> 1. a\n> 2. b\n> 3. c\n", "> 2. b\n").text).toBe("> 1. a\n> 2. c\n");
  });

  it("renumbers a nested sublist without touching its parent", () => {
    expect(deleteText("1. a\n2. b\n   1. x\n   2. y\n3. c\n", "   1. x\n").text).toBe("1. a\n2. b\n   1. y\n3. c\n");
  });

  it("renumbers the outer list without touching its nested sublist", () => {
    expect(deleteText("1. a\n2. b\n   1. x\n   2. y\n3. c\n", "1. a\n").text).toBe("1. b\n   1. x\n   2. y\n2. c\n");
  });

  it("handles two items deleted in one transaction", () => {
    const doc = "1. a\n2. b\n3. c\n4. d\n5. e\n";
    const { text } = renumber(doc, [
      { from: doc.indexOf("2. b\n"), to: doc.indexOf("2. b\n") + 5 },
      { from: doc.indexOf("4. d\n"), to: doc.indexOf("4. d\n") + 5 },
    ]);
    expect(text).toBe("1. a\n2. c\n3. e\n");
  });

  it("renumbers two sibling lists touched by one transaction", () => {
    const doc = "1. a\n2. b\n3. c\n\npara\n\n1. x\n2. y\n3. z\n";
    const { text } = renumber(doc, [
      { from: doc.indexOf("2. b\n"), to: doc.indexOf("2. b\n") + 5 },
      { from: doc.indexOf("2. y\n"), to: doc.indexOf("2. y\n") + 5 },
    ]);
    expect(text).toBe("1. a\n2. c\n\npara\n\n1. x\n2. z\n");
  });

  it("renumbers when the delete also swallows the blank line above the list", () => {
    expect(deleteText("intro\n\n1. a\n2. b\n3. c\n", "\n1. a\n").text).toBe("intro\n1. b\n2. c\n");
  });
});

describe("computeOrderedListRenumber: leaves alone", () => {
  it("a deliberately lazy 1. / 1. / 1. list", () => {
    const { specs, text } = deleteText("1. a\n1. b\n1. c\n", "1. b\n");
    expect(specs).toBeNull();
    expect(text).toBe("1. a\n1. c\n");
  });

  it("a hand-numbered list that was never consecutive", () => {
    const { specs, text } = deleteText("1. a\n5. b\n9. c\n", "5. b\n");
    expect(specs).toBeNull();
    expect(text).toBe("1. a\n9. c\n");
  });

  it("a delete inside an item’s text", () => {
    const { specs, text } = renumber("1. a\n2. bb\n3. c\n", { from: 9, to: 10 });
    expect(specs).toBeNull();
    expect(text).toBe("1. a\n2. b\n3. c\n");
  });

  it("a marker digit edited by hand", () => {
    const { specs } = renumber("1. a\n2. b\n3. c\n", { from: 5, to: 6, insert: "9" });
    expect(specs).toBeNull();
  });

  it("the last item being deleted, and emits no changes that change nothing", () => {
    const { specs, text } = deleteText("1. a\n2. b\n3. c\n", "3. c\n");
    expect(specs).toBeNull();
    expect(text).toBe("1. a\n2. b\n");
  });

  it("a list reduced to its first item only", () => {
    const { specs } = deleteText("1. a\n2. b\n3. c\n", "2. b\n3. c\n");
    expect(specs).toBeNull();
  });

  it("the whole list being deleted", () => {
    const { specs, text } = deleteText("intro\n\n1. a\n2. b\n3. c\n", "1. a\n2. b\n3. c\n");
    expect(specs).toBeNull();
    expect(text).toBe("intro\n\n");
  });

  it("list-shaped lines inside a top-level fenced code block", () => {
    const doc = "```\n1. a\n2. b\n3. c\n```\n";
    const { specs, text } = deleteText(doc, "2. b\n");
    expect(specs).toBeNull();
    expect(text).toBe("```\n1. a\n3. c\n```\n");
  });

  it("a delete that reaches from preceding prose into the list’s first item", () => {
    const doc = "intro\n\n1. a\n2. b\n3. c\n";
    const { specs, text } = deleteText(doc, "ro\n\n1. a\n");
    expect(specs).toBeNull();
    expect(text).toBe("int2. b\n3. c\n");
  });
});

describe("computeOrderedListRenumber: fenced code inside a list item", () => {
  it("ignores a marker-shaped line inside a fence in an item", () => {
    const doc = "1. a\n\n   ```\n   2. fake\n   ```\n\n2. b\n3. c\n";
    expect(deleteText(doc, "2. b\n").text).toBe("1. a\n\n   ```\n   2. fake\n   ```\n\n2. c\n");
  });

  it("sees a fence that opens on an item\u2019s own marker line", () => {
    const doc = "1. a\n2. ```js\n   code\n   ```\n3. c\n4. d\n";
    expect(deleteText(doc, "1. a\n").text).toBe("1. ```js\n   code\n   ```\n2. c\n3. d\n");
  });

  it("does not mistake an inline code span for a fence opener", () => {
    const doc = "1. a\n2. ```x``` y\n3. c\n4. d\n";
    expect(deleteText(doc, "1. a\n").text).toBe("1. ```x``` y\n2. c\n3. d\n");
  });

  it("does not get stuck open on a mismatched ``` / ~~~ pair in an item", () => {
    const doc = "1. a\n\n   ```\n   ~~~\n   ```\n\n2. b\n3. c\n4. d\n";
    expect(deleteText(doc, "2. b\n").text).toBe("1. a\n\n   ```\n   ~~~\n   ```\n\n2. c\n3. d\n");
  });
});

describe("computeOrderedListRenumber: pinned behaviour", () => {
  it("renumbers the remainder when an item’s marker itself is backspaced away", () => {
    const doc = "1. a\n2. b\n3. c\n4. d\n";
    expect(renumber(doc, { from: 5, to: 8, insert: "   " }).text).toBe("1. a\n   b\n2. c\n3. d\n");
  });

  it("does nothing when deleting the paragraph that separated two lists", () => {
    const doc = "1. a\n2. b\n\npara\n\n1. x\n2. y\n";
    const { specs } = deleteText(doc, "para\n\n");
    expect(specs).toBeNull();
  });
});

describe("orderedListRenumberExtension", () => {
  const never = () => false;

  function editorFor(doc: string, isRemote: (tr: Transaction) => boolean = never, extra: EditorStateConfig["extensions"] = []) {
    return stateFor(doc, [orderedListRenumberExtension(isRemote), extra ?? []]);
  }

  it("renumbers through a real deleting transaction", () => {
    const state = editorFor("1. a\n2. b\n3. c\n");
    expect(state.update({ changes: { from: 5, to: 10 }, userEvent: "delete" }).state.doc.toString()).toBe("1. a\n2. c\n");
  });

  it("keeps the transaction’s own userEvent and maps its selection", () => {
    const state = editorFor("1. a\n2. b\n3. c\n");
    const tr = state.update({ changes: { from: 5, to: 10 }, selection: { anchor: 5 }, userEvent: "delete" });
    expect(tr.isUserEvent("delete")).toBe(true);
    expect(tr.state.selection.main.head).toBe(5);
  });

  it("ignores a paste", () => {
    const state = editorFor("1. a\n2. b\n3. c\n");
    expect(state.update({ changes: { from: 5, to: 10 }, userEvent: "input.paste" }).state.doc.toString()).toBe("1. a\n3. c\n");
  });

  it("ignores a drag-move", () => {
    const state = editorFor("1. a\n2. b\n3. c\n");
    expect(state.update({ changes: { from: 5, to: 10 }, userEvent: "move.drop" }).state.doc.toString()).toBe("1. a\n3. c\n");
  });

  it("ignores a transaction with no userEvent", () => {
    const state = editorFor("1. a\n2. b\n3. c\n");
    expect(state.update({ changes: { from: 5, to: 10 } }).state.doc.toString()).toBe("1. a\n3. c\n");
  });

  it("leaves a transaction the host calls remote as it is", () => {
    const state = editorFor("1. a\n2. b\n3. c\n", (tr) => tr.annotation(remoteAnnotation) !== undefined);
    const tr = state.update({
      changes: { from: 5, to: 10 },
      userEvent: "delete",
      annotations: [remoteAnnotation.of({})],
    });
    expect(tr.state.doc.toString()).toBe("1. a\n3. c\n");
  });

  it("composes into one history step, so a single undo restores both", () => {
    const doc = "1. a\n2. b\n3. c\n4. d\n";
    const state = editorFor(doc, never, history());
    const deleted = state.update({ changes: { from: 5, to: 10 }, userEvent: "delete" }).state;
    expect(deleted.doc.toString()).toBe("1. a\n2. c\n3. d\n");
    let undone = deleted;
    expect(undo({ state: deleted, dispatch: (tr) => (undone = tr.state) })).toBe(true);
    expect(undone.doc.toString()).toBe(doc);
  });
});
