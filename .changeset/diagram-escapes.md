---
"@micadocs/diagrams": patch
---

The check that refuses a diagram naming an address to load no longer works out what a CSS escape gives. It matches each letter of `url(` and the other names in every way a style sheet could be handed it, more widely than a browser reads it, so an escape ended by a carriage return and a line feed is found, as is a name split by a comment. A `classDef`, `style` or `linkStyle` statement with a backslash after it on its line is refused, and so is a setting or a theme value with a backslash, the start of a comment or a control character. A backslash in a label or in math still draws.
