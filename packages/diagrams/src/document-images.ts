// SPDX-License-Identifier: MIT
/**
 * A PNG for every drawn fence of a Markdown document, for code that turns a
 * document into a format with no way to draw a fence itself. Each image is
 * keyed by the SHA-256 of its fence's normalized source, so whoever places
 * the images can match one to its fence by computing the same key.
 *
 * Nothing here sends or stores anything: the images are returned to the
 * caller, base64 encoded.
 */
import { strip } from "@micadocs/core/markers";
import { extractDiagramFences } from "./fences.js";
import { diagramToPng, PRINT_DIAGRAM_PLACEMENT, PRINT_DIAGRAM_THEME, renderDiagram, type DiagramPlacement } from "./render.js";
import type { DiagramTheme } from "./registry.js";
import { diagramSourceKey } from "./source.js";

/** The default limits. A drawing that cannot fit them is left out, and its fence stays a code block. */
export const MAX_EXPORT_DIAGRAMS = 40;
export const MAX_EXPORT_DIAGRAM_BYTES = 4 * 1024 * 1024;
export const MAX_EXPORT_DIAGRAM_TOTAL_BYTES = 12 * 1024 * 1024;
export const MAX_EXPORT_DIAGRAM_SIDE = 8000;
export const MIN_EXPORT_DIAGRAM_SCALE = 0.25;

/** One drawn fence. */
export interface ExportDiagramPng {
  /** The SHA-256 of the fence's normalized source, in hex. */
  key: string;
  /** The PNG, base64 encoded. */
  png: string;
  /** Image pixels per CSS pixel: 2 unless the limits forced it lower. */
  scale: number;
}

export interface CollectDiagramPngsOptions {
  /** The theme to draw in. Default: light, on white. */
  theme?: DiagramTheme;
  /** Where a chart is drawn. Default: the text column of a printed page. */
  placement?: DiagramPlacement;
  maxDiagrams?: number;
  maxBytes?: number;
  maxTotalBytes?: number;
  maxSide?: number;
}

async function toBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

/**
 * A PNG for every fence in `markdown` that draws, within the limits. The
 * answer is empty for a document without one. Never rejects: a fence that
 * fails is left out. Markers are removed from the document first, so a
 * comment anchored inside a fence changes neither its drawing nor its key.
 *
 * A key is made from the source alone, so two fences with the same source
 * share one, and a key gets one image: the first that draws. A fence that
 * does not draw uses up nothing. A later fence with the same source is still
 * tried when it is in another language, or when the failure said nothing
 * about the source (a renderer that could not load, a chart that ran out of
 * time). What is known not to draw, or not to fit the limits, is not tried
 * again for the same language and source.
 */
export async function collectDiagramPngs(markdown: string, options: CollectDiagramPngsOptions = {}): Promise<ExportDiagramPng[]> {
  const fences = extractDiagramFences(strip(markdown));
  if (!fences.length) return [];
  const maxDiagrams = options.maxDiagrams ?? MAX_EXPORT_DIAGRAMS;
  const maxBytes = options.maxBytes ?? MAX_EXPORT_DIAGRAM_BYTES;
  const maxTotalBytes = options.maxTotalBytes ?? MAX_EXPORT_DIAGRAM_TOTAL_BYTES;
  const maxSide = options.maxSide ?? MAX_EXPORT_DIAGRAM_SIDE;
  const theme = options.theme ?? PRINT_DIAGRAM_THEME;
  const placement = options.placement ?? PRINT_DIAGRAM_PLACEMENT;
  const out: ExportDiagramPng[] = [];
  // Keys that have their image, and what is known to give none: a language with a key.
  const drawn = new Set<string>();
  const refused = new Set<string>();
  let total = 0;
  for (const fence of fences) {
    if (out.length >= maxDiagrams) break;
    // Set once the fence has drawn: a failure after that is about this drawing, and is remembered.
    let attempt: string | null = null;
    try {
      const key = await diagramSourceKey(fence.source);
      const tried = `${fence.lang}:${key}`;
      if (drawn.has(key) || refused.has(tried)) continue;
      const result = await renderDiagram(fence.lang, fence.source, theme, placement);
      if (!result.ok) {
        if (!result.transient) refused.add(tried);
        continue;
      }
      attempt = tried;
      // Twice the size where that fits the side limit, smaller where it does
      // not, and never below the floor: a drawing that would need less is left out.
      let scale = Math.min(2, maxSide / Math.max(result.width, result.height));
      if (scale < MIN_EXPORT_DIAGRAM_SCALE) {
        refused.add(tried);
        continue;
      }
      let blob = await diagramToPng(result, scale);
      while (blob.size > maxBytes && scale / 1.5 >= MIN_EXPORT_DIAGRAM_SCALE) {
        scale /= 1.5;
        blob = await diagramToPng(result, scale);
      }
      // The total only grows, so a drawing that does not fit now will not fit later either.
      if (blob.size > maxBytes || total + blob.size > maxTotalBytes) {
        refused.add(tried);
        continue;
      }
      const png = await toBase64(blob);
      total += blob.size;
      out.push({ key, png, scale: Math.round(scale * 1000) / 1000 });
      drawn.add(key);
    } catch {
      // This fence is left out.
      if (attempt) refused.add(attempt);
    }
  }
  return out;
}
