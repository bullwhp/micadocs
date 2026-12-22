// SPDX-License-Identifier: MIT
/**
 * Fenced code blocks: reading one's content, and which info strings name a
 * diagram this package marks for a host to draw.
 */
import type { SyntaxNode } from "@lezer/common";

/** A document's source: the whole string, or a way to read a range of it. */
export type SourceText = string | ((from: number, to: number) => string);

/** A reader over either form of `SourceText`. */
export function sourceReader(doc: SourceText): (from: number, to: number) => string {
  return typeof doc === "string" ? (from, to) => doc.slice(from, to) : doc;
}

/**
 * A `FencedCode` node's content, without the prefixes its lines carry inside
 * a container. At the top level the body is one `CodeText` node. Inside a
 * list item or a block quote there is one per line, and the gap between two
 * holds a line break and the container's prefix (`> `, an item's
 * indentation). So a gap adds only the line breaks it holds, which also
 * keeps a blank line inside the fence; where neither side has one, it adds
 * one.
 */
export function fencedCodeContent(doc: SourceText, node: SyntaxNode): string {
  const read = sourceReader(doc);
  let out = "";
  let previousEnd = -1;
  for (const piece of node.getChildren("CodeText")) {
    if (previousEnd >= 0) {
      const breaks = read(previousEnd, piece.from).split("\n").length - 1;
      out += "\n".repeat(breaks > 0 ? breaks : out.endsWith("\n") ? 0 : 1);
    }
    out += read(piece.from, piece.to);
    previousEnd = piece.to;
  }
  return out;
}

/** A fence's info string as written, or the empty string when it has none. */
export function fenceInfoOf(doc: SourceText, node: SyntaxNode): string {
  const info = node.name === "FencedCode" ? node.getChild("CodeInfo") : null;
  return info ? sourceReader(doc)(info.from, info.to) : "";
}

/** The fence languages marked for drawing: a diagram, a chart and a wireframe. */
export const DIAGRAM_LANGUAGES = ["mermaid", "vega-lite", "wirelith"] as const;
export type DiagramLanguage = (typeof DIAGRAM_LANGUAGES)[number];

/** Another spelling of a language's fence. A `vega` fence is not one: it stays code. */
const DIAGRAM_ALIASES: Readonly<Record<string, DiagramLanguage>> = { vegalite: "vega-lite" };

/**
 * The diagram language a fence's info string names, or null. Only the first
 * word counts, compared exactly and without regard to letter case:
 * `mermaid`, `Mermaid title`, `vegalite`. Never part of a word.
 *
 * The answer is one of a closed set, so it is safe to write as an attribute
 * value whatever the document says.
 */
export function diagramLanguageOf(info: string | null | undefined): DiagramLanguage | null {
  const word = (info ?? "").trim().split(/\s+/, 1)[0]?.toLowerCase() ?? "";
  if ((DIAGRAM_LANGUAGES as readonly string[]).includes(word)) return word as DiagramLanguage;
  return Object.hasOwn(DIAGRAM_ALIASES, word) ? DIAGRAM_ALIASES[word]! : null;
}
