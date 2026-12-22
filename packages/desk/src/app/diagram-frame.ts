// SPDX-License-Identifier: MIT
/**
 * The diagram frame's script: the diagrams package's own entry and nothing
 * else. It is built as one classic script, not as modules. The frame's
 * document has no origin, and a module would be fetched with a check of
 * origins that static files, with no response headers of their own, cannot
 * answer; a classic script from the document's own site needs none.
 */
import "@micadocs/diagrams/diagram-frame";
