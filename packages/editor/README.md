# @micadocs/editor

Mica's live-preview Markdown editor, as a set of extensions for the
`@codemirror/state` and `@codemirror/view` packages, with the helpers and
stylesheets that go with them. It has no UI framework: an application mounts
it in a page and passes it a small host object.

**Status: 0.x, on the npm registry as `@micadocs/editor`.** Names and
signatures may still change.
The package holds:

- `micaEditor`, the function that assembles the Markdown editor, with three
  slots it fills from the functions below;
- the live preview: Markdown is styled as it will read, and its markers
  show again on the piece of syntax the selection is on;
- the format menu, the link editor, the insert actions, page breaks, and a
  copy that carries rendered HTML beside the source;
- `blockPreviews`: math, diagram, chart and wireframe fences and recipe
  blocks drawn in place;
- `tableEditing`: tables edited as tables;
- `reviewLayer`: comments and suggested changes;
- the host interface, and a host for an ordinary web page;
- small helpers: the link gate, section links, the copy button, the
  clipboard write, click gestures and the command registry;
- the stylesheets for the editor, the reading view, the recipe card and the
  design tokens.

Without a slot's function, its part of a document shows as source: a table
as pipe text, math and diagram fences as written, markers as comments.

## Use

```js
import { basicSetup } from "codemirror";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { browserHost, micaEditor, setEditable } from "@micadocs/editor";
import "@micadocs/editor/styles/tokens.css";
import "@micadocs/editor/styles/editor.css";

const view = new EditorView({
  parent: document.querySelector("#editor"),
  state: EditorState.create({
    doc: "# Launch plan\n\n1. Book the venue\n2. Send invitations\n",
    extensions: [basicSetup, micaEditor({ host: browserHost })],
  }),
});

// Later: make the document read-only.
setEditable(view, false);
```

`micaEditor` is everything that reads or writes Markdown syntax, and nothing
else. History, the default key bindings, line numbers, search and the
highlighting of code are the application's to choose: `basicSetup` of the
`codemirror` package is one such choice, and it goes before `micaEditor` in
the list.

### `micaEditor(options)`

```ts
interface MicaEditorOptions {
  /** What the editor asks the application for. */
  host: EditorHost;
  /** Whether the document may be edited. True when left out. */
  editable?: boolean;
  /** Whether a transaction came from somewhere other than this editor's own user. */
  isRemote?: (tr: Transaction) => boolean;
  /** Slots, filled by `blockPreviews`, `tableEditing` and `reviewLayer`. */
  blocks?: Extension;
  tables?: Extension;
  review?: Extension;
}
```

It returns, in this order: a compartment that holds whether the document is
editable, and line wrapping; the Markdown language with the package's syntax
extensions and the languages of fenced code; the live preview, inline text
patterns and page breaks, then the `blocks` slot; the click handlers for
links; the link editor, the `tables` slot, the format menu and its keys;
block selection, code block edges and ordered list renumbering; the `review`
slot; the clipboard export; and a base theme that sets layout only, with
sizes and fonts read from the custom properties of `tokens.css`
(`editorBaseTheme`).

`isRemote` says that a transaction came from somewhere other than this
editor's own user: an application that syncs the text passes it. A
change it calls remote is never answered with one of the editor's own, so an
ordered list is not renumbered after it, and it is let into a read-only
document. Leave it out and nothing counts as remote.

A slot is an extension placed at a fixed point in that order. `tables` comes
ahead of the format menu, so a right-click in a table reaches the table's
menu first. `review` comes after list renumbering. Among extensions of equal
precedence, a later one is asked later for a key or an event, but a later
transaction filter runs earlier.

### Read-only

`editable: false`, or `setEditable(view, false)`, makes the document
read-only. Then:

- the editing surface takes no typing;
- the editor's own actions do nothing: the formatting keys, the link
  editor, the insert actions and a click on a task's checkbox;
- the context menu offers "Copy text" on a selection and nothing else;
- any change that carries a user event (typing, deleting, pasting, dropping,
  undoing) is refused, wherever it was dispatched from.

A change with no user event still goes through, which is how an application
loads new text into a read-only editor. So does a change `isRemote` answers
true for. Links can still be followed.

## Block previews

