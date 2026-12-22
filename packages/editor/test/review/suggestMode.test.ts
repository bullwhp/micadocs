// SPDX-License-Identifier: MIT
/** Suggest mode's rewriter, run over editor states with the real transaction filter installed. */
import { history, isolateHistory, undo } from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { Annotation, EditorState } from "@codemirror/state";
import type { Extension, Transaction, TransactionSpec } from "@codemirror/state";
import { markers } from "@micadocs/core";
import { describe, expect, it } from "vitest";
import { MICA_MARKDOWN_EXTENSIONS } from "../../src/markdown/parser.js";
import { anchorScanField, commentAnchorAnnotation, suggestBypass } from "../../src/review/commentAnchorDecorations.js";
import { computeSuggestRewrite, suggestModeExtension, suggestingFacet, suggestionRefused, suggestionTokenMinted } from "../../src/review/suggestMode.js";
import { at, must } from "../support/at.js";

const MINE = "mineTokenA";
const THEIRS = "theirTokenB";
const GUARD = "&#8288;";

/** Stands for whatever a host that syncs the text marks a transaction with that is not this editor's own user's. */
const fromElsewhere = Annotation.define<boolean>();

let minted = 0;
const options = {
  isRemote: (tr: Transaction) => tr.annotation(fromElsewhere) === true,
  isOwnToken: (token: string) => token !== THEIRS,
  mintToken: () => `minted${String(++minted).padStart(4, "0")}`,
};

function stateFor(doc: string, extra: Extension = [], suggesting = true) {
  return EditorState.create({ doc, extensions: [anchorScanField, suggestingFacet.of(suggesting), suggestModeExtension(options), extra] });
}

const ins = (token: string, text: string) => `<!--mica:s+:${token}-->${text}<!--/mica:s:${token}-->`;
const del = (token: string, text: string) => `<!--mica:s-:${token}-->${text}<!--/mica:s:${token}-->`;

/** Send `spec` through the filter and report the text, the cursor and the effects that come out. */
function run(state: EditorState, spec: TransactionSpec) {
  const tr = state.update(spec);
  const text = tr.newDoc.toString();
  const mintedTokens = tr.effects.filter((effect) => effect.is(suggestionTokenMinted)).map((effect) => effect.value.token);
  const reasons = tr.effects.filter((effect) => effect.is(suggestionRefused)).map((effect) => effect.value);
  return { tr, text, caret: tr.newSelection.main.head, mintedTokens, refused: reasons.length > 0, reason: reasons[0] };
}

/** The inner range of `token`'s first segment. */
function innerOf(doc: string, token: string) {
  const segment = must(
    markers.scan(doc).segments.find((candidate) => candidate.token === token),
    "the segment",
  );
  return { from: segment.innerStart, to: segment.innerEnd };
}

function typeAt(state: EditorState, pos: number, text: string, userEvent = "input.type") {
  return run(state, { changes: { from: pos, insert: text }, selection: { anchor: pos + text.length }, userEvent });
}

function deleteRange(state: EditorState, from: number, to: number, userEvent = "delete.backward") {
  return run(state, { changes: { from, to }, selection: { anchor: from }, userEvent });
}

