// SPDX-License-Identifier: MIT
/**
 * `@micadocs/diagrams/document`: the functions that take a whole Markdown
 * document. They are apart from the main entry point because they bring a
 * Markdown parser with them, which a host that only draws the placeholders
 * of an already rendered document does not need.
 */
export { extractDiagramFences, fencedCodeContent, type DiagramFence } from "./fences.js";
export {
  collectDiagramPngs,
  MAX_EXPORT_DIAGRAM_BYTES,
  MAX_EXPORT_DIAGRAM_SIDE,
  MAX_EXPORT_DIAGRAM_TOTAL_BYTES,
  MAX_EXPORT_DIAGRAMS,
  MIN_EXPORT_DIAGRAM_SCALE,
  type CollectDiagramPngsOptions,
  type ExportDiagramPng,
} from "./document-images.js";