`blockPreviews(options)` returns three extensions for the `blocks` slot. Each
replaces a block of source with a drawing while the caret is elsewhere, and
shows the source again when the caret enters it:

- **Math**, inline and display, typeset with the renderer's fixed settings and
  passed through its sanitizer.
- **Diagram, chart and wireframe fences**, drawn by `@micadocs/diagrams`: the
  drawing passes that package's sanitizer, and a chart passes its policy and
  is compiled in a worker.
- **Recipe blocks**, shown as the renderer's card.

```ts
import { blockPreviews, browserHost, micaEditor } from "@micadocs/editor";

const host = browserHost;
micaEditor({ host, blocks: blockPreviews({ host }) });
```

The options take a `BlockHost`, every member of which is optional: the
clipboard, icons, a full-screen view for a diagram, a way to save a file, the
colours to draw in, and `recipes`, through which a host answers a recipe's
state and receives the card's actions. With no recipe host the card is
read-only. An `EditorHost` can be passed as it is.

What the application that mounts the editor serves itself: the math
typesetter's stylesheet and fonts, a chart worker (see `@micadocs/diagrams`),
and, if it wants one, a font for diagrams. Without a worker a chart stays code
with a note.

A recipe card is drawn only for a recipe fence that sits directly in the
document, which is where the format says a recipe block is.

## Comments and suggested changes

`reviewLayer(options)` fills the `review` slot. It draws commented text and
suggestions, keeps marker pairs whole, turns typing into suggestions while
suggest mode is on, shows small tags beside commented lines, and accepts or
rejects suggestions one at a time or many at once.

```ts
import { reviewLayer, setSuggesting } from "@micadocs/editor";

micaEditor({ host, review: reviewLayer({ host: reviewHost, suggesting: false, visibility: "minimized" }) });
setSuggesting(view, true);
```

Every marker rule is the format library's: where a comment's markers may go,
how a suggestion is written, and what accepting or rejecting one leaves. So a
comment or a suggestion can be refused, for example inside a fenced code
block, and the layer says why through an effect. The layer is held to the
repository's conformance cases for markers and placement.

A `ReviewHost` says which threads are the viewer's own, may mint tokens, is
told when a thread is pointed at, supplies the tags, and receives the request
for a new comment. The threads themselves are the application's. In a
read-only document neither the shortcut nor the menu's "Comment" row passes
that request on.

Install it for Markdown documents only, and never together with
`@micadocs/codemirror`'s marker extension, which does the same job for a
plain source editor.

## Tables

`tableEditing(options)` fills the `tables` slot. A table is drawn as a real
grid, and its cells are edited in place: a press on a cell puts a small
editor in it, with the same live preview a paragraph has. Around the table
are a handle for the row and the column under the pointer (a click opens a
menu, a drag moves the row or column), bars that add a row or a column, a
border to drag for a column's width, and a button for the table's own menu.
A context click in a cell, or Shift-F10, opens a menu with every one of
those actions.

```ts
import { tableEditing } from "@micadocs/editor";

micaEditor({ host, tables: tableEditing({ host }) });
```

```ts
interface TableEditingOptions {
  /** What tables ask of the application. An `EditorHost` can be passed as it is. */
  host: TableHost;
  /** Whether the person may change tables. True when left out. */
  editable?: boolean;
  /** Whether tables are drawn as tables, or shown as pipe text. True when left out. */
  drawn?: boolean;
}
```

`setTablesEditable(view, editable)` and `setTablesDrawn(view, drawn)` change
the two later. `tableEditing` installs the table state itself.

**The document is the only copy.** The text of a table stays the pipe table
it was written as. A cell's editor shows that cell's text and nothing else,
and every change made in it is passed on to the document as one ordinary
transaction, with its user event, so history, suggest mode and the marker
rules of the review layer act on it as on any other edit. Editing a cell
changes that cell's text only: a table is never padded or written out
again, and a table nobody touched is left byte for byte as it was. Return
in a cell writes `<br>` and a typed `|` is written `\|`, so a row stays one
line. A cell keeps no history: its undo and redo keys run the document's.