describe("suggestMode: insertions", () => {
  it("wraps typed text in s+ markers with a new token and says so", () => {
    minted = 0;
    const { text, caret, mintedTokens } = typeAt(stateFor("hello world"), 5, "!");
    expect(text).toBe(`hello${ins("minted0001", "!")} world`);
    expect(mintedTokens).toEqual(["minted0001"]);
    // The cursor sits just before the close marker, ready for the next character.
    expect(caret).toBe(text.indexOf("<!--/mica:s:minted0001-->"));
  });

  it("extends the person's own open s+ and mints no second token", () => {
    const doc = `hello${ins(MINE, "!")} world`;
    const inside = innerOf(doc, MINE).to;
    const { text, mintedTokens } = typeAt(stateFor(doc), inside, "?");
    expect(text).toBe(`hello${ins(MINE, "!?")} world`);
    expect(mintedTokens).toEqual([]);
  });

  it("extends an own s+ when typing right after its close marker", () => {
    const doc = `hello${ins(MINE, "!")} world`;
    const after = doc.indexOf(" world");
    const { text, mintedTokens, caret } = typeAt(stateFor(doc), after, "?");
    expect(text).toBe(`hello${ins(MINE, "!?")} world`);
    expect(mintedTokens).toEqual([]);
    expect(caret).toBe(text.indexOf(`<!--/mica:s:${MINE}-->`));
  });

  it("typing inside an own deletion starts an insertion after it with the same token", () => {
    const doc = `a ${del(MINE, "old")} b`;
    const inside = doc.indexOf("old") + 1;
    const { text, mintedTokens, caret } = typeAt(stateFor(doc), inside, "n");
    expect(text).toBe(`a ${del(MINE, "old")}${ins(MINE, "n")} b`);
    expect(mintedTokens).toEqual([]);
    expect(caret).toBe(text.lastIndexOf(`<!--/mica:s:${MINE}-->`));
  });

  it("refuses an edit inside someone else's suggestion, and says it is nested", () => {
    const doc = `a ${ins(THEIRS, "theirs")} b`;
    const inside = doc.indexOf("theirs") + 2;
    const { text, refused, reason } = typeAt(stateFor(doc), inside, "x");
    expect(text).toBe(doc);
    expect(refused).toBe(true);
    expect(reason).toBe("nested");
  });

  it("writes a guard before an insertion that begins a line", () => {
    minted = 0;
    const { text, caret } = typeAt(stateFor("hello\nworld"), 6, "X");
    expect(text).toBe(`hello\n${GUARD}${ins("minted0001", "X")}world`);
    expect(caret).toBe(text.indexOf("<!--/mica:s:minted0001-->"));
  });

  it("leaves markers out of pasted text, so a suggestion never holds another", () => {
    minted = 0;
    const { text, refused } = typeAt(stateFor("say  now"), 4, `<!--mica:c:${THEIRS}-->hi<!--/mica:c:${THEIRS}-->`, "input.paste");
    expect(refused).toBe(false);
    expect(text).toBe(`say ${ins("minted0001", "hi")} now`);
  });
});

