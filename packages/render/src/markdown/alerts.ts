// SPDX-License-Identifier: MIT
/**
 * Callouts: a block quote whose first line is exactly `[!NOTE]`, `[!TIP]`,
 * `[!IMPORTANT]`, `[!WARNING]` or `[!CAUTION]`, in any letter case, with
 * trailing spaces allowed. Anything else, such as an unknown type, a title
 * after the marker or a space inside the brackets, stays a plain quote with
 * its text as written.
 *
 * `ALERT_TYPES` is a closed set and the only thing that picks a callout's
 * class, label or icon. The type read from a document is only ever compared
 * against it: nothing from the document becomes a class name or an
 * attribute.
 */
import type { SyntaxNode } from "@lezer/common";
import { mdiAlertDecagramOutline, mdiAlertOctagonOutline, mdiAlertOutline, mdiInformationOutline, mdiLightbulbOnOutline } from "@mdi/js";

export const ALERT_TYPES = ["note", "tip", "important", "warning", "caution"] as const;
export type AlertType = (typeof ALERT_TYPES)[number];

/** The title each type is drawn with. */
export const ALERT_LABELS: Readonly<Record<AlertType, string>> = {
  note: "Note",
  tip: "Tip",
  important: "Important",
  warning: "Warning",
  caution: "Caution",
};

/** The icon each type is drawn with, as SVG path data for a 24 by 24 box. Fixed constants, never fetched. */
export const ALERT_ICONS: Readonly<Record<AlertType, string>> = {
  note: mdiInformationOutline,
  tip: mdiLightbulbOnOutline,
  important: mdiAlertDecagramOutline,
  warning: mdiAlertOutline,
  caution: mdiAlertOctagonOutline,
};

// The marker line's text after the quote mark and its one optional space.
// Anchored at both ends. The captured word is compared against the closed
// set, so it can never be anything but one of the five.
const MARKER_RE = /^\[!([A-Za-z]+)\][ \t]*$/;

/** The alert type a quote's marker line names, or null when it is not exactly one of the five. */
export function alertTypeOfMarker(text: string): AlertType | null {
  const match = MARKER_RE.exec(text);
  const word = match?.[1]?.toLowerCase();
  return word && (ALERT_TYPES as readonly string[]).includes(word) ? (word as AlertType) : null;
}

/** Where a block quote's marker line sits. */
export interface AlertMarker {
  type: AlertType;
  /** Start of `[!`, after the quote mark and its one optional space. */
  from: number;
  /** End of the marker line, before its line break. */
  to: number;
  /** The quote's first child: the paragraph the marker line opens. */
  paragraph: SyntaxNode;
}

/**
 * The alert a `Blockquote` node is, or null. `slice(from, to)` reads the
 * source, so the same rule serves a renderer (a string) and an editor (its
 * own document). The marker must be the first line of the quote's first
 * child, and that child must be a paragraph.
 */
export function alertMarkerOf(node: SyntaxNode, slice: (from: number, to: number) => string): AlertMarker | null {
  if (node.name !== "Blockquote") return null;
  const mark = node.getChild("QuoteMark");
  let paragraph = node.firstChild;
  while (paragraph && paragraph.name === "QuoteMark") paragraph = paragraph.nextSibling;
  if (!mark || !paragraph || paragraph.name !== "Paragraph") return null;
  const lineEnd = lineEndAt(slice, paragraph.from, paragraph.to);
  // The paragraph must start on the quote's own first line.
  if (slice(mark.to, paragraph.from).includes("\n")) return null;
  const type = alertTypeOfMarker(slice(paragraph.from, lineEnd));
  return type ? { type, from: paragraph.from, to: lineEnd, paragraph } : null;
}

function lineEndAt(slice: (from: number, to: number) => string, from: number, limit: number): number {
  const text = slice(from, limit);
  const newline = text.indexOf("\n");
  return newline < 0 ? limit : from + newline;
}