**Keys.** Tab and Shift-Tab move to the next and the previous cell and
select its text, and Tab in the last cell adds a row. The arrow keys move
to the neighbouring cell from the edge of a cell's text, and out of the
table from its edge. Escape leaves the table. From the line above or below,
the arrow keys step into the table, and Backspace at the start of the line
below steps into the last cell instead of joining that line to the table.

**The end of the last row.** Where the last row has a closing pipe, a
cursor at the end of that line is after the table. Where it has none, the
last cell's text runs to the end of the line, so a cursor there is in that
cell: the cell opens, and what is typed there is typed in the cell.

**When a table is shown as pipe text.** A table inside a list item or a
quote, one that a marker pair crosses from cell to cell, one that a
selection covers in part, and one switched by hand with "Edit as markdown"
are styled as the text they are and edited in the main editor, where Tab,
Return and `|` follow the same rules. The table menu's actions work there
too. In a list item or a quote each line of the table starts with something
that is not the table's (`> `, the item's indentation), and every action
keeps it: a new row starts as the line beside it does, and deleting the
table leaves a list marker that stood before its first line. A table
inserted on such a line is written the same way. Text written straight under a table,
with no blank line between, becomes rows of it: those rows are shaded, and
a note offers to move them out.

**Read-only.** In a read-only editor, and with `editable: false`, tables
are drawn and nothing about them can be changed: no cell opens, the
controls do nothing, the table menu does not open, and the keys step aside.

**The table host.** A `TableHost` is an `EditorHost` with four optional
members more:

```ts
interface TableHost extends EditorHost {
  /** Undo and redo of the document, for an application with its own undo stack. */
  undo?(outer: EditorView): boolean;
  redo?(outer: EditorView): boolean;
  /** More extensions for the editor of a cell, such as a completion source. */
  cellExtensions?(outer: EditorView): Extension;
  /** Icons for the table controls and menus (`TableIcons`), beside the editor's own. */
  icons?: Partial<EditorIcons & TableIcons>;
}
```

Without `undo` and `redo`, the commands of `@codemirror/commands` are run,
which work when the application installed that package's `history()`. Links
and the clipboard in a cell go through the host's other members, as in the
rest of the document: a link between documents is answered by `links` and
opened with `openDocument`, any other link passes the link gate before
`openLink`, and "Copy text" writes through `writeClipboard`. A cell that is
not being edited shows an image as its alt text.

With the review layer installed, comments and suggestions inside cells are
drawn in every cell, and the "Comment" row and shortcut work in a cell's
editor. With the block previews installed, math in a cell is typeset;
without them it reads as its source, and the typesetter is never loaded.

**What reaches the page.** The HTML of a cell that is not being edited is
`@micadocs/render`'s, one cell at a time, and nothing else is ever parsed
as markup. Comment markers in such a cell come from the renderer as
placeholders in its text, and are turned into elements whose one attribute
from the document is a token that has matched the format's token pattern.
A column's width reaches a style only as a whole number of pixels worked
out from the count of dashes in the delimiter row, and its alignment only
as one of two fixed classes.

## The host

The editor does not open windows or write to the clipboard on its own, it
never changes the page's address, and it does not decide where a link between documents
leads or where an image loads from. It asks the host it was given:

```ts
interface EditorHost {
  /** Open an address for the reader, leaving the document in place. */
  openLink(url: string): void;
  /** Write to the clipboard. Resolves false when the write was refused. */
  writeClipboard(text: string, html?: string): Promise<boolean>;
  /** Icons to draw in place of the package's own. */
  icons?: Partial<EditorIcons>;

  /** Answers for relative path links and wiki links. */
  links?: LinkLookup;
  /** Where an image at a path relative to the document loads from. */
  images?: ImageLookup;
  /** Open another document of the folder. */
  openDocument?(docId: string, fragment: string | null, options: { newTab: boolean }): void;
  /** The open document's address, for "copy link" buttons. */
  documentUrl?(): string | null | undefined;
  /** Show an image full screen. */
  zoomImage?(image: HTMLImageElement): void;
}
```

Only the first three are required. `browserHost` is the host for a plain web
page: a link opens in a new tab with `noopener` and `noreferrer`, navigation
replaces the page, and copies go to the browser's clipboard. It has none of
the optional members.

