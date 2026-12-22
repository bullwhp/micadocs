// SPDX-License-Identifier: MIT
/**
 * Drawing the fences of a rendered document in place.
 *
 * A Markdown renderer marks each fence whose language is drawn by putting
 * `data-diagram="<language>"` on its `<pre>`, and leaves the source as the
 * escaped text of the `<code>` inside:
 *
 *     <pre data-diagram="mermaid"><code>flowchart LR
 *       A --> B</code></pre>
 *
 * `hydrateDiagrams` finds those blocks and draws each one inside its own
 * `<pre>`:
 *
 * - The block gets the class `diagram-block`, `data-diagram-hydrated` and a
 *   `data-diagram-state` of `pending`, `rendered` or `error`.
 * - A drawing goes in a `<div class="diagram-view" role="img">` placed before
 *   the `<code>`, which stays in the tree and is hidden while the drawing
 *   shows.
 * - A source that cannot be drawn stays a code block, with a one-line
 *   `<div class="diagram-error" role="note">` after it. The note is set as
 *   text, never as markup.
 * - A toolbar, `<div class="diagram-actions">`, is added once.
 *
 * Nothing here writes a markup string: every node is made with DOM calls, and
 * the drawing itself is the sanitizer's output.
 */
import { strip } from "@micadocs/core/markers";
import { DIAGRAM_LABELS, DIAGRAM_NOUNS, diagramLanguageOf, WIDTH_AWARE, type DiagramLanguage, type DiagramTheme } from "./registry.js";
import {
  currentDiagramTheme,
  diagramWidthBucket,
  instantiateDiagram,
  peekDiagram,
  renderDiagram,
  type DiagramPlacement,
  type DiagramResult,
} from "./render.js";
import { createDiagramToolbar, type DiagramToolbarOptions } from "./toolbar.js";

export interface HydrateDiagramsOptions {
  /** The colours to draw in. By default they are read from the page (see `currentDiagramTheme`). */
  theme?: DiagramTheme;
  /**
   * Wait until a block is near the viewport before drawing it, so that a
   * renderer's library loads only when one of its fences is about to be seen.
   * Default true. A drawing already in the cache is always put back at once.
   */
  lazy?: boolean;
  /** The toolbar's options, or false for no toolbar. Default: a toolbar with the default options. */
  toolbar?: boolean | DiagramToolbarOptions;
  /**
   * Read a block's source from its `<code>`. By default this is the element's
   * text with any Mica Markdown markers removed, so that a comment anchored
   * inside a fence does not break its drawing.
   */
  readSource?: (code: Element | null, block: HTMLElement) => string;
  /** Called each time a block has been drawn or has failed. */
  onDrawn?: (block: HTMLElement, result: DiagramResult) => void;
}

interface BlockState {
  lang: DiagramLanguage;
  source: string;
  options: HydrateDiagramsOptions;
  /** The number of the newest draw asked for, and the width bucket it was asked at. */
  seq: number;
  bucket: number | null;
  result: DiagramResult | null;
}

const SELECTOR = "pre[data-diagram]";
const states = new WeakMap<HTMLElement, BlockState>();
const watched = new Set<HTMLElement>();
let nearViewport: IntersectionObserver | null = null;
let resizes: ResizeObserver | null = null;
let resizeTimer: ReturnType<typeof setTimeout> | null = null;
const resized = new Set<HTMLElement>();
let drawSeq = 0;

function defaultSource(code: Element | null): string {
  return strip(code?.textContent ?? "");
}

function themeOf(state: BlockState): DiagramTheme {
  return state.options.theme ?? currentDiagramTheme();
}

/** The width a chart fills: the block's content box. Nothing for a language that ignores width. */
function placementOf(block: HTMLElement, lang: DiagramLanguage): DiagramPlacement {
  if (!WIDTH_AWARE.has(lang)) return {};
  const style = getComputedStyle(block);
  const width = block.clientWidth - (Number.parseFloat(style.paddingLeft) || 0) - (Number.parseFloat(style.paddingRight) || 0);
  return width > 0 ? { width } : {};
}

