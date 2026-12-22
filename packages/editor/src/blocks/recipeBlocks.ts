// SPDX-License-Identifier: MIT
/**
 * A document's recipe block shown as a card in the editor.
 *
 * Like a diagram fence, a recipe fence is in one of two states, decided by a
 * state field (block decorations may not come from a view plugin):
 *
 * - Card: the fence's lines are replaced by a block widget, the card.
 * - Source: the fence is ordinary code, with the card under its closing
 *   line. A fence shows its source while its Edit recipe toggle is on (a
 *   fence position, moved along with every change) or while the selection
 *   touches it.
 *
 * Only the first closed recipe fence that sits directly in the document is
 * a card, because only that block is the document's recipe. A later one
 * stays code, with a note under it, and one inside a list item or a quote
 * is plain code.
 *
 * The card is built by `@micadocs/render`, which sets every string as text.
 * It knows the block and nothing else. Whether the recipe is approved, who
 * runs it and what a person may do about it are the host's to know
 * (`RecipeBlockHost`): the host answers the card's state for a block and is
 * handed each button a person presses. This module keeps no state of that
 * kind and calls no service. With no host the card is read-only.
 *
 * A button that commits a person to the recipe's text stays disabled until
 * the whole text is in front of them: expanded with Show more, or open as
 * source beside the card.
 *
 * Nothing here changes the document except the two commands a person
 * starts: `insertRecipe` and `closeRunOnRecipe`.
 */
import { syntaxTree } from "@codemirror/language";
import { EditorSelection, StateEffect, StateField, type EditorState, type Extension, type Range, type Text, type Transaction } from "@codemirror/state";
import { Decoration, EditorView, WidgetType, type DecorationSet } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";
import {
  RECIPE_FENCE_INFO,
  asItStands,
  buildExtraRecipeNote,
  parseRecipeBlock,
  recipeCardView,
  recipeOpeningOffset,
  recipeTemplate,
  renderRecipeCard,
  runOnLine,
  type CardButton,
  type ParsedRecipe,
  type RecipeCardHost,
  type RecipeCardView,
} from "@micadocs/render";
import { selectionTouches } from "../extensions/selection.js";
import { blockHostFacet, type BlockHost, type RecipeBlockContext, type RecipeBlockHost } from "./host.js";
import { isClosedFence } from "./support.js";

/** The label of the button that closes a block which runs on into the document. */
export const RECIPE_CLOSE_LABEL = "Close the recipe here";

/** The card's own buttons. A host's button with one of these actions is left out. */
const EDIT_ACTION = "edit";
const CLOSE_ACTION = "close";

/** A closed recipe fence found in the document. */
export interface RecipeFence {
  from: number;
  to: number;
  /** The start of its opening line and the end of its closing line. */
  lineFrom: number;
  lineTo: number;
  /** The text between its fences as it stands: pending suggestions rejected, markers gone. */
  current: string;
}


/**
 * Where to put the caret to edit the recipe: the start of the line to write
 * again as the block's closing fence, when a refused block was closed with
 * `---` and runs on (`runOnLine`); otherwise the block's opening fence, for
 * an unclosed block too. Null when the document has no recipe block.
 */
export function recipeCaretTarget(state: EditorState): number | null {
  const text = state.doc.toString();
  return runOnLine(text)?.from ?? recipeOpeningOffset(text);
}

/**
 * Close a recipe that runs on: write its stray `---` line again as the
 * block's own closing fence. It is one ordinary transaction, as a keystroke
 * would be, so it can be undone in one step and is saved like any edit. It
 * approves nothing: the block is read again and the card shows what it now
 * is. Returns false, changing nothing, when the editor is read-only or
 * there is no such line.
 */
export function closeRunOnRecipe(view: EditorView, options: { scroll?: boolean } = {}): boolean {
  if (view.state.readOnly) {
    return false;
  }
  const runOn = runOnLine(view.state.doc.toString());
  if (!runOn) {
    return false;
  }
  view.dispatch({
    changes: { from: runOn.from, to: runOn.to, insert: runOn.fence },
    selection: { anchor: runOn.from + runOn.fence.length },
    userEvent: "input.type",
    scrollIntoView: options.scroll !== false,
  });
  view.focus();
  return true;
}