**Links between documents.** `links` has the shape of the `links` option of
`@micadocs/render`, so one resolver serves the editor and a rendered view: a
function called with each link (`LinkRef` of `@micadocs/core`), or a map
keyed by `LinkRef.key`. It is asked about relative path links
(`[x](../a/b.md)`) and wiki links (`[[Name]]`, `[[Name#Heading|alias]]`).

| Answer | Drawn as |
|---|---|
| `resolved` | A chip with the link's label. A click calls `openDocument` with the answer's id and fragment; Cmd-click on a Mac, or Ctrl-click elsewhere, asks for a new tab. |
| `section_unknown` | The same chip with no fragment and the title "Section not found". |
| `broken`, `ambiguous`, `outside` | The label, muted, with a fixed title. |
| anything else, or no answer | As it is for a host with no `links`: a path link is an ordinary link, which a click does not follow. |

A link by a host's own document id, `mica://doc/<id>`, is drawn muted with
the title "This link opens only in the app it was written in". The editor
never asks about one. A link to a section of the same document
(`[see](#install)`) scrolls the editor there and flashes the section.

**Images.** `images` has the shape of the renderer's `images` option. The
editor asks only about an image at a path relative to the document, and
uses an answer only if it passes `isSafeImageSrc` of `@micadocs/render`.
With no usable answer the image's alt text is shown in its place. An image
with an absolute address is never asked about and stays as written, so
opening a document in the editor makes no request to an address its author
chose. With `zoomImage`, each image drawn gets a "View full screen" button.

**When the answers change.** `links`, `images` and `documentUrl` are read
each time the preview is drawn. An application that learns something new
(a file was added, an image finished loading) calls
`refreshLivePreview(view)`.

**Icons** are SVG path data for a 24 by 24 view box: `copy`, `link`, `done`,
`failed`, `chevronRight`, `document`, `fullScreen`, `formatText`, `heading`,
`list` and `callout`. The package has its own (`defaultIcons`), and
`iconsOf(host)` gives the set to draw for a host. Path data is only ever set
as a path's `d` attribute.

## Security: the link gate

`safeNavigationUrl(raw)` decides which addresses may be opened. It is a
security control: an address taken from a document can be `javascript:…`,
and navigating to that runs script in the page's own origin.

- It parses the address with `new URL()` and reads the scheme from the
  result. It never tests the raw text for a prefix, because a browser drops
  tabs, line breaks and leading spaces before it reads the scheme.
- It allows `https:` and `http:`, on any host: a link written in a document
  may point at a plain-http site.
- It refuses every other scheme and anything that is not an absolute
  address: `javascript:`, `data:`, `file:`, `blob:`, application schemes,
  `//host`, and relative paths.

`openSafeUrl(host, raw)` runs the check and calls the host's `openLink` only
with an address that passed, in its normalized form. It returns false, and
calls nothing, for one that did not. `browserHost` checks the address again
before it opens anything.

A click on a link in the live preview goes through this check before
`openLink` is called. Open links only through these functions. Do not
pass a document's `href` to `window.open`, to `location`, or straight to a
host.

A click opens a link or a document only when it lands on a link or a chip
the live preview itself drew. The editor's content also holds what other
code drew from the document: a drawing, typeset math, a recipe card, a
table, an application's own widgets. A sanitized drawing keeps its class
names, so an element in one can carry the class of a link. A press inside
the preview of a block is ignored by the link handlers, nothing inside any
widget but the live preview's own is taken for a link or a chip, and a
chip's target is kept beside its element by the widget that drew it, not
read back from its attributes.

What the live preview writes into the page is built from elements and text:
a label, an alt text or a document's name is never parsed as markup. A
document chip carries the id and fragment of the host's answer, not text
from the document. The HTML a copy puts on the clipboard is the renderer's,
sanitized as a rendered view is.

## Trusted Types

On a page that sends `require-trusted-types-for 'script'`, the browser
refuses a plain string wherever markup is parsed. The package parses markup
in one place: `tableEditing` draws a cell that is not being edited from the
renderer's HTML for that cell. For that it makes one policy, named
**`micadocs-editor`**. List that name in the page's `trusted-types`
directive.

- It is made once, the first time a cell is drawn, and only in a browser
  that has Trusted Types.
