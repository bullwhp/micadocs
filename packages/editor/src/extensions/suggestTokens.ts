// SPDX-License-Identifier: MIT
/**
 * The tokens a suggestion's `s-` and `s+` markers may wrap whole but never
 * cut. Markers inside a link's destination leave no link for any reader. So
 * an edit whose range starts or ends strictly inside a link, an image, a
 * wiki link, an autolink or bare address, an inline code span or an HTML
 * comment widens to the whole token, and the suggestion then marks the
 * whole old token deleted and the whole new one inserted.
 *
 * The conformance cases named `suggest-…` under `placement` pin the answers.
 * The pattern finds every token but code spans, which come from the parse.
 */
import { syntaxTree } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";

export interface TokenSpan {
  from: number;
  to: number;
}

/**
 * One token per match, in order: an HTML comment that is not a marker; a
 * Markdown link or image (any destination on its line, with one level of
 * nested brackets in the label and of parentheses in the destination, so an
 * unparsed `[a](b c)` counts too); a `[[wiki]]` link; a `<scheme:…>`
 * autolink; a bare http(s) address, its trailing punctuation left out.
 */
export const SUGGEST_TOKEN_SOURCE =
  "<!--(?!/?mica:)[\\s\\S]*?-->" +
  "|(?<!\\\\)!?\\[(?:[^\\[\\]\\n]|\\[[^\\[\\]\\n]*\\])*\\]\\((?:[^()\\n]|\\([^()\\n]*\\))*\\)" +
  "|\\[\\[[^\\[\\]\\n]+\\]\\]" +
  "|<[A-Za-z][A-Za-z0-9+.-]{1,31}:[^<>\\s]*>" +
  "|https?://[^\\s<>()\\[\\]]*[^\\s<>()\\[\\].,:;!?'\"*_~]";

/** How far either side of an edit is scanned for tokens. A token longer than this is not seen whole. */
export const SUGGEST_TOKEN_WINDOW = 2000;

/** The pattern's tokens in `text`, as spans moved by `offset`. Code spans are the caller's to add. */
export function suggestionTokenSpans(text: string, offset = 0): TokenSpan[] {
  const spans: TokenSpan[] = [];
  for (const match of text.matchAll(new RegExp(SUGGEST_TOKEN_SOURCE, "g"))) {
    spans.push({ from: offset + match.index, to: offset + match.index + match[0].length });
  }
  return spans;
}

/**
 * The tokens around `[from, to)` in `state`: the pattern's, over the whole
 * lines within `SUGGEST_TOKEN_WINDOW` of the edit, and the parse's inline
 * code spans there.
 */
export function suggestTokenSpansAround(state: EditorState, from: number, to: number): TokenSpan[] {
  const { doc } = state;
  const windowFrom = doc.lineAt(Math.max(0, from - SUGGEST_TOKEN_WINDOW)).from;
  const windowTo = doc.lineAt(Math.min(doc.length, to + SUGGEST_TOKEN_WINDOW)).to;
  const spans = suggestionTokenSpans(doc.sliceString(windowFrom, windowTo), windowFrom);
  syntaxTree(state).iterate({
    from: windowFrom,
    to: windowTo,
    enter(ref) {
      if (ref.name === "InlineCode") {
        spans.push({ from: ref.from, to: ref.to });
        return false;
      }
      // A code block holds no inline code, so there is no need to go into one.
      return ref.name !== "FencedCode" && ref.name !== "CodeBlock";
    },
  });
  return spans.sort((a, b) => a.from - b.from || a.to - b.to);
}

/**
 * `[from, to)` widened out of every token it cuts. An end strictly inside a
 * token takes the whole token, and a point strictly inside one becomes that
 * whole token; this repeats until nothing is cut. A range that only touches
 * a token, or holds a whole one, comes back unchanged.
 */
export function suggestionSafeRange(spans: readonly TokenSpan[], from: number, to: number): TokenSpan {
  let start = from;
  let end = to;
  for (;;) {
    let nextStart = start;
    let nextEnd = end;
    for (const span of spans) {
      if (start === end) {
        if (span.from < start && start < span.to) {
          nextStart = Math.min(nextStart, span.from);
          nextEnd = Math.max(nextEnd, span.to);
        }
        continue;
      }
      if (span.from < start && start < span.to) {
        nextStart = Math.min(nextStart, span.from);
      }
      if (span.from < end && end < span.to) {
        nextEnd = Math.max(nextEnd, span.to);
      }
    }
    if (nextStart === start && nextEnd === end) {
      return { from: start, to: end };
    }
    start = nextStart;
    end = nextEnd;
  }
}
