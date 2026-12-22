// SPDX-License-Identifier: MIT
/** Small pieces the three block previews share. */
import type { SyntaxNode } from "@lezer/common";

export { selectionTouchesBlock } from "../extensions/selection.js";

/**
 * The columns a block widget is indented by: the text before the block on
 * its line, without the quote marks (a quote shows as a bar, not as a
 * margin), with a tab running to the next multiple of four. `- ` gives 2,
 * `1. ` gives 3 and `> - ` gives 2. Never more than 40.
 */
export function indentColumns(before: string): number {
  const withoutQuotes = before.replace(/>[ ]?/g, "");
  let columns = 0;
  for (const char of withoutQuotes) {
    columns += char === "\t" ? 4 - (columns % 4) : 1;
  }
  return Math.min(columns, 40);
}

/** How many block quotes `node` sits inside. */
export function quoteDepthOf(node: SyntaxNode): number {
  let depth = 0;
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (parent.name === "Blockquote") depth++;
  }
  return depth;
}

/**
 * Whether a `FencedCode` node has its closing fence. An unclosed fence runs
 * to the end of the document, and replacing that with a widget would
 * swallow whatever is typed below it.
 */
export function isClosedFence(node: SyntaxNode): boolean {
  return node.getChildren("CodeMark").length >= 2;
}

/** Indent a block widget to its list item's text, and give a quoted one the quote's bar. */
export function applyBlockLayout(dom: HTMLElement, indent: number, quoteDepth: number): void {
  dom.style.setProperty("--diagram-indent", `${indent}ch`);
  dom.classList.toggle("cm-diagram-block--quoted", quoteDepth > 0);
}

/**
 * One button of a block's toolbar, drawn as an icon. Being
 * `contenteditable=false` and swallowing the mouse press keep the editor's
 * caret and focus where they were. `icon` is path data and is set only as a
 * path's `d` attribute; `label` and `tooltip` are set as attributes.
 */
export function blockButton(icon: string, label: string, tooltip: string, onClick: () => void): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "cm-diagram-action";
  button.setAttribute("aria-label", label);
  button.dataset.tooltip = tooltip;
  button.contentEditable = "false";
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "16");
  svg.setAttribute("height", "16");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  const shape = document.createElementNS("http://www.w3.org/2000/svg", "path");
  shape.setAttribute("d", icon);
  shape.setAttribute("fill", "currentColor");
  svg.appendChild(shape);
  button.appendChild(svg);
  button.addEventListener("mousedown", (event) => event.preventDefault());
  button.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    onClick();
  });
  return button;
}