- It passes one string: the renderer's HTML for the cell being drawn at
  that moment. The renderer writes every tag itself and escapes everything
  a document says, so a tag typed in a cell is text. A call with any other
  string, or at any other time, throws.
- It has no rule for script or for a script's address, and nothing exports
  it.

The packages the editor draws with have a policy each, so a page lists the
names of the parts it installs:

| Installed | Names to list | Still needs |
|---|---|---|
| `micaEditor` alone | none | nothing |
| `tableEditing` | `micadocs-editor`, and `micadocs-render` with the block previews, for math in a cell | nothing |
| `blockPreviews`: math | `micadocs-render` | nothing |
| `blockPreviews`: recipe cards | none | nothing |
| `blockPreviews`: wireframes and charts | `micadocs-diagrams` | the host starts the chart worker through a policy of its own |
| `blockPreviews`: diagrams | `micadocs-diagrams`, `dompurify` | a `default` policy that passes text with no `<` in it, set as an element's content |

The last two rows are `@micadocs/diagrams`': its README says why, and what
the diagram library still cannot draw under such a policy. The editor
libraries themselves (`@codemirror/*`) set no markup and need no policy.
With everything installed:

```
require-trusted-types-for 'script'; trusted-types micadocs-editor micadocs-render micadocs-diagrams dompurify default
```

beside the page's own policies. `'allow-duplicates'` is not needed.

A page that does not list `micadocs-editor` gets a violation report when the
first table is drawn, and the plain string is then set as before, which only
a `default` policy can pass.

## Stylesheets

Six plain CSS files, each exported by path:

| File | What it styles |
|---|---|
| `@micadocs/editor/styles/tokens.css` | the custom properties the others are written in: colours, fonts, sizes, spacing |
| `@micadocs/editor/styles/editor.css` | the editing surface, the live preview's classes and the editor's menus |
| `@micadocs/editor/styles/blocks.css` | the block previews' few classes that the editing surface's sheet does not hold |
| `@micadocs/editor/styles/review.css` | the review layer's one class that the editing surface's sheet does not hold |
| `@micadocs/editor/styles/reading.css` | a rendered document inside an element with the class `mica-reading-view` |
| `@micadocs/editor/styles/recipe-card.css` | the card drawn for a `mica-recipe` block |

Load `tokens.css` with any of the others. Light is the default, and dark
applies under an element with `data-theme="dark"`. To change the look, set
the custom properties: for example `--color-primary` for the accent, or
`--font-editing`, `--font-reading`, `--font-interface` and
`--font-monospace` for fonts. The package ships no font files and loads
nothing from the network; the font properties default to fonts a system
already has.

The files use `color-mix()`, so they need a browser that has it.

### The editing font is the theme's, not a stylesheet's

No stylesheet of the package sets the font, the size or the line spacing of
the text being edited. `micaEditor`'s own theme does: it reads
`--font-editing`, `--text-base` and `--line-height-editing`, and centres the
text in a column whose width is `--editing-measure` (820px when unset). It
is a theme because the editor library sets a monospace default with a
selector that a stylesheet's one-class rule does not outweigh, and a theme's
rule does. The column has no minimum width: in a pane narrower than a
drawing or a table, the column keeps the pane's width and the wide block
scrolls in its own box.

The theme is exported as `editorBaseTheme`. An application that assembles
the package's extensions itself, without `micaEditor`, adds it to its list,
or its text is set in the editor library's monospace default:

```js
import { editorBaseTheme, liveMarkdownPlugin } from "@micadocs/editor";

const extensions = [/* the language, and whichever parts the application wants */ liveMarkdownPlugin(host), editorBaseTheme];
```

### What `reading.css` expects

`reading.css` styles what `@micadocs/render` writes inside an element with
the class `mica-reading-view`. Two things in such a view are put there by
the host, and the sheet expects each in a certain shape.

**A recipe card.** The renderer marks a recipe fence as
`<pre data-recipe="1"><code>…</code></pre>`. The host builds the card with
`renderRecipeCard` in an element of its own, puts that element inside the
`<pre>`, in front of the `<code>`, and gives the `<pre>` the class
`recipe-block`:

