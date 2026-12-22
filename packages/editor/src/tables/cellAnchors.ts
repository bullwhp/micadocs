// SPDX-License-Identifier: MIT
/**
 * Comment anchors and suggestions inside a table cell that is drawn, not
 * edited.
 *
 * Such a cell's HTML comes from the renderer, which swaps each paired
 * marker for a placeholder: a short run of plain text that passes through
 * parsing and escaping unchanged. Once that HTML is in the cell, this
 * module finds the placeholders in its text and turns each pair into an
 * element around what lies between them.
 *
 * Everything is built from elements and text. The one value read from a
 * placeholder is its token, which has matched the format's token pattern
 * before it is written into an attribute.
 */
import { ANCHOR_PLACEHOLDER_DELIMITER, anchorPlaceholderPattern, isAnchorKey, parseAnchorPlaceholder, type AnchorKind, type AnchorPlaceholder } from "@micadocs/render";

/** One thing between two placeholders: a run of text, or an element that is wrapped whole. */
type Unit = Text | Element;

/** The element drawn around each kind's text, with its class. */
const WRAPPERS: Record<AnchorKind, [tag: "mark" | "ins" | "del", className: string]> = {
  c: ["mark", "comment-anchor-reading"],
  "s+": ["ins", "suggest-ins-reading"],
  "s-": ["del", "suggest-del-reading"],
};

/** Elements that are wrapped as one piece: typeset math, an image, a checkbox. Their insides are never looked at. */
function isWhole(el: Element): boolean {
  return el.classList.contains("md-math") || el.tagName === "IMG" || el.tagName === "INPUT";
}

/** Cut `node` into text nodes so that each placeholder is a node of its own, and say which of the pieces are placeholders. */
function splitPlaceholders(node: Text, found: Map<Text, AnchorPlaceholder | null>, key: string): Text[] {
  const text = node.data;
  const pieces: Text[] = [];
  const doc = node.ownerDocument;
  let cursor = 0;
  for (const match of text.matchAll(anchorPlaceholderPattern(key))) {
    const at = match.index ?? 0;
    if (at > cursor) {
      pieces.push(doc.createTextNode(text.slice(cursor, at)));
    }
    const piece = doc.createTextNode(match[0]);
    found.set(piece, parseAnchorPlaceholder(match[1]!, match[2]!, match[3]!));
    pieces.push(piece);
    cursor = at + match[0].length;
  }
  if (pieces.length === 0) {
    return [node];
  }
  if (cursor < text.length) {
    pieces.push(doc.createTextNode(text.slice(cursor)));
  }
  node.replaceWith(...pieces);
  return pieces;
}

/** Every unit under `root`, in the order it is read. */
function unitsOf(root: Node, found: Map<Text, AnchorPlaceholder | null>, key: string, out: Unit[] = []): Unit[] {
  for (const child of Array.from(root.childNodes)) {
    if (child.nodeType === 3) {
      const text = child as Text;
      out.push(...(text.data.includes(ANCHOR_PLACEHOLDER_DELIMITER) ? splitPlaceholders(text, found, key) : [text]));
    } else if (child.nodeType === 1) {
      const el = child as Element;
      if (isWhole(el)) {
        out.push(el);
      } else {
        unitsOf(el, found, key, out);
      }
    }
  }
  return out;
}

/**
 * Turn the marker placeholders in a drawn cell into elements: a comment's
 * text in `<mark class="comment-anchor-reading">`, a suggested insertion in
 * `<ins class="suggest-ins-reading">`, a suggested deletion in
 * `<del class="suggest-del-reading">`, and a comment on a point as an empty
 * `<span class="comment-point-reading">`. Each carries its thread's token
 * as `data-anchor-token`. The placeholders themselves are removed, paired
 * or not.
 *
 * Only a placeholder written with `anchorKey`, the key of the render that
 * made this cell's HTML, is one: text an author typed in the shape of a
 * placeholder cannot know the key, and stays text. With no key nothing is
 * touched.
 *
 * Math must be prepared first (`prepareMathIn` of the renderer), which
 * lifts placeholders out of each expression, so that an expression is
 * wrapped as one piece.
 */
export function restoreCellAnchors(root: HTMLElement, anchorKey: string | null): void {
  if (!isAnchorKey(anchorKey) || !(root.textContent ?? "").includes(ANCHOR_PLACEHOLDER_DELIMITER)) {
    return;
  }
  const found = new Map<Text, AnchorPlaceholder | null>();
  const units = unitsOf(root, found, anchorKey);
  const doc = root.ownerDocument;
  units.forEach((unit, index) => {
    const open = unit.nodeType === 3 ? found.get(unit as Text) : undefined;
    if (!open || open.edge !== "open") {
      return;
    }
    const closeAt = units.findIndex((other, at) => {
      if (at <= index || other.nodeType !== 3) {
        return false;
      }
      const close = found.get(other as Text);
      return !!close && close.edge === "close" && close.kind === open.kind && close.token === open.token;
    });
    if (closeAt < 0) {
      return;
    }
    const [tag, className] = WRAPPERS[open.kind];
    let wrapped = 0;
    for (let at = index + 1; at < closeAt; at++) {
      const inner = units[at]!;
      if (inner.nodeType === 3 && (found.has(inner as Text) || (inner as Text).data === "")) {
        continue;
      }
      const wrapper = doc.createElement(tag);
      wrapper.className = className;
      wrapper.setAttribute("data-anchor-token", open.token);
      inner.replaceWith(wrapper);
      wrapper.appendChild(inner);
      wrapped++;
    }
    if (wrapped === 0 && open.kind === "c") {
      const point = doc.createElement("span");
      point.className = "comment-point-reading";
      point.setAttribute("data-anchor-token", open.token);
      unit.parentNode?.insertBefore(point, unit);
    }
  });
  for (const placeholder of found.keys()) {
    placeholder.remove();
  }
}
