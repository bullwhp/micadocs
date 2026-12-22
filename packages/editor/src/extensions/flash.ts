// SPDX-License-Identifier: MIT
/**
 * A short pulse of colour over a range of the document, to show a reader
 * where a jump took them. The range is marked with the class
 * `cm-live-flash` and the mark is taken away again after
 * `FLASH_DURATION_MS`.
 */
import { StateEffect, StateField, type Extension } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, type DecorationSet } from "@codemirror/view";

/** How long the mark stays. The stylesheet's animation runs for the same time. */
export const FLASH_DURATION_MS = 1600;

const FLASH_MARK = Decoration.mark({ class: "cm-live-flash" });

/** Mark a range, or with null take the mark away. */
export const setFlash = StateEffect.define<{ from: number; to: number } | null>();

const flashMarks = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(marks, tr) {
    let next = marks.map(tr.changes);
    for (const effect of tr.effects) {
      if (effect.is(setFlash)) {
        const range = effect.value;
        next = range && range.to > range.from ? Decoration.set([FLASH_MARK.range(range.from, range.to)]) : Decoration.none;
      }
    }
    return next;
  },
  provide: (field) => EditorView.decorations.from(field),
});

// The timer that will clear each view's mark. A second flash replaces the
// first one's timer, so the earlier timer cannot cut the later flash short.
const clearTimers = new WeakMap<EditorView, ReturnType<typeof setTimeout>>();

/**
 * Holds the mark, and drops a view's timer when the view is destroyed, so
 * no timer waits to update an editor that is gone. An editor without this
 * ignores `flashRange`.
 */
export const flashField: Extension = [
  flashMarks,
  ViewPlugin.define((view) => ({
    destroy() {
      clearTimeout(clearTimers.get(view));
      clearTimers.delete(view);
    },
  })),
];

/** Flash `[from, to)` in `view`. */
export function flashRange(view: EditorView, from: number, to: number): void {
  if (view.state.field(flashMarks, false) === undefined) {
    return;
  }
  clearTimeout(clearTimers.get(view));
  view.dispatch({ effects: setFlash.of({ from, to }) });
  clearTimers.set(
    view,
    setTimeout(() => {
      clearTimers.delete(view);
      view.dispatch({ effects: setFlash.of(null) });
    }, FLASH_DURATION_MS),
  );
}