```html
<pre data-recipe="1" class="recipe-block">
  <div><!-- the card, built by renderRecipeCard --></div>
  <code>…</code>
</pre>
```

- With `recipe-block`, the `<pre>` loses the look of a code block and its
  `<code>` is hidden. The code stays in the page, for a copy and for showing
  the source.
- Adding `recipe-block--source` shows the code under the card.
- A later recipe block does not run and keeps its code. The line that says
  so is `buildExtraRecipeNote("reading-recipe-extra")` of
  `@micadocs/render`, placed after that block's `<pre>`.
- The card's own look is `recipe-card.css`: load both sheets.
- In print every `pre[data-recipe]` is left out, card and code alike.

**A drawing's toolbar.** `hydrateDiagrams` of `@micadocs/diagrams` adds a
`<div class="diagram-actions">` to each drawn block, with one
`button.diagram-action` for each action. The sheet draws each button as a
square of 28 pixels made to hold an icon, and shows the button's name from
its `data-tooltip` on hover. The diagrams package puts a word on a button
it was given no icon for, and a word does not fit that square. So pass
icons when hydrating: SVG path data for a 24 by 24 view box, under the keys
`copy`, `copied`, `failed`, `svg`, `png`, `data` and, with `onExpand`,
`expand`. The editor's own set has every one of them:

```js
import { hydrateDiagrams } from "@micadocs/diagrams";
import { blockIconsOf } from "@micadocs/editor";

const icons = blockIconsOf(host); // the host's icons where it gives one, the package's elsewhere
await hydrateDiagrams(root, {
  toolbar: {
    icons: {
      copy: icons.copy,
      copied: icons.done,
      failed: icons.failed,
      svg: icons.downloadSvg,
      png: icons.downloadPng,
      data: icons.chartData,
      expand: icons.expand,
    },
  },
});
```

The sheet hides the buttons that need a drawing (`data-needs-render`) until
the block has one.

### In a shadow root

The editor can be mounted in a shadow root, open or closed: pass the root
to the editor view (`new EditorView({ root, parent, … })`). Its menus, the
link editor and the table controls work there. Three things about styles
follow from how far a selector reaches:

- **Load `tokens.css` in the page itself.** Its light values are set on
  `:root`, which matches nothing inside a shadow root. Custom properties
  are inherited into the root from the page around it.
- **Load the other sheets inside the root.** A page's sheets do not reach
  into it.
- **Set the dark attribute inside the root.** The dark rules are written as
  `[data-theme='dark'] …` selectors: the dark values in `tokens.css`, and in
  `editor.css` the cursor, the active line, the selection and the list
  marks. A selector in a sheet inside a shadow root sees only that root's
  own elements, so `data-theme="dark"` on the page's `<html>` does not turn
  those rules on. Set the attribute on an element inside the root too, such
  as the one the editor is mounted in, and change both together.

Drawings take their colours from the page's root element
(`currentDiagramTheme` of `@micadocs/diagrams`) and are drawn again when
that element's theme changes. A host that keeps its theme anywhere else
passes `diagramTheme` in the block host, and dispatches the effect
`setDiagramTheme` with the new colours when they change.

## What is exported

- Assembly: `micaEditor`, `MicaEditorOptions`, `setEditable`,
  `editableCompartment`, `editorBaseTheme`.
- Host: `EditorHost`, `EditorIcons`, `browserHost`, `defaultIcons`,
  `iconsOf`.
- Links: `safeNavigationUrl`, `openSafeUrl`.
- Section links: `docSections`, `resolveDocFragment`, `sectionAtLine`,
  `sectionAtPos`, `sectionUrl`, `encodeFragment`, `normalizeFragment`,
  `slugifyHeading`. Fragments are the format's own, the ones
  `links.sections` in `@micadocs/core` gives, for headings of both
  spellings and for fenced code blocks.
- Copy button: `createCodeCopyButton`, `runCodeCopy`, `COPY_FEEDBACK_MS`.
- Clipboard and gestures: `writeToClipboard`, `isMacPlatform`,
  `isMacContextClick`.
- Command registry: `useEditorCommands`, `registerEditorCommands`,
  `clearEditorCommands`, `bumpDocRevision`, `requestOutlineRefresh`,
  `noteDocSaved`, and `signal`, the small watched value they are built on.