/**
 * Every closed recipe fence that sits directly in the document, in document
 * order. The first is the card.
 *
 * A recipe fence inside a list item, a block quote or another fence is not
 * a recipe block by the format's rules (`recipes.findRecipeBlocks` in
 * `@micadocs/core`), so it is left as the code it is.
 */
export function recipeFences(state: EditorState): RecipeFence[] {
  const fences: RecipeFence[] = [];
  const doc = state.doc;
  syntaxTree(state).iterate({
    enter(ref) {
      if (ref.name !== "FencedCode") {
        return ref.name === "Document";
      }
      const node = ref.node;
      const info = node.getChild("CodeInfo");
      if (info && doc.sliceString(info.from, info.to).trim() === RECIPE_FENCE_INFO && isClosedFence(node)) {
        const marks = node.getChildren("CodeMark");
        const open = doc.lineAt(node.from);
        const close = doc.lineAt((marks[marks.length - 1] as SyntaxNode).from);
        const innerFrom = Math.min(open.to + 1, close.from);
        const inner = innerFrom < close.from ? doc.sliceString(innerFrom, close.from - 1) : "";
        fences.push({ from: node.from, to: node.to, lineFrom: open.from, lineTo: close.to, current: asItStands(inner) });
      }
      return false;
    },
  });
  return fences;
}

/** A fence's inner text parsed for display, by the format's own rules. */
function parseFence(current: string): ParsedRecipe {
  const text = `\`\`\`${RECIPE_FENCE_INFO}\n${current}\n\`\`\``;
  return parseRecipeBlock({ text, start: 0, end: text.length, closed: true, content: current });
}

// ---- State: which fence shows its source ------------------------------------

/** Turn the recipe fence that starts at this position between its card and its source. */
export const toggleRecipeSource = StateEffect.define<number>();

/** The starts of the fences whose source is toggled open, moved along with every change. */
export const recipeSourceField = StateField.define<readonly number[]>({
  create: () => [],
  update(positions, tr) {
    let next = tr.docChanged ? positions.map((pos) => tr.changes.mapPos(pos, 1)) : positions;
    for (const effect of tr.effects) {
      if (effect.is(toggleRecipeSource)) {
        next = next.includes(effect.value) ? next.filter((pos) => pos !== effect.value) : [...next, effect.value];
      }
    }
    return next;
  },
});

// ---- The card -----------------------------------------------------------------

/**
 * Editors in which `insertRecipe` just put a block: the new card gives
 * focus to its main button once it has one. The entry holds the document
 * and the selection the insertion left, or null while the insertion is
 * being applied.
 *
 * The offer ends when either has changed. The person has gone on to
 * something else by then, and a button that took the focus from their
 * typing would be pressed by their next Space or Return.
 */
const focusMainButton = new WeakMap<EditorView, { doc: Text; selection: EditorSelection } | null>();

/** Whether a card in `view` may still give focus to its main button. An offer that has ended is forgotten here. */
function mayFocusMainButton(view: EditorView): boolean {
  const left = focusMainButton.get(view);
  if (left === undefined) {
    return false;
  }
  if (left && (left.doc !== view.state.doc || !left.selection.eq(view.state.selection))) {
    focusMainButton.delete(view);
    return false;
  }
  return true;
}

const controllers = new WeakMap<HTMLElement, RecipeController>();

/**
 * The card grows and shrinks in place: the host's answer arrives, or Show
 * more is pressed. The editor has to read heights again, or the lines below
 * keep their old offsets and the arrow keys skip them. Asking for a measure
 * is not enough on its own, so the view is also told its content changed
 * size, where it has that switch.
 */
function remeasure(view: EditorView): void {
  const viewState = (view as unknown as { viewState?: { mustMeasureContent?: unknown } }).viewState;
  if (viewState && "mustMeasureContent" in viewState) {
    viewState.mustMeasureContent = true;
  }
  view.requestMeasure();
}

