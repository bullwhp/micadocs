# @micadocs/render

## 0.1.1

### Patch Changes

- 82ec3a6: The READMEs give the npm install line for each package, now that the packages are on the registry. Nothing in the code changes.
- Updated dependencies [82ec3a6]
  - @micadocs/core@0.3.1

## 0.1.0

### Minor Changes

- 3ab7832: Tighter handling of what a document can make a page do, and two fixes.
  
  `@micadocs/diagrams`: a drawing's style sheet can reach only the drawing. A selector that steps sideways from the drawing's root (`#id ~ *`, `#id + *`) is refused, a rule for the root itself keeps `font-family`, `font-size` and `fill` and nothing else, rules nested inside another are dropped, and `DIAGRAM_STYLES` puts `contain: paint` on the element that holds a drawing; a host with its own style sheet should do the same. Of the `data-*` attributes only `data-look` and `data-color-id` are kept. A diagram's directive cannot name the font. A diagram whose source names an address to load (a node drawn as an image, a participant's icon, `url()` or another CSS function that loads in a style statement or a theme value) is refused before it is drawn, with a fixed message; the check of style statements is on the source text and strict, so a source that spells `url(` anywhere is refused. The chart policy refuses `href` as a property of a mark and as a default in `config`, as it refuses it as a channel, and a chart's spec is copied without a `__proto__` key.
  
  `@micadocs/editor`: a press opens a link or a document only on a link or chip the live preview drew, never on an element inside a drawing or another widget, and a chip's target is kept beside its element, not read from its attributes. `safeNavigationUrl` and `openSafeUrl` have one rule and take no policy argument, and the host has no `navigate` member: the editor opens an address only through `openLink` and never changes the page's own address. The elements that hold a drawing have `contain: paint` in `editor.css` and `reading.css`. A table edit that writes a line (a new row, Tab in the last cell, a table inserted on a quoted or indented line) starts it as the line beside it starts, so a table inside a block quote or a list item stays whole, and deleting such a table keeps a list marker that stands before its first line.
  
  `@micadocs/render`: a link's destination written in angle brackets, `[text](<https://example.com/a b>)`, is read without the brackets, as an image's is, and passes the same address check; `bareDestination` is exported. `docLinkTarget` answers only for an HTML anchor, so an element of a drawing that carries the link's class is no link.
  
  `@micadocs/render`, `@micadocs/diagrams` and `@micadocs/codemirror`: the READMEs say the package is used from this repository's workspace until it is on the registry.
- 33031ef: A new package, `@micadocs/render`: a Mica Markdown document as sanitized HTML. It draws callouts, footnotes, tables with task boxes, collapsible sections and page breaks, removes markers or keeps them as placeholders that carry a random key made for each render, so that no text an author types can pass for one, typesets math under fixed settings, builds the recipe block's card, and marks diagram fences for another package to draw. Links between documents and images are answered by the host, and every address is checked before it is written. The parser, the table and task helpers, and the math and recipe pieces are exported for an editor to reuse. On a page that enforces Trusted Types the two sanitizers parse through one policy of the package's own, named `micadocs-render`, which a page lists in its `trusted-types` directive; the sanitizing library makes no `dompurify` policy of its own for them.

### Patch Changes

- Updated dependencies [f3b3466]
- Updated dependencies [3e2f998]
  - @micadocs/core@0.3.0
