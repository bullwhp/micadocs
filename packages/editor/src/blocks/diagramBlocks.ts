// SPDX-License-Identifier: MIT
/**
 * Diagram, chart and wireframe fences drawn in the editor.
 *
 * Each such fence is in one of two states, decided by a state field (block
 * decorations may not come from a view plugin):
 *
 * - Drawn: the fence's lines are replaced by a block widget that holds the
 *   drawing, with a toolbar that shows on hover (Source, Copy source,
 *   Download SVG and PNG, and full screen where the host has such a view).
 * - Source: the fence is the ordinary code block it always was, edited line
 *   by line, and a live preview sits after its closing line. A fence shows
 *   its source while its Source toggle is on (a set of fence positions,
 *   moved along with every change) or while the selection touches it.
 *
 * A fence whose newest source fails keeps its last good drawing, dimmed,
 * with the error under it. With no good drawing it shows its source as a
 * read-only code block with the error.
 *
 * All drawing goes through `renderDiagram` of `@micadocs/diagrams`: the
 * renderer's output passes that package's sanitizer before it is cached or
 * returned, and a chart passes its policy and is compiled in a worker. What
 * this module puts on the page is a copy of that sanitized drawing, and
 * every message and source is set as text.
 *
 * Nothing here changes the document: the widgets dispatch only effects and
 * selections, so a fence keeps its white space, directives and comments
 * byte for byte. An edit that arrives from elsewhere is drawn through the
 * same path as typing, about 300 ms after it settles.
 *
 * Every closed fence is drawn, wherever it sits. One whose opening line
 * holds only indentation is replaced from the start of that line. One that
 * opens on a list item's or a quote's line (`- ```mermaid`) is replaced from
 * the fence's own start: the editor keeps the text before a block
 * replacement as a line of its own, so the bullet, number or quote bar stays
 * where it was and the drawing sits under it, indented to the item's text
 * or with the quote's bar beside it.
 */
import { syntaxTree } from "@codemirror/language";
import { StateEffect, StateField, type EditorState, type Extension, type Range, type Transaction } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet } from "@codemirror/view";
import { markers } from "@micadocs/core";
import {
  DIAGRAM_LABELS,
  DIAGRAM_NOUNS,
  WIDTH_AWARE,
  createDiagramToolbar,
  currentDiagramTheme,
  diagramLanguageOf,
  diagramThemeKey,
  diagramWidthBucket,
  instantiateDiagram,
  lastDrawnHeight,
  normalizeDiagramSource,
  peekDiagram,
  renderDiagram,
  type DiagramLanguage,
  type DiagramPlacement,
  type DiagramResult,
  type DiagramTheme,
  type DiagramToolbarOptions,
  type DrawnDiagram,
} from "@micadocs/diagrams";
import { fencedCodeContent } from "@micadocs/render";
import { selectionTouches } from "../extensions/selection.js";
import { blockHostFacet, blockIconsOf, type BlockHost } from "./host.js";
import { applyBlockLayout, blockButton, indentColumns, isClosedFence, quoteDepthOf } from "./support.js";

export { indentColumns } from "./support.js";

/** How long typing in a fence settles before its preview is drawn again. */
export const DIAGRAM_PREVIEW_DEBOUNCE_MS = 300;

/** How long a resize settles before a chart is drawn again at the new width. */
const RESIZE_SETTLE_MS = 200;

/** A drawn fence found in the document. */
export interface DiagramFenceBlock {
  lang: DiagramLanguage;
  /** The fence's start. The Source toggle is keyed by it. */
  from: number;
  to: number;
  /** The first character of its first line and the last of its last. */
  lineFrom: number;
  lineTo: number;
  /** Where the drawing replaces from: the line's start, or the fence's own start after a list marker or quote mark. */
  replaceFrom: number;
  /** The columns the drawing is indented by: a list item's text column. */
  indent: number;
  /** The block quotes around it. The drawing takes the quote's bar. */
  quoteDepth: number;
  /** Its source, with markers removed and normalized. */
  source: string;
}

/** The block containers a fence can sit inside. The scan goes into nothing else. */
const CONTAINERS = new Set(["Document", "BulletList", "OrderedList", "ListItem", "Blockquote"]);

