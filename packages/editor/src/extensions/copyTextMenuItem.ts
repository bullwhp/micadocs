// SPDX-License-Identifier: MIT
/**
 * "Copy text": the first row of every context menu the editor opens on a
 * selection, above a divider and whatever else that menu offers. The editor
 * replaces the browser's own context menu, so without this row the
 * keyboard would be the only way to copy.
 *
 * Other rows that act on the selection belong to the same group, between
 * "Copy text" and the divider. A later part of the package, or a host, adds
 * one through `selectionMenuItems`.
 */
import { Facet } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { renderMarkdownToHtml } from "@micadocs/render";
import type { EditorHost } from "../host.js";
import { iconsOf } from "../icons.js";
import { menuDivider, menuRow } from "./menuRow.js";

/**
 * Whether a context click at `pos` landed inside a selection that is not
 * empty. This one rule decides whether a menu shows "Copy text" at all, and
 * whether the click keeps the selection or collapses it.
 *
 * The position matters. An editor moves the selection only on the primary
 * button, so a right-click somewhere else leaves an existing selection
 * standing. Without this check a menu opened a page away would still offer
 * to copy it, and "Copy text" would put text the person never clicked on
 * into their clipboard.
 *
 * `pos` may be null, which is what looking up a position gives for a point
 * outside the content. No position means no claim that the click was inside
 * anything.
 */
export function selectionCoversPos(sel: { from: number; to: number; empty: boolean }, pos: number | null): boolean {
  return !sel.empty && pos != null && pos >= sel.from && pos <= sel.to;
}

/**
 * Builds one more row for the selection group, or returns null to add none
 * this time. `close` closes the menu; a row calls it once it has acted.
 * Build the row with `menuRow`, so that it looks like its neighbours.
 */
export type SelectionMenuItem = (view: EditorView, close: () => void) => HTMLElement | null;

/**
 * Rows added to the selection group of the editor's context menus, after
 * "Copy text" and in the order given. Each is asked for its row whenever a
 * menu opens on a selection.
 */
export const selectionMenuItems = Facet.define<SelectionMenuItem>();

/**
 * Append the selection group to a menu: "Copy text", any rows from
 * `selectionMenuItems`, and the divider that ends the group.
 *
 * "Copy text" copies what the copy shortcut copies in this editor: the
 * Markdown source as plain text, and the rendered HTML beside it, so that a
 * rich target pastes formatted text. Like the shortcut it says nothing,
 * whether the write worked or was refused.
 */
export function appendCopyTextGroup(host: Pick<EditorHost, "writeClipboard" | "icons">, dom: HTMLElement, view: EditorView, close: () => void): void {
  const icons = iconsOf(host);
  const button = menuRow({ label: "Copy text", icon: icons.copy }, icons);
  button.addEventListener("click", () => {
    // The selection is read when the row is clicked, not when the menu was built, so there is one place it comes from.
    const { from, to } = view.state.selection.main;
    if (from !== to) {
      const markdown = view.state.sliceDoc(from, to);
      // A host's write may fail or reject. Either way there is nothing to tell the person here.
      void Promise.resolve()
        .then(() => host.writeClipboard(markdown, renderMarkdownToHtml(markdown)))
        .catch(() => {});
    }
    close();
    view.focus();
  });
  dom.appendChild(button);

  for (const build of view.state.facet(selectionMenuItems)) {
    const row = build(view, close);
    if (row) {
      dom.appendChild(row);
    }
  }

  dom.appendChild(menuDivider());
}
