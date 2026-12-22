---
"@micadocs/diagrams": patch
---

The check of a diagram's source reads character references through the sanitizing library's own parse, so under Trusted Types it needs nothing of a page that the sanitizer does not already need. A diagram with a colour before the semicolon that ends a style statement (`fill:#f96;`) is no longer refused on a page that lists `dompurify` and not the package's own policy.
