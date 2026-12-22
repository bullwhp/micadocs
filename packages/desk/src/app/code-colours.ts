// SPDX-License-Identifier: MIT
/**
 * The colours of fenced code in the editor, which the editor package leaves
 * to the application. On a light page it is the editor library's default
 * highlight style, which the editor package's sheet is written over. That
 * style's colours are dark, so on a dark page the same kinds of token get
 * light ones.
 */
import { HighlightStyle, defaultHighlightStyle, syntaxHighlighting } from "@codemirror/language";
import type { Extension } from "@codemirror/state";
import { tags } from "@lezer/highlight";

const onDark = HighlightStyle.define(
  [
    { tag: tags.meta, color: "#a5a2b0" },
    { tag: tags.link, textDecoration: "underline" },
    { tag: tags.heading, textDecoration: "underline", fontWeight: "bold" },
    { tag: tags.emphasis, fontStyle: "italic" },
    { tag: tags.strong, fontWeight: "bold" },
    { tag: tags.strikethrough, textDecoration: "line-through" },
    { tag: tags.keyword, color: "#c9a3f5" },
    { tag: [tags.atom, tags.bool, tags.url, tags.contentSeparator, tags.labelName], color: "#8fb4ff" },
    { tag: [tags.literal, tags.inserted], color: "#8fd9a8" },
    { tag: [tags.string, tags.deleted], color: "#ff9d8f" },
    { tag: [tags.regexp, tags.escape, tags.special(tags.string)], color: "#ffb86b" },
    { tag: tags.definition(tags.variableName), color: "#8fb4ff" },
    { tag: tags.local(tags.variableName), color: "#b9aaff" },
    { tag: [tags.typeName, tags.namespace], color: "#6fdcb0" },
    { tag: tags.className, color: "#7fcfe6" },
    { tag: [tags.special(tags.variableName), tags.macroName], color: "#8fd6f0" },
    { tag: tags.definition(tags.propertyName), color: "#9fc0ff" },
    { tag: tags.comment, color: "#d9a86a" },
    { tag: tags.invalid, color: "#ff7a7a" },
  ],
  { themeType: "dark" },
);

/** The default style on a light page, and its light-on-dark twin on a dark one. */
export const codeColours: Extension = [syntaxHighlighting(onDark), syntaxHighlighting(defaultHighlightStyle, { fallback: true })];
