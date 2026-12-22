---
"@micadocs/diagrams": patch
---

The check of a diagram's source resolves every character reference in a text from answers it has in hand for that text. A text with more new references than the check remembers no longer leaves references it had read before unresolved, which could keep a loading name hidden.
