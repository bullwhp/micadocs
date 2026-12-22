---
"@micadocs/editor": patch
---

Deleting a table that a list marker stands before (`- | a | b |`) keeps the line break after the table, so the next list item or block stays on its own line and is not joined onto the marker's line. Blank lines between the table and something more in the same list item go with the table, so that it stays in the item.
