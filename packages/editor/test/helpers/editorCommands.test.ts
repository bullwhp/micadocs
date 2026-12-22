// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";
import {
  bumpDocRevision,
  clearEditorCommands,
  noteDocSaved,
  registerEditorCommands,
  requestOutlineRefresh,
  useEditorCommands,
  type EditorCommandSet,
} from "../../src/helpers/editorCommands.js";

function fakeCommands(): EditorCommandSet {
  return {
    getContent: () => "",
    isReady: () => true,
    bold: () => {},
    italic: () => {},
    code: () => {},
    highlight: () => {},
    strikethrough: () => {},
    math: () => {},
    comment: () => {},
    heading: () => {},
    undo: () => {},
    redo: () => {},
    cut: () => {},
    copy: () => {},
    paste: () => {},
    pasteAndMatchStyle: () => {},
    deleteSelection: () => {},
    selectAll: () => {},
    find: () => {},
    replace: () => {},
    insertLink: () => {},
    insertCallout: () => {},
    insertCodeBlock: () => {},
    insertMathBlock: () => {},
    insertWireframe: () => {},
    insertPageBreak: () => {},
    insertRecipe: () => {},
    insertTable: () => {},
    insertFootnote: () => {},
    toggleList: () => {},
    toggleBlockquote: () => {},
    scrollToHeading: () => {},
    insertComment: () => null,
    scrollToAnchor: () => false,
    acceptSuggestion: () => false,
    rejectSuggestion: () => false,
    acceptSuggestions: () => ({ ok: false, error: "not ready" }),
    revertAcceptedSuggestions: () => ({ ok: false, error: "not ready" }),
    removeAnchor: () => false,
    getSelection: () => null,
  };
}

describe("useEditorCommands", () => {
  it("starts with no active commands", () => {
    const { activeCommands } = useEditorCommands();
    expect(activeCommands.value).toBeNull();
  });

  it("registers and clears a command set", () => {
    const { activeCommands } = useEditorCommands();
    const commands = fakeCommands();
    registerEditorCommands(commands);
    expect(activeCommands.value).toBe(commands);
    clearEditorCommands(commands);
    expect(activeCommands.value).toBeNull();
  });

  it("does not clear a newer registration when an older instance unmounts late", () => {
    const { activeCommands } = useEditorCommands();
    const first = fakeCommands();
    const second = fakeCommands();
    registerEditorCommands(first);
    registerEditorCommands(second);
    clearEditorCommands(first);
    expect(activeCommands.value).toBe(second);
  });
});

describe("the registry's signals", () => {
  it("tells a subscriber when the active set changes, and stops when asked", () => {
    const { activeCommands } = useEditorCommands();
    const seen: (EditorCommandSet | null)[] = [];
    const stop = activeCommands.subscribe((value) => seen.push(value));
    const commands = fakeCommands();
    registerEditorCommands(commands);
    clearEditorCommands(commands);
    stop();
    registerEditorCommands(commands);
    clearEditorCommands(commands);
    expect(seen).toEqual([commands, null]);
  });

  it("counts a new registration as a new document revision", () => {
    const { docRevision } = useEditorCommands();
    const before = docRevision.value;
    const commands = fakeCommands();
    registerEditorCommands(commands);
    expect(docRevision.value).toBe(before + 1);
    clearEditorCommands(commands);
  });

  it("moves each counter by one, and only its own", () => {
    const { docRevision, outlineRefresh, docSavedTick } = useEditorCommands();
    const start = [docRevision.value, outlineRefresh.value, docSavedTick.value];
    const heard: number[] = [];
    const stop = docRevision.subscribe((value) => heard.push(value));
    bumpDocRevision();
    expect([docRevision.value, outlineRefresh.value, docSavedTick.value]).toEqual([start[0]! + 1, start[1], start[2]]);
    requestOutlineRefresh();
    expect([docRevision.value, outlineRefresh.value, docSavedTick.value]).toEqual([start[0]! + 1, start[1]! + 1, start[2]]);
    noteDocSaved();
    expect([docRevision.value, outlineRefresh.value, docSavedTick.value]).toEqual([start[0]! + 1, start[1]! + 1, start[2]! + 1]);
    stop();
    expect(heard).toEqual([start[0]! + 1]);
  });
});
