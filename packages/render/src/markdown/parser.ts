// SPDX-License-Identifier: MIT
/**
 * The one Markdown parser this package reads a document with: CommonMark
 * with tables, task lists, strikethrough and autolinks, subscript,
 * superscript and emoji, plus this package's footnotes and math. A callout
 * needs no parser change (it is a block quote whose first line is a marker)
 * and neither does a collapsible section (it is raw HTML read through the
 * allowlist).
 *
 * Subscript, superscript and emoji are parsed only, so that the tree
 * matches an editor's: the renderer shows each as it was written.
 *
 * A renderer and an editor that parse through the same configuration agree
 * on what a document holds. An editor built on a Markdown language that
 * already has the first group adds `MARKDOWN_EXTENSIONS` to it.
 */
import { Emoji, GFM, Subscript, Superscript, parser, type MarkdownConfig, type MarkdownExtension, type MarkdownParser } from "@lezer/markdown";
import { Footnotes } from "./footnotes.js";
import { MathExtension } from "./math.js";

/** What this package adds to a parser that already reads tables, task lists, strikethrough and autolinks. */
export const MARKDOWN_EXTENSIONS: MarkdownConfig[] = [...Footnotes, ...MathExtension];

/** Every extension `markdownParser` is configured with, base group first. */
export const ALL_MARKDOWN_EXTENSIONS: MarkdownExtension[] = [GFM, Subscript, Superscript, Emoji, ...MARKDOWN_EXTENSIONS];

/** What is drawn beyond CommonMark, by name. */
export const RENDERED_MARKDOWN_EXTENSIONS = [
  "tables",
  "task lists",
  "table cell checkboxes",
  "strikethrough",
  "autolinks",
  "footnotes",
  "callouts",
  "collapsible sections",
  "page breaks",
  "math",
  "recipes",
] as const;

let configured: MarkdownParser | null = null;

/** The configured parser. One shared instance. */
export function markdownParser(): MarkdownParser {
  configured ??= parser.configure(ALL_MARKDOWN_EXTENSIONS);
  return configured;
}
