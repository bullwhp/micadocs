// SPDX-License-Identifier: MIT
/**
 * The recipe card: how a document's first recipe block is shown instead of
 * as code. It says what the block will do in plain words (when it runs, how
 * it changes the document, whom it tells), shows the instructions, and says
 * why a block that cannot run cannot.
 *
 * Every string reaches the page through `textContent`, never as markup: the
 * instructions, the schedule, and anything a host adds are text, so a
 * hostile block draws no element. The instructions are cut at
 * `RECIPE_CLAMP_LINES` lines with a Show more button, and a button a host
 * marks `needsWholeText` stays disabled until the whole block is in front of
 * the person, so nobody approves a recipe they have not read.
 *
 * The card is read-only. It knows the block and nothing else. What a host
 * knows beyond it (whether the recipe is approved, when it last ran, what a
 * person may do about it) comes in as `host`, and each button press goes
 * back out through `handlers.act`.
 *
 * `recipeCardView` is the decision, as plain data. `renderRecipeCard` turns
 * it into DOM. The class names all start with `mica-recipe-card`; the
 * stylesheet is the host's.
 */
import { mdiChevronDown, mdiChevronUp, mdiRobotOutline } from "@mdi/js";
import type { Recipe } from "@micadocs/core";
import { isSafeHostUrl } from "../links.js";
import { recipeProblemWords, type ParsedRecipe } from "./parse.js";
import { scheduleWords } from "./words.js";

/** The instructions show this many lines until Show more. A stylesheet should cut the text at the same height. */
export const RECIPE_CLAMP_LINES = 5;
/** Said beside a disabled button that waits for the whole text. */
export const RECIPE_READ_FIRST = "Show more to read the whole recipe first.";
/** The title of a block that does not parse. */
export const RECIPE_INVALID_TITLE = "This recipe can’t run yet";

/** The colour a chip is drawn in. A closed set: it becomes part of a class name. */
export type ChipTone = "success" | "warning" | "neutral";
const CHIP_TONES: readonly string[] = ["success", "warning", "neutral"];
/** The emphasis of a notice. A closed set: it becomes part of a class name. */
export type NoticeTone = "warning" | "error";
const NOTICE_TONES: readonly string[] = ["warning", "error"];

/** One button on the card. Pressing it calls `handlers.act(action)`. */
export interface CardButton {
  /** What the host is told. Also written as `data-action`. */
  action: string;
  label: string;
  primary?: boolean;
  disabled?: boolean;
  /** The label shown while this action is in flight (`busy` in `renderRecipeCard`). */
  busyLabel?: string;
  /**
   * The button commits the person to the recipe's text, as an approval does:
   * it stays disabled while the instructions are cut short, and the card
   * says to read them first.
   */
  needsWholeText?: boolean;
}

/** One line of the card that may carry a link. */
export interface CardLine {
  text: string;
  /** Where the text leads. Followed through `handlers.navigate`. */
  link?: string;
}

/** A notice on the card. */
export interface CardNotice {
  text: string;
  link?: { label: string; to: string };
  tone?: NoticeTone;
}

/** What a host knows beyond the block. Every string is drawn as text. */
export interface RecipeCardHost {
  /** A short name for the recipe's state, written as `data-recipe-state`: lower-case letters and hyphens. */
  state?: string;
  /** Whether the recipe is live. A live card is drawn in colour, any other one quiet. */
  running?: boolean;
  chip?: { label: string; tone: ChipTone } | null;
  /** Lines under the title, joined with a middle dot: when it next runs, when it last ran. */
  meta?: readonly CardLine[];
  /** Who runs it. */
  owner?: string;
  notices?: readonly CardNotice[];
  buttons?: readonly CardButton[];
  /** Whether the person looking is the one `notify: me` means. Without it, "its owner". */
  viewerOwns?: boolean;
}