describe("suggestMode: deletions", () => {
  it("rewrites a deletion as an s- wrap and moves the cursor before it on Backspace", () => {
    minted = 0;
    const { text, caret, mintedTokens } = deleteRange(stateFor("hello world"), 5, 6);
    expect(text).toBe(`hello${del("minted0001", " ")}world`);
    expect(mintedTokens).toEqual(["minted0001"]);
    expect(caret).toBe(5);
  });

  it("moves the cursor after the wrapped text on Delete", () => {
    minted = 0;
    const { text, caret } = deleteRange(stateFor("hello world"), 5, 6, "delete.forward");
    expect(caret).toBe(text.indexOf("world"));
  });

  it("extends an own s- next to it and mints nothing (Backspace before it)", () => {
    const doc = `ab${del(MINE, "c")}d`;
    const { text, mintedTokens, caret } = deleteRange(stateFor(doc), 1, 2);
    expect(text).toBe(`a${del(MINE, "bc")}d`);
    expect(mintedTokens).toEqual([]);
    expect(caret).toBe(1);
  });

  it("extends an own s- next to it and mints nothing (Delete after it)", () => {
    const doc = `a${del(MINE, "b")}cd`;
    const from = doc.indexOf("cd");
    const { text, mintedTokens } = deleteRange(stateFor(doc), from, from + 1, "delete.forward");
    expect(text).toBe(`a${del(MINE, "bc")}d`);
    expect(mintedTokens).toEqual([]);
  });

  it("really deletes inside the person's own s+, and removes the markers when it empties", () => {
    const doc = `x${ins(MINE, "ab")}y`;
    const a = doc.indexOf("ab");
    const partial = deleteRange(stateFor(doc), a, a + 1);
    expect(partial.text).toBe(`x${ins(MINE, "b")}y`);
    const emptied = deleteRange(stateFor(partial.text), a, a + 1);
    expect(emptied.text).toBe("xy");
  });

  it("Backspace right after an own insertion takes its last character", () => {
    const doc = `x${ins(MINE, "ab")}y`;
    const afterClose = doc.indexOf("y");
    const closeFrom = doc.indexOf(`<!--/mica:s:${MINE}-->`);
    const { text, caret } = deleteRange(stateFor(doc), closeFrom, afterClose);
    expect(text).toBe(`x${ins(MINE, "a")}y`);
    expect(caret).toBe(text.indexOf(`<!--/mica:s:${MINE}-->`));
  });

  it("a deletion inside the person's own s- changes nothing and moves the cursor past it", () => {
    const doc = `x${del(MINE, "abc")}y`;
    const b = doc.indexOf("b");
    const backward = deleteRange(stateFor(doc), b, b + 1);
    expect(backward.text).toBe(doc);
    expect(backward.caret).toBe(b);
    const forward = deleteRange(stateFor(doc), b, b + 1, "delete.forward");
    expect(forward.caret).toBe(b + 1);
  });

  it("Backspace on the marker of someone else's suggestion is refused", () => {
    const doc = `x${ins(THEIRS, "ab")}y`;
    const closeFrom = doc.indexOf(`<!--/mica:s:${THEIRS}-->`);
    const { text, refused } = deleteRange(stateFor(doc), closeFrom, doc.indexOf("y"));
    expect(text).toBe(doc);
    expect(refused).toBe(true);
  });

  it("a selection replaced is one token: s- then s+", () => {
    minted = 0;
    const { text, mintedTokens, caret } = run(stateFor("say hello world"), {
      changes: { from: 4, to: 9, insert: "HELLO" },
      selection: { anchor: 9 },
      userEvent: "input.type",
    });
    expect(text).toBe(`say ${del("minted0001", "hello")}${ins("minted0001", "HELLO")} world`);
    expect(mintedTokens).toEqual(["minted0001"]);
    expect(caret).toBe(text.lastIndexOf("<!--/mica:s:minted0001-->"));
  });

  it("a replaced line keeps the opening syntax its old and new text share outside the markers", () => {
    minted = 0;
    const doc = "- Bread\n- Rolls with seeds\n";
    const from = doc.indexOf("- Rolls");
    const { text, mintedTokens, caret } = run(stateFor(doc), {
      changes: { from, to: from + "- Rolls with seeds".length, insert: "- Rolls with poppy seeds" },
      userEvent: "input.paste",
    });
    expect(text).toBe(`- Bread\n- ${GUARD}${del("minted0001", "Rolls with seeds")}${ins("minted0001", "Rolls with poppy seeds")}\n`);
    expect(mintedTokens).toEqual(["minted0001"]);
    expect(caret).toBe(text.lastIndexOf("<!--/mica:s:minted0001-->"));
  });

  it("a heading's hashes and closing sequence stay outside a replacement of its text", () => {
    minted = 0;
    const doc = "## Venue ##\n";
    const { text } = run(stateFor(doc), { changes: { from: 0, to: doc.length - 1, insert: "## Main hall ##" }, userEvent: "input.paste" });
    expect(text).toBe(`## ${del("minted0001", "Venue")}${ins("minted0001", "Main hall")} ##\n`);
  });

  it("a replacement that changes the syntax itself is written as given", () => {
    minted = 0;
    const doc = "# Launch week\n";
    const { text } = run(stateFor(doc), { changes: { from: 0, to: 13, insert: "## Launch week" }, userEvent: "input.paste" });
    expect(text).toBe(`${GUARD}${del("minted0001", "# Launch week")}${ins("minted0001", "## Launch week")}\n`);
  });

  it("a replacement with the same text suggests nothing and changes nothing", () => {
    minted = 0;
    const { text, mintedTokens, refused } = run(stateFor("say hello"), { changes: { from: 4, to: 9, insert: "hello" }, userEvent: "input.paste" });
    expect(text).toBe("say hello");
    expect(mintedTokens).toEqual([]);
    expect(refused).toBe(false);
  });

  it("refuses a deletion across the edge of a suggestion", () => {
    const doc = `ab${del(MINE, "cd")}ef`;
    const { text, refused } = deleteRange(stateFor(doc), 1, doc.indexOf("ef") + 1);
    expect(text).toBe(doc);
    expect(refused).toBe(true);
  });

  it("keeps comment anchors inside a deleted range whole", () => {
    minted = 0;
    const doc = "ab<!--mica:c:cTokenAA-->cd<!--/mica:c:cTokenAA-->ef";
    const { text } = deleteRange(stateFor(doc), 0, doc.length);
    expect(markers.scan(text).segments.map((segment) => segment.kind)).toEqual(["s-", "c"]);
  });
});

