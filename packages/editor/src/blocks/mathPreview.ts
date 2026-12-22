// SPDX-License-Identifier: MIT
/**
 * Math in the editor, typeset where the caret is not.
 *
 * What counts as math is decided by the parser's math extension, so the
 * editor agrees with the renderer: a price is not math, and neither is
 * anything inside code.
 *
 * - Inline `$…$` is typeset while the selection is outside it and shows its
 *   source while the selection touches it.
 * - A `$$` block or a `math` fence is typeset as a block with a Source
 *   button. While its source shows (the button, or the selection in it) a
 *   live preview sits under it, drawn again about 300 ms after typing stops.
 *   An expression that no longer parses keeps the last good preview on
 *   screen, dimmed, with the typesetter's message under it. Blocks work in
 *   quotes and list items too.
 *
 * Every expression is typeset by `@micadocs/render` under its fixed
 * settings, and what reaches the page is the node its sanitizer built. The
 * source and every message are set as text.
 *
 * Nothing here changes the document: the widgets dispatch only effects and
 * selections. Comment and suggestion markers inside an expression never
 * reach the typesetter. A pending suggestion is drawn as the whole old
 * expression struck through beside the whole new one.
 */
import { syntaxTree } from "@codemirror/language";
import { StateEffect, StateField, type EditorState, type Extension, type Range, type Transaction } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { isMathFence, katexIfLoaded, loadKatex, normalizeMathTex, peekMath, rawMathSourceOf, renderMath, splitMathMarkers, type KatexModule, type MathResult } from "@micadocs/render";
import { selectionTouches } from "../extensions/selection.js";
import { blockHostFacet, blockIconsOf, type BlockHost } from "./host.js";
import { applyBlockLayout, blockButton, indentColumns, isClosedFence, quoteDepthOf, selectionTouchesBlock } from "./support.js";

/** How long typing in a block settles before its preview is drawn again. */
export const MATH_PREVIEW_DEBOUNCE_MS = 300;

/** What one expression draws: the expression, or, with a pending suggestion inside, before and after. */
export interface MathDrawing {
  /** Normalized source as it stands, with every suggestion rejected. */
  tex: string;
  /** Normalized source as proposed, when a suggestion is pending inside. Otherwise null. */
  proposed: string | null;
  /** A comment is anchored inside. */
  commented: boolean;
}

function drawingOf(raw: string): MathDrawing {
  const parts = splitMathMarkers(raw);
  const pending = parts.suggestions.length > 0;
  return {
    tex: normalizeMathTex(pending ? parts.before : parts.plain),
    proposed: pending ? normalizeMathTex(parts.after) : null,
    commented: parts.comments.length > 0,
  };
}

function sameDrawing(a: MathDrawing, b: MathDrawing): boolean {
  return a.tex === b.tex && a.proposed === b.proposed && a.commented === b.commented;
}

// ---- Drawing one expression into an element ---------------------------------

/** An expression that did not typeset: its source and the message, both as text. */
function errorNodes(source: string, message: string, block: boolean): HTMLElement[] {
  if (!block) {
    const span = document.createElement("span");
    span.className = "cm-math-error";
    span.textContent = source;
    span.setAttribute("title", message);
    return [span];
  }
  const written = document.createElement("span");
  written.className = "md-math-source";
  written.textContent = source;
  const note = document.createElement("span");
  note.className = "md-math-message";
  note.setAttribute("role", "note");
  note.textContent = message;
  return [written, note];
}

/** The nodes for a result: the typeset, sanitized node, or the source with the message. */
function resultNodes(result: MathResult, source: string, block: boolean): Node[] {
  return result.ok ? [result.node] : errorNodes(source, result.message, block);
}

/** Old and new side by side, each in the suggestion's style. */
function suggestionNodes(before: Node[], after: Node[]): Node[] {
  const del = document.createElement("del");
  del.className = "cm-suggest-del cm-math-suggest";
  del.append(...before);
  const ins = document.createElement("ins");
  ins.className = "cm-suggest-ins cm-math-suggest";
  ins.append(...after);
  return [del, ins];
}