export interface RecipeCardInput {
  /** The block as it stands now (`readDocRecipe`, `parseRecipeBlock`). */
  recipe: ParsedRecipe;
  /** Show more was pressed for this text. A host drops it when the block changes, so an edit needs a fresh read. */
  expanded: boolean;
  /** The cut text measured taller than its box (`handlers.overflowChanged`). False until measured. */
  overflows?: boolean;
  /** The raw block is on screen beside the card, so the whole text is already in front of the person. */
  sourceVisible?: boolean;
  host?: RecipeCardHost;
}

/** What a run does to the document, as the block's `changes` key says. */
export const RECIPE_CHANGES_WORDS: Readonly<Record<Recipe["changes"], string>> = {
  edit: "Edits this document directly.",
  suggest: "Leaves its changes as suggestions for you to accept.",
};

/** The line for a recipe whose `scope` is `folder`. */
export const RECIPE_FOLDER_SCOPE_WORDS = "Can also change and create documents in this document’s folder and the folders directly inside it.";

/** Whom a run tells, as the block's `notify` key says: `me` read for the viewer, addresses as written. */
export function notifyLine(notify: readonly string[], viewerOwns: boolean): string {
  const names = notify.map((entry) => (entry === "me" ? (viewerOwns ? "you" : "its owner") : entry));
  return `Also tells: ${names.join(", ")}.`;
}

/** Everything the card shows, as plain data. */
export interface RecipeCardView {
  state: string;
  running: boolean;
  title: string;
  chip: { label: string; tone: ChipTone } | null;
  meta: CardLine[];
  owner: string;
  /** What a run does, from the block as it stands. */
  does: string[];
  notices: CardNotice[];
  /** `clamped`: cut at `RECIPE_CLAMP_LINES`. `toggle`: the text is longer than that, so Show more or Show less shows. */
  instructions: { text: string; clamped: boolean; toggle: boolean } | null;
  buttons: CardButton[];
}

const STATE_RE = /^[a-z][a-z-]{0,31}$/;

/** What the card shows, decided from the block and from what the host added. Pure. */
export function recipeCardView(input: RecipeCardInput): RecipeCardView {
  const { recipe, host } = input;
  const state = host?.state !== undefined && STATE_RE.test(host.state) ? host.state : recipe.ok ? "ready" : "invalid";
  const title = recipe.ok ? scheduleWords(recipe.recipe) : RECIPE_INVALID_TITLE;

  const does: string[] = [];
  if (recipe.ok) {
    does.push(RECIPE_CHANGES_WORDS[recipe.recipe.changes]);
    if (recipe.recipe.scope === "folder") does.push(RECIPE_FOLDER_SCOPE_WORDS);
    if (recipe.recipe.notify.length) does.push(notifyLine(recipe.recipe.notify, host?.viewerOwns === true));
  }

  const notices: CardNotice[] = (host?.notices ?? []).map((notice) => ({ ...notice }));
  if (!recipe.ok) notices.push({ text: recipeProblemWords(recipe), tone: "warning" });

  const text = recipe.instructions;
  const long = text ? text.split("\n").length > RECIPE_CLAMP_LINES || input.overflows === true : false;
  const instructions = text ? { text, clamped: !input.expanded, toggle: long } : null;
  // A block taller than the cut counts as read only once all of it was shown, or the raw block is open.
  const unread = long && !input.expanded && input.sourceVisible !== true;

  let waiting = false;
  const buttons: CardButton[] = (host?.buttons ?? []).map((button) => {
    if (!button.needsWholeText) return { ...button };
    // A block that does not parse is never ready for such a button, read or not.
    if (recipe.ok && unread && button.disabled !== true) waiting = true;
    return { ...button, disabled: button.disabled === true || !recipe.ok || unread };
  });
  if (waiting) notices.push({ text: RECIPE_READ_FIRST });

  return {
    state,
    running: host?.running === true,
    title,
    chip: host?.chip && CHIP_TONES.includes(host.chip.tone) ? { label: host.chip.label, tone: host.chip.tone } : null,
    meta: (host?.meta ?? []).map((line) => ({ ...line })),
    owner: host?.owner ?? "",
    does,
    notices,
    instructions,
    buttons,
  };
}