describe("suggestMode: a marker with a guard", () => {
  it("Backspace over a guarded comment marker takes the whole marker, guard included, and changes nothing", () => {
    const doc = "- &#8288;<!--mica:c:cTokenAA-->Rolls<!--/mica:c:cTokenAA--> with seeds";
    const segment = at(markers.scan(doc).segments, 0);
    expect(segment.start).toBe(2);
    const { text, caret } = deleteRange(stateFor(doc), segment.start, segment.innerStart);
    expect(text).toBe(doc);
    expect(caret).toBe(segment.start);
  });
});

describe("suggestMode: what it leaves alone", () => {
  it("leaves a transaction from elsewhere untouched", () => {
    const { text } = run(stateFor("hello"), { changes: { from: 5, insert: "!" }, annotations: fromElsewhere.of(true) });
    expect(text).toBe("hello!");
  });

  it("leaves undo, redo and text being composed untouched", () => {
    expect(run(stateFor("hello"), { changes: { from: 5, insert: "!" }, userEvent: "undo" }).text).toBe("hello!");
    expect(run(stateFor("hello"), { changes: { from: 5, insert: "!" }, userEvent: "redo" }).text).toBe("hello!");
    expect(run(stateFor("hello"), { changes: { from: 5, insert: "!" }, userEvent: "input.type.compose" }).text).toBe("hello!");
  });

  it("leaves the review layer's own annotated changes untouched", () => {
    expect(run(stateFor("hello"), { changes: { from: 5, insert: "!" }, annotations: suggestBypass.of(true) }).text).toBe("hello!");
    expect(run(stateFor("hello"), { changes: { from: 5, insert: "!" }, annotations: commentAnchorAnnotation.of(true) }).text).toBe("hello!");
  });

  it("does nothing when the suggesting facet is off", () => {
    expect(typeAt(stateFor("hello", [], false), 5, "!").text).toBe("hello!");
  });

  it("rewrites a change made by a program like any other, and keeps its user event", () => {
    minted = 0;
    const { text, tr } = run(stateFor("hello world"), { changes: { from: 6, to: 11, insert: "there" }, userEvent: "input.batch" });
    expect(text).toBe(`hello ${del("minted0001", "world")}${ins("minted0001", "there")}`);
    expect(tr.isUserEvent("input.batch")).toBe(true);
  });

  it("is one change set, and so one undo step", () => {
    minted = 0;
    const state = stateFor("hello world", history());
    const tr = state.update({ changes: { from: 0, to: 5, insert: "HELLO" }, userEvent: "input.type" });
    let next = tr.state;
    expect(next.doc.toString()).toContain("<!--mica:s-:");
    const view = {
      state: next,
      dispatch(t: Transaction) {
        next = t.state;
      },
    };
    undo(view as never);
    expect(next.doc.toString()).toBe("hello world");
  });

  it("carries a request to stand alone in the undo history over to the rewrite", () => {
    const tr = stateFor("hello").update({ changes: { from: 5, insert: "!" }, userEvent: "input.type", annotations: isolateHistory.of("full") });
    expect(tr.annotation(isolateHistory)).toBe("full");
  });
});

