// SPDX-License-Identifier: MIT
// @vitest-environment jsdom
import { undo } from "@codemirror/commands";
import { EditorState } from "@codemirror/state";
import { markers, placement } from "@micadocs/core";
import { browserHost } from "@micadocs/editor";
import { afterEach, describe, expect, it } from "vitest";
import { createEditor, diff, lineBreakOf, toOffset, toPos, type Editor, type EditorOptions } from "../src/app/editor.js";
import type { ThreadStatus } from "../src/app/review-layer.js";

function crlfState(text: string): EditorState {
  return EditorState.create({ doc: text, extensions: EditorState.lineSeparator.of("\r\n") });
}

describe("positions and offsets", () => {
  it("are the same with LF line breaks", () => {
    const s = EditorState.create({ doc: "a\nb\nc" });
    expect(toOffset(s, 4)).toBe(4);
    expect(toPos(s, 4)).toBe(4);
  });

  it("convert with CRLF line breaks", () => {
    const s = crlfState("ab\r\ncd\r\nef");
    expect(s.sliceDoc()).toBe("ab\r\ncd\r\nef");
    expect(toOffset(s, 3)).toBe(4); // "c"
    expect(toOffset(s, 6)).toBe(8); // "e"
    expect(toPos(s, 4)).toBe(3);
    expect(toPos(s, 8)).toBe(6);
    expect(toPos(s, 3)).toBe(2); // inside the break: its start
  });

  it("picks the file's line break", () => {
    expect(lineBreakOf("a\r\nb")).toBe("\r\n");
    expect(lineBreakOf("a\nb")).toBe("\n");
  });
});

describe("diff", () => {
  it("finds the smallest change", () => {
    expect(diff("hello world", "hello brave world")).toEqual({ from: 6, to: 6, insert: "brave " });
    expect(diff("same", "same")).toBeNull();
  });
  it("never splits a CRLF pair or a surrogate pair", () => {
    const c = diff("a\r\nb", "a\r\r\nb")!;
    expect("a\r\nb".slice(0, c.from) + c.insert + "a\r\nb".slice(c.to)).toBe("a\r\r\nb");
    const s = diff("x😀y", "x😃y")!;
    expect(s.from).toBe(1);
    expect(s.insert).toBe("😃");
  });
});

// The editor measures text after drawing; jsdom has no layout, so ranges report none.
const empty = () => Object.assign([], { item: () => null }) as unknown as DOMRectList;
Range.prototype.getClientRects ??= empty;
Range.prototype.getBoundingClientRect ??= () => new DOMRect();
// Focusing an editor in a shadow root asks the document for its selection through an editing command, which jsdom lacks.
document.execCommand ??= () => false;

