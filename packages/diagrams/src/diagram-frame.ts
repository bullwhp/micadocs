// SPDX-License-Identifier: MIT
/**
 * The diagram frame's script. A host's bundler points at this file to build
 * the script of the document it serves as the frame (see the README): that
 * document is the only place the diagram library then runs.
 *
 * It draws with the same renderer the page would use, so a source that
 * names an address to load is refused here too, before anything is drawn.
 */
import { serveDiagramFrame } from "./frame-server.js";
import { mermaidRenderer } from "./mermaid.js";

serveDiagramFrame(mermaidRenderer);