describe("computeSuggestRewrite", () => {
  it("reports a pass for an edit wholly inside an own insertion", () => {
    const doc = `x${ins(MINE, "ab")}y`;
    const state = stateFor(doc, [], false);
    const tr = state.update({ changes: { from: doc.indexOf("ab") + 1, insert: "Q" }, userEvent: "input.type" });
    expect(computeSuggestRewrite(state, tr, options)).toEqual({ kind: "pass" });
  });
});

describe("suggestMode: never cuts a link, code or an HTML comment", () => {
  const md = markdown({ base: markdownLanguage, extensions: MICA_MARKDOWN_EXTENSIONS });
  const DOC = "Back to [Map A](../Map%20A.md) and on.";

  it("typing inside a link's destination proposes the whole link, then extends the same s+", () => {
    minted = 0;
    const where = DOC.indexOf("Map%20A.md");
    const first = typeAt(stateFor(DOC, md), where, "x");
    expect(first.text).toBe(`Back to ${del("minted0001", "[Map A](../Map%20A.md)")}${ins("minted0001", "[Map A](../xMap%20A.md)")} and on.`);
    expect(first.mintedTokens).toEqual(["minted0001"]);
    // The cursor sits right after the typed character, inside the new s+.
    expect(first.text.slice(first.caret - 1, first.caret)).toBe("x");
    expect(first.text.slice(first.caret).startsWith("Map%20A.md)<!--/mica:s:minted0001-->")).toBe(true);
    const second = typeAt(first.tr.state, first.caret, "y");
    expect(second.mintedTokens).toEqual([]);
    expect(second.text).toBe(`Back to ${del("minted0001", "[Map A](../Map%20A.md)")}${ins("minted0001", "[Map A](../xyMap%20A.md)")} and on.`);
  });

  it("several changes inside one link in one transaction are one suggestion for the whole link", () => {
    minted = 0;
    const label = DOC.indexOf("Map A");
    const dest = DOC.indexOf("../");
    const { text, mintedTokens, refused } = run(stateFor(DOC, md), {
      changes: [
        { from: label + 4, to: label + 5, insert: "B" },
        { from: dest, to: dest + 3, insert: "" },
      ],
      userEvent: "input.type",
    });
    expect(refused).toBe(false);
    expect(mintedTokens).toEqual(["minted0001"]);
    expect(text).toBe(`Back to ${del("minted0001", "[Map A](../Map%20A.md)")}${ins("minted0001", "[Map B](Map%20A.md)")} and on.`);
  });

  it("changes in two different links are two suggestions", () => {
    minted = 0;
    const two = "See [a](x.md) and [b](y.md)";
    const { text } = run(stateFor(two, md), {
      changes: [
        { from: two.indexOf("x"), to: two.indexOf("x") + 1, insert: "X" },
        { from: two.indexOf("y"), to: two.indexOf("y") + 1, insert: "Y" },
      ],
      userEvent: "input.type",
    });
    expect(text).toBe(`See ${del("minted0001", "[a](x.md)")}${ins("minted0001", "[a](X.md)")} and ${del("minted0002", "[b](y.md)")}${ins("minted0002", "[b](Y.md)")}`);
  });

  it("a deletion inside a link proposes the whole link without the deleted text", () => {
    minted = 0;
    const where = DOC.indexOf("../");
    const { text, caret } = deleteRange(stateFor(DOC, md), where, where + 3);
    expect(text).toBe(`Back to ${del("minted0001", "[Map A](../Map%20A.md)")}${ins("minted0001", "[Map A](Map%20A.md)")} and on.`);
    expect(text.slice(caret, caret + "Map%20A.md)".length)).toBe("Map%20A.md)");
  });

  it("a selection replaced inside an inline code span or an HTML comment takes the whole token", () => {
    minted = 0;
    const code = "Run `make old` now.";
    const inCode = code.indexOf("old");
    const replaced = run(stateFor(code, md), { changes: { from: inCode, to: inCode + 3, insert: "new" }, userEvent: "input.type" });
    expect(replaced.text).toBe(`Run ${del("minted0001", "`make old`")}${ins("minted0001", "`make new`")} now.`);
    const comment = "Text <!-- note old --> more.";
    const there = comment.indexOf("old");
    const out = run(stateFor(comment, md), { changes: { from: there, to: there + 3, insert: "new" }, userEvent: "input.type" });
    expect(out.text).toBe(`Text ${del("minted0002", "<!-- note old -->")}${ins("minted0002", "<!-- note new -->")} more.`);
  });

  it("an edit beside a link stays as small as it was", () => {
    minted = 0;
    const { text } = typeAt(stateFor(DOC, md), DOC.indexOf(" and"), "!");
    expect(text).toBe(`Back to [Map A](../Map%20A.md)${ins("minted0001", "!")} and on.`);
  });

  it("refuses to widen over a suggestion inside the token", () => {
    const marked = `Back to [Map A](${ins(THEIRS, "../")}Map%20A.md) and on.`;
    const where = marked.indexOf("Map%20A.md");
    const { refused, reason, text } = typeAt(stateFor(marked, md), where + 3, "x");
    expect(refused).toBe(true);
    expect(reason).toBe("nested");
    expect(text).toBe(marked);
  });

  it("does not grow an own deletion into a token beside it: the whole token is proposed", () => {
    minted = 0;
    const doc = `See [a](x.md)${del(MINE, "!")} now`;
    const close = doc.indexOf(")");
    const { text, mintedTokens } = deleteRange(stateFor(doc, md), close - 1, close);
    expect(mintedTokens).toEqual(["minted0001"]);
    expect(text).toBe(`See ${del("minted0001", "[a](x.md)")}${ins("minted0001", "[a](x.m)")}${del(MINE, "!")} now`);
  });
});

