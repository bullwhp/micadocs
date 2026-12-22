// SPDX-License-Identifier: MIT
/**
 * Finding the drawn fences of a Markdown document. This entry point is apart
 * from the main one because it brings a Markdown parser with it; a host that
 * only draws placeholders a renderer already marked does not need it.
 */
import type { SyntaxNode } from "@lezer/common";
import { GFM, parser } from "@lezer/markdown";
import { diagramLanguageOf, type DiagramLanguage } from "./registry.js";
import { normalizeDiagramSource } from "./source.js";

const markdownParser = parser.configure(GFM);

/**
 * The content of a `FencedCode` node, without the container prefixes its
 * lines carry. At the top level the body is one `CodeText` node. Inside a
 * list item or a block quote the parser gives one `CodeText` per line, and
 * the gaps between them hold only a line break and the container's prefix
 * (`> `, or the item's indentation). So a gap adds its line breaks and
 * nothing else, which also keeps a blank line inside the fence. The result is
 * not yet normalized.
 */
export function fencedCodeContent(doc: string | ((from: number, to: number) => string), node: SyntaxNode): string {
  const slice = typeof doc === "string" ? (from: number, to: number) => doc.slice(from, to) : doc;
  const pieces = node.getChildren("CodeText");
  let out = "";
  for (const [index, piece] of pieces.entries()) {
    if (index > 0) {
      // A piece may end with its own line break. A gap adds the breaks it
      // holds (a blank line inside the fence), or one when neither side has it.
      const breaks = (slice(pieces[index - 1]!.to, piece.from).match(/\n/g) ?? []).length;
      out += "\n".repeat(breaks || (out.endsWith("\n") ? 0 : 1));
    }
    out += slice(piece.from, piece.to);
  }
  return out;
}

/** A drawn fence found in a Markdown document. */
export interface DiagramFence {
  lang: DiagramLanguage;
  /** The fence's source, normalized. */
  source: string;
}

/** Every drawn fence in `markdown`, in document order. */
export function extractDiagramFences(markdown: string): DiagramFence[] {
  const tree = markdownParser.parse(markdown);
  const fences: DiagramFence[] = [];
  tree.iterate({
    enter(ref) {
      if (ref.name !== "FencedCode") return;
      const info = ref.node.getChild("CodeInfo");
      const lang = diagramLanguageOf(info ? markdown.slice(info.from, info.to) : "");
      if (lang) fences.push({ lang, source: normalizeDiagramSource(fencedCodeContent(markdown, ref.node)) });
      return false;
    },
  });
  return fences;
}
