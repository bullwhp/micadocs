// SPDX-License-Identifier: MIT
/**
 * The reading view: the document as `@micadocs/render` renders it, with
 * math typeset, diagram, chart and wireframe fences drawn, and the recipe
 * block shown as its card.
 *
 * Every document is untrusted. The renderer's HTML is sanitized by the
 * renderer, and it reaches the page through one function, `renderInto`
 * (see `rendered-html.ts`). Everything added afterwards is built from
 * elements and text by the packages that draw it.
 *
 * - Markers are left out, and the text is the document as it stands
 *   (`asItStands`): comments and suggestions are the review panels' to show.
 * - A link to a document of the folder opens it in the app. A web link is
 *   opened by the app's host, after the navigation policy the editor uses,
 *   in a new tab with no opener and no referrer. No link is followed by the
 *   browser itself.
 * - An image is shown only when the host answers for it, which it does only
 *   for a file of the folder.
 */
import { recipes } from "@micadocs/core";
import { disconnectDiagrams, hydrateDiagrams, redrawDiagrams, type DiagramToolbarOptions } from "@micadocs/diagrams";
import { blockIconsOf, openSafeUrl, type EditorHost } from "@micadocs/editor";
import { asItStands, buildExtraRecipeNote, docLinkTarget, hydrateMathIn, installMathCopy, readDocRecipe, recipeCardView, renderRecipeCard, sectionLine, type RenderOptions } from "@micadocs/render";
import { h } from "./dom.js";
import { renderInto } from "./rendered-html.js";

export interface ReadingContext {
  /** The app's host: its answers for links and images, and its way to open an address. */
  host: Pick<EditorHost, "links" | "images" | "openLink"> & Partial<Pick<EditorHost, "writeClipboard" | "icons">>;
  /** Open a document of the folder, at a section when one is named. */
  openDocument(path: string, fragment: string | null): void;
}

/** What the reading view asks of the renderer. The editor draws the same things. */
const OPTIONS: RenderOptions = {
  lineAttribute: true,
  markers: "strip",
  externalLinks: true,
  fragmentLinks: true,
  allowHtml: true,
  math: true,
  diagrams: true,
  recipes: true,
  tableAlign: true,
  tableScroll: true,
};

/** A drawing's toolbar, with the icons the editor draws on the same drawing. */
function toolbarFor(host: ReadingContext["host"]): DiagramToolbarOptions {
  const icons = blockIconsOf(host);
  const options: DiagramToolbarOptions = {
    icons: { copy: icons.copy, copied: icons.done, failed: icons.failed, svg: icons.downloadSvg, png: icons.downloadPng, data: icons.chartData },
  };
  const write = host.writeClipboard;
  if (write) options.copyText = (text) => write(text);
  return options;
}

/** The 1-based line an offset is on. */
function lineAt(text: string, offset: number): number {
  let line = 1;
  for (let i = text.indexOf("\n"); i >= 0 && i < offset; i = text.indexOf("\n", i + 1)) line++;
  return line;
}

export class ReadingView {
  /** The element the document is rendered into. */
  readonly root = h("div", { class: "preview-body mica-reading-view" });
  private text = "";
  /** The recipe instructions "Show more" was pressed for. An edit to them asks again. */
  private expandedFor: string | null = null;
  private readonly removeMathCopy: () => void;

  constructor(private readonly ctx: ReadingContext) {
    this.root.addEventListener("click", (event) => this.onClick(event));
    this.removeMathCopy = installMathCopy(this.root);
  }

  /**
   * Render `text` in place of what was shown. The document is read as it
   * stands: a suggestion still waiting for a decision is not applied, so
   * what it would delete is shown and what it would insert is not.
   */
  show(text: string): void {
    this.text = asItStands(text);
    disconnectDiagrams(this.root);
    const found = renderInto(this.root, this.text, { ...OPTIONS, links: this.ctx.host.links, images: this.ctx.host.images });
    // A formula or a drawing that fails stays as its source, with a note. Neither promise carries anything to report.
    if (found.math > 0) void hydrateMathIn(this.root).catch(() => {});
    if (found.diagrams.length > 0) void hydrateDiagrams(this.root, { toolbar: toolbarFor(this.ctx.host) });
    if (found.recipes > 0) this.drawRecipes();
  }

  /** Draw the drawings again in the page's colours, after its theme changed. */
  retheme(): void {
    void redrawDiagrams(this.root);
  }

  /** Scroll to the section a fragment names. False when the document has none by that name. */
  goTo(fragment: string): boolean {
    const line = sectionLine(this.text, fragment);
    const block = line === null ? null : this.root.querySelector(`[data-md-line="${line}"]`);
    block?.scrollIntoView?.({ block: "start" });
    return block !== null;
  }

  dispose(): void {
    disconnectDiagrams(this.root);
    this.removeMathCopy();
    this.root.replaceChildren();
  }

  /**
   * The document's recipe is its first recipe block. Its card is drawn
   * inside that fence's `<pre>`, in front of the code, which the reading
   * sheet then hides. Any later block keeps its code and gets a line saying
   * that it does not run.
   */
  private drawRecipes(): void {
    const lines = recipes.findRecipeBlocks(this.text).map((block) => lineAt(this.text, block.start));
    const recipe = readDocRecipe(this.text).recipe;
    for (const pre of this.root.querySelectorAll<HTMLElement>("pre[data-recipe]")) {
      const at = lines.indexOf(Number(pre.dataset.mdLine));
      if (at > 0) pre.after(buildExtraRecipeNote("reading-recipe-extra"));
      if (at !== 0 || !recipe) continue;
      const card = document.createElement("div");
      let overflows = false;
      const draw = (): void => {
        const expanded = this.expandedFor === recipe.instructions;
        renderRecipeCard(card, recipeCardView({ recipe, expanded, overflows }), {
          // The card is read-only here: approving is the Recipe panel's, and the card has no buttons to press.
          act: () => {},
          toggleExpanded: () => {
            this.expandedFor = expanded ? null : recipe.instructions;
            draw();
          },
          overflowChanged: (now) => {
            if (now === overflows) return;
            overflows = now;
            draw();
          },
        });
      };
      draw();
      pre.classList.add("recipe-block");
      pre.prepend(card);
    }
  }

  private onClick(event: MouseEvent): void {
    const anchor = event.target instanceof Element ? event.target.closest("a") : null;
    if (!anchor || !this.root.contains(anchor)) return;
    // Nothing here is followed by the browser itself.
    event.preventDefault();
    const doc = docLinkTarget(anchor);
    if (doc) {
      this.ctx.openDocument(doc.docId, doc.fragment);
      return;
    }
    const href = anchor.getAttribute("href") ?? "";
    if (href.startsWith("#")) {
      if (href.length > 1) this.goTo(href);
      return;
    }
    openSafeUrl(this.ctx.host, href);
  }
}
