// SPDX-License-Identifier: MIT
/**
 * `micaEditor` assembles the Markdown-aware part of the editor: the
 * language, the live preview, and the menus, keys and input rules that go
 * with them, in the one order in which they work together.
 *
 * It is everything that reads or writes Markdown syntax, and nothing else.
 * What every text editor has (history, the default key bindings, line
 * numbers, search, the highlighting of code) is the application's to
 * choose, and goes in the editor's extensions beside this.
 */
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { languages } from "@codemirror/language-data";
import { Compartment, EditorState, Transaction, type Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { clipboardExportExtension } from "./extensions/clipboardExport.js";
import { codeBlockEdgesExtension } from "./extensions/codeBlockEdges.js";
import { docLinkClickHandler, linkClickHandler, liveMarkdownPlugin } from "./extensions/decorations.js";
import { flashField } from "./extensions/flash.js";
import { formatMenuExtension, formatShortcutsExtension } from "./extensions/formatMenu.js";
import { linkEditorExtension } from "./extensions/linkEditor.js";
import { orderedListRenumberExtension } from "./extensions/listRenumber.js";
import { pageBreakField } from "./extensions/pageBreak.js";
import { selectBlockExtension } from "./extensions/selectBlock.js";
import { textPatternsPlugin } from "./extensions/textPatterns.js";
import type { EditorHost } from "./host.js";
import { MICA_MARKDOWN_EXTENSIONS } from "./markdown/parser.js";

export interface MicaEditorOptions {
  /** What the editor asks the application for: links, images, the clipboard, opening things. */
  host: EditorHost;

  /**
   * Whether the document may be edited. True when left out. Change it later
   * with `setEditable`.
   */
  editable?: boolean;

  /**
   * Whether a transaction came from somewhere other than this editor's own
   * user: a host that syncs the text passes it. Such a change is never
   * answered with one of the editor's own (ordered lists are not renumbered
   * after it), and it is let into a read-only document. Left out, nothing
   * counts as remote.
   */
  isRemote?: (tr: Transaction) => boolean;

  /**
   * Slot for the previews that draw a whole block in place of its source:
   * math, diagrams, the recipe card. It sits right after the page break
   * divider, with the other decorations, and ahead of everything that
   * handles clicks and keys.
   */
  blocks?: Extension;

  /**
   * Slot for tables edited as tables: the table state, its widget, its
   * keys and its context menu. It sits ahead of the format menu, so that a
   * right-click inside a table reaches the table's own menu first, and that
   * menu passes on a click that is not in a table.
   */
  tables?: Extension;

  /**
   * Slot for review: comments and suggested changes. It sits after ordered
   * list renumbering and ahead of the clipboard export.
   *
   * Among extensions of equal precedence, one later in the list is asked
   * later for a key or an event, but a transaction filter later in the list
   * runs earlier. So a filter here sees a person's change before list
   * renumbering has been added to it.
   */
  review?: Extension;
}

/**
 * Holds the two facets that make the document editable or read-only. One
 * compartment serves every editor, since a compartment only names a place
 * in a configuration.
 */
export const editableCompartment = new Compartment();

function editableConfig(editable: boolean): Extension {
  return [EditorState.readOnly.of(!editable), EditorView.editable.of(editable)];
}

/** Make the document of a mounted `micaEditor` editable or read-only. */
export function setEditable(view: EditorView, editable: boolean): void {
  view.dispatch({ effects: editableCompartment.reconfigure(editableConfig(editable)) });
}

/**
 * Keeps a person's changes out of a read-only document.
 *
 * The read-only facet is advice: typing is stopped by the editor itself,
 * but a key binding or a command that dispatches a change is not. Every
 * change a person makes says so in its user event (typing, deleting,
 * pasting, dropping, undoing), so a change that carries one is refused
 * while the state is read-only. A change with no user event still goes
 * through, which is how an application loads new text into a read-only
 * editor, and so does a remote change, whatever it carries.
 */
function readOnlyFilter(isRemote: (tr: Transaction) => boolean): Extension {
  return EditorState.changeFilter.of((tr) => !tr.startState.readOnly || tr.annotation(Transaction.userEvent) === undefined || isRemote(tr));
}

/**
 * Layout only: the editor fills the element it is mounted in, and the text
 * sits in a centred column. Sizes, fonts and line spacing are read from the
 * custom properties of `tokens.css`, and colours are left to `editor.css`,
 * so a page that sets those properties changes the editor with them.
 *
 * The column's top padding is the reading view's, so a document's title
 * stays where it is when a page switches between the two.
 *
 * The column may be narrower than its content. It is a flex item, which by
 * default is never narrower than the widest thing in it, so one wide drawing
 * would widen the whole column past a narrow pane. With no minimum the
 * column keeps the pane's width and the drawing scrolls in its own box.
 *
 * `micaEditor` ends with this theme. An application that assembles the
 * package's extensions itself, without `micaEditor`, adds it to get the same
 * text: no stylesheet of the package sets the editing font, because the
 * editor library's own default for it can only be overridden from a theme.
 */
export const editorBaseTheme: Extension = EditorView.theme({
  "&": { height: "100%", fontSize: "var(--text-base)" },
  ".cm-scroller": { fontFamily: "var(--font-editing)", lineHeight: "var(--line-height-editing)" },
  ".cm-content": { minWidth: "0", maxWidth: "var(--editing-measure, 820px)", margin: "0 auto", padding: "16px 16px 24px" },
});

/**
 * The Markdown editor as one extension.
 *
 * ```js
 * new EditorView({
 *   parent,
 *   state: EditorState.create({
 *     doc,
 *     extensions: [basicSetup, micaEditor({ host: browserHost })],
 *   }),
 * });
 * ```
 *
 * The order of what it returns matters and is kept here in one place:
 *
 * 1. the read-only compartment and line wrapping;
 * 2. the Markdown language, with the package's syntax extensions and the
 *    languages of fenced code;
 * 3. what draws: the live preview, inline text patterns, page breaks, then
 *    the `blocks` slot;
 * 4. clicks on links: document chips first, then every other link;
 * 5. the link editor, the `tables` slot, the format menu and its keys;
 * 6. block selection, code block edges and ordered list renumbering;
 * 7. the `review` slot, then the clipboard export;
 * 8. the base theme.
 *
 * Load `@micadocs/editor/styles/tokens.css` and `editor.css` in the page.
 */
export function micaEditor(options: MicaEditorOptions): Extension {
  const { host } = options;
  const isRemote = options.isRemote ?? (() => false);
  return [
    editableCompartment.of(editableConfig(options.editable !== false)),
    readOnlyFilter(isRemote),
    EditorView.lineWrapping,
    // The mark a jump to a section flashes.
    flashField,
    // The same tree the renderer reads, so the editor and a rendered view agree on what a document holds.
    markdown({ base: markdownLanguage, codeLanguages: languages, extensions: MICA_MARKDOWN_EXTENSIONS }),
    liveMarkdownPlugin(host),
    textPatternsPlugin,
    pageBreakField,
    options.blocks ?? [],
    // A document chip is a link too. Its handler comes first, so a click on a chip is the chip's.
    docLinkClickHandler(host),
    linkClickHandler(host),
    linkEditorExtension,
    options.tables ?? [],
    formatMenuExtension(host),
    formatShortcutsExtension,
    selectBlockExtension,
    codeBlockEdgesExtension,
    orderedListRenumberExtension(isRemote),
    options.review ?? [],
    clipboardExportExtension,
    editorBaseTheme,
  ];
}