// ---- DOM ---------------------------------------------------------------------

/** What the card calls back. */
export interface RecipeCardHandlers {
  /** A button was pressed. */
  act(action: string): void;
  /** Show more or Show less was pressed. */
  toggleExpanded(): void;
  /** The cut text's measured overflow changed. Reported only while the text is cut. */
  overflowChanged?(overflows: boolean): void;
  /** A link on the card was followed. Without it the link is an ordinary one. */
  navigate?(to: string): void;
}

function el<K extends keyof HTMLElementTagNameMap>(doc: Document, tag: K, className: string, text?: string): HTMLElementTagNameMap[K] {
  const node = doc.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function glyph(doc: Document, path: string): SVGSVGElement {
  const svg = doc.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const shape = doc.createElementNS("http://www.w3.org/2000/svg", "path");
  shape.setAttribute("d", path);
  shape.setAttribute("fill", "currentColor");
  svg.appendChild(shape);
  return svg;
}

// One observer per card root, replaced on every render: the element it watched is gone.
const overflowObservers = new WeakMap<HTMLElement, ResizeObserver>();
let instructionsIds = 0;

/**
 * Report whether the cut text is taller than its box. Measured, not guessed
 * from a character count, since wrapping depends on the width. The
 * observer's callback runs after layout and before paint, so the card is
 * drawn again before anyone sees the unmeasured state.
 */
function watchOverflow(root: HTMLElement, text: HTMLElement, report: (overflows: boolean) => void): void {
  if (typeof ResizeObserver === "undefined") return;
  const observer = new ResizeObserver(() => {
    if (text.isConnected && text.clientHeight > 0) report(text.scrollHeight - text.clientHeight > 1);
  });
  observer.observe(text);
  overflowObservers.set(root, observer);
}

/** A button that leaves an editor's caret and focus where they were. */
function button(doc: Document, label: string, className: string, onClick: () => void): HTMLButtonElement {
  const node = el(doc, "button", className, label);
  node.type = "button";
  node.contentEditable = "false";
  node.addEventListener("mousedown", (event) => event.preventDefault());
  node.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    onClick();
  });
  return node;
}

/** A link whose address is the host's, checked. With a `navigate` handler the click goes to the host instead. */
function link(doc: Document, label: string, to: string, handlers: RecipeCardHandlers): HTMLAnchorElement {
  const node = el(doc, "a", "mica-recipe-card__link", label);
  node.setAttribute("href", isSafeHostUrl(to) ? to : "#");
  const navigate = handlers.navigate;
  if (navigate) {
    node.addEventListener("mousedown", (event) => event.preventDefault());
    node.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      navigate.call(handlers, to);
    });
  }
  return node;
}

/**
 * Fill `root` with the card for `view`, replacing whatever was there. `busy`
 * names the action in flight: its button shows its `busyLabel`.
 */
