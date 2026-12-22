// SPDX-License-Identifier: MIT
/**
 * The one Markdown parser the package reads a document with: the
 * `markdownLanguage` of `@codemirror/lang-markdown` (CommonMark with tables,
 * task lists, strikethrough and autolinks) plus the package's own syntax
 * extensions. Everything that needs to know what a document holds parses
 * through this, so the editor and the helpers agree.
 */
import { markdownLanguage } from "@codemirror/lang-markdown";
import type { MarkdownConfig, MarkdownParser } from "@lezer/markdown";
import { MARKDOWN_EXTENSIONS } from "@micadocs/render";

/**
 * The syntax extensions added on top of `markdownLanguage`, for
 * `markdown({ extensions })`: footnotes and math, as the renderer reads them.
 */
export const MICA_MARKDOWN_EXTENSIONS: MarkdownConfig[] = MARKDOWN_EXTENSIONS;

let configured: MarkdownParser | null = null;

/** The parser of `markdownLanguage`, configured with `MICA_MARKDOWN_EXTENSIONS`. */
export function micaMarkdownParser(): MarkdownParser {
  // A language's parser is typed as the general parser; this one is a Markdown parser.
  configured ??= (markdownLanguage.parser as MarkdownParser).configure(MICA_MARKDOWN_EXTENSIONS);
  return configured;
}