describe("editor", () => {
  const editors: Editor[] = [];
  afterEach(() => {
    for (const ed of editors.splice(0)) ed.destroy();
    document.body.replaceChildren();
  });

  function make(text: string, over: Partial<EditorOptions> = {}): Editor {
    const parent = document.createElement("div");
    document.body.append(parent);
    const ed = createEditor({
      parent,
      text,
      label: "Source",
      editable: true,
      host: browserHost,
      dark: false,
      onChange: () => {},
      onThreadSelected: () => {},
      status: () => undefined,
      ...over,
    });
    editors.push(ed);
    return ed;
  }

  /** Type `text` at the cursor, as a person does. */
  function type(ed: Editor, text: string): void {
    const at = ed.view.state.selection.main.head;
    ed.view.dispatch({ changes: { from: at, insert: text }, userEvent: "input.type" });
  }

  it("keeps the document's bytes, markers, guards and CRLF included", () => {
    const text = "\uFEFFOrders close.\r\n&#8288;<!--mica:c:k3J9qzPl2Xa1-->Late orders<!--/mica:c:k3J9qzPl2Xa1--> ship.\r\n";
    const ed = make(text);
    expect(ed.text()).toBe(text);
    const next = text.replace("ship.", "ship on Monday.");
    ed.setText(next);
    expect(ed.text()).toBe(next);
  });

  it("reports and sets selections in file offsets", () => {
    const text = "one\r\ntwo three\r\n";
    const ed = make(text);
    const start = text.indexOf("three");
    ed.select(start, start + 5);
    expect(ed.selection()).toEqual({ start, end: start + 5 });
    expect(text.slice(ed.selection().start, ed.selection().end)).toBe("three");
  });

  it("loads a new document with a fresh history", () => {
    const ed = make("a\n");
    type(ed, "typed ");
    ed.load("b\r\nc\r\n", { label: "Source of b", editable: true });
    expect(ed.text()).toBe("b\r\nc\r\n");
    expect(undo(ed.view)).toBe(false);
    expect(ed.text()).toBe("b\r\nc\r\n");
    expect(ed.view.contentDOM.getAttribute("aria-label")).toBe("Source of b");
  });

  it("undoes a person's change, with the history the app adds", () => {
    const ed = make("a\n");
    type(ed, "typed ");
    expect(ed.text()).toBe("typed a\n");
    expect(undo(ed.view)).toBe(true);
    expect(ed.text()).toBe("a\n");
  });

  it("takes no edit from a person in a read-only document, and still loads text", () => {
    const ed = make("Fixed.\n", { editable: false });
    expect(ed.view.state.readOnly).toBe(true);
    expect(ed.view.contentDOM.getAttribute("contenteditable")).toBe("false");
    type(ed, "typed ");
    expect(ed.text()).toBe("Fixed.\n");
    ed.setText("Changed on disk.\n");
    expect(ed.text()).toBe("Changed on disk.\n");
    ed.load("Editable.\n", { label: "Source", editable: true });
    type(ed, "Now ");
    expect(ed.text()).toBe("Now Editable.\n");
  });

  it("is the live preview: Markdown is styled, and syntax away from the cursor is hidden", () => {
    const ed = make("# Title\n\nSome **bold** text.\n");
    ed.select(ed.text().length, ed.text().length);
    const content = ed.view.contentDOM;
    expect(content.textContent).not.toContain("**");
    expect(content.textContent).not.toContain("# ");
    expect(content.textContent).toContain("Title");
    expect(content.textContent).toContain("bold");
  });

  it("draws a table as a grid, and leaves the document the pipe table it was", () => {
    const text = "# Teams\r\n\r\n| Team | Done |\r\n| --- | ---: |\r\n| North <b>x</b> | 4 |\r\n\r\nAfter.\r\n";
    const ed = make(text);
    const table = ed.view.contentDOM.querySelector("table.cm-table");
    expect(table).not.toBeNull();
    expect([...table!.querySelectorAll("th, td")].map((cell) => cell.textContent)).toEqual(["Team", "Done", "North <b>x</b>", "4"]);
    // A tag written in a cell is text: no element comes of it.
    expect(table!.querySelector("b")).toBeNull();
    expect(ed.view.contentDOM.textContent).not.toContain("---");
    expect(ed.text()).toBe(text);
  });

  it("opens a cell for a press in an editable document, and none in a read-only one", () => {
    const text = "| Team | Done |\n| --- | --- |\n| North | 4 |\n\nAfter.\n";
    const press = (ed: Editor): void => {
      const cell = ed.view.contentDOM.querySelector("table.cm-table td") as HTMLElement;
      cell.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, composed: true, button: 0 }));
      cell.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, composed: true, button: 0 }));
      cell.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, composed: true, button: 0 }));
    };
    const fixed = make(text, { editable: false });
    expect(fixed.view.contentDOM.querySelector("table.cm-table")).not.toBeNull();
    press(fixed);
    expect(fixed.view.contentDOM.querySelector(".cm-table-cell-editor")).toBeNull();
    const open = make(text);
    press(open);
    expect(open.view.contentDOM.querySelector(".cm-table-cell-editor")).not.toBeNull();
  });

  it("hides paired markers inside the live preview, draws the thread's text and reports the one the cursor is in", async () => {
    const text = "# Plan\n\nThe launch moves to &#8288;<!--mica:c:q7Lw2RtY9pXa-->the **second** week<!--/mica:c:q7Lw2RtY9pXa--> of May.\n";
    const selected: (string | null)[] = [];
    const ed = make(text, { onThreadSelected: (t) => selected.push(t), status: () => "open" });
    const content = ed.view.contentDOM;
    expect(content.textContent).toContain("The launch moves to the second week of May.");
    expect(content.textContent).not.toContain("mica:c");
    expect(content.textContent).not.toContain("&#8288;");
    const anchors = (): Element[] => [...content.querySelectorAll(".cm-comment-anchor")];
    expect(anchors().map((a) => a.textContent).join("")).toBe("the second week");
    expect(anchors().every((a) => a.getAttribute("data-anchor-token") === "q7Lw2RtY9pXa")).toBe(true);
    const at = text.indexOf("second");
    ed.select(at, at);
    await new Promise((r) => setTimeout(r, 0));
    expect(selected.at(-1)).toBe("q7Lw2RtY9pXa");
    expect(content.querySelector(".cm-comment-anchor-active")).not.toBeNull();
    // The markers stay hidden while the cursor is in the text between them.
    expect(content.textContent).not.toContain("mica:c");
    ed.select(0, 0);
    await new Promise((r) => setTimeout(r, 0));
    expect(selected.at(-1)).toBeNull();
    expect(content.querySelector(".cm-comment-anchor-active")).toBeNull();
  });

  it("reports the thread the cursor is in again after the document is loaded anew", async () => {
    const text = "Keep <!--mica:c:q7Lw2RtY9pXa-->this<!--/mica:c:q7Lw2RtY9pXa--> safe.\n";
    const selected: (string | null)[] = [];
    const ed = make(text, { onThreadSelected: (t) => selected.push(t) });
    const inside = text.indexOf("this") + 1;
    ed.select(inside, inside);
    expect(selected).toEqual(["q7Lw2RtY9pXa"]);
    // The same file again, as after a reload: nothing is selected in it yet, so the same thread is news.
    ed.load(text, { label: "Source", editable: true });
    ed.select(inside, inside);
    expect(selected).toEqual(["q7Lw2RtY9pXa", "q7Lw2RtY9pXa"]);
    await new Promise((r) => setTimeout(r, 0));
    expect(ed.view.contentDOM.querySelector(".cm-comment-anchor-active")).not.toBeNull();
    // And after a load that leaves the cursor outside any thread, leaving is not reported twice.
    ed.load(text, { label: "Source", editable: true });
    ed.select(0, 0);
    expect(selected).toEqual(["q7Lw2RtY9pXa", "q7Lw2RtY9pXa"]);
  });

  it("puts the cursor in a thread's text when asked to show it, and says when its markers are gone", async () => {
    const text = "Keep <!--mica:c:q7Lw2RtY9pXa-->this<!--/mica:c:q7Lw2RtY9pXa--> safe.\n";
    const selected: (string | null)[] = [];
    const ed = make(text, { onThreadSelected: (t) => selected.push(t) });
    expect(ed.showThread("q7Lw2RtY9pXa")).toBe(true);
    expect(ed.selection()).toEqual({ start: text.indexOf("this"), end: text.indexOf("this") });
    expect(ed.view.contentDOM.querySelector(".cm-comment-anchor-active")).not.toBeNull();
    expect(ed.showThread("zzzzzzzzzzzz")).toBe(false);
  });

  it("never lets an edit leave half a marker pair: a deletion that cuts one marker takes its partner too", () => {
    const text = "Keep <!--mica:c:q7Lw2RtY9pXa-->this<!--/mica:c:q7Lw2RtY9pXa--> safe.\n";
    const ed = make(text);
    // Delete from the middle of the open marker to the middle of the text it wraps.
    const from = text.indexOf("mica:c");
    const to = text.indexOf("this") + 2;
    ed.view.dispatch({ changes: { from, to }, userEvent: "delete.selection" });
    const after = ed.text();
    expect(markers.scan(after).orphans).toEqual([]);
    expect(markers.scan(after).segments).toEqual([]);
    expect(after).not.toContain("mica:");
    expect(after).not.toContain("<!--");
    // The text outside the deletion is all still there.
    expect(after.startsWith("Keep ")).toBe(true);
    expect(after.endsWith("is safe.\n")).toBe(true);
  });

  it("redraws a thread when its status changes: one that is no longer open is drawn fainter", () => {
    let status: ThreadStatus = "open";
    const ed = make("A <!--mica:c:q7Lw2RtY9pXa-->thread<!--/mica:c:q7Lw2RtY9pXa--> here.\n", { status: () => status });
    expect(ed.view.contentDOM.querySelector(".desk-thread-settled")).toBeNull();
    status = "resolved";
    ed.refreshStatus();
    // The app's mark goes around the layer's, so the layer's own drawing can be toned down from outside.
    expect(ed.view.contentDOM.querySelector(".desk-thread-settled .cm-comment-anchor")?.textContent).toBe("thread");
    status = "open";
    ed.refreshStatus();
    expect(ed.view.contentDOM.querySelector(".desk-thread-settled")).toBeNull();
  });

  describe("in suggest mode", () => {
    /** What the review layer told the app, in order. */
    function told(): { review: NonNullable<EditorOptions["review"]>; suggested: string[]; refused: string[] } {
      const suggested: string[] = [];
      const refused: string[] = [];
      return {
        suggested,
        refused,
        review: { isOwnThread: () => true, requestComment: () => {}, canComment: () => true, onSuggested: (t) => suggested.push(t), onRefused: (r) => refused.push(r) },
      };
    }

    it("turns typing into a suggested insertion, written as the format library writes one", () => {
      const heard = told();
      const ed = make("The launch is in May.\n", { review: heard.review });
      ed.setSuggesting(true);
      const at = "The launch is in ".length;
      ed.select(at, at);
      type(ed, "early ");
      expect(heard.suggested).toHaveLength(1);
      const token = heard.suggested[0] as string;
      // Byte for byte what the format library's own placement writes for the same insertion.
      expect(ed.text()).toBe(placement.addSuggestion("The launch is in May.\n", { start: at, end: at }, "early ", token).text);
      expect(ed.text()).toContain(`<!--mica:s+:${token}-->early `);
      expect(markers.shape(ed.text(), token)).toMatchObject({ kind: "insert", inserted: "early " });
      // The document reads as before with the new text drawn as an insertion, and its markers hidden.
      const content = ed.view.contentDOM;
      expect(content.querySelector(".cm-suggest-ins")?.textContent).toBe("early ");
      expect(content.textContent).not.toContain("mica:s");
      // Rejecting it gives back the text as it was, and accepting it gives the text as typed.
      expect(markers.reject(ed.text(), token)).toBe("The launch is in May.\n");
      expect(markers.accept(ed.text(), token)).toBe("The launch is in early May.\n");
    });

    it("keeps deleted text and marks it as a suggested deletion", () => {
      const heard = told();
      const text = "The launch is in early May.\n";
      const ed = make(text, { review: heard.review });
      ed.setSuggesting(true);
      const from = text.indexOf("early ");
      ed.view.dispatch({ changes: { from, to: from + "early ".length }, userEvent: "delete.selection" });
      const token = heard.suggested[0] as string;
      expect(markers.shape(ed.text(), token)).toMatchObject({ kind: "delete", deleted: "early " });
      expect(markers.strip(ed.text())).toBe(text);
      expect(ed.view.contentDOM.querySelector(".cm-suggest-del")?.textContent).toBe("early ");
    });

    it("refuses an edit where the format allows no suggestion, changes nothing and says why", () => {
      const heard = told();
      const text = "Before.\n\n```\ncode\n```\n";
      const ed = make(text, { review: heard.review });
      ed.setSuggesting(true);
      const at = text.indexOf("code");
      ed.select(at, at);
      type(ed, "more ");
      expect(ed.text()).toBe(text);
      expect(heard.suggested).toEqual([]);
      expect(heard.refused).toEqual(["inside_code_block"]);
    });

    it("takes text the app puts in as it is: the file's new text is never turned into a suggestion", () => {
      const heard = told();
      const before = "Keep <!--mica:s-:q7Lw2RtY9pXa-->this<!--/mica:s:q7Lw2RtY9pXa--> safe.\n";
      const ed = make(before, { review: heard.review });
      ed.setSuggesting(true);
      // What accepting the deletion leaves, then the text with its suggestion back, then anything at all.
      for (const next of ["Keep  safe.\n", before, "Keep <!--mica:s-:q7Lw2RtY9pXa-->th\n", "Other text.\n"]) {
        ed.setText(next);
        expect(ed.text()).toBe(next);
      }
      expect(heard.suggested).toEqual([]);
      expect(heard.refused).toEqual([]);
    });

    it("edits directly again once it is turned off, and stays on across a load", () => {
      const heard = told();
      const ed = make("One.\n", { review: heard.review });
      ed.setSuggesting(true);
      ed.load("Two.\n", { label: "Source", editable: true });
      type(ed, "A ");
      expect(heard.suggested).toHaveLength(1);
      expect(markers.strip(ed.text())).toBe("A Two.\n");
      expect(ed.text()).not.toBe("A Two.\n");
      ed.setSuggesting(false);
      ed.select(ed.text().length - 1, ed.text().length - 1);
      type(ed, " Done.");
      expect(heard.suggested).toHaveLength(1);
      expect(ed.text().endsWith("Two. Done.\n")).toBe(true);
    });
  });

  it("scrolls to a section by its fragment, and says when there is none", () => {
    const ed = make("# One\n\ntext\n\n## Second part\n\nmore\n");
    expect(ed.showSection("second-part")).toBe(true);
    expect(ed.showSection("#second-part")).toBe(true);
    expect(ed.showSection("nowhere")).toBe(false);
  });

  it("lives in a shadow root, so its generated styles need no style element in the page", () => {
    const before = document.querySelectorAll("style").length;
    const ed = make("# Title\n");
    expect(ed.view.root).not.toBe(document);
    expect(document.querySelectorAll("style").length).toBe(before);
  });
});