export function renderRecipeCard(root: HTMLElement, view: RecipeCardView, handlers: RecipeCardHandlers, busy: string | null = null): void {
  const doc = root.ownerDocument;
  root.classList.add("mica-recipe-card");
  root.classList.toggle("mica-recipe-card--live", view.running);
  root.classList.toggle("mica-recipe-card--idle", !view.running);
  root.dataset.recipeState = view.state;
  root.contentEditable = "false";
  root.setAttribute("role", "group");
  root.setAttribute("aria-label", `Recipe: ${view.title}`);

  const head = el(doc, "div", "mica-recipe-card__head");
  const avatar = el(doc, "span", "mica-recipe-card__avatar");
  avatar.appendChild(glyph(doc, mdiRobotOutline));
  const titles = el(doc, "div", "mica-recipe-card__titles");
  titles.append(el(doc, "span", "mica-recipe-card__label", "Recipe"), el(doc, "span", "mica-recipe-card__title", view.title));
  head.append(avatar, titles);
  if (view.chip) {
    const tone = CHIP_TONES.includes(view.chip.tone) ? view.chip.tone : "neutral";
    const chip = el(doc, "span", `mica-recipe-card__chip mica-recipe-card__chip--${tone}`, view.chip.label);
    head.appendChild(chip);
  }
  const children: HTMLElement[] = [head];

  if (view.meta.length) {
    const meta = el(doc, "div", "mica-recipe-card__meta");
    view.meta.forEach((part, index) => {
      if (index) meta.appendChild(doc.createTextNode(" · "));
      meta.appendChild(part.link ? link(doc, part.text, part.link, handlers) : doc.createTextNode(part.text));
    });
    children.push(meta);
  }
  if (view.owner) children.push(el(doc, "div", "mica-recipe-card__owner", view.owner));
  for (const text of view.does) {
    const line = el(doc, "div", "mica-recipe-card__does", text);
    children.push(line);
  }
  for (const notice of view.notices) {
    const tone = notice.tone && NOTICE_TONES.includes(notice.tone) ? ` mica-recipe-card__notice--${notice.tone}` : "";
    const line = el(doc, "div", `mica-recipe-card__notice${tone}`, notice.text);
    if (notice.link) {
      line.appendChild(doc.createTextNode(" "));
      line.appendChild(link(doc, notice.link.label, notice.link.to, handlers));
    }
    children.push(line);
  }
  overflowObservers.get(root)?.disconnect();
  overflowObservers.delete(root);
  if (view.instructions) {
    // The box pads and the text inside it is cut, so a cut card never shows part of another line in the padding.
    const { clamped, toggle } = view.instructions;
    const box = el(doc, "div", "mica-recipe-card__instructions");
    const body = el(
      doc,
      "div",
      `mica-recipe-card__instructions-text${clamped ? " mica-recipe-card__instructions-text--clamped" : ""}${clamped && toggle ? " mica-recipe-card__instructions-text--faded" : ""}`,
      view.instructions.text,
    );
    body.id = `mica-recipe-instructions-${++instructionsIds}`;
    box.appendChild(body);
    children.push(box);
    if (toggle) {
      const more = button(doc, clamped ? "Show more" : "Show less", "mica-recipe-card__more", () => handlers.toggleExpanded());
      more.appendChild(glyph(doc, clamped ? mdiChevronDown : mdiChevronUp));
      more.setAttribute("aria-expanded", clamped ? "false" : "true");
      more.setAttribute("aria-controls", body.id);
      children.push(more);
    }
    // Measured only while cut: expanded, the box fits its content and would read as no overflow.
    if (clamped && handlers.overflowChanged) {
      watchOverflow(root, body, (overflows) => handlers.overflowChanged?.(overflows));
    }
  }

  const actions = el(doc, "div", "mica-recipe-card__actions");
  for (const item of view.buttons) {
    const inFlight = busy !== null && item.action === busy;
    const label = inFlight && item.busyLabel ? item.busyLabel : item.label;
    const node = button(doc, label, `mica-recipe-card__button${item.primary ? " mica-recipe-card__button--primary" : ""}`, () => handlers.act(item.action));
    node.dataset.action = item.action;
    // While one action is in flight no other can start.
    node.disabled = item.disabled === true || busy !== null;
    actions.appendChild(node);
  }
  if (actions.childElementCount) children.push(actions);
  root.replaceChildren(...children);
}

/** The note under a second recipe block, which stays plain code. */
export const EXTRA_RECIPE_NOTE = "Only the first recipe in a document runs. This one is plain text.";

/** That note as an element. `className` is the host's own, added beside the card's. */
export function buildExtraRecipeNote(className = "", doc: Document = document): HTMLElement {
  const note = el(doc, "div", `mica-recipe-extra${className ? ` ${className}` : ""}`, EXTRA_RECIPE_NOTE);
  note.contentEditable = "false";
  return note;
}
