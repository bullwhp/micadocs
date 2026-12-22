---
"@micadocs/render": minor
---

A new package, `@micadocs/render`: a Mica Markdown document as sanitized HTML. It draws callouts, footnotes, tables with task boxes, collapsible sections and page breaks, removes markers or keeps them as placeholders that carry a random key made for each render, so that no text an author types can pass for one, typesets math under fixed settings, builds the recipe block's card, and marks diagram fences for another package to draw. Links between documents and images are answered by the host, and every address is checked before it is written. The parser, the table and task helpers, and the math and recipe pieces are exported for an editor to reuse. On a page that enforces Trusted Types the two sanitizers parse through one policy of the package's own, named `micadocs-render`, which a page lists in its `trusted-types` directive; the sanitizing library makes no `dompurify` policy of its own for them.