type CardKind = "block" | "preview";

/**
 * Owns one card: asks the host what it knows, listens for the host's
 * changes, and keeps Show more and the measured overflow. Both are kept for
 * the text they were chosen for, so an edit to the block cuts it again.
 * None of it is stored anywhere else.
 */
class RecipeController {
  private expandedFor: string | null = null;
  private overflows = false;
  private unsubscribe: (() => void) | undefined;
  private destroyed = false;
  private readonly card: HTMLElement;
  /** What the card was last drawn from, kept so that `destroy` can draw it once more. */
  private drawn: RecipeCardView | null = null;

  constructor(
    readonly dom: HTMLElement,
    private readonly view: EditorView,
    private recipe: ParsedRecipe,
    private current: string,
    private readonly kind: CardKind,
    private host: RecipeBlockHost | undefined,
    private canWrite: boolean,
  ) {
    this.card = document.createElement("div");
    dom.appendChild(this.card);
    this.listen();
    this.render();
  }

  private listen(): void {
    this.unsubscribe?.();
    this.unsubscribe = this.host?.subscribe?.(() => {
      if (!this.destroyed) this.render();
    });
  }

  update(recipe: ParsedRecipe, current: string, host: RecipeBlockHost | undefined, canWrite: boolean): void {
    this.recipe = recipe;
    this.current = current;
    this.canWrite = canWrite;
    if (host !== this.host) {
      this.host = host;
      this.listen();
    }
    this.render();
  }

  private fence(): RecipeFence | undefined {
    return recipeFences(this.view.state)[0];
  }

  private context(): RecipeBlockContext {
    return { doc: this.view.state.doc, block: this.current, recipe: this.recipe, canWrite: this.canWrite };
  }

  /** The card's own buttons, for a person who may change the document. */
  private ownButtons(): CardButton[] {
    if (!this.canWrite) {
      return [];
    }
    const buttons: CardButton[] = [];
    // A refused block with a stray `---` line: one press writes that line again as the closing fence.
    if (!this.recipe.ok && runOnLine(this.view.state.doc.toString()) !== null) {
      buttons.push({ action: CLOSE_ACTION, label: RECIPE_CLOSE_LABEL });
    }
    buttons.push({ action: EDIT_ACTION, label: this.kind === "preview" ? "Done editing" : "Edit recipe" });
    return buttons;
  }

  render(): void {
    const { busy = null, ...known } = this.host?.cardState?.(this.context()) ?? {};
    const buttons = [...(known.buttons ?? []).filter((button) => button.action !== EDIT_ACTION && button.action !== CLOSE_ACTION), ...this.ownButtons()];
    const cardHost: RecipeCardHost = { ...known, buttons };
    const cardView = recipeCardView({
      recipe: this.recipe,
      expanded: this.expandedFor === this.current,
      overflows: this.overflows,
      // With the raw block open right above this card, the whole text is already in view.
      sourceVisible: this.kind === "preview",
      host: cardHost,
    });
    this.drawn = cardView;
    renderRecipeCard(
      this.card,
      cardView,
      {
        act: (action) => {
          if (action === EDIT_ACTION) {
            this.toggleSource();
          } else if (action === CLOSE_ACTION) {
            if (this.canWrite) closeRunOnRecipe(this.view);
          } else {
            this.host?.act?.(action, this.context());
          }
        },
        toggleExpanded: () => {
          this.expandedFor = this.expandedFor === this.current ? null : this.current;
          this.render();
        },
        overflowChanged: (overflows) => {
          if (overflows !== this.overflows) {
            this.overflows = overflows;
            this.render();
          }
        },
        // Always given, so a link on the card never navigates the page by itself.
        navigate: (to) => this.host?.navigate?.(to),
      },
      busy,
    );
    remeasure(this.view);
    if (mayFocusMainButton(this.view)) {
      const main = this.card.querySelector<HTMLButtonElement>("button.mica-recipe-card__button--primary:not(:disabled)");
      if (main) {
        focusMainButton.delete(this.view);
        main.focus();
      }
    }
  }

