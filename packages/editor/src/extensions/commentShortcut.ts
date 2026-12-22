// SPDX-License-Identifier: MIT
/**
 * Mod-Alt-m in the editor: add a comment on the selection.
 *
 * The binding has the highest precedence. The editor resolves `Mod-Alt-m`
 * by the physical key where Alt changes the character typed, so the chord
 * is the same on every keyboard. Returning true makes the editor mark the
 * event handled, which tells a page-level listener for the same chord not
 * to act a second time.
 *
 * It belongs with the Markdown-only extensions, not with those every text
 * file gets: a comment's markers are Markdown syntax, and a plain text file
 * must not be given them.
 */
import { Prec } from "@codemirror/state";
import type { Extension } from "@codemirror/state";
import { keymap } from "@codemirror/view";
import type { EditorView } from "@codemirror/view";

/**
 * `onComment` is called with the editor the chord was pressed in, so it
 * can see whether that editor's document may be written before it starts a
 * comment. The key counts as handled whatever it decides.
 */
export function commentShortcutExtension(onComment: (view: EditorView) => void): Extension {
  return Prec.highest(
    keymap.of([
      {
        key: "Mod-Alt-m",
        preventDefault: true,
        run: (view) => {
          onComment(view);
          return true;
        },
      },
    ]),
  );
}