/** Every fence the editor can draw, in document order. */
export function diagramFenceBlocks(state: EditorState): DiagramFenceBlock[] {
  const blocks: DiagramFenceBlock[] = [];
  const doc = state.doc;
  const slice = (from: number, to: number) => doc.sliceString(from, to);
  syntaxTree(state).iterate({
    enter(ref) {
      if (ref.name !== "FencedCode") {
        return CONTAINERS.has(ref.name);
      }
      const node = ref.node;
      const info = node.getChild("CodeInfo");
      const lang = diagramLanguageOf(info ? slice(info.from, info.to) : "");
      if (lang && isClosedFence(node)) {
        const endsWithNewline = node.to > node.from && slice(node.to - 1, node.to) === "\n";
        const firstLine = doc.lineAt(node.from);
        const lastLine = doc.lineAt(Math.max(node.from, node.to - (endsWithNewline ? 1 : 0)));
        const before = slice(firstLine.from, node.from);
        blocks.push({
          lang,
          from: node.from,
          to: node.to,
          lineFrom: firstLine.from,
          lineTo: lastLine.to,
          replaceFrom: before.trim() ? node.from : firstLine.from,
          indent: indentColumns(before),
          quoteDepth: quoteDepthOf(node),
          source: normalizeDiagramSource(markers.strip(fencedCodeContent(slice, node))),
        });
      }
      return false;
    },
  });
  return blocks;
}

// ---- State: the theme, and which fences show their source ------------------

/** The colours to draw in for `host`: its own answer, or the page's. */
function themeFor(host: BlockHost): DiagramTheme {
  return host.diagramTheme?.() ?? currentDiagramTheme();
}

/** The colours drawings are made in changed. The theme watcher dispatches it, and a host may too. */
export const setDiagramTheme = StateEffect.define<DiagramTheme>();

const diagramThemeField = StateField.define<DiagramTheme>({
  create: (state) => themeFor(state.facet(blockHostFacet)),
  update(theme, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setDiagramTheme)) {
        return effect.value;
      }
    }
    // Another host may give other colours.
    const host = tr.state.facet(blockHostFacet);
    if (host !== tr.startState.facet(blockHostFacet)) {
      const next = themeFor(host);
      return diagramThemeKey(next) === diagramThemeKey(theme) ? theme : next;
    }
    return theme;
  },
});

/** Turn the fence that starts at this position between its drawing and its source. */
export const toggleDiagramSource = StateEffect.define<number>();

/** The starts of the fences whose Source toggle is on, moved along with every change. */
export const diagramSourceField = StateField.define<readonly number[]>({
  create: () => [],
  update(positions, tr) {
    let next = tr.docChanged ? positions.map((pos) => tr.changes.mapPos(pos, 1)) : positions;
    for (const effect of tr.effects) {
      if (effect.is(toggleDiagramSource)) {
        next = next.includes(effect.value) ? next.filter((pos) => pos !== effect.value) : [...next, effect.value];
      }
    }
    return next;
  },
});

// ---- Drawing: one controller for each widget's DOM -------------------------

type WidgetKind = "block" | "preview";

const controllers = new WeakMap<HTMLElement, DiagramController>();

/**
 * The host each widget's DOM was built for. Its toolbar holds that host's
 * icons, clipboard, file saving and full-screen view, so the DOM is kept
 * only while the host is the same.
 */
const builtFor = new WeakMap<HTMLElement, BlockHost>();

const nameOf = (lang: DiagramLanguage): string => `${DIAGRAM_LABELS[lang]} ${DIAGRAM_NOUNS[lang]}`;

/**
 * Owns one widget's DOM: draws the current source, keeps the last good
 * drawing through an error, and waits for typing to settle. It changes its
 * own DOM in place, so drawing again never rebuilds the widget or its
 * toolbar.
 */