// The cursor must end up right after what was typed, wherever the format
// library put the suggestion: the next character goes where the cursor is, so
// a cursor left before the typed text, or further along, puts the next one in
// the wrong place.
describe("suggestMode: typing on after the first character", () => {
  const comment = (token: string, text: string) => `<!--mica:c:${token}-->${text}<!--/mica:c:${token}-->`;

  /** Type `text` one character at a time, each where the cursor was left, from the selection `[from, to)`. */
  function typeOn(doc: string, from: number, to: number, text: string) {
    let state = stateFor(doc).update({ selection: { anchor: from, head: to } }).state;
    for (const char of text) {
      const main = state.selection.main;
      const result = run(state, { changes: { from: main.from, to: main.to, insert: char }, selection: { anchor: main.from + 1 }, userEvent: "input.type" });
      expect(result.refused).toBe(false);
      state = result.tr.state;
    }
    const written = state.doc.toString();
    const mine = must(
      markers.scan(written).segments.find((segment) => segment.kind === "s+" && segment.token.startsWith("minted")),
      "the insertion",
    );
    return { written, inserted: mine.inner, caret: state.selection.main.head, typedEnd: mine.innerStart + mine.inner.indexOf(text) + text.length };
  }

  it("keeps the order in a link whose text holds a comment, which the proposed link leaves out", () => {
    const doc = `see [ab${comment(THEIRS, "cd")}ef](https://x.test) end`;
    const { inserted, caret, typedEnd } = typeOn(doc, doc.indexOf("f]("), doc.indexOf("f]("), "xyz");
    expect(inserted).toBe("[abcdexyzf](https://x.test)");
    expect(caret).toBe(typedEnd);
  });

  it("keeps the order in a link after a comment that ends in it", () => {
    const doc = `a [${comment(THEIRS, "one")} two](https://x.test) b`;
    const { inserted, caret, typedEnd } = typeOn(doc, doc.indexOf(" two"), doc.indexOf(" two"), "xyz");
    expect(inserted).toBe("[onexyz two](https://x.test)");
    expect(caret).toBe(typedEnd);
  });

  it("keeps the order when typing starts inside a marker that has lost its partner", () => {
    const orphan = `<!--mica:c:${THEIRS}-->`;
    const doc = `a ${orphan} b`;
    const { written, inserted, caret, typedEnd } = typeOn(doc, 5, 5, "xyz");
    // The format writes the suggestion after the marker, not inside it.
    expect(written.startsWith(`a ${orphan}<!--mica:s+:`)).toBe(true);
    expect(inserted).toBe("xyz");
    expect(caret).toBe(typedEnd);
  });

  it("keeps the order when a selection that ends inside such a marker is typed over", () => {
    const doc = `one two <!--mica:c:${THEIRS}--> three`;
    const { written, inserted, caret, typedEnd } = typeOn(doc, 4, 12, "xyz");
    expect(inserted).toBe("xyz");
    expect(caret).toBe(typedEnd);
    expect(markers.strip(written)).toContain("xyz");
  });

  it("leaves the cursor at the insertion's end when what was typed ends with syntax the line keeps", () => {
    // The heading's closing `#` is shared by the old text and the new, so it stays outside the markers.
    const doc = "para one\n\n# Head #\n\nlast";
    const from = doc.indexOf("Head");
    const { text, caret } = run(stateFor(doc), { changes: { from, to: from + 6, insert: "New #" }, selection: { anchor: from + 5 }, userEvent: "input.paste" });
    const mine = must(
      markers.scan(text).segments.find((segment) => segment.kind === "s+"),
      "the insertion",
    );
    expect(mine.inner).toBe("New");
    expect(caret).toBe(mine.innerEnd);
  });
});