/** Put `result` into its block: the drawing, or the note that says why there is none. */
function mount(block: HTMLElement, state: BlockState, result: DiagramResult): void {
  block.querySelector(":scope > .diagram-view")?.remove();
  block.querySelector(":scope > .diagram-error")?.remove();
  state.result = result;
  const code = block.querySelector<HTMLElement>(":scope > code");
  const name = `${DIAGRAM_LABELS[state.lang]} ${DIAGRAM_NOUNS[state.lang]}`;
  if (result.ok) {
    const view = document.createElement("div");
    view.className = "diagram-view";
    view.setAttribute("role", "img");
    // A chart's own description or title, as an attribute set through the DOM; otherwise the kind of drawing.
    view.setAttribute("aria-label", result.label ?? name);
    view.appendChild(instantiateDiagram(result));
    block.insertBefore(view, code);
    if (code) code.hidden = true;
    block.dataset.diagramState = "rendered";
  } else {
    const note = document.createElement("div");
    note.className = "diagram-error";
    note.setAttribute("role", "note");
    // Text only: a renderer's message can quote the document.
    note.textContent = result.message.startsWith("Chart: ")
      ? result.message
      : `${DIAGRAM_LABELS[state.lang]}: ${result.message}${result.line ? ` (line ${result.line})` : ""}`;
    // After the source and before the toolbar, wherever the toolbar already is.
    block.insertBefore(note, block.querySelector(":scope > .diagram-actions"));
    if (code) code.hidden = false;
    block.dataset.diagramState = "error";
  }
  const toolbar = state.options.toolbar ?? true;
  if (toolbar !== false && !block.querySelector(":scope > .diagram-actions")) {
    block.appendChild(
      createDiagramToolbar(
        {
          lang: state.lang,
          // Read through the block, so the toolbar follows a block that is hydrated again.
          source: () => states.get(block)?.source ?? "",
          result: () => {
            const current = states.get(block)?.result;
            return current?.ok ? current : null;
          },
        },
        toolbar === true ? {} : { ...toolbar, classPrefix: "diagram" },
      ),
    );
  }
  state.options.onDrawn?.(block, result);
}

/** Draw one block now. Only the newest draw asked of a block may land in it. */
function draw(block: HTMLElement): Promise<void> {
  const state = states.get(block);
  if (!state) return Promise.resolve();
  const placement = placementOf(block, state.lang);
  const seq = ++drawSeq;
  state.seq = seq;
  state.bucket = diagramWidthBucket(state.lang, placement);
  return renderDiagram(state.lang, state.source, themeOf(state), placement).then((result) => {
    // The block may have left the page meanwhile, or a newer draw of it been asked for.
    if (block.isConnected && states.get(block) === state && state.seq === seq) mount(block, state, result);
  });
}

function forgetDetached(): void {
  for (const block of watched) {
    if (!block.isConnected) {
      resizes?.unobserve(block);
      nearViewport?.unobserve(block);
      watched.delete(block);
      resized.delete(block);
    }
  }
}

/**
 * A chart is drawn again when its block's width crosses into another bucket,
 * once the resize has settled: never on every frame, and never for a width it
 * already has.
 */
function watchWidth(block: HTMLElement, lang: DiagramLanguage): void {
  if (!WIDTH_AWARE.has(lang) || typeof ResizeObserver === "undefined") return;
  resizes ??= new ResizeObserver((entries) => {
    for (const entry of entries) resized.add(entry.target as HTMLElement);
    if (resizeTimer) clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      resizeTimer = null;
      for (const target of resized) {
        const state = states.get(target);
        // A block never drawn yet is still off screen; it is drawn at its width when it nears the viewport.
        if (!target.isConnected || !state || state.bucket === null) continue;
        if (diagramWidthBucket(state.lang, placementOf(target, state.lang)) !== state.bucket) void draw(target);
      }
      resized.clear();
      forgetDetached();
    }, 200);
  });
  resizes.observe(block);
  watched.add(block);
}

function blocksIn(target: Element): HTMLElement[] {
  const found = Array.from(target.querySelectorAll<HTMLElement>(SELECTOR));
  if (target instanceof HTMLElement && target.matches(SELECTOR)) found.unshift(target);
  return found;
}

/**
 * Hydrate the blocks under `target` that are not hydrated yet, each with the
 * options `optionsFor` gives it.
 */