- Parser: `micaMarkdownParser`, `MICA_MARKDOWN_EXTENSIONS`.
- Live preview: `liveMarkdownPlugin`, `computeLiveDecorations`,
  `refreshLivePreview`, `livePreviewRefresh`, `linkClickHandler`,
  `docLinkClickHandler`, `scrollToSectionLink`, `sectionLinkAt`,
  `fencedCodeTextAt`, `findLinkAt`, `TaskCheckboxWidget`,
  `remeasureWhenLoaded`, the pure click rules (`shouldOpenLinkClick`,
  `docChipClickAction`, `docChipIgnoresEventType`), and the flash
  (`flashField`, `flashRange`, `setFlash`, `FLASH_DURATION_MS`).
- Menus and editing: `formatMenuExtension`, `formatShortcutsExtension`,
  `openFormatMenu`, `FORMAT_TEXT_MENU`, `INSERT_CALLOUT_MENU`,
  `linkEditorExtension`, `openLinkEditor`, `clipboardExportExtension`,
  `appendCopyTextGroup`, `selectionMenuItems`, `selectionCoversPos`, and
  the menu row builders `menuRow`, `menuIcon`, `menuDivider`,
  `menuRowLabel`.
- Insert actions: `insertCodeBlock`, `insertMathBlock`, `insertWireframe`,
  `insertTable`, `insertFootnote`, `insertCallout`, `insertPageBreak`,
  `toggleList`, `toggleBlockquote`, each with the pure `compute…` function
  behind it; and `pageBreakField`.
- Other extensions: `orderedListRenumberExtension`,
  `codeBlockEdgesExtension`, `textPatternsPlugin`, `selectBlockExtension`,
  `commentShortcutExtension`, each with the pure functions behind it.
- Table state: `tableStateField`, `printedTablesFacet`,
  `tableEditableFacet`, the effects `setActiveCell` and
  `toggleTableMarkdown`, the annotation `tableCellSync`, and the functions
  that read the state (`activeCellRange`, `insideRenderedTable`,
  `isWidgetTable`, `tablesForAnchoring` and so on).
- Marker placement: `openingSyntax`, `lineSyntax`, `outOfOpeningSyntax`,
  `shareOpeningSyntax`, `suggestionTokenSpans`, `suggestTokenSpansAround`,
  `suggestionSafeRange`.
- Tables: `tableEditing`, `TableEditingOptions`, `setTablesEditable`,
  `setTablesDrawn`, `TableHost`, `TableIcons`, `tableHostFacet`,
  `tableHostOf`, `tableIconsOf`, `defaultTableIcons`; the parts
  `tableEditing` installs (`tableWidgetExtension`, `tableDecorationsField`,
  `tableEditingExtension`, `tableContextMenuExtension`); the edits as pure
  functions (`locateCell`, `computeTableTab`, `computeTableReturn`,
  `computeTablePipeEscape`, `computeInsertRow`, `computeDeleteRow`,
  `computeInsertColumn`, `computeDeleteColumn`, `computeDeleteTable`,
  `computeMoveRow`, `computeMoveColumn`, `computeSetColumnAlign`,
  `computeSetColumnWidths`, `statedWidths`, `columnAlignments`,
  `resizeLastColumn`); the editor of a cell (`CellEditor`, `cellLanguage`,
  `cellResync`, `flattenCellText`, `diffChange`, `showCellMenu`,
  `drawsMath`); the menu
  (`buildTableMenuDom`, `tableMenuTooltipView`); the controls
  (`TableChrome`); and `restoreCellAnchors`, `measuredTableHeight`.

Each is documented where it is defined.

`selectionMenuItems` is how another part of an application adds a row to the
context menu's selection group, after "Copy text": a facet of functions that
each build one row.

## Libraries

The editor libraries are dependencies at exact versions, and an application
must end up with one copy of each: two copies of `@codemirror/state`,
`@codemirror/view` or `@lezer/common` in one page do not work together. An
application that also depends on them directly should use the same
versions.

`@codemirror/language-data` supplies the languages of fenced code. It loads
each language's package the first time a fence names it, with a dynamic
`import()` that an application's bundler turns into a file of its own.

## License

MIT