  private toggleSource(): void {
    const fence = this.fence();
    if (!fence) {
      return;
    }
    const state = this.view.state;
    const shown = state.field(recipeSourceField).includes(fence.from);
    if (shown || this.kind === "preview") {
      // Done editing. A caret left in the source would keep the fence open, so it moves out.
      const inside = selectionTouches(state, fence.lineFrom, fence.lineTo);
      this.view.dispatch({
        effects: shown ? toggleRecipeSource.of(fence.from) : [],
        selection: inside ? { anchor: Math.min(fence.lineTo + 1, state.doc.length) } : undefined,
      });
      return;
    }
    // Edit recipe: the raw block, with the caret at the end of its first line inside the fence.
    const firstInner = state.doc.lineAt(fence.lineFrom).number + 1;
    const caret = state.doc.line(Math.min(firstInner, state.doc.lines)).to;
    this.view.dispatch({ effects: toggleRecipeSource.of(fence.from), selection: { anchor: caret }, scrollIntoView: true });
    this.view.focus();
  }

  destroy(): void {
    this.destroyed = true;
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    // While a card's text is cut, the card renderer watches its height with
    // an observer, which it lets go of only when the card is drawn again.
    // So the card is drawn one last time, with no one for an overflow to be
    // reported to: that leaves no observer holding this card and its editor.
    if (this.drawn) {
      renderRecipeCard(this.card, this.drawn, { act: () => {}, toggleExpanded: () => {} });
      this.drawn = null;
    }
  }
}

class RecipeWidget extends WidgetType {
  constructor(
    readonly recipe: ParsedRecipe,
    readonly current: string,
    readonly kind: CardKind,
    readonly host: RecipeBlockHost | undefined,
    readonly canWrite: boolean,
  ) {
    super();
  }

  override eq(other: RecipeWidget): boolean {
    return other.current === this.current && other.kind === this.kind && other.host === this.host && other.canWrite === this.canWrite;
  }

  toDOM(view: EditorView): HTMLElement {
    const dom = document.createElement("div");
    dom.className = `cm-recipe-block cm-recipe-block--${this.kind}`;
    controllers.set(dom, new RecipeController(dom, view, this.recipe, this.current, this.kind, this.host, this.canWrite));
    return dom;
  }

  override updateDOM(dom: HTMLElement): boolean {
    const controller = controllers.get(dom);
    if (!controller || !dom.classList.contains(`cm-recipe-block--${this.kind}`)) {
      return false;
    }
    controller.update(this.recipe, this.current, this.host, this.canWrite);
    return true;
  }

  override destroy(dom: HTMLElement): void {
    controllers.get(dom)?.destroy();
  }

  override ignoreEvent(): boolean {
    return true;
  }
}

class ExtraRecipeNote extends WidgetType {
  override eq(): boolean {
    return true;
  }

  toDOM(): HTMLElement {
    return buildExtraRecipeNote("cm-recipe-extra");
  }

  override ignoreEvent(): boolean {
    return true;
  }
}

// ---- Decorations ------------------------------------------------------------------

/** The recipe decorations for `state`. Pure, so it can be tested without a view. */
export function computeRecipeDecorations(state: EditorState): DecorationSet {
  const host = state.facet(blockHostFacet).recipes;
  const canWrite = host?.canWrite !== false && !state.readOnly;
  const toggled = state.field(recipeSourceField, false) ?? [];
  const out: Range<Decoration>[] = [];
  recipeFences(state).forEach((fence, index) => {
    if (index > 0) {
      out.push(Decoration.widget({ widget: new ExtraRecipeNote(), block: true, side: 1 }).range(fence.lineTo));
      return;
    }
    const recipe = parseFence(fence.current);
    const showSource = toggled.includes(fence.from) || selectionTouches(state, fence.lineFrom, fence.lineTo);
    if (showSource) {
      out.push(Decoration.widget({ widget: new RecipeWidget(recipe, fence.current, "preview", host, canWrite), block: true, side: 1 }).range(fence.lineTo));
      return;
    }
    // Whole lines, with the replacement's edges at their default as block
    // math has them: anything else leaves an empty part of a line beside the
    // card, which the arrow keys then stop on.
    out.push(Decoration.replace({ widget: new RecipeWidget(recipe, fence.current, "block", host, canWrite), block: true }).range(fence.lineFrom, fence.lineTo));
  });
  return Decoration.set(out, true);
}