class DiagramController {
  private lastGood: DrawnDiagram | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private seq = 0;
  private readonly viewEl: HTMLElement;
  private readonly errorEl: HTMLElement;
  /** The width bucket the drawing on screen was made for. Zero for a language drawn at its own size. */
  private drawnBucket = 0;
  private resizeObserver: ResizeObserver | null = null;
  private resizeTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    readonly dom: HTMLElement,
    private readonly lang: DiagramLanguage,
    private source: string,
    private theme: DiagramTheme,
    private readonly view: EditorView,
    private readonly kind: WidgetKind,
  ) {
    this.viewEl = document.createElement("div");
    this.viewEl.className = "cm-diagram-view";
    this.viewEl.setAttribute("role", "img");
    this.viewEl.setAttribute("aria-label", nameOf(lang));
    this.errorEl = document.createElement("div");
    this.errorEl.className = "cm-diagram-error";
    this.errorEl.setAttribute("role", "note");
    this.errorEl.hidden = true;
    dom.append(this.viewEl, this.errorEl);
    this.draw();
    // A chart fills its column, so it is drawn again once a resize settles in another width bucket.
    if (WIDTH_AWARE.has(lang) && typeof ResizeObserver !== "undefined") {
      this.resizeObserver = new ResizeObserver(() => {
        clearTimeout(this.resizeTimer);
        this.resizeTimer = setTimeout(() => {
          if (diagramWidthBucket(this.lang, this.placement()) !== this.drawnBucket) {
            this.draw();
          }
        }, RESIZE_SETTLE_MS);
      });
      this.resizeObserver.observe(this.dom);
    }
  }

  /** Where a chart is drawn: the widget's width, or else the editor column's. Other languages ignore it. */
  private placement(): DiagramPlacement {
    if (!WIDTH_AWARE.has(this.lang)) {
      return {};
    }
    const width = this.dom.clientWidth || this.view.contentDOM.clientWidth;
    return width > 0 ? { width } : {};
  }

  /** The drawing on screen now, for the toolbar. */
  shown(): DrawnDiagram | null {
    return this.lastGood;
  }

  currentSource(): string {
    return this.source;
  }

  /** A new source or theme: draw at once when it is cached, otherwise after typing settles. */
  update(source: string, theme: DiagramTheme): void {
    const themeChanged = diagramThemeKey(theme) !== diagramThemeKey(this.theme);
    if (source === this.source && !themeChanged) {
      return;
    }
    this.source = source;
    this.theme = theme;
    if (themeChanged) {
      this.lastGood = null;
    }
    clearTimeout(this.timer);
    if (peekDiagram(this.lang, source, theme, this.placement())) {
      this.draw();
      return;
    }
    this.timer = setTimeout(() => this.draw(), DIAGRAM_PREVIEW_DEBOUNCE_MS);
  }

  destroy(): void {
    clearTimeout(this.timer);
    clearTimeout(this.resizeTimer);
    this.resizeObserver?.disconnect();
    // A render still on its way finds its number out of date and is dropped.
    this.seq++;
  }

  private draw(): void {
    const seq = ++this.seq;
    const placement = this.placement();
    const bucket = diagramWidthBucket(this.lang, placement);
    const cached = peekDiagram(this.lang, this.source, this.theme, placement);
    if (cached) {
      this.drawnBucket = bucket;
      this.apply(cached);
      return;
    }
    this.dom.dataset.state = this.lastGood ? "rendered" : "pending";
    void renderDiagram(this.lang, this.source, this.theme, placement).then((result) => {
      if (seq === this.seq) {
        this.drawnBucket = bucket;
        this.apply(result);
      }
    });
  }

  private apply(result: DiagramResult): void {
    if (result.ok) {
      this.lastGood = result;
      this.viewEl.setAttribute("aria-label", result.label ?? nameOf(this.lang));
      // A fresh copy of the sanitized drawing. The cached one is shared and is never inserted.
      this.viewEl.replaceChildren(instantiateDiagram(result));
      this.errorEl.hidden = true;
      this.errorEl.textContent = "";
      this.dom.dataset.state = "rendered";
    } else {
      // As text only: a renderer's message can quote the document.
      this.errorEl.textContent = result.message.startsWith("Chart: ")
        ? result.message
        : `${DIAGRAM_LABELS[this.lang]}: ${result.message}${result.line ? ` (line ${result.line})` : ""}`;
      this.errorEl.hidden = false;
      // The last good drawing stays up. With none, a drawn fence shows its
      // source as a read-only code block; the preview, which sits under the
      // real source, shows the message alone.
      this.dom.dataset.state = this.lastGood ? "stale" : "error";
      if (!this.lastGood) {
        if (this.kind === "block") {
          const pre = document.createElement("pre");
          pre.className = "cm-diagram-source";
          const code = document.createElement("code");
          code.textContent = this.source;
          pre.appendChild(code);
          this.viewEl.replaceChildren(pre);
        } else {
          this.viewEl.replaceChildren();
        }
      }
    }
    if (this.dom.isConnected && this.view.dom.offsetParent !== null) {
      this.view.requestMeasure();
    }
  }
}

/** The fence `widgetDom` belongs to: the range it replaces, or for a preview the fence just above it. */
function fenceStartFor(view: EditorView, widgetDom: HTMLElement, kind: WidgetKind): number | null {
  const pos = view.posAtDOM(widgetDom);
  const blocks = diagramFenceBlocks(view.state);
  const block =
    kind === "block"
      ? blocks.find((candidate) => candidate.replaceFrom === pos || candidate.from === pos)
      : blocks.find((candidate) => candidate.lineTo === pos || (pos >= candidate.from && pos <= candidate.lineTo));
  return block?.from ?? null;
}