function hydrateBlocks(target: Element, optionsFor: (block: HTMLElement) => HydrateDiagramsOptions): Promise<void> {
  if (typeof document === "undefined") return Promise.resolve();
  forgetDetached();
  const pending: Promise<void>[] = [];
  for (const block of blocksIn(target)) {
    if (block.dataset.diagramHydrated) continue;
    // The attribute has to name a registry language. Anything else stays a code block.
    const lang = diagramLanguageOf(block.dataset.diagram);
    if (!lang) continue;
    const options = optionsFor(block);
    const lazy = (options.lazy ?? true) && typeof IntersectionObserver !== "undefined";
    const code = block.querySelector(":scope > code");
    // The source is read once, here. Later passes over the document may
    // rewrite the text nodes of the <code>, so its live text is not a stable
    // thing to check a late drawing against.
    const source = (options.readSource ?? defaultSource)(code, block);
    const state: BlockState = { lang, source, options, seq: 0, bucket: null, result: null };
    states.set(block, state);
    block.dataset.diagramHydrated = "true";
    block.classList.add("diagram-block");
    watchWidth(block, lang);
    const placement = placementOf(block, lang);
    const cached = peekDiagram(lang, source, themeOf(state), placement);
    if (cached) {
      state.seq = ++drawSeq;
      state.bucket = diagramWidthBucket(lang, placement);
      mount(block, state, cached);
      continue;
    }
    block.dataset.diagramState = "pending";
    if (!lazy) {
      pending.push(draw(block));
      continue;
    }
    nearViewport ??= new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          nearViewport?.unobserve(entry.target);
          void draw(entry.target as HTMLElement);
        }
      },
      { rootMargin: "800px 0px" },
    );
    nearViewport.observe(block);
    watched.add(block);
  }
  return Promise.all(pending).then(() => undefined);
}

/**
 * Draw the fences under `target` in place. `target` is a rendered container,
 * or one placeholder `<pre>` itself. A block that was already hydrated is
 * left alone, so this is safe to call again after the container was rendered
 * anew.
 *
 * The promise settles when every block that was drawn at once has been drawn
 * or has failed. With `lazy` on, a block that is not yet near the viewport is
 * drawn later and is not waited for. The promise never rejects.
 */
export function hydrateDiagrams(target: Element, options: HydrateDiagramsOptions = {}): Promise<void> {
  return hydrateBlocks(target, () => options);
}

/** `earlier` with each option that `next` gives a value for put in its place. */
function withNewOptions(earlier: HydrateDiagramsOptions, next: HydrateDiagramsOptions): HydrateDiagramsOptions {
  const given = Object.fromEntries(Object.entries(next).filter(([, value]) => value !== undefined)) as HydrateDiagramsOptions;
  return { ...earlier, ...given };
}

/**
 * Draw the hydrated fences under `target` again: after the page's theme
 * changed, for example. A drawing in the cache for the new theme is put back
 * at once.
 *
 * Each block keeps the options it was hydrated with. An option given here
 * replaces that one option and the rest stay, so a redraw that passes only a
 * new `theme` still reads the source the host's way, still has no toolbar if
 * it had none, and still calls `onDrawn`. A block under `target` that was
 * never hydrated is hydrated with `options` alone.
 */
export function redrawDiagrams(target: Element, options: HydrateDiagramsOptions = {}): Promise<void> {
  const kept = new Map<HTMLElement, HydrateDiagramsOptions>();
  for (const block of blocksIn(target)) {
    if (!block.dataset.diagramHydrated) continue;
    const earlier = states.get(block)?.options;
    if (earlier) kept.set(block, withNewOptions(earlier, options));
    delete block.dataset.diagramHydrated;
    nearViewport?.unobserve(block);
    resizes?.unobserve(block);
  }
  return hydrateBlocks(target, (block) => kept.get(block) ?? options);
}

/** What is shown in a hydrated block now: its drawing or its error, or undefined before the first draw. */
export function diagramResultOf(block: Element): DiagramResult | undefined {
  return (block instanceof HTMLElement ? states.get(block)?.result : null) ?? undefined;
}

/** The source of a hydrated block, as it was read when the block was hydrated. */
export function diagramSourceOf(block: Element): string | undefined {
  return block instanceof HTMLElement ? states.get(block)?.source : undefined;
}

/**
 * Stop watching the blocks under `target` for scrolling and resizing; with no
 * `target`, every block. Drawings already in the page stay as they are.
 */
export function disconnectDiagrams(target?: Element): void {
  for (const block of watched) {
    if (target && !target.contains(block)) continue;
    resizes?.unobserve(block);
    nearViewport?.unobserve(block);
    watched.delete(block);
    resized.delete(block);
  }
}