describe("suggestMode: where the format refuses", () => {
  it("refuses an edit inside a fenced code block, with the format's reason", () => {
    const doc = "Intro\n\n```py\nprices = load()\n```\n";
    const { text, refused, reason } = typeAt(stateFor(doc), doc.indexOf("load"), "re");
    expect(text).toBe(doc);
    expect(refused).toBe(true);
    expect(reason).toBe("inside_code_block");
  });

  it("refuses an edit in front matter", () => {
    const doc = "---\ntitle: Plan\n---\n\nBody.\n";
    const { text, reason } = typeAt(stateFor(doc), doc.indexOf("Plan"), "The ");
    expect(text).toBe(doc);
    expect(reason).toBe("inside_front_matter");
  });

  it("refuses text that would break a table, and allows text that stays in its cell", () => {
    minted = 0;
    const doc = "| Item | Price |\n| --- | --- |\n| Rolls | 2 |\n";
    const inCell = doc.indexOf("Rolls") + 5;
    const broken = typeAt(stateFor(doc), inCell, " | 3");
    expect(broken.text).toBe(doc);
    expect(broken.reason).toBe("table_structure");
    minted = 0;
    const kept = typeAt(stateFor(doc), inCell, " and buns");
    expect(kept.text).toBe(doc.replace("Rolls", `Rolls${ins("minted0001", " and buns")}`));
  });

  it("refuses a token the format does not accept", () => {
    const state = EditorState.create({
      doc: "hello",
      extensions: [anchorScanField, suggestingFacet.of(true), suggestModeExtension({ ...options, mintToken: () => "no" })],
    });
    const { text, reason } = typeAt(state, 5, "!");
    expect(text).toBe("hello");
    expect(reason).toBe("invalid_token");
  });
});