/**
 * Fill `el` with `drawing`. That happens at once when the typesetter is
 * loaded or every part is cached. Otherwise `el` shows the source as text
 * and is filled when the typesetter arrives, if `alive` still says so.
 *
 * Returns whether the drawing typeset without an error, or null when it is
 * still waiting for the typesetter.
 */
function fill(
  el: HTMLElement,
  drawing: MathDrawing,
  block: boolean,
  written: string,
  onLate?: () => void,
  alive: () => boolean = () => el.isConnected,
): boolean | null {
  const render = (engine: KatexModule | null): boolean | null => {
    const get = (tex: string) => (engine ? renderMath(engine, tex, block) : peekMath(tex, block));
    const now = get(drawing.tex);
    const next = drawing.proposed === null ? null : get(drawing.proposed);
    if (!now || (drawing.proposed !== null && !next)) {
      return null;
    }
    const nodes = next ? suggestionNodes(resultNodes(now, written, block), resultNodes(next, written, block)) : resultNodes(now, written, block);
    el.replaceChildren(...nodes);
    el.classList.toggle("cm-math-commented", drawing.commented);
    return now.ok && (next === null || next.ok);
  };
  const done = render(katexIfLoaded());
  if (done !== null) {
    return done;
  }
  const pending = document.createElement("span");
  pending.className = "cm-math-pending";
  pending.textContent = written;
  el.replaceChildren(pending);
  loadKatex().then(
    (engine) => {
      if (alive()) {
        render(engine);
        onLate?.();
      }
    },
    () => {},
  );
  return null;
}

// ---- Inline `$…$` -----------------------------------------------------------

class InlineMathWidget extends WidgetType {
  constructor(
    readonly drawing: MathDrawing,
    readonly written: string,
  ) {
    super();
  }

  override eq(other: InlineMathWidget): boolean {
    return sameDrawing(other.drawing, this.drawing) && other.written === this.written;
  }

  toDOM(view: EditorView): HTMLElement {
    const el = document.createElement("span");
    el.className = "cm-math cm-math-inline";
    fill(el, this.drawing, false, this.written, () => view.requestMeasure());
    return el;
  }

  /** The editor takes clicks on the widget, so a click puts the caret there and opens the source. */
  override ignoreEvent(): boolean {
    return false;
  }
}

/** The inline math widgets for `ranges` of the document. Pure, so it can be tested without a view. */
export function computeInlineMathDecorations(state: EditorState, ranges: readonly { from: number; to: number }[]): DecorationSet {
  const out: Range<Decoration>[] = [];
  const tree = syntaxTree(state);
  const slice = (from: number, to: number) => state.doc.sliceString(from, to);
  for (const { from, to } of ranges) {
    tree.iterate({
      from,
      to,
      enter(ref) {
        if (ref.name !== "InlineMath") {
          return;
        }
        if (!selectionTouches(state, ref.from, ref.to)) {
          const drawing = drawingOf(rawMathSourceOf(slice, ref.node));
          out.push(Decoration.replace({ widget: new InlineMathWidget(drawing, slice(ref.from, ref.to)) }).range(ref.from, ref.to));
        }
        return false;
      },
    });
  }
  return Decoration.set(out, true);
}

/** Inline math alone, for an editor that has no room for blocks, such as one table cell. */
export const inlineMathPlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;

    constructor(view: EditorView) {
      this.decorations = computeInlineMathDecorations(view.state, view.visibleRanges);
    }

    update(update: ViewUpdate) {
      if (update.docChanged || update.viewportChanged || update.selectionSet || syntaxTree(update.state) !== syntaxTree(update.startState)) {
        this.decorations = computeInlineMathDecorations(update.view.state, update.view.visibleRanges);
      }
    }
  },
  { decorations: (plugin) => plugin.decorations },
);

// ---- `$$` blocks and `math` fences ------------------------------------------

/** A display block found in the document. */
export interface MathBlockInfo {
  /** The node's start. The Source toggle is keyed by it. */
  from: number;
  to: number;
  /** The first character of its first line and the last of its last. */
  lineFrom: number;
  lineTo: number;
  /** Where the typeset block replaces from: the line's start, or the block's own start after a list marker or quote mark. */
  replaceFrom: number;
  indent: number;
  quoteDepth: number;
  drawing: MathDrawing;
  /** The source as written, which is what an error shows. */
  written: string;
}

