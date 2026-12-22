// SPDX-License-Identifier: MIT
/**
 * Accepting and rejecting a suggestion, and removing a thread's markers,
 * as changes to the editor's document.
 *
 * `markers` in `@micadocs/core` says what each of these leaves: its
 * `accept`, `reject` and `remove` give the whole new text. An editor wants
 * more than the text: the cursor, other threads' positions and anything
 * else that follows the document should stay with the text that is kept.
 * So the change is made of cuts, one for each marker or dropped segment,
 * and the kept text is never touched. The cuts are checked against the
 * library's text before they are used, and if they ever gave anything
 * else, one change that replaces what differs is used in their place. The
 * document always ends up exactly what the library says.
 */
import type { EditorView } from "@codemirror/view";
import { markers } from "@micadocs/core";
import { suggestBypass } from "./commentAnchorDecorations.js";
import { changeBetween, type TextChange } from "./textChange.js";

/** What to do with a token's markers: keep a suggestion's new text, keep its old text, or keep everything and drop the markers. */
export type MarkerDecision = "accept" | "reject" | "remove";

function resultOf(text: string, token: string, decision: MarkerDecision): string | null {
  if (decision === "accept") {
    return markers.accept(text, token);
  }
  return decision === "reject" ? markers.reject(text, token) : markers.remove(text, token);
}

function cutsOf(text: string, token: string, decision: MarkerDecision): TextChange[] {
  const cuts: TextChange[] = [];
  if (decision === "remove") {
    for (const hit of markers.markerHits(text)) {
      if (hit.token === token) {
        cuts.push({ from: hit.start, to: hit.end, insert: "" });
      }
    }
    return cuts;
  }
  const kept = decision === "accept" ? "s+" : "s-";
  for (const segment of markers.scan(text).segments) {
    if (segment.token !== token) {
      continue;
    }
    if (segment.kind === kept) {
      cuts.push({ from: segment.start, to: segment.innerStart, insert: "" }, { from: segment.innerEnd, to: segment.end, insert: "" });
    } else {
      cuts.push({ from: segment.start, to: segment.end, insert: "" });
    }
  }
  return cuts.sort((a, b) => a.from - b.from);
}

function applyCuts(text: string, cuts: readonly TextChange[]): string | null {
  let out = "";
  let at = 0;
  for (const cut of cuts) {
    if (cut.from < at) {
      return null;
    }
    out += text.slice(at, cut.from);
    at = cut.to;
  }
  return out + text.slice(at);
}

/**
 * The changes that carry out `decision` for `token` in `text`, in order
 * and not overlapping, or null when the format library says there is
 * nothing to do: the token is not in the text, or for `accept` and
 * `reject` it is not a suggestion.
 */
export function markerDecisionChanges(text: string, token: string, decision: MarkerDecision): TextChange[] | null {
  const result = resultOf(text, token, decision);
  if (result === null) {
    return null;
  }
  const cuts = cutsOf(text, token, decision);
  if (applyCuts(text, cuts) === result) {
    return cuts;
  }
  const change = changeBetween(text, result);
  return change ? [change] : [];
}

function decide(view: EditorView, token: string, decision: MarkerDecision): boolean {
  if (view.state.readOnly) {
    return false;
  }
  const changes = markerDecisionChanges(view.state.doc.toString(), token, decision);
  if (!changes || changes.length === 0) {
    return false;
  }
  view.dispatch({ changes, annotations: suggestBypass.of(true) });
  return true;
}

/**
 * Accept suggestion `token`: its new text stays, its old text goes, and
 * its markers go, as one change. False when the document is read-only or
 * holds no such suggestion.
 */
export function acceptSuggestion(view: EditorView, token: string): boolean {
  return decide(view, token, "accept");
}

/** Reject suggestion `token`: the reverse of `acceptSuggestion`. */
export function rejectSuggestion(view: EditorView, token: string): boolean {
  return decide(view, token, "reject");
}

/**
 * Remove every marker that carries `token` and keep the text, orphan
 * markers included. This is how a comment that was started and not kept is
 * taken back. False when the document is read-only or holds no such marker.
 */
export function removeAnchor(view: EditorView, token: string): boolean {
  return decide(view, token, "remove");
}
