// SPDX-License-Identifier: MIT
/** Small questions about an editor state's selection, shared by the decoration builders. */
import type { EditorState } from "@codemirror/state";

/**
 * Whether the selection is on `[from, to]`, for deciding when to show the
 * raw syntax of a span. An empty cursor counts only when it is strictly
 * inside: one resting on the edge of a span does not open it. A selection
 * with some length counts as soon as it overlaps or touches the span.
 */
export function selectionTouches(state: EditorState, from: number, to: number): boolean {
  return state.selection.ranges.some((range) => (range.empty ? range.from > from && range.from < to : range.from <= to && range.to >= from));
}

/**
 * `selectionTouches` for a block widget that replaces whole lines, such as a
 * page break: a cursor on either edge counts too. Such a widget leaves no
 * position beside it on its own lines, so its edges are where the arrow keys
 * and a click put the cursor, and that is how its source is opened from the
 * keyboard.
 */
export function selectionTouchesBlock(state: EditorState, from: number, to: number): boolean {
  return state.selection.ranges.some((range) => range.from <= to && range.to >= from);
}