/** The block containers math can sit inside. The scan goes into nothing else. */
const CONTAINERS = new Set(["Document", "BulletList", "OrderedList", "ListItem", "Blockquote", "FootnoteDefinition"]);

/** Every display block the editor can draw, in document order. */
export function mathBlocksOf(state: EditorState): MathBlockInfo[] {
  const blocks: MathBlockInfo[] = [];
  const doc = state.doc;
  const slice = (from: number, to: number) => doc.sliceString(from, to);
  syntaxTree(state).iterate({
    enter(ref) {
      const node = ref.node;
      const isBlock = ref.name === "MathBlock";
      const isFence = ref.name === "FencedCode" && isMathFence(slice, node) && isClosedFence(node);
      if (!isBlock && !isFence) {
        return CONTAINERS.has(ref.name);
      }
      const endsWithNewline = node.to > node.from && slice(node.to - 1, node.to) === "\n";
      const firstLine = doc.lineAt(node.from);
      const lastLine = doc.lineAt(Math.max(node.from, node.to - (endsWithNewline ? 1 : 0)));
      const before = slice(firstLine.from, node.from);
      const raw = rawMathSourceOf(slice, node);
      blocks.push({
        from: node.from,
        to: node.to,
        lineFrom: firstLine.from,
        lineTo: lastLine.to,
        replaceFrom: before.trim() ? node.from : firstLine.from,
        indent: indentColumns(before),
        quoteDepth: quoteDepthOf(node),
        drawing: drawingOf(raw),
        written: isFence ? raw : slice(node.from, node.to),
      });
      return false;
    },
  });
  return blocks;
}

/** Turn the block that starts at this position between its typeset form and its source. */
export const toggleMathSource = StateEffect.define<number>();

/** The starts of the blocks whose Source toggle is on, moved along with every change. */
export const mathSourceField = StateField.define<readonly number[]>({
  create: () => [],
  update(positions, tr) {
    let next = tr.docChanged ? positions.map((pos) => tr.changes.mapPos(pos, 1)) : positions;
    for (const effect of tr.effects) {
      if (effect.is(toggleMathSource)) {
        next = next.includes(effect.value) ? next.filter((pos) => pos !== effect.value) : [...next, effect.value];
      }
    }
    return next;
  },
});

type BlockKind = "block" | "preview";

const controllers = new WeakMap<HTMLElement, MathBlockController>();

/** The host each block widget's DOM was built for. Its button holds that host's icon, so the DOM is kept only while the host is the same. */
const builtFor = new WeakMap<HTMLElement, BlockHost>();

/** Owns one block widget's DOM: draws it, keeps the last good drawing through an error, and waits for typing to settle. */
class MathBlockController {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly viewEl: HTMLElement;
  private readonly errorEl: HTMLElement;
  private hasGood = false;
  private destroyed = false;

  constructor(
    readonly dom: HTMLElement,
    private drawing: MathDrawing,
    private written: string,
    private readonly view: EditorView,
  ) {
    this.viewEl = document.createElement("div");
    this.viewEl.className = "cm-math-view";
    this.errorEl = document.createElement("div");
    this.errorEl.className = "cm-diagram-error";
    this.errorEl.setAttribute("role", "note");
    this.errorEl.hidden = true;
    dom.append(this.viewEl, this.errorEl);
    this.draw();
  }

  /** A new source: draw at once when it is cached, otherwise after typing settles. */
  update(drawing: MathDrawing, written: string): void {
    if (sameDrawing(drawing, this.drawing) && written === this.written) {
      return;
    }
    this.drawing = drawing;
    this.written = written;
    clearTimeout(this.timer);
    const cached = peekMath(drawing.tex, true) && (drawing.proposed === null || peekMath(drawing.proposed, true));
    if (cached) {
      this.draw();
      return;
    }
    this.timer = setTimeout(() => this.draw(), MATH_PREVIEW_DEBOUNCE_MS);
  }

