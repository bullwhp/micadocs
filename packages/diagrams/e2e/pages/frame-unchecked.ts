// SPDX-License-Identifier: MIT
/**
 * A diagram frame whose renderer does not check a source at all. The tests
 * draw every source that names an address through it, to show that the
 * frame's document lets no request out by itself.
 */
import { serveDiagramFrame } from "../../dist/frame-server.js";
import { createMermaidRenderer } from "../../dist/mermaid.js";

serveDiagramFrame(createMermaidRenderer({ checkSource: false }));
