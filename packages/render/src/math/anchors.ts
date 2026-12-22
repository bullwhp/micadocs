// SPDX-License-Identifier: MIT
/**
 * Comment and suggestion markers that sit inside a math expression. Whatever
 * they are, the typesetter never sees them:
 *
 * - a comment's markers are lifted out, so its highlight covers the whole
 *   typeset expression;
 * - a pending suggestion is shown as a replacement of the whole expression:
 *   the expression with every suggestion rejected, then the expression with
 *   every suggestion accepted. A change inside typeset math has no readable
 *   form.
 *
 * This works on a render's placeholders and on a document's raw markers
 * alike.
 */
import { MARKER_SHAPE_RE, anchorPlaceholderPattern, parseAnchorPlaceholder, type AnchorKind } from "../anchors.js";

interface Piece {
  text: string;
  /** The suggestion kinds this text sits inside. */
  inside: Set<"s+" | "s-">;
}

/** What a math source holds once its markers are taken apart. */
export interface MathAnchorSplit {
  /** Every marker removed and the text as written: suggested insertions and deletions are both kept. */
  plain: string;
  /** Every suggestion rejected: the expression as it stands. */
  before: string;
  /** Every suggestion accepted: the expression as proposed. */
  after: string;
  /** The tokens of comments anchored inside, in order of opening. */
  comments: string[];
  /** The tokens of suggestions, in order of opening. One token may both delete and insert. */
  suggestions: string[];
}

interface MarkerHit {
  index: number;
  length: number;
  kind: AnchorKind | "s";
  edge: "open" | "close";
  token: string;
}

function split(source: string, hits: MarkerHit[]): MathAnchorSplit {
  const pieces: Piece[] = [];
  const comments: string[] = [];
  const suggestions: string[] = [];
  // Which suggestion kind each open token is: a close marker spells both as `s`.
  const openKinds = new Map<string, "s+" | "s-">();
  let cursor = 0;
  for (const hit of hits) {
    if (hit.index > cursor) {
      pieces.push({ text: source.slice(cursor, hit.index), inside: new Set(openKinds.values()) });
    }
    cursor = hit.index + hit.length;
    if (hit.kind === "c") {
      if (hit.edge === "open" && !comments.includes(hit.token)) comments.push(hit.token);
      continue;
    }
    if (hit.edge === "open" && (hit.kind === "s+" || hit.kind === "s-")) {
      openKinds.set(hit.token, hit.kind);
      if (!suggestions.includes(hit.token)) suggestions.push(hit.token);
    } else if (hit.edge === "close") {
      openKinds.delete(hit.token);
    }
  }
  if (cursor < source.length) {
    pieces.push({ text: source.slice(cursor), inside: new Set(openKinds.values()) });
  }
  return {
    plain: pieces.map((p) => p.text).join(""),
    before: pieces
      .filter((p) => !p.inside.has("s+"))
      .map((p) => p.text)
      .join(""),
    after: pieces
      .filter((p) => !p.inside.has("s-"))
      .map((p) => p.text)
      .join(""),
    comments,
    suggestions,
  };
}

/**
 * Take apart a math source that carries a render's placeholders, which are
 * the ones written with that render's `key`. Anything else shaped like a
 * placeholder is the author's own text and stays in the expression.
 */
export function splitMathPlaceholders(source: string, key: string): MathAnchorSplit {
  const hits: MarkerHit[] = [];
  for (const match of source.matchAll(anchorPlaceholderPattern(key))) {
    const parsed = parseAnchorPlaceholder(match[1]!, match[2]!, match[3]!);
    // A run that does not decode is still removed: it is never math.
    hits.push({
      index: match.index ?? 0,
      length: match[0].length,
      kind: parsed?.kind ?? "c",
      edge: parsed?.edge ?? "close",
      token: parsed?.token ?? "",
    });
  }
  return split(source, hits);
}

/** Take apart a math source that carries the document's raw `<!--mica:...-->` markers. */
export function splitMathMarkers(source: string): MathAnchorSplit {
  const hits: MarkerHit[] = [];
  for (const match of source.matchAll(new RegExp(MARKER_SHAPE_RE.source, "g"))) {
    hits.push({
      index: match.index ?? 0,
      length: match[0].length,
      kind: match[2] as AnchorKind | "s",
      edge: match[1] === "/" ? "close" : "open",
      token: match[3]!,
    });
  }
  return split(source, hits);
}