/** What the drawing's toolbar takes from the host: icons, the clipboard, saving and the full-screen view. */
function toolbarOptions(host: BlockHost): DiagramToolbarOptions {
  const icons = blockIconsOf(host);
  const options: DiagramToolbarOptions = {
    classPrefix: "cm-diagram",
    icons: {
      copy: icons.copy,
      copied: icons.done,
      failed: icons.failed,
      expand: icons.expand,
      svg: icons.downloadSvg,
      png: icons.downloadPng,
      data: icons.chartData,
    },
  };
  if (host.writeClipboard) options.copyText = (text) => host.writeClipboard!(text);
  if (host.saveFile) options.save = (blob, filename) => host.saveFile!(blob, filename);
  if (host.expandDiagram) options.onExpand = (svg, result, label) => host.expandDiagram!(svg, result, label);
  return options;
}

class DiagramWidget extends WidgetType {
  constructor(
    readonly lang: DiagramLanguage,
    readonly source: string,
    readonly theme: DiagramTheme,
    readonly kind: WidgetKind,
    readonly host: BlockHost,
    readonly indent = 0,
    readonly quoteDepth = 0,
  ) {
    super();
  }

  override eq(other: DiagramWidget): boolean {
    return (
      other.kind === this.kind &&
      other.lang === this.lang &&
      other.source === this.source &&
      other.host === this.host &&
      other.indent === this.indent &&
      other.quoteDepth === this.quoteDepth &&
      diagramThemeKey(other.theme) === diagramThemeKey(this.theme)
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const dom = document.createElement("div");
    dom.className = `cm-diagram-block cm-diagram-block--${this.kind}`;
    // One of the registry's fixed words, never text from the document.
    dom.dataset.diagram = this.lang;
    applyBlockLayout(dom, this.indent, this.quoteDepth);
    const controller = new DiagramController(dom, this.lang, this.source, this.theme, view, this.kind);
    controllers.set(dom, controller);
    const host = this.host;
    builtFor.set(dom, host);
    const icons = blockIconsOf(host);
    const noun = DIAGRAM_NOUNS[this.lang];
    const toggle =
      this.kind === "block"
        ? blockButton(icons.source, `Show ${noun} source`, "Source", () => {
            const from = fenceStartFor(view, dom, "block");
            if (from !== null) {
              view.dispatch({ effects: toggleDiagramSource.of(from) });
            }
          })
        : blockButton(icons.hideSource, `Hide ${noun} source`, "Hide source", () => {
            const from = fenceStartFor(view, dom, "preview");
            const block = from === null ? undefined : diagramFenceBlocks(view.state).find((candidate) => candidate.from === from);
            if (!block) {
              return;
            }
            const toggled = view.state.field(diagramSourceField).includes(block.from);
            // A caret left in the source would keep the fence open, so it moves out.
            const caretInside = selectionTouches(view.state, block.lineFrom, block.lineTo);
            view.dispatch({
              effects: toggled ? toggleDiagramSource.of(block.from) : [],
              selection: caretInside ? { anchor: Math.min(block.lineTo + 1, view.state.doc.length) } : undefined,
            });
          });
    dom.appendChild(
      createDiagramToolbar(
        {
          lang: this.lang,
          source: () => controller.currentSource(),
          result: () => controller.shown(),
        },
        toolbarOptions(host),
        [toggle],
      ),
    );
    if (this.kind === "block") {
      // A double click on a drawing opens its source.
      dom.addEventListener("dblclick", (event) => {
        event.preventDefault();
        const from = fenceStartFor(view, dom, "block");
        if (from !== null && !view.state.field(diagramSourceField).includes(from)) {
          view.dispatch({ effects: toggleDiagramSource.of(from) });
        }
      });
    }
    return dom;
  }

  override updateDOM(dom: HTMLElement): boolean {
    const controller = controllers.get(dom);
    // Built for another host: a new widget is made, with that host's toolbar.
    if (!controller || builtFor.get(dom) !== this.host || !dom.classList.contains(`cm-diagram-block--${this.kind}`) || dom.dataset.diagram !== this.lang) {
      return false;
    }
    applyBlockLayout(dom, this.indent, this.quoteDepth);
    controller.update(this.source, this.theme);
    return true;
  }

  override destroy(dom: HTMLElement): void {
    controllers.get(dom)?.destroy();
  }

  override get estimatedHeight(): number {
    // At any width: a chart is cached by width bucket, and the widget has no width yet.
    const height = lastDrawnHeight(this.lang, this.source, this.theme);
    return height === undefined ? -1 : height + 24;
  }

  override ignoreEvent(): boolean {
    return true;
  }
}

// ---- Decorations ------------------------------------------------------------

const DIAGRAM_MARKER_LINE = Decoration.line({ class: "cm-diagram-marker-line" });

/** The diagram decorations for `state`. Pure, so it can be tested without a view. */
export function computeDiagramDecorations(state: EditorState): DecorationSet {
  const host = state.facet(blockHostFacet);
  const theme = state.field(diagramThemeField, false) ?? themeFor(host);
  const toggled = state.field(diagramSourceField, false) ?? [];
  const out: Range<Decoration>[] = [];
  for (const block of diagramFenceBlocks(state)) {
    const showSource = toggled.includes(block.from) || selectionTouches(state, block.lineFrom, block.lineTo);
    if (showSource) {
      const preview = new DiagramWidget(block.lang, block.source, theme, "preview", host, block.indent, block.quoteDepth);
      out.push(Decoration.widget({ widget: preview, block: true, side: 1 }).range(block.lineTo));
    } else {
      const drawing = new DiagramWidget(block.lang, block.source, theme, "block", host, block.indent, block.quoteDepth);
      // A fence that owns its line is replaced from the line's start,
      // inclusively: a code block's line decoration there would otherwise
      // draw an empty line above the widget. After a list marker or quote
      // mark it is replaced from the fence's own start, so that text stays
      // as a line of its own.
      // The replacement runs through the closing line's line break, unless
      // the fence ends the document: stopping at the end of the line leaves
      // that break behind as an empty line under the drawing.
      const to = block.lineTo < state.doc.length ? block.lineTo + 1 : block.lineTo;
      out.push(
        Decoration.replace({
          widget: drawing,
          block: true,
          inclusiveStart: block.replaceFrom === block.lineFrom,
          inclusiveEnd: false,
        }).range(block.replaceFrom, to),
      );
      if (block.replaceFrom !== block.lineFrom) {
        // The line that is kept is a list item's or a quote's, not code, so it drops the code block's look.
        out.push(DIAGRAM_MARKER_LINE.range(block.lineFrom));
      }
    }
  }
  return Decoration.set(out, true);
}

function needsRebuild(tr: Transaction): boolean {
  return (
    tr.docChanged ||
    !!tr.selection ||
    syntaxTree(tr.state) !== syntaxTree(tr.startState) ||
    tr.effects.some((effect) => effect.is(toggleDiagramSource) || effect.is(setDiagramTheme)) ||
    // The host was replaced: every toolbar is the host's.
    tr.state.facet(blockHostFacet) !== tr.startState.facet(blockHostFacet)
  );
}

/** The diagram decorations, kept in a state field. */
export const diagramDecorationsField = StateField.define<DecorationSet>({
  create: computeDiagramDecorations,
  update(decorations, tr) {
    return needsRebuild(tr) ? computeDiagramDecorations(tr.state) : decorations.map(tr.changes);
  },
  provide: (field) => EditorView.decorations.from(field),
});

/** Watches the page's root element for a change of theme, class or style, and hands the editor the new colours. */
const diagramThemeWatcher = ViewPlugin.fromClass(
  class {
    private readonly observer: MutationObserver | null;

    constructor(private readonly view: EditorView) {
      this.observer = typeof MutationObserver === "undefined" ? null : new MutationObserver(() => this.check());
      this.observer?.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "class", "style"] });
    }

    private check(): void {
      const theme = themeFor(this.view.state.facet(blockHostFacet));
      if (diagramThemeKey(theme) !== diagramThemeKey(this.view.state.field(diagramThemeField))) {
        this.view.dispatch({ effects: setDiagramTheme.of(theme) });
      }
    }

    destroy(): void {
      this.observer?.disconnect();
    }
  },
);

/**
 * The diagram blocks: `mermaid`, `vega-lite` and `wirelith` fences drawn in
 * place. `host` gives the toolbar its icons, clipboard, file saving and
 * full-screen view, and may give the colours; without one the package's own
 * icons and the page's clipboard, downloads and colours are used.
 */
export function diagramBlocks(host?: BlockHost): Extension {
  const extensions: Extension[] = [diagramThemeField, diagramSourceField, diagramDecorationsField, diagramThemeWatcher];
  return host ? [blockHostFacet.of(host), ...extensions] : extensions;
}
