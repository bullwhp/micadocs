// SPDX-License-Identifier: MIT
/**
 * The block previews: three extensions that draw a block of source as a
 * widget while the caret is elsewhere, and show the source when the caret
 * enters it.
 *
 * - `mathPreview`: inline and display math, typeset.
 * - `diagramBlocks`: diagram, chart and wireframe fences, drawn as
 *   sanitized SVG.
 * - `recipeBlocks`: the document's recipe block, shown as a card.
 *
 * `blockPreviews` returns all three in the order an editor installs them.
 */
import type { Extension } from "@codemirror/state";
import { diagramBlocks } from "./diagramBlocks.js";
import { blockHostFacet, type BlockHost } from "./host.js";
import { mathPreview } from "./mathPreview.js";
import { recipeBlocks } from "./recipeBlocks.js";

export {
  blockHostFacet,
  blockIconsOf,
  defaultBlockIcons,
  type BlockHost,
  type BlockIcons,
  type RecipeBlockContext,
  type RecipeBlockHost,
  type RecipeCardState,
} from "./host.js";
export { indentColumns, selectionTouchesBlock } from "./support.js";
export {
  MATH_PREVIEW_DEBOUNCE_MS,
  computeInlineMathDecorations,
  computeMathBlockDecorations,
  inlineMathPlugin,
  mathBlockDecorationsField,
  mathBlocksOf,
  mathPreview,
  mathSourceField,
  toggleMathSource,
  type MathBlockInfo,
  type MathDrawing,
} from "./mathPreview.js";
export {
  DIAGRAM_PREVIEW_DEBOUNCE_MS,
  computeDiagramDecorations,
  diagramBlocks,
  diagramDecorationsField,
  diagramFenceBlocks,
  diagramSourceField,
  setDiagramTheme,
  toggleDiagramSource,
  type DiagramFenceBlock,
} from "./diagramBlocks.js";
export {
  RECIPE_CLOSE_LABEL,
  closeRunOnRecipe,
  computeRecipeDecorations,
  insertRecipe,
  recipeBlocks,
  recipeCaretTarget,
  recipeDecorationsField,
  recipeFences,
  recipeSourceField,
  toggleRecipeSource,
  type InsertRecipeResult,
  type RecipeFence,
} from "./recipeBlocks.js";

/** What `blockPreviews` takes. */
export interface BlockPreviewsOptions {
  /**
   * What the previews take from the application: icons, the clipboard, how a
   * file is saved, a full-screen view for drawings, the colours drawings are
   * made in, and the recipe state the application keeps. Every part is
   * optional, and an `EditorHost` may be passed as it is.
   */
  host?: BlockHost;
}

/**
 * The three block previews, in the order an editor installs them: the math
 * preview, then the diagram blocks, then the recipe blocks. An editor that
 * also draws page breaks puts these right after that.
 *
 * The document must be parsed with the package's Markdown extensions
 * (`MICA_MARKDOWN_EXTENSIONS`), or no math is found.
 */
export function blockPreviews(options: BlockPreviewsOptions = {}): Extension {
  const previews: Extension[] = [mathPreview(), diagramBlocks(), recipeBlocks()];
  return options.host ? [blockHostFacet.of(options.host), ...previews] : previews;
}