  destroy(): void {
    clearTimeout(this.timer);
    this.destroyed = true;
  }

  private draw(): void {
    // Typeset into an element that is not on the page, so an error never wipes the last good drawing.
    const scratch = document.createElement("div");
    const settle = (ok: boolean | null) => {
      if (ok === null) {
        // Still waiting for the typesetter: show the source, but never over a good drawing.
        if (!this.hasGood) {
          this.viewEl.replaceChildren(...Array.from(scratch.childNodes));
        }
        return;
      }
      if (ok) {
        this.viewEl.replaceChildren(...Array.from(scratch.childNodes));
        this.errorEl.hidden = true;
        this.errorEl.textContent = "";
        this.hasGood = true;
        this.dom.dataset.state = "rendered";
      } else {
        const message = scratch.querySelector(".md-math-message")?.textContent ?? "";
        this.errorEl.textContent = message;
        this.errorEl.hidden = false;
        if (!this.hasGood) {
          const kept = Array.from(scratch.childNodes).filter((node) => !(node instanceof HTMLElement && node.classList.contains("md-math-message")));
          this.viewEl.replaceChildren(...kept);
        }
        this.dom.dataset.state = this.hasGood ? "stale" : "error";
      }
      if (this.dom.isConnected && this.view.dom.offsetParent !== null) {
        this.view.requestMeasure();
      }
    };
    // `scratch` is never on the page, so a typesetter that arrives late asks whether the widget is still there.
    settle(
      fill(
        scratch,
        this.drawing,
        true,
        this.written,
        () => settle(scratch.querySelector(".md-math-message") === null),
        () => !this.destroyed,
      ),
    );
  }
}

/** The block `widgetDom` belongs to: the range it replaces, or for a preview the block just above it. */
function blockStartFor(view: EditorView, widgetDom: HTMLElement, kind: BlockKind): number | null {
  const pos = view.posAtDOM(widgetDom);
  const blocks = mathBlocksOf(view.state);
  const block =
    kind === "block"
      ? blocks.find((candidate) => candidate.replaceFrom === pos || candidate.from === pos)
      : blocks.find((candidate) => candidate.lineTo === pos || (pos >= candidate.from && pos <= candidate.lineTo));
  return block?.from ?? null;
}

class MathBlockWidget extends WidgetType {
  constructor(
    readonly block: MathBlockInfo,
    readonly kind: BlockKind,
    readonly host: BlockHost,
  ) {
    super();
  }

