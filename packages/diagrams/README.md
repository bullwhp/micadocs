# @micadocs/diagrams

Draws the diagram, chart and wireframe code fences of a
[Mica Markdown 0.1](../../spec/spec.md) document as sanitized SVG, in the
browser, with no UI framework:

- a `mermaid` fence is drawn as a diagram, by the Mermaid library;
- a `vega-lite` fence is drawn as a chart, by Vega-Lite, from inline data only;
- a `wirelith` fence is drawn as a wireframe, by the Wirelith library.

A fence's source is document text, and a document can come from anyone. So
every drawing passes a strict sanitizer before it reaches the page, a chart
passes a policy before it is compiled, and a source that cannot be drawn
stays a code block with a one-line note. See
[Security, in plain words](#security-in-plain-words).

The three libraries are heavy. Each is loaded with a dynamic `import()` the
first time a fence of its language is drawn, so a document with no such fence
loads none of them.

Status: version 0.1.0, not published yet, unstable.

## Install

The package is not published to the npm registry yet. Until it is, use it
from this repository's workspace: run `pnpm install` and `pnpm build` at the
repository root, and depend on it from another package of the workspace:

```json
{ "dependencies": { "@micadocs/diagrams": "workspace:*" } }
```

The drawing libraries are dependencies at exact versions, because the
security model was checked against those versions.

## Example

A Markdown renderer marks each fence to draw by putting
`data-diagram="<language>"` on its `<pre>`, and leaves the source as the
escaped text of the `<code>` inside:

```html
<pre data-diagram="mermaid"><code>flowchart LR
  A --&gt; B</code></pre>
```

Draw every such block under a container, in place:

```js
import { configureDiagrams, hydrateDiagrams } from "@micadocs/diagrams";

// Optional, and once, before the first drawing: see "What the host passes".
configureDiagrams({
  font: { family: "Example Sans", faces: [{ source: "/fonts/example-sans.woff2", weight: "400 700" }] },
});

await hydrateDiagrams(document.querySelector("#document"));
```

Or draw one source yourself:

```js
import { renderDiagram, instantiateDiagram, LIGHT_DIAGRAM_THEME } from "@micadocs/diagrams";

const result = await renderDiagram("mermaid", "flowchart LR\n  A --> B", LIGHT_DIAGRAM_THEME);
if (result.ok) {
  container.appendChild(instantiateDiagram(result)); // an SVGSVGElement, already sanitized
} else {
  note.textContent = result.message; // always as text
}
```

## What the host passes

### The chart worker

A chart is compiled and drawn in a web worker, never on the page. The worker
is one file of this package, `@micadocs/diagrams/chart-worker`, which a
bundler builds into a chunk of its own; only that chunk holds the charting
libraries.

- With no `chartWorker` setting, the package starts the worker itself with
  `new Worker(new URL("./chart-worker.js", import.meta.url), { type: "module" })`,
  the form most bundlers recognise and rewrite.
- Where a bundler does not, pass `chartWorker` to `configureDiagrams`: a
  function that returns a new `Worker` built from
  `@micadocs/diagrams/chart-worker` in whatever way your bundler supports, or
  the URL of the built worker file on the page's own origin.

  ```js
  configureDiagrams({ chartWorker: () => new Worker("/assets/chart-worker.js", { type: "module" }) });
  ```

If no worker can start, charts are not drawn: the block shows "the chart
worker could not start" and stays a code block. A chart is never compiled on
the page as a fallback.

### The diagram frame

The Mermaid library lays a diagram out in a live document, and a browser
asks for whatever that document's styles and elements name, before any
sanitizer sees the result. Set a frame, and the library runs in a document
that can ask for nothing, and never in the page:

```js
configureDiagrams({ diagramFrame: "/diagram-frame.html" });
```

The frame is a small document the host serves from the page's own origin.
Its script is one file of this package, `@micadocs/diagrams/diagram-frame`,
which a bundler builds like any other entry:

```html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self'; style-src 'unsafe-inline'" />
    <title>Diagram layout</title>
  </head>
  <body>
    <script type="module" src="./diagram-frame.js"></script>
  </body>
</html>
```

```js
// diagram-frame.js
import "@micadocs/diagrams/diagram-frame";
```

What the host does, all of it:

- **Serve that document**, with the policy above in it. Better, send the
  policy as a response header for it too, where `sandbox` can be said as
  well, so that the document has no origin even when someone opens it
  directly:

  ```
  Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; sandbox allow-scripts
  ```

- **Let the frame load its own script.** The package puts the document in
  an `<iframe sandbox="allow-scripts">`, which leaves it no origin. A
  module script is fetched with CORS, so a document with no origin gets
  its script files only if they are sent with
  `Access-Control-Allow-Origin: *`. Send that header with the frame's
  script files. (A host that cannot may build the frame's script as one
  classic script, with no `type="module"`, which needs no such header;
  measured at 5.4 MB minified, where the module build loads only the parts
  a document's diagrams use.)
- **Let the page hold the frame.** A page with a content security policy
  adds `frame-src 'self'`. That is the only thing the frame asks of the
  page's policy.

What the package does:

- It makes one hidden frame the first time a diagram is drawn, and draws
  every diagram of the page in it, one at a time. The page sends the source
  and the theme, and gets back the SVG as text, which it hands to the
  sanitizer as it always did: as hostile text.
- The frame's script does not take its own document on trust. Before it
  draws anything it checks that the document has no origin, and that a
  policy in force closes off fetching: nothing loaded by default, scripts
  only from the document's own site or an address written out, styles only
  written in the document, and no kind of fetch opened again (no `img-src`,
  `font-src`, `connect-src` and so on other than `'none'`). It reads the
  policy by asking for a picture that touches no network and looking at
  the browser's refusal, so each frame logs one refused `img-src data:`
  to the console; that line is the check working. A frame whose document
  is not closed off draws nothing, and the block says so.
- The page and the frame talk over a message channel. The page listens only
  to the frame's own window, takes an answer only in the shape and size it
  expects, and ends the frame on anything else, on a diagram that takes
  longer than 20 seconds, on a second document loading in the frame, and
  when the settings change. The next diagram starts a new frame.
- The host's font goes to the frame as bytes, so labels are measured there
  in the font the page draws them in. Nothing is fetched for it.
- There is no drawing in the page as a fallback. If the frame cannot start
  (its document is missing, or the page's policy refuses the frame), a
  diagram stays a code block with "the diagram frame could not start".

Measured with the pinned library in the browser suite: every kind of
diagram comes out the same size from the frame as from the page; the first
diagram takes about as long (around 0.55 s against 0.5 s on the test
machine) and each later one the same (around 60 to 75 ms); and the
library's memory, around 23 MB after one diagram of each kind, is the
frame's and no longer the page's.

**Without a frame**, diagrams are laid out in the page, as before. Then the
package's only guard against a diagram that names an address to load is its
check of the source (see
[Security, in plain words](#security-in-plain-words)), which reads text and
has been got past before, so the page needs a content security policy of
its own. A host that would sooner have no diagrams than that says so, and
diagrams stay code blocks until a frame is set:

```js
configureDiagrams({ diagramsInPage: false });
```

### The font

The package ships no font file and fetches from no other origin. Without a
`font` setting, drawings use system fonts.

A renderer measures each label to size the box around it. On screen any font
will do, but a picture of a drawing (a PNG, a downloaded SVG) has no web
fonts, and would fall back to a font wider or narrower than the one that was
measured. To make screen and picture agree, pass a font:

```ts
configureDiagrams({
  font: {
    family: "Example Sans", // default "Mica Diagram"
    faces: [
      { source: bytes },                                  // an ArrayBuffer or Uint8Array of WOFF2
      { source: "/fonts/italic.woff2", style: "italic" }, // or a URL on the page's own origin
      { source: "/fonts/ext.woff2", unicodeRange: "U+0100-02BA" },
    ],
  },
});
```

- Each face is **WOFF2**. Bytes that are not WOFF2 are ignored.
- A URL must be on the page's own origin. Any other URL is never requested,
  and a redirect is refused.
- `style` is `normal` or `italic`; `weight` is one number or a range such as
  `400 700` (default `400`); `unicodeRange` is a CSS `unicode-range` list.
  Each is checked, because it is written into CSS.
- The faces are registered under `family`, loaded before the first drawing,
  handed to the chart worker and to the diagram frame so that they measure
  in the same font, and embedded as `data:` URLs in standalone copies (`standaloneDiagramSvg`,
  `diagramToPng`). For subsets of one font, list the base file first: a later
  subset is embedded only when a drawing uses a character it alone covers.
- A face that cannot be read leaves the system font in its place, and is
  asked for again before the next drawing. Once it is read, a drawing that
  was laid out without it is not taken from the cache again: the next
  `renderDiagram`, `hydrateDiagrams` or `redrawDiagrams` of that fence draws
  it anew, and a chart worker that started without the face is replaced by
  one that has it. A block already on the page keeps the drawing it has
  until the host calls `redrawDiagrams`.

### The theme

Every drawing function takes a `DiagramTheme`: `dark` and six colours
(`background`, `surface`, `subtle`, `text`, `border`, `primary`). Each colour
must be a plain `#hex`, `rgb()` or `hsl()` value; anything else is replaced by
a built-in one before it reaches a renderer. `LIGHT_DIAGRAM_THEME` and
`DARK_DIAGRAM_THEME` are ready to use. `currentDiagramTheme()` reads a theme
from the page: dark when `<html data-theme="dark">`, colours from the custom
properties `--color-bg`, `--color-surface`, `--color-bg-subtle`,
`--color-text`, `--color-border` and `--color-primary` on the root element.

## API

### The registry

The registry is also its own entry point, `@micadocs/diagrams/registry`,
which loads nothing else: a Markdown renderer can import it to decide which
fences to mark.

- `diagramLanguageOf(info)`: the language a fence's info string names
  (`"mermaid"`, `"vega-lite"` or `"wirelith"`), or null. Only the first word
  counts, without regard to case; `vegalite` is another spelling of
  `vega-lite`, and a `vega` fence is not drawn.
- `DIAGRAM_LANGUAGES`, `DIAGRAM_LABELS`, `DIAGRAM_NOUNS`, `MAX_SOURCE_LENGTH`,
  `WIDTH_AWARE`: the keys, a name for each, the longest source drawn, and
  which languages are drawn at their block's width.
- `setEnabledDiagramLanguages(languages)`: draw only these. A language left
  out is plain code everywhere and its library never loads.
- `loadDiagramRenderer(language)`: load one renderer. Its `renderSvg` gives
  **raw, unsanitized** markup; use `renderDiagram` unless you sanitize it
  yourself.

### Drawing

- `renderDiagram(language, source, theme, placement?)`: draw a source. The
  promise never rejects. A drawing is `{ ok: true, svg, width, height, … }`
  with `svg` sanitized; a failure is `{ ok: false, message, line }`. Results
  are cached by language, theme, width and source, and renders run one at a
  time.
- `renderMermaid(source, options?)`, `renderChart(source, options?)`,
  `renderWireframe(source, options?)`: the same, one per kind, with the theme
  read from the page unless `options.theme` is given.
- `instantiateDiagram(result)`: a fresh copy of a drawing to put in the page.
  A cached drawing is shared, so never insert `result.svg` itself: each copy
  gets ids of its own, and two copies on one page do not collide.
- `peekDiagram(...)`: the cached result, synchronously, or undefined.
- `standaloneDiagramSvg(result, { embedSource? })`: the drawing as an SVG
  document string, with its background painted in and the host's font
  embedded. For a wireframe, `embedSource` adds the source in the element
  Wirelith tools read back.
- `diagramToPng(result, scale?)`: the drawing as a PNG `Blob`.
- `lastDrawnHeight(...)`, `diagramWidthBucket(...)`, `diagramCacheKey(...)`,
  `clearDiagramCache()`: for an editor that reserves room for a block, and
  for tests.

### Drawing a rendered document

- `hydrateDiagrams(target, options?)`: draw every `pre[data-diagram]` under
  `target` (a container, or one such `<pre>`), in place. Calling it again
  after the container was rendered anew is cheap: drawings come back from
  the cache in the same turn. Options:
  - `theme`: default `currentDiagramTheme()`.
  - `lazy`: draw a block only when it nears the viewport. Default true.
  - `toolbar`: toolbar options, or `false`. Default: a toolbar.
  - `readSource(code, block)`: how to read a block's source. Default: the
    text of its `<code>`, with Mica Markdown markers removed.
  - `onDrawn(block, result)`.
- `redrawDiagrams(target, options?)`: draw again, after a theme change. Each
  block keeps the options it was hydrated with; an option given here
  replaces only that one.
- `diagramResultOf(block)`, `diagramSourceOf(block)`, `disconnectDiagrams(target?)`.

A hydrated block looks like this. Nothing adds a style sheet to the page:
style the block as you like, or start from the small sheet exported as
`DIAGRAM_STYLES`. A host that uses its own styles should keep one rule of
that sheet, `contain: paint` on the element that holds a drawing
(`.diagram-view`, or whatever element the host puts a drawing in, such as
the one it shows a drawing full screen in): see
[Security, in plain words](#security-in-plain-words).

```html
<pre data-diagram="mermaid" data-diagram-hydrated="true" data-diagram-state="rendered" class="diagram-block">
  <div class="diagram-view" role="img" aria-label="Mermaid diagram"><svg>…</svg></div>
  <code hidden>flowchart LR …</code>
  <div class="diagram-actions" role="toolbar">…</div>
</pre>
```

`data-diagram-state` is `pending`, `rendered` or `error`. On an error the
`<code>` stays visible and a `<div class="diagram-error" role="note">` holds
the message. The toolbar's buttons that need a drawing carry
`data-needs-render`, so a style sheet can hide them until there is one.

### The toolbar

`createDiagramToolbar(target, options?)` builds the buttons of one block:
copy the source, download SVG, download PNG and, for a chart, view its data
as a table. Options: `icons` (SVG path data for each button; a button
without one shows a word), `onExpand` (show a drawing full screen; without it
there is no such button), `save`, `copyText` and `classPrefix`.

### The sanitizer and the chart policy

- `sanitizeSvg(markup, rootId)` (also exported as `sanitizeDiagramSvg`):
  sanitize a renderer's raw SVG. It answers `{ svg, width, height }`, or null
  when nothing safe is left.
- `sanitizeDiagramCss(css, rootId)`: what the sanitizer keeps of a style sheet.
- `checkChartSource(source)`: the chart policy. It answers
  `{ ok: true, spec }` or `{ ok: false, violation: { code, message, line, column } }`.
  `CHART_CAPS` and `CHART_POLICY_MESSAGES` hold its limits and its fixed
  messages.

### Whole documents: `@micadocs/diagrams/document`

This entry point brings a Markdown parser with it, so it is apart.

- `extractDiagramFences(markdown)`: every drawn fence, in order, with its
  normalized source.
- `collectDiagramPngs(markdown, options?)`: a PNG for each drawn fence,
  base64 encoded and keyed by `diagramSourceKey`, for code that turns a
  document into a format that cannot draw a fence. It returns the images and
  sends them nowhere. Fences with the same source share a key, and the key
  gets the image of the first of them that draws.

`normalizeDiagramSource(text)` and `diagramSourceKey(source)` (the SHA-256 of
the normalized source) are in the main entry point.

## Security, in plain words

**A drawing is untrusted.** The SVG a renderer makes from a fence is treated
as hostile, whatever the renderer promises. Before it is cached or returned
it passes the sanitizer, in two steps. First DOMPurify removes scripts,
`foreignObject` (HTML inside SVG), links, images, `use` references and
animation. Then the result is built again, node by node, from a closed list
of SVG elements and a closed list of attributes; text is copied as text. What
comes out is a DOM node. No markup string is ever assigned to `innerHTML`.

**The lists are not widened for any renderer.** Charts and wireframes pass
the same sanitizer as diagrams. A test fails if a chart starts to need an
element or attribute the lists drop.

**Nothing in a drawing can fetch or link.** `href` survives only as a
`#fragment` inside the drawing. Any value naming `javascript:`, a CSS
`expression(` or a `url()` that is not a `#fragment` is dropped, in
attributes and in `style`.

**A drawing cannot restyle the page.** A `<style>` inside an inline SVG
applies to the whole page, so the drawing's style sheet is parsed by the
browser without being applied, and only plain rules whose every selector
starts with the drawing's own id, and goes on to that element or to
something inside it, are kept. A selector that steps sideways from the
drawing's root (`#id ~ *`, `#id + *`) would choose what follows the drawing
on the page, and is refused. Every at-rule goes (`@import`, `@font-face`,
`@media`), every rule nested inside another goes, and so does any rule that
still names something that fetches. A sheet with a backslash in it is
refused whole, because a CSS escape can spell `url(` past a check.

**A drawing stays in its block.** The root `<svg>` is the one element of a
drawing that is a box on the page, so it is the one that `position: fixed`,
a margin, a transform or a shadow could put over the application. A rule
for the root keeps three properties, `font-family`, `font-size` and `fill`,
which is all the diagram library sets there, and the root's own `style`
attribute is removed. As a second layer, `DIAGRAM_STYLES` puts
`contain: paint` on the element that holds a drawing, so nothing of a
drawing is painted or takes a click outside it. A host with its own style
sheet should do the same on every element it puts a drawing in.

**A drawing carries no data for the page's own code.** Of the `data-*`
attributes a renderer writes, only `data-look` and `data-color-id` are
kept, each with a plain word as its value: the diagram library's style
sheet selects by them. A host whose click handlers look for its own
`data-*` attributes should still ignore events from inside a drawing.

**A chart is checked before it is compiled.** The policy allows inline data
only: no `url` key anywhere, no `href` as a channel, as a property of a mark
or as a default in `config`, no `image` mark, no bound inputs, and caps on
source size (100 KB), rows (5,000), generated sequences and pixel size. A spec that breaks it is refused with a fixed message that
repeats nothing from the spec.

**A chart is compiled in a worker, without `eval`.** Expressions in a spec
are run by an interpreter over their parsed form, so the page needs no
`unsafe-eval` and an expression has no way to name a global or build a
function. The worker's loader refuses every request, so a `url` that somehow
passed the policy still loads nothing. A chart that takes longer than three
seconds has its worker terminated. The three seconds run from the request
for the chart, so they include a new worker starting up and taking the
host's font.

**A diagram's own settings cannot loosen any of this.** Mermaid runs with
strict security and SVG text labels, and a document's init directive cannot
change those, turn on HTML labels, add CSS or name a font: a font name is
free text that goes into the drawing's style sheet, so the font is the
host's to set.

**A diagram loads nothing, in the diagram frame.** Mermaid lays a diagram
out in a live document, so an address in a diagram is asked for by the
browser while it draws, before the sanitizer sees the result. With
[the diagram frame](#the-diagram-frame) set, that document is one that can
ask for nothing: it has no origin, and its policy loads nothing. This does
not depend on reading the source. The browser tests turn the check of the
source off and draw every source below through the frame, on a page with no
policy at all: the browser begins dozens of requests inside the frame,
refuses each before it is sent, and a local listener that stands for the
address hears nothing.

**Without the frame, only a check of the source stands in the way.** A
source that names an address to load is refused before anything is drawn,
with a fixed message ("it names an address to load, and a diagram loads
nothing"). The check runs in the frame too, as an inner layer. Where it is
the only layer, it is not a guarantee: it reads text in front of a library
that changes that text, and ways past it have been found and closed more
than once. A page that lays diagrams out in itself needs a content security
policy of its own. With the pinned library these are the ways a source has
of naming an address, each measured in a browser with no content security
policy, and each held by the browser tests with a local listener that must
hear nothing:

- a flowchart node drawn as an image (`A@{ img: "…" }`);
- a sequence diagram participant with an icon
  (`properties A: {"icon": "…"}`);
- `url()`, `image-set()` or another CSS function that loads, in a `classDef`
  or `style` statement or in a theme value (`themeVariables`).

The first two are read from what the library's own parser made of the
source, so a quoted or escaped key does not get past.

The third is a name in text, and the library changes a source several times
before it writes a style. It takes a directive out of the middle of a line,
it deletes a semicolon from a style statement before its grammar reads the
diagram, its parsers delete another, and it resolves character references.
Each of these can put a name together that is not in the source as written:
`u%%{init: {}}%%rl(` and `u;rl(` both come out as `url(`. So the name is
looked for at every stage the library gives a view of:

1. the source as it is written;
2. the configuration as the library parsed it, after JSON and YAML escapes;
3. the text the library hands its grammar, with front matter, directives
   and comment lines taken out, and with its own marks where it will resolve
   a character reference;
4. every text its parser then holds, which is what the style sheet and the
   drawing are written from.

At each stage the text is read in every way a later stage could read it,
each reading at least as wide as the reader it stands for, and what a
reading gives is read again until nothing new comes of it:

- character references, resolved by the browser's own HTML parser, which is
  what resolves them for the library, so that no name or number is missing
  from a list: `&name;` and `&#123;` as markup has them, and `#name;` and
  `#123;` as the diagram language has them;
- CSS escapes: each letter of a name as itself, after a backslash, or as its
  hex code with any number of zeros before it and any white space after it;
- comments, which the library's style sheet step takes out, so that
  `u/**/rl(` is `url(`;
- a semicolon, a NUL or an escaped line break in the middle of a name.

A text with more than a small number of readings is refused. A source that
spells `url(`, `image-set(`, `cross-fade(`, `src(`, `@import` or
`@font-face` by any reading, anywhere, in a label too, is refused.

Some things are refused outright, whatever they spell, because no diagram
needs them:

- a backslash or a character reference in a `classDef`, `style` or
  `linkStyle` statement. A colour before the semicolon that ends a statement
  (`fill:#f96;`) is no reference. Write a dash pattern with spaces
  (`stroke-dasharray:5 5`), not with an escaped comma;
- a backslash, the start of a comment, a control character such as a line
  break, or a character reference in a setting or a theme value, and a
  character reference in front matter.

The rule for statements goes by the word, wherever it stands on a line:
some kinds of diagram take several statements on one line, two let a
statement run over a line break, and no narrower rule could be shown to
hold for the grammar of every kind. This has a cost. A label that has the
word `style` with a space after it, and then a backslash or a character
reference on the same line, is refused too. So is one on the next line,
when the word, or the word and one more, ends its line. Write such a
label's line break as `<br/>`. Anywhere else a backslash in a label or in
math is left alone, and so is a reference such as `#quot;`.

Markup in a label, a link on a node or a participant, an icon name and math
were measured as well: none of them makes a request, and the sanitizer
removes links from the drawing.

This check is an inner layer. It knows the ways one pinned version of the
library has of loading an address and of changing a source, and a way it
does not know would pass it. The diagram frame is the layer that does not
depend on knowing them. A host should set the frame, and should also send a
content security policy for its page (see below), under which the browser
itself refuses the request.

**Messages are text.** An error from a renderer can quote the document. It
is shown with `textContent`, never as markup. The same holds for a chart's
title used as an accessible name and for every cell of the data table.

**What the host says is checked too.** Theme colours must be plain colours.
A font's family, weight, style and range have closed shapes, and its bytes
must be WOFF2. A font URL on another origin is never requested.

**No network.** The package requests nothing, except a font face the host
named by a URL on the page's own origin, and nothing it draws from a
document makes the browser request anything: a chart is compiled in a
worker whose loader refuses, a chart's and a wireframe's drawing reach the
page only through the sanitizer, which keeps no element or attribute that
loads, and a diagram is laid out in the diagram frame, whose document can
fetch nothing. A host that sets no frame has the check of a diagram's
source in its place, as above, and that is not the same promise. A content
security policy for the page is worth sending either way: with the one
below, `img-src blob:`, `connect-src 'self'` and no `font-src` or
`style-src` address, the browser itself refuses every such request, also
for a way a later version of a drawing library might add.

### Content security policy

The package works under a policy as strict as this one, which the browser
tests use:

```
default-src 'none'; script-src 'self'; worker-src 'self'; style-src 'unsafe-inline'; img-src blob:; connect-src 'self'
```

- `style-src 'unsafe-inline'`: a drawing carries its own small style sheet
  and `style` attributes, both already sanitized. This is needed with the
  diagram frame too: it is for the drawing in the page, not for the library.
- `img-src blob:`: only for `diagramToPng`.
- `connect-src 'self'`: only for a font given as a URL.
- `frame-src 'self'`: only with [the diagram frame](#the-diagram-frame),
  whose document has a policy of its own.

When a document holds markup with an event handler attribute inside a label,
the browser may report `script-src-attr` as Mermaid reads the label, even
though the label is parsed in a document that can run nothing. No handler
reaches the page, with or without a policy. With the diagram frame those
reports are the frame's, under its own policy, beside the one refused
picture each frame asks for to read that policy.

### Trusted Types

On a page that sends `require-trusted-types-for 'script'`, the browser
refuses a plain string wherever markup is parsed or a script is named. The
package makes one policy for itself, named **`micadocs-diagrams`**. List
that name in the page's `trusted-types` directive.

- It is made once, the first time it is needed, and only in a browser that
  has Trusted Types.
- It passes a string only on its way into a parser whose document is never
  the page: the sanitizing library reading a renderer's raw SVG, or reading
  character references for the check of a diagram's source, and the dash
  fix reading the diagram library's SVG. A call at any other time throws.
- The sanitizing library is handed this policy, so it makes none of its own
  for the package's sanitizer.
- It has no rule for script or for a script's address, and nothing exports
  it. What the package puts in the page is still nodes, never a string.

What else a page needs depends on what it draws. Each line was measured in
a browser with the pinned libraries, and the browser tests hold it.

| The page draws | It needs |
|---|---|
| wireframes (`wirelith`) | Nothing more. |
| charts (`vega-lite`) | To start the chart worker itself, through a policy of its own: see below. Inside the worker the charting libraries set no markup. |
| diagrams (`mermaid`), in [the diagram frame](#the-diagram-frame) | Nothing more: the library never runs in the page, and its frame's document does not enforce Trusted Types. Every kind of diagram is drawn. |
| diagrams (`mermaid`), laid out in the page | The name `dompurify` in `trusted-types`, and a `default` policy: see below. |

**The chart worker.** The package's own start is
`new Worker(new URL("./chart-worker.js", import.meta.url), …)`, written in
exactly that form because bundlers look for it and rewrite it. That leaves
no place to put a policy, so under Trusted Types the browser refuses it and
a chart shows "the chart worker could not start". The host starts the worker
instead, from the one address it built the worker at:

```js
const worker = trustedTypes.createPolicy("example-app-worker", {
  createScriptURL: (input) => {
    if (input !== CHART_WORKER_URL) throw new TypeError("only the chart worker is started");
    return input;
  },
});
configureDiagrams({ chartWorker: () => new Worker(worker.createScriptURL(CHART_WORKER_URL), { type: "module" }) });
```

**The diagram library, laid out in the page.** It cannot be given a policy,
and it does three things with plain strings. None of this applies with the
diagram frame, where a page lists `micadocs-diagrams` and nothing else for
diagrams:

- It carries its own copy of the sanitizing library, which makes a policy
  named `dompurify`, once. A page that does not list that name gets a
  violation report, and the library then hands its parser a plain string.
- It writes each diagram's style sheet with `innerHTML` on a `<style>`
  element. The string is CSS, with no `<` in it. This is why a page that
  draws diagrams needs a `default` policy. The narrowest one that works
  passes text set as an element's content and nothing else:

  ```js
  trustedTypes.createPolicy("default", {
    createHTML: (input, type, sink) => (sink === "Element innerHTML" && !input.includes("<") ? input : null),
  });
  ```

  A string with no `<` in it cannot open a tag, whatever element it is set
  on. Without a `default` policy no diagram is drawn: the block shows the
  browser's refusal as its note.
- For a few kinds of diagram it sets markup or a handler from a string,
  which that `default` policy refuses. The block then shows the refusal in
  place of a drawing:
  - icons, in an architecture diagram or a flowchart node drawn as an icon:
    SVG markup set with `innerHTML`;
  - math in a sequence diagram: markup set with `innerHTML`;
  - links on a sequence diagram's actor: an `onclick` attribute set from a
    string.

  Passing those would let a plain string become markup or script in the
  page, which is what Trusted Types are there to stop, so this package does
  not ask for it. Every other kind of diagram is drawn.

So a page that draws all three kinds, with diagrams laid out in the page,
sends, beside its own policies:

```
require-trusted-types-for 'script'; trusted-types micadocs-diagrams dompurify default
```

`'allow-duplicates'` is not needed: each name is used once.

**A page that does not list `micadocs-diagrams`.** The browser refuses to
make the policy and reports that as a violation. The package then works
without one: its sanitizer leaves the sanitizing library
to ask for a second `dompurify` policy, and the dash fix hands its parser a
plain string, which only a `default` policy can pass. The check of a
diagram's source reads character references through the sanitizing
library, so it needs nothing the sanitizer does not.

## Development

```sh
pnpm build
pnpm test                                      # unit tests, in jsdom
pnpm --dir packages/diagrams run test:e2e      # the browser suite
```

The unit tests run the real libraries where jsdom allows: the sanitizer, the
chart compiler with `eval` and `Function` replaced by functions that throw,
the wireframe library, and Mermaid with a stand-in for layout. The browser
suite bundles the built package as a host would and drives a headless
browser through the `playwright-core` package, to check real layout, the
worker, the content security policy, pages that enforce Trusted Types, and
the diagram frame on a page with no policy and on a page with a strict one.
Set `MICADOCS_E2E_BROWSER` to the path of a Chromium-based browser to
use one that is already installed.

The shared fixtures in `test/fixtures` (`chart-policy.json`,
`diagram-keys.json`, `wireframe-diagnostics.json`) are read by other
implementations too. Change them only together with those.

## License

MIT. See [LICENSE](../../LICENSE).