function needsRebuild(tr: Transaction): boolean {
  return (
    tr.docChanged ||
    !!tr.selection ||
    syntaxTree(tr.state) !== syntaxTree(tr.startState) ||
    tr.effects.some((effect) => effect.is(toggleRecipeSource)) ||
    // The host was replaced, or the editor became read-only or writable: the card's buttons depend on both.
    tr.state.facet(blockHostFacet) !== tr.startState.facet(blockHostFacet) ||
    tr.state.readOnly !== tr.startState.readOnly
  );
}

/** The recipe decorations, kept in a state field. */
export const recipeDecorationsField = StateField.define<DecorationSet>({
  create: computeRecipeDecorations,
  update(decorations, tr) {
    return needsRebuild(tr) ? computeRecipeDecorations(tr.state) : decorations.map(tr.changes);
  },
  provide: (field) => EditorView.decorations.from(field),
});

/**
 * The recipe blocks: a document's first recipe fence as a card. `host.recipes`
 * is the application's recipe state; without it the card is read-only.
 */
export function recipeBlocks(host?: BlockHost): Extension {
  const extensions: Extension[] = [recipeSourceField, recipeDecorationsField];
  return host ? [blockHostFacet.of(host), ...extensions] : extensions;
}

// ---- Adding a recipe ---------------------------------------------------------------------

export type InsertRecipeResult = "inserted" | "exists" | "refused";

/**
 * Put a recipe template at the top of the document. Where a host answers
 * for recipes, the new card then gives focus to its main button as soon as
 * the host has put one on it that can be pressed, unless the person has
 * typed or moved the selection in the meantime.
 *
 * A document that already has a recipe keeps it, and the view scrolls to
 * that one. The format says what that is (`recipes.findRecipe` in
 * `@micadocs/core`): the first recipe block of the whole text, with its
 * closing fence or without. It is not asked of the syntax tree, which may
 * not have reached the end of a long document yet, and it does not wait for
 * a block to be closed, so no second block is ever put above a recipe that
 * is still being written. Refused in a read-only editor or when `canWrite`
 * is false.
 * `folder` writes `scope: folder` into the block, `suggest` writes
 * `changes: suggest`, and `notify` writes a `notify:` line of entries the
 * caller has already checked.
 */
export function insertRecipe(
  view: EditorView,
  canWrite: boolean,
  options: { folder?: boolean; suggest?: boolean; notify?: readonly string[] } = {},
): InsertRecipeResult {
  if (view.state.readOnly || !canWrite) {
    return "refused";
  }
  const existing = recipeOpeningOffset(view.state.doc.toString());
  if (existing !== null) {
    view.dispatch({ effects: EditorView.scrollIntoView(existing, { y: "center" }) });
    return "exists";
  }
  const rest = view.state.doc.sliceString(0, 1);
  const template = recipeTemplate({ folder: options.folder === true, suggest: options.suggest === true, ...(options.notify ? { notify: options.notify } : {}) });
  const insert = rest && rest !== "\n" ? `${template}\n` : template;
  const offersFocus = view.state.facet(blockHostFacet).recipes?.cardState !== undefined;
  if (offersFocus) {
    focusMainButton.set(view, null);
  }
  view.dispatch({
    changes: { from: 0, insert },
    selection: EditorSelection.cursor(insert.length),
    effects: EditorView.scrollIntoView(0, { y: "start" }),
    userEvent: "input",
  });
  // Still on offer: the host has not put a main button on the card yet. From here it lasts only while nothing else is done.
  if (offersFocus && focusMainButton.has(view)) {
    focusMainButton.set(view, { doc: view.state.doc, selection: view.state.selection });
  }
  return "inserted";
}