  override eq(other: MathBlockWidget): boolean {
    return (
      other.kind === this.kind &&
      other.host === this.host &&
      sameDrawing(other.block.drawing, this.block.drawing) &&
      other.block.written === this.block.written &&
      other.block.indent === this.block.indent &&
      other.block.quoteDepth === this.block.quoteDepth
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const dom = document.createElement("div");
    dom.className = `cm-diagram-block cm-math cm-math-block cm-diagram-block--${this.kind}`;
    applyBlockLayout(dom, this.block.indent, this.block.quoteDepth);
    controllers.set(dom, new MathBlockController(dom, this.block.drawing, this.block.written, view));
    builtFor.set(dom, this.host);
    const icons = blockIconsOf(this.host);
    const toggle =
      this.kind === "block"
        ? blockButton(icons.source, "Show equation source", "Source", () => {
            const from = blockStartFor(view, dom, "block");
            if (from !== null) {
              view.dispatch({ effects: toggleMathSource.of(from) });
            }
          })
        : blockButton(icons.hideSource, "Hide equation source", "Hide source", () => {
            const from = blockStartFor(view, dom, "preview");
            const block = from === null ? undefined : mathBlocksOf(view.state).find((candidate) => candidate.from === from);
            if (!block) {
              return;
            }
            const toggled = view.state.field(mathSourceField).includes(block.from);
            // A caret left in the source would keep it open, so it moves out.
            const caretInside = selectionTouches(view.state, block.lineFrom, block.lineTo);
            view.dispatch({
              effects: toggled ? toggleMathSource.of(block.from) : [],
              selection: caretInside ? { anchor: Math.min(block.lineTo + 1, view.state.doc.length) } : undefined,
            });
          });
    const bar = document.createElement("div");
    bar.className = "cm-diagram-actions";
    bar.setAttribute("role", "toolbar");
    bar.setAttribute("aria-label", "Equation");
    bar.contentEditable = "false";
    bar.append(toggle);
    dom.appendChild(bar);
    if (this.kind === "block") {
      // A double click on typeset math opens its source.
      dom.addEventListener("dblclick", (event) => {
        event.preventDefault();
        const from = blockStartFor(view, dom, "block");
        if (from !== null && !view.state.field(mathSourceField).includes(from)) {
          view.dispatch({ effects: toggleMathSource.of(from) });
        }
      });
    }
    return dom;
  }

  override updateDOM(dom: HTMLElement): boolean {
    const controller = controllers.get(dom);
    // Built for another host: a new widget is made, with that host's icon.
    if (!controller || builtFor.get(dom) !== this.host || !dom.classList.contains(`cm-diagram-block--${this.kind}`)) {
      return false;
    }
    applyBlockLayout(dom, this.block.indent, this.block.quoteDepth);
    controller.update(this.block.drawing, this.block.written);
    return true;
  }

  override destroy(dom: HTMLElement): void {
    controllers.get(dom)?.destroy();
  }

  /**
   * A typeset block lets the editor take its clicks, so a click puts the
   * caret on its edge, which opens the source. The preview under the source
   * keeps its own clicks, for its Hide source button.
   */
  override ignoreEvent(): boolean {
    return this.kind === "preview";
  }
}

const MATH_MARKER_LINE = Decoration.line({ class: "cm-diagram-marker-line" });

/** The block decorations for `state`. Pure, so it can be tested without a view. */
export function computeMathBlockDecorations(state: EditorState): DecorationSet {
  const toggled = state.field(mathSourceField, false) ?? [];
  const host = state.facet(blockHostFacet);
  const out: Range<Decoration>[] = [];
  for (const block of mathBlocksOf(state)) {
    // A caret on either edge counts. The block leaves no position beside it
    // on its lines, so Up and Down step over it, and a click or Left or
    // Right onto its edge opens the source.
    const showSource = toggled.includes(block.from) || selectionTouchesBlock(state, block.lineFrom, block.lineTo);
    if (showSource) {
      out.push(Decoration.widget({ widget: new MathBlockWidget(block, "preview", host), block: true, side: 1 }).range(block.lineTo));
      continue;
    }
    // Exactly the block's lines, so no empty part of a line is left above or below.
    out.push(Decoration.replace({ widget: new MathBlockWidget(block, "block", host), block: true }).range(block.replaceFrom, block.lineTo));
    if (block.replaceFrom !== block.lineFrom) {
      out.push(MATH_MARKER_LINE.range(block.lineFrom));
    }
  }
  return Decoration.set(out, true);
}

function needsRebuild(tr: Transaction): boolean {
  return (
    tr.docChanged ||
    !!tr.selection ||
    syntaxTree(tr.state) !== syntaxTree(tr.startState) ||
    tr.effects.some((effect) => effect.is(toggleMathSource)) ||
    // The host was replaced: the Source buttons draw the host's icons.
    tr.state.facet(blockHostFacet) !== tr.startState.facet(blockHostFacet)
  );
}

/** The block decorations, kept in a state field: block decorations may not come from a view plugin. */
export const mathBlockDecorationsField = StateField.define<DecorationSet>({
  create: computeMathBlockDecorations,
  update(decorations, tr) {
    return needsRebuild(tr) ? computeMathBlockDecorations(tr.state) : decorations.map(tr.changes);
  },
  provide: (field) => EditorView.decorations.from(field),
});

/**
 * The math preview: display blocks and inline math. `host` gives the icons
 * of the Source buttons; without one the package's own are drawn.
 */
export function mathPreview(host?: BlockHost): Extension {
  const extensions: Extension[] = [mathSourceField, mathBlockDecorationsField, inlineMathPlugin];
  return host ? [blockHostFacet.of(host), ...extensions] : extensions;
}
