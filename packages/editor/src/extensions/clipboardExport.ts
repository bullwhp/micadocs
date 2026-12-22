// SPDX-License-Identifier: MIT
/**
 * Copying from the editor puts two entries on the clipboard: the rendered
 * HTML of the selected Markdown, so that `**bold**` pastes as bold text
 * into a mail or a document, and the Markdown source as plain text, which
 * is what a copy would have held anyway, for a target that takes no HTML.
 *
 * The HTML is the renderer's, so it is sanitized the same way a rendered
 * view is, and comment and suggestion markers are left out of it.
 */
import { EditorView } from "@codemirror/view";
import { renderMarkdownToHtml } from "@micadocs/render";

export const clipboardExportExtension = EditorView.domEventHandlers({
  copy(event, view) {
    const { from, to } = view.state.selection.main;
    if (from === to || !event.clipboardData) {
      return false;
    }
    const markdown = view.state.sliceDoc(from, to);
    event.clipboardData.setData("text/plain", markdown);
    event.clipboardData.setData("text/html", renderMarkdownToHtml(markdown));
    event.preventDefault();
    return true;
  },
});
