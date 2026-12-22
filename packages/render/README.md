# @micadocs/render

Turns a [Mica Markdown 0.1](../../spec/spec.md) document into sanitized HTML.

- CommonMark with tables, task lists, strikethrough and bare links, plus
  what the format's rendering profile adds: callouts, footnotes, checkboxes
  in table cells, collapsible sections, page breaks and math.
- Comment and suggestion markers are removed, or kept as inert placeholders
  for a view that draws them.
- Math, diagrams, charts, wireframes and recipes are marked for a later step.
  This package typesets the math and builds the recipe card. It draws no
  diagram.
- Links between documents and images are the host's to resolve, through two
  small interfaces.

The package has no UI framework and makes no network request. It treats
every document as untrusted: see [the security model](#security-model).

Status: version 0.0.0, not published yet, unstable.

## Install

The package is not published to the npm registry yet. Until it is, use it
from this repository's workspace: run `pnpm install` and `pnpm build` at the
repository root, and depend on it from another package of the workspace:

```json
{ "dependencies": { "@micadocs/render": "workspace:*" } }
```

It depends on `@micadocs/core` for markers, links and recipes, on
`@lezer/markdown` for parsing, on `dompurify` for the two sanitizers, on
`katex` for math, and on `@mdi/js` for the callout and recipe card icons. All
are exact versions.

Rendering to a string needs no DOM. Raw HTML under `allowHtml` needs one,
and where there is no `window` it is escaped as text instead. Typesetting
math and building the recipe card work on elements, so they need a page.

## Example

```js
import { renderMarkdown } from "@micadocs/render";

const { html } = renderMarkdown("# Plan\n\n> [!NOTE]\n> Ships in **May**.\n");
// <h1>Plan</h1>
//
// <blockquote class="md-alert md-alert-note"><p class="md-alert-title"><svg ...></svg>Note</p><p>Ships in <strong>May</strong>.</p></blockquote>
```

A view of a whole document, with its links resolved against a folder:

```js
import { links } from "@micadocs/core";
import { hydrateMathIn, renderMarkdown } from "@micadocs/render";

const tree = await links.treeFromStore(store, "", true);
const result = renderMarkdown(source, {
  lineAttribute: true,
  markers: "placeholder",
  fragmentLinks: true,
  allowHtml: true,
  math: true,
  diagrams: true,
  recipes: true,
  tableAlign: true,
  links: (link) => links.resolveLink(link, { tree, sourceFolder: "notes" }),
  images: (src) => imageUrls.get(src) ?? null,
});

container.innerHTML = result.html;
if (result.math > 0) await hydrateMathIn(container);
```

## `renderMarkdown(source, options)`

Returns `{ html, math, diagrams, recipes, images, anchorKey }`:

| Field | Meaning |
|---|---|
| `html` | The HTML fragment. |
| `math` | How many math placeholders were written. |
| `diagrams` | The diagram languages that were marked, each once. |
| `recipes` | How many recipe fences were marked. |
| `images` | Every image destination as written, each once, drawn or not. |
| `anchorKey` | The key of this render's marker placeholders under `markers: "placeholder"`, else `null`: see [Markers](#markers). |

`renderMarkdownToHtml(source, options)` returns the HTML alone. Do not use
it with `markers: "placeholder"`: the placeholders can be found only with
the key.

Every option is off unless set. One render never affects the next.

| Option | Effect |
|---|---|
| `lineAttribute` | Writes each block's source lines as `data-md-line` and `data-md-line-end`, a table row's as `data-md-row`, a cell's column as `data-md-cell`, and a task box's line as `data-md-task`. Integers only. |
| `markers` | `"strip"` (the default) removes every marker. `"placeholder"` swaps each paired marker for a run of plain text a view can find: see [Markers](#markers). |
| `links`, `docHref`, `linksPending`, `linksIncomplete`, `linksUnasked` | See [Links](#links). |
| `images` | See [Images](#images). |
| `externalLinks` | Gives every `http` or `https` link `target="_blank" rel="noopener noreferrer"`. |
| `fragmentLinks` | Keeps `[see](#install)` as `href="#install"` with `class="section-link-reading"`. Otherwise it is the inert `#`. |
| `allowHtml` | Reads raw HTML through the allowlist and draws page breaks: see [Raw HTML](#raw-html). |
| `math` | Marks math as `.md-math[data-math]` placeholders: see [Math](#math). Without it math is shown as its source. |
| `diagrams` | `true`, or a list of languages. Marks a `mermaid`, `vega-lite` or `wirelith` fence as `<pre data-diagram="...">`. |
| `recipes` | `true` marks a `mica-recipe` fence as `<pre data-recipe="1">`; `"plain"` as `data-recipe="plain"`. |
| `tableAlign` | Puts a column's alignment on its cells as `class="align-left"`, `align-center` or `align-right`. |
| `tableWidths` | Sizes columns from a wide table's delimiter row: `class="md-col-widths"` and a `<colgroup>`. |
| `tableScroll` | Wraps each table in `<div class="md-table-scroll">`. |

### What is drawn

| Markdown | HTML |
|---|---|
| A quote whose first line is exactly `[!NOTE]`, `[!TIP]`, `[!IMPORTANT]`, `[!WARNING]` or `[!CAUTION]` | `<blockquote class="md-alert md-alert-note">` with a `p.md-alert-title` holding a fixed icon and label |
| `[^1]` with a `[^1]:` line | `<sup class="md-fn-ref">` with the number, and at the end `<div class="md-footnotes">` with links back. Numbered by first reference. |
| `- [ ]`, `- [x]`, and a table cell that starts with `[ ]` or `[x]` | `<input type="checkbox" disabled>` |
| An ordered list whose first item is not numbered 1 | `<ol start="3">`, the number as an integer |
| A fenced code block | `<pre><code>`, its content escaped |
| `<details>` with a `<summary>`, under `allowHtml` | `<details class="md-details">` |
| A top-level `\pagebreak` line, under `allowHtml` | `<div class="md-page-break">` |
| `$x$`, a `$$` block, a `math` fence, under `math` | `span.md-math[data-math="inline"]`, `div.md-math.md-math-block[data-math="display"]` or `[data-math="fence"]` |

The package ships no stylesheet. These are all the class names it writes,
for a host's own:

- blocks: `md-alert`, `md-alert-note` (and `-tip`, `-important`, `-warning`,
  `-caution`), `md-alert-title`, `md-alert-icon`, `md-footnotes`,
  `md-footnotes-title`, `md-fn-ref`, `md-fn-back`, `md-details`,
  `md-page-break`, `md-html-hr`, `md-html-spacer`, `md-html-keep`;
- tables: `md-table-scroll`, `md-col-widths`, `align-left`, `align-center`,
  `align-right`;
- links and images: `doc-chip-reading`, `section-unknown`,
  `section-link-reading`, `link-unresolved`, `link-pending`,
  `markdown-image`;
- math: `md-math`, `md-math-block`, `md-math-error`, `md-math-source`,
  `md-math-message`, and inside typeset math the classes of `katex`'s own
  stylesheet (`MATH_CLASSES`);
- the recipe card: `mica-recipe-card` and names that start with it, and
  `mica-recipe-extra`.

### Links

An `http` or `https` link is an ordinary anchor. A link with any other
scheme keeps its text and gets the inert `href="#"`. A destination written
in angle brackets, `[text](<https://example.com/a b>)`, is read without
them and checked the same way. A bare `www.` host or
email address stays plain text. Reference-style links are not resolved:
`[text][ref]` reads as written, and so does its definition line,
`[ref]: https://example.com`, in a paragraph of its own.

Links between documents are found by `@micadocs/core` (`links.findLinks`)
and answered by the host:

```ts
type LinkLookup =
  | ReadonlyMap<string, LinkResolution> // keyed by LinkRef.key
  | ((link: LinkRef) => LinkResolution | null | undefined);
```

`links.resolveLink` from `@micadocs/core` has that shape once a tree is
bound to it. The lookup is asked about relative path links
(`[x](../a/b.md)`) and wiki links (`[[Name]]`, `[[Name#Heading|alias]]`)
only. A relative path is never written into an `href` as the document
spells it: without a host to answer, the link goes nowhere.

| Answer | Drawn as |
|---|---|
| `resolved` | `<a class="doc-chip-reading" data-doc-id="..." data-doc-fragment="...">`. The `href` is `docHref(docId, fragment)` when that passes `isSafeHostUrl`, else `#`. |
| `section_unknown` | The same link with no fragment, `class="doc-chip-reading section-unknown"` and the title "Section not found". |
| `broken`, `ambiguous`, `outside` | `<span class="link-unresolved">` with a fixed title. Never an anchor. |
| anything else | The link's label alone. |
| no answer | Unless `linksPending` is set: a wiki link reads as written, brackets included, and a path link keeps its text and gets the inert `href="#"`, as any address that is not `http` or `https` does. |

`docLinkTarget(element)` reads the id and fragment back in a click handler.

A host that finds its answers later sets `linksPending`:

- `true`: a link with no answer is `<a href="#" class="link-pending">` with
  its key in `data-link-key`;
- `false`: the answers are final, and it is `span.link-unresolved`.
  `linksIncomplete` and `linksUnasked` say which links could not be checked.

A link by a host's own document id, `mica://doc/<id>`, is drawn as
`span.link-unresolved` with no address. Only the host that wrote it can
follow it.

No `id` is written on headings. To follow a `#section` link, find its
source line with `sectionLine(source, fragment)` and the block that starts
there (`data-md-line`). Fragments are `@micadocs/core`'s (`links.sections`).

### Images

An image is fetched as soon as it is drawn, with no click. So without the
`images` option every image is shown as its alt text. With it, the host
says where each one loads from:

```ts
type ImageLookup = ReadonlyMap<string, string> | ((src: string) => string | null | undefined);
```

The host is given the destination as written, with angle brackets removed.
Its answer must pass `isSafeImageSrc`: an `http` or `https` address, a path
in the page's own site, a `blob:` address, or base64 `data:` of a raster
image type. Every image carries `referrerpolicy="no-referrer"`,
`loading="lazy"` and `class="markdown-image"`.

`result.images` lists what the document names, so a host can load the files
and render again.

A host that passes an author's remote address through lets any document
make its readers' browsers call that address. Answer with addresses you
serve yourself.

### Markers

With `markers: "placeholder"`, each paired marker becomes
`␞mica-anchor:<key>:<kind>:<edge>:<token>␞` in the rendered text, where
kind is `c`, `si` (suggested insertion) or `sd` (suggested deletion), and
edge is `o` (open) or `x` (close). Orphans are removed. Markers are found
and paired by `@micadocs/core`, and a guard goes with its marker.

The key is `result.anchorKey`: 32 random hexadecimal digits, made new for
every render after the document was written. A document is text and so is
a placeholder, and the key is what tells them apart: nothing an author
types can hold it, so a run typed to look like a placeholder stays the text
it is. A view finds the placeholders of one render with that render's key
and builds its own elements:

```js
import { anchorPlaceholderPattern, parseAnchorPlaceholder, renderMarkdown } from "@micadocs/render";

const result = renderMarkdown(source, { markers: "placeholder" });
container.innerHTML = result.html;
const pattern = anchorPlaceholderPattern(result.anchorKey);
const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
for (let node = walker.nextNode(); node; node = walker.nextNode()) {
  for (const match of node.data.matchAll(pattern)) {
    const anchor = parseAnchorPlaceholder(match[1], match[2], match[3]); // { kind, edge, token }
  }
}
```

Search with the key of the render that wrote the HTML, and with no pattern
of your own: a pattern that accepts any key accepts a forged one. A key is
good for that one `html`. Keep it with the HTML, and do not write it into
anything a later render reads as its source.

### Raw HTML

Without `allowHtml` raw HTML is escaped and shown as text, except `<u>`,
`</u>` and `<br>`, which have no attributes. An HTML comment is hidden.

With `allowHtml`:

- `br div span p u sup sub hr` take effect, with a `style` limited to
  `text-align`, `font-weight`, `text-decoration`, `margin-top`,
  `margin-bottom`, `height` and the page-break properties, each with a
  closed set of values or a length of at most eleven inches;
- every other tag is dropped and its text kept, and `script` and `style` go
  with their contents;
- `<details>` with at most one `<summary>` is a collapsible section. Only
  its `open` attribute is read.

### Math

```js
import { hydrateMathIn, installMathCopy } from "@micadocs/render";

await hydrateMathIn(container); // typesets every .md-math placeholder
installMathCopy(container); // Copy gives back the LaTeX source
```

`katex` is loaded on first use. The host serves its stylesheet and fonts
(`katex/dist/katex.min.css`): this package fetches nothing. An expression
that fails to typeset stays as its source, with the message as a tooltip
or a line beneath it.

A view that also draws marker placeholders calls
`prepareMathIn(container, document, result.anchorKey)` first, then turns
placeholders into elements, then calls `drawMathIn`. Given the key,
`prepareMathIn` moves every marker placeholder out of the math it sits in.
Without it nothing in math is taken for a placeholder.

### Recipes

```js
import { readDocRecipe, recipeCardView, renderRecipeCard } from "@micadocs/render";

const { recipe } = readDocRecipe(source);
if (recipe) {
  const view = recipeCardView({ recipe, expanded: false });
  renderRecipeCard(element, view, { act: (action) => {}, toggleExpanded: () => {} });
}
```

The card says when the recipe runs, how it changes the document and whom it
tells, shows the instructions, and says why a block that cannot run cannot.
It is read-only and knows only the block. A host that tracks approvals adds
its own state, lines, notices and buttons through `host`; a button marked
`needsWholeText` stays disabled until the person has the whole block in
front of them. The block's grammar is `@micadocs/core`'s.

## For an editor

An editor that parses with the same rules agrees with the renderer about
what a document holds.

| Export | Use |
|---|---|
| `markdownParser()` | The configured parser. |
| `MARKDOWN_EXTENSIONS` | Footnotes and math, to add to a Markdown language that already reads tables, task lists, strikethrough and bare links. |
| `alertMarkerOf`, `ALERT_TYPES`, `ALERT_LABELS`, `ALERT_ICONS` | Callouts. |
| `footnoteInventory`, `footnoteLabelOf` | Footnote numbering. |
| `mathSpansOf`, `isMathNode`, `rawMathSourceOf`, `normalizeMathTex`, `scanInlineMath` | Where math is. |
| `renderMath`, `peekMath`, `loadKatex`, `katexIfLoaded`, `splitMathMarkers` | Typesetting one expression. |
| `tableCellSpans`, `delimiterRowCellSpans`, `parseColumnSpec`, `columnWidthUnits`, `encodeColumnWidths`, `formatColumnSpec` | Table cells and column widths. |
| `separateReplacement`, `separateTables`, `firstStrayLine` | A blank line after a table that an edit runs text into. |
| `taskToggleChange`, `cellTaskToggleChange`, `cellTaskState` | Ticking a task box against the live document. |
| `fencedCodeContent`, `diagramLanguageOf`, `fenceInfoOf` | Fenced blocks. |
| `runOnLine`, `recipeOpeningOffset`, `recipeTemplate`, `asItStands` | Recipe blocks. |

## Security model

A document is untrusted. So is anything a host passes back that began as a
document's text.

1. **Every tag is written by this package.** The renderer walks a syntax
   tree and builds the HTML itself. Document text is escaped before it is
   placed anywhere.
2. **An address is never an author's string, unchecked.** An `href` is an
   `http` or `https` address, a same-document `#section` matched against an
   anchored pattern, the host's answer, or `#`. A `src` is the host's
   answer or absent. Both kinds of host answer are checked
   (`isSafeHostUrl`, `isSafeImageSrc`), so a host that hands an author's
   string back still cannot produce a `javascript:` address.
3. **No `id` in the rendered HTML. Classes and styles are fixed.** A class
   is a fixed word, or one of a closed set chosen by a pattern match (a
   callout type, a column alignment). A style is a closed word or a number
   this package computed. Footnote labels are numbered and never written.
   The one `id` this package ever sets is on the recipe card's text, for
   its Show more button, and is a fixed prefix and a counter.
4. **Data attributes hold integers or closed words**, except three that
   hold escaped text for the host to read back: `data-doc-id`,
   `data-doc-fragment` and `data-link-key`.
5. **Raw HTML passes two layers.** A sanitizing parser drops everything
   outside the allowlist. Then a closed emitter writes the surviving tags
   again from scratch, with its own canonical `style`. The parser's output
   is never passed on.
6. **Math is typeset under fixed settings.** `trust` is off, so `\href`,
   `\url`, `\includegraphics` and the `\html...` commands are refused.
   Expansion and size are capped, source is capped at 5,000 characters, and
   every expression gets a fresh macro table, so one cannot redefine a
   command for the next. The output then passes its own sanitizer and is
   rebuilt node by node from closed sets of tags, classes, attributes and
   style shapes.
7. **A price is not math.** `$5 and $10` stays text. The delimiter rules
   are held to shared cases.
8. **The recipe card sets every string as text.** Nothing on it is parsed
   as markup, whatever the block or the host says.
9. **Nothing is fetched.** No image loads unless the host answers for it,
   and nothing in this package calls another origin.
10. **A marker placeholder cannot be typed.** Each carries a random key
    made for its render after the document was written, from the
    platform's cryptographic generator, with no weaker fallback. A view
    that searches with that key finds what the renderer put there for a
    real, paired marker, and nothing else.

The tests hold each of these, and one of them renders a hostile document
under every set of options and checks that nothing in the page can run,
fetch, navigate or name an element.

A host still decides three things: what `docHref` and `images` answer, how
the HTML is styled, and what its own click handlers do with `data-doc-id`
and `data-link-key`.

## Trusted Types

On a page that sends `require-trusted-types-for 'script'`, the browser
refuses a plain string wherever markup is parsed. The package makes one
policy for itself, named **`micadocs-render`**. List that name in the
page's `trusted-types` directive.

- It is made once, the first time a sanitizer runs, and only in a browser
  that has Trusted Types.
- The two sanitizers share it: the one for raw HTML under `allowHtml`, and
  the one for typeset math. Both hand it to the sanitizing library, so the
  library makes no policy of its own. The page does not list `dompurify`
  for this package, and needs no `'allow-duplicates'`.
- It passes a string only on its way into the sanitizing library's parser,
  which reads it in a document of its own where nothing runs and nothing
  loads. A call at any other time throws.
- It has no rule for script or for a script's address, and nothing exports
  it. Math and the recipe card reach the page as nodes, never as a string.

With the name listed, this package needs no `default` policy.

- `katex` needs nothing under Trusted Types. It is asked for a string,
  which then passes the sanitizer; it is never asked to write into the
  page.
- **Putting the HTML in the page is the host's step.** `renderMarkdown`
  returns a string, and `container.innerHTML = result.html` is the host's
  own line, so under Trusted Types the host makes that assignment through a
  policy of its own. This package offers none for it, on purpose: a policy
  that passed whatever string it was handed would be a way round Trusted
  Types for anything else on the page. A host's policy can be as narrow as
  "the string my render function is inserting right now".

**A page that does not list the name.** The browser refuses to make the
policy and reports that as a violation. The sanitizers then work without
it: the sanitizing library asks for one
named `dompurify`, once for each sanitizer, and if it gets none it hands
its parser a plain string, which only a `default` policy can pass. Where
nothing passes it, nothing is trusted: raw HTML is shown as text, and math
stays as its source with a note.
