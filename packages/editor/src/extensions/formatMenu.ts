// SPDX-License-Identifier: MIT
/**
 * The editor's context menu for ordinary text: formatting by pointing and
 * clicking, for people who would rather not type `**`, `#` or `~~`. An
 * action applies to the selection, or for a heading to the cursor's line.
 *
 * The menu itself is short. When the click landed on a selection it opens
 * with the selection group ("Copy text" and whatever else acts on a
 * selection). Then come two rows that each open a submenu: "Format Text",
 * which holds the formatting, with headings and lists one level further in,
 * and "Insert callout".
 *
 * The same actions are bound to keys by `formatShortcutsExtension`.
 */
import { EditorSelection, Prec, StateEffect, StateField } from "@codemirror/state";
import type { EditorState, Extension, SelectionRange, TransactionSpec } from "@codemirror/state";
import { syntaxTree } from "@codemirror/language";
import { EditorView, keymap, showTooltip } from "@codemirror/view";
import type { KeyBinding, MouseSelectionStyle, Tooltip, TooltipView } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";
import { ALERT_LABELS, ALERT_TYPES } from "@micadocs/render";
import { isMacContextClick, isMacPlatform } from "../helpers/clickGesture.js";
import { listenOutside } from "../helpers/outsideEvents.js";
import type { EditorHost, EditorIcons } from "../host.js";
import { iconsOf } from "../icons.js";
import { insertCallout, toggleList } from "./blockInserts.js";
import { appendCopyTextGroup, selectionCoversPos } from "./copyTextMenuItem.js";
import { menuRow } from "./menuRow.js";

interface FormatMenuState {
  pos: number;
  /** Whether the click landed inside a selection, which is when the selection group is shown. */
  copyText: boolean;
}

const setFormatMenu = StateEffect.define<FormatMenuState | null>();

/**
 * Set the heading level of each selection range's first line, or with
 * `level` null make it a plain line again.
 */
export function computeHeadingChange(state: EditorState, level: number | null): TransactionSpec {
  return state.changeByRange((range) => {
    const line = state.doc.lineAt(range.from);
    const match = /^#{1,6}\s*/.exec(line.text);
    const rest = line.text.slice(match ? match[0].length : 0);
    const insert = (level ? "#".repeat(level) + " " : "") + rest;
    return {
      changes: { from: line.from, to: line.to, insert },
      range: EditorSelection.cursor(line.from + insert.length),
    };
  });
}

/**
 * The syntax node each symmetric marker makes. `tryPartialUnwrap` uses it
 * to find the span that really encloses a selection, from the syntax tree
 * and not from the characters next to the selection. A marker with no node
 * of its own, such as an HTML tag pair, is absent and is only ever matched
 * by the characters beside the selection.
 */
const MARK_NODE_NAMES: Record<string, string> = {
  "*": "Emphasis",
  "**": "StrongEmphasis",
  "~~": "Strikethrough",
  "`": "InlineCode",
};

/**
 * The node of `marker`'s kind that encloses `range`, as the positions of
 * its two marks. Null when there is none, and when its marks are not
 * exactly `marker`.
 *
 * The length of the marks is not enough to go by. `_` and `__` are also
 * emphasis delimiters, and they parse to the same node names with marks of
 * the same lengths as `*` and `**`. A check of length alone would find an
 * underscore span when asked about `*`, and the caller would then delete
 * the real `_` marks and write `*` in their place.
 */
function findEnclosingMarks(state: EditorState, range: SelectionRange, marker: string) {
  const nodeName = MARK_NODE_NAMES[marker];
  if (!nodeName) {
    return null;
  }
  let node: SyntaxNode | null = syntaxTree(state).resolveInner(range.from, 1);
  while (node && !(node.name === nodeName && node.from <= range.from && node.to >= range.to)) {
    node = node.parent;
  }
  if (!node) {
    return null;
  }
  const open = node.firstChild;
  const close = node.lastChild;
  if (!open || !close || open === close) {
    return null;
  }
  if (state.doc.sliceString(open.from, open.to) !== marker || state.doc.sliceString(close.from, close.to) !== marker) {
    return null;
  }
  return { openFrom: open.from, openTo: open.to, closeFrom: close.from, closeTo: close.to };
}

/**
 * Take the formatting off a selection that is the start or the end of a
 * longer marked span. `wrapOrUnwrapRange` cannot see this case by looking
 * at the characters beside the selection, because the span's marks are not
 * beside it.
 *
 * An example: in `*also sweet.*`, with "also" then made bold, the italic's
 * closing `*` is two words from "sweet.". Selecting "sweet." and choosing
 * Italic again should take the italics off that word alone. The real
 * italic span has to be shortened to end before "sweet.", by moving its
 * closing mark inward. Leaving the far mark alone and writing a new pair
 * would be wrong.
 *
 * The new mark goes right after the last character before the selection
 * that is not white space (or, at the span's start, right before the first
 * such character after it), not at the selection's own edge. A mark with
 * white space between it and its content does not close or open a span: it
 * would show as a literal character.
 */
function tryPartialUnwrap(state: EditorState, range: SelectionRange, marker: string) {
  const marks = findEnclosingMarks(state, range, marker);
  if (!marks) {
    return null;
  }
  const { openFrom, openTo, closeFrom, closeTo } = marks;
  const doc = state.doc;
  const touchesOpen = range.from === openTo;
  const touchesClose = range.to === closeFrom;
  const isSpaceBefore = (pos: number) => /\s/.test(doc.sliceString(pos - 1, pos));
  const isSpaceAfter = (pos: number) => /\s/.test(doc.sliceString(pos, pos + 1));

  if (touchesClose && !touchesOpen) {
    let insertPos = range.from;
    while (insertPos > openTo && isSpaceBefore(insertPos)) {
      insertPos--;
    }
    if (insertPos <= openTo) {
      return null;
    }
    return {
      changes: [
        { from: insertPos, insert: marker },
        { from: closeFrom, to: closeTo },
      ],
      range: EditorSelection.range(range.from + marker.length, range.to + marker.length),
    };
  }
  if (touchesOpen && !touchesClose) {
    let insertPos = range.to;
    while (insertPos < closeFrom && isSpaceAfter(insertPos)) {
      insertPos++;
    }
    if (insertPos >= closeFrom) {
      return null;
    }
    return {
      changes: [
        { from: openFrom, to: openTo },
        { from: insertPos, insert: marker },
      ],
      range: EditorSelection.range(range.from - marker.length, range.to - marker.length),
    };
  }
  return null;
}

/**
 * Wrap `range` in `before` and `after`, unless those markers already sit
 * right outside it, in which case remove them. So the same action twice
 * gives back the text it started with.
 *
 * Without the second half, Italic on text that is already italic would
 * write a second pair of single asterisks next to the first, which reads
 * as bold and not as italic twice. The live preview hides a span's markers
 * while the selection is not on them, so selecting formatted text by
 * dragging over it selects exactly the inner text, with the markers right
 * outside the selection. That is the shape tested for here.
 *
 * A selection that covers only part of a longer span, whose marks are
 * therefore not beside it, is passed to `tryPartialUnwrap`.
 */
function wrapOrUnwrapRange(state: EditorState, range: SelectionRange, before: string, after: string) {
  const doc = state.doc;
  const beforeSlice = doc.sliceString(Math.max(0, range.from - before.length), range.from);
  const afterSlice = doc.sliceString(range.to, Math.min(doc.length, range.to + after.length));
  if (beforeSlice === before && afterSlice === after) {
    // A one-character marker with an even run of the same character on each
    // side is the inner half of a longer marker (the `*` inside `**`), not
    // a pair of its own. The selection is wrapped, not unwrapped.
    const isNestedInLonger =
      before === after &&
      before.length === 1 &&
      (() => {
        let leftCount = 1;
        let pos = range.from - before.length - 1;
        while (pos >= 0 && doc.sliceString(pos, pos + 1) === before) {
          leftCount++;
          pos--;
        }
        let rightCount = 1;
        pos = range.to + after.length;
        while (pos < doc.length && doc.sliceString(pos, pos + 1) === after) {
          rightCount++;
          pos++;
        }
        return leftCount % 2 === 0 && rightCount % 2 === 0;
      })();
    if (isNestedInLonger) {
      return {
        changes: [
          { from: range.from, insert: before },
          { from: range.to, insert: after },
        ],
        range: EditorSelection.range(range.from + before.length, range.to + before.length),
      };
    }
    return {
      changes: [
        { from: range.from - before.length, to: range.from },
        { from: range.to, to: range.to + after.length },
      ],
      range: EditorSelection.range(range.from - before.length, range.to - before.length),
    };
  }
  if (before === after) {
    const partial = tryPartialUnwrap(state, range, before);
    if (partial) {
      return partial;
    }
  }
  return {
    changes: [
      { from: range.from, insert: before },
      { from: range.to, insert: after },
    ],
    range: EditorSelection.range(range.from + before.length, range.to + before.length),
  };
}

/** Wrap each selection range in `before` and `after`, or unwrap it if it is already wrapped. */
export function computeWrapChange(state: EditorState, before: string, after: string): TransactionSpec {
  return state.changeByRange((range) => wrapOrUnwrapRange(state, range, before, after));
}

/**
 * The Code action: an inline code span for a selection on one line, and a
 * fenced block for one that spans several.
 *
 * An inline span cannot cross a blank line, since it ends with its block
 * and the backticks would show as literal characters. And pressing several
 * lines into one inline span is not what "make this code" means anyway. A
 * fenced block is snapped to whole lines, because a fence must start a
 * line of its own.
 */
export function computeCodeChange(state: EditorState): TransactionSpec {
  return state.changeByRange((range) => {
    const startLine = state.doc.lineAt(range.from);
    const endLine = state.doc.lineAt(range.to);
    const isWholeLine = range.to === endLine.from && range.to > range.from && startLine.number === endLine.number - 1;
    if (startLine.number === endLine.number || isWholeLine) {
      return wrapOrUnwrapRange(state, range, "`", "`");
    }
    const before = "```\n";
    const after = "\n```";
    return {
      changes: [
        { from: startLine.from, insert: before },
        { from: endLine.to, insert: after },
      ],
      range: EditorSelection.range(startLine.from + before.length, endLine.to + before.length),
    };
  });
}

function setHeadingLevel(view: EditorView, level: number | null): void {
  view.dispatch(computeHeadingChange(view.state, level));
}

function wrapSelection(view: EditorView, before: string, after: string): void {
  view.dispatch(computeWrapChange(view.state, before, after));
}

/** A row that runs something. */
export interface MenuAction {
  label: string;
  /** A short piece of text shown where an icon would be. */
  glyph: string;
  run: (view: EditorView) => void;
  /**
   * The action's key binding, if it has one, written `Mod-x`, where `Mod`
   * is Cmd on a Mac and Ctrl elsewhere. It is shown as the row's hint.
   */
  key?: string;
}

/** A row that opens a further menu to its right and runs nothing. */
export interface MenuBranch {
  label: string;
  /** Which of the editor's icons the row shows. */
  icon: keyof EditorIcons;
  children: MenuNode[];
}

export type MenuNode = MenuAction | MenuBranch;

function isBranch(node: MenuNode): node is MenuBranch {
  return "children" in node;
}

// The actions that also have a place in the keymap. There is no Underline:
// Markdown has no syntax for it, and the live preview draws no HTML tags.
const ACTIONS: MenuAction[] = [
  { label: "Bold", glyph: "B", run: (v) => wrapSelection(v, "**", "**"), key: "Mod-b" },
  { label: "Italic", glyph: "I", run: (v) => wrapSelection(v, "*", "*"), key: "Mod-i" },
  { label: "Code", glyph: "</>", run: (v) => v.dispatch(computeCodeChange(v.state)), key: "Mod-e" },
  { label: "Highlight", glyph: "=", run: (v) => wrapSelection(v, "==", "==") },
  { label: "Strikethrough", glyph: "S", run: (v) => wrapSelection(v, "~~", "~~") },
];

/**
 * The "Format Text" submenu. Headings and lists are one level further in,
 * which keeps every panel short enough to fit beside the cursor.
 */
export const FORMAT_TEXT_MENU: MenuNode[] = [
  { label: "Normal text", glyph: "¶", run: (v) => setHeadingLevel(v, null) },
  {
    label: "Heading",
    icon: "heading",
    children: [1, 2, 3, 4, 5].map((level) => ({ label: `Heading ${level}`, glyph: `H${level}`, run: (v: EditorView) => setHeadingLevel(v, level) })),
  },
  ...ACTIONS,
  {
    label: "List",
    icon: "list",
    children: [
      { label: "Bulleted", glyph: "•", run: (v) => toggleList(v, "bullet") },
      { label: "Numbered", glyph: "1.", run: (v) => toggleList(v, "ordered") },
    ],
  },
];

/** The "Insert callout" submenu: one row for each type of callout, which wraps the selected lines in it. */
export const INSERT_CALLOUT_MENU: MenuNode[] = ALERT_TYPES.map((type) => ({
  label: ALERT_LABELS[type],
  glyph: ">",
  run: (v: EditorView) => insertCallout(v, type),
}));

/** `Mod-b` as a hint: "⌘B" on a Mac and "Ctrl+B" elsewhere. */
export function shortcutHint(key: string, isMac: boolean): string {
  const letter = key.replace(/^Mod-/, "").toUpperCase();
  return isMac ? `⌘${letter}` : `Ctrl+${letter}`;
}

/** How near the window's edge a submenu may come. */
const EDGE_MARGIN = 8;

/** Place a submenu beside its row, inside the window: to the left of its parent if the right has no room, and moved up if the bottom has none. */
function placeSubmenu(panel: HTMLElement, parent: HTMLElement, row: HTMLElement): void {
  // The panel is positioned inside `parent`, so these offsets are from it.
  // Once a level has opened to the left, the levels under it keep going
  // left. Opening back to the right would put them on top of the menu they
  // came from.
  const right = `${parent.clientWidth - 2}px`;
  const left = `${-panel.offsetWidth + 2}px`;
  const preferLeft = parent.dataset.opens === "left";
  panel.style.left = preferLeft ? left : right;
  panel.style.top = `${row.offsetTop - 4}px`;
  let rect = panel.getBoundingClientRect();
  if (!preferLeft && rect.right > window.innerWidth - EDGE_MARGIN) {
    panel.style.left = left;
  } else if (preferLeft && rect.left < EDGE_MARGIN) {
    panel.style.left = right;
  }
  panel.dataset.opens = panel.style.left === left ? "left" : "right";
  rect = panel.getBoundingClientRect();
  const overflow = rect.bottom - (window.innerHeight - EDGE_MARGIN);
  if (overflow > 0) {
    const room = Math.max(0, rect.top - EDGE_MARGIN);
    panel.style.top = `${row.offsetTop - 4 - Math.min(overflow, room)}px`;
  }
}

/**
 * Connect one panel's submenus. Pointing at or clicking a branch row opens
 * its panel and closes any other branch's; pointing at an ordinary row
 * closes it. A submenu's panel is an element inside its parent panel, so a
 * test of "is this click inside the menu" covers every level, and closing a
 * level takes everything under it away.
 */
function wirePanel(panel: HTMLElement, branches: Map<HTMLButtonElement, () => HTMLElement>): void {
  let open: { row: HTMLButtonElement; sub: HTMLElement } | null = null;
  const closeOpen = (): void => {
    if (open) {
      open.row.setAttribute("aria-expanded", "false");
      open.sub.remove();
      open = null;
    }
  };
  const openBranch = (row: HTMLButtonElement): void => {
    if (open?.row === row) {
      return;
    }
    closeOpen();
    const sub = branches.get(row)!();
    panel.appendChild(sub);
    row.setAttribute("aria-expanded", "true");
    open = { row, sub };
    placeSubmenu(sub, panel, row);
  };
  panel.addEventListener("mouseover", (event) => {
    const row = (event.target as Element | null)?.closest?.("button");
    // Only this panel's own rows count. Events from a panel inside it pass through here too.
    if (!row || row.parentElement !== panel) {
      return;
    }
    if (branches.has(row)) {
      openBranch(row);
    } else {
      closeOpen();
    }
  });
  // A click only ever opens a submenu and never closes it. A pointer sends
  // its hover before its click, so the hover has already opened the submenu
  // when the click arrives, and a click that toggled would shut it again.
  // A submenu is left by pointing at another row, by Escape, or by a click
  // outside the menu.
  for (const row of branches.keys()) {
    row.addEventListener("click", () => openBranch(row));
  }
}

function buildPanel(view: EditorView, nodes: MenuNode[], close: () => void, isMac: boolean, icons: EditorIcons): HTMLElement {
  const panel = document.createElement("div");
  panel.className = "mica-doc-menu mica-doc-submenu";
  panel.setAttribute("role", "menu");
  const branches = new Map<HTMLButtonElement, () => HTMLElement>();
  for (const node of nodes) {
    if (isBranch(node)) {
      const row = menuRow({ label: node.label, icon: icons[node.icon], submenu: true }, icons);
      branches.set(row, () => buildPanel(view, node.children, close, isMac, icons));
      panel.appendChild(row);
      continue;
    }
    const row = menuRow({ label: node.label, glyph: node.glyph, hint: node.key ? shortcutHint(node.key, isMac) : undefined }, icons);
    row.addEventListener("click", () => {
      if (!view.state.readOnly) {
        node.run(view);
      }
      close();
      view.focus();
    });
    panel.appendChild(row);
  }
  wirePanel(panel, branches);
  return panel;
}

function buildMenuView(host: Pick<EditorHost, "writeClipboard" | "icons">, view: EditorView, menu: FormatMenuState): TooltipView {
  const dom = document.createElement("div");
  dom.className = "cm-live-format-menu mica-doc-menu";
  dom.setAttribute("role", "menu");

  const close = (): void => view.dispatch({ effects: setFormatMenu.of(null) });
  const isMac = isMacPlatform();
  const icons = iconsOf(host);

  if (menu.copyText) {
    appendCopyTextGroup(host, dom, view, close);
  }

  if (view.state.readOnly) {
    // Nothing here may change a read-only document: the selection group is
    // the whole menu, and the divider that would end it has nothing after it.
    if (dom.lastElementChild?.getAttribute("role") === "separator") {
      dom.lastElementChild.remove();
    }
  } else {
    const formatRow = menuRow({ label: "Format Text", icon: icons.formatText, submenu: true }, icons);
    dom.appendChild(formatRow);
    const calloutRow = menuRow({ label: "Insert callout", icon: icons.callout, submenu: true }, icons);
    dom.appendChild(calloutRow);
    wirePanel(
      dom,
      new Map([
        [formatRow, () => buildPanel(view, FORMAT_TEXT_MENU, close, isMac, icons)],
        [calloutRow, () => buildPanel(view, INSERT_CALLOUT_MENU, close, isMac, icons)],
      ]),
    );
  }

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === "Escape") {
      close();
    }
  };
  let stopListening: (() => void) | null = null;

  return {
    dom,
    // The editor must not shrink this tooltip to the room beside the
    // cursor. The top level is a few rows at most, and a root that is
    // clipped would clip the submenus that hang off it.
    resize: false,
    mount() {
      // A press anywhere but on the menu closes it. Asked of the event's
      // path, so a press on a row still counts as inside when the editor
      // is in a shadow root.
      stopListening = listenOutside(dom, "mousedown", close);
      document.addEventListener("keydown", onKeyDown, true);
    },
    destroy() {
      stopListening?.();
      stopListening = null;
      document.removeEventListener("keydown", onKeyDown, true);
    },
  };
}

/**
 * Open the format menu at `pos`. With `copyText` it leads with the
 * selection group. Needs `formatMenuExtension`.
 *
 * In a read-only editor the menu holds the selection group alone, so
 * without `copyText` there is nothing to show and nothing opens. Returns
 * whether the menu opened.
 */
export function openFormatMenu(view: EditorView, pos: number, copyText = false): boolean {
  if (view.state.readOnly && !copyText) {
    return false;
  }
  view.dispatch({ effects: setFormatMenu.of({ pos, copyText }) });
  return true;
}

/**
 * Whether a mousedown at `pos` should leave the selection `sel` as it is
 * and not collapse it: true for a right-click, or a Ctrl-click on a Mac,
 * that lands inside the selection. A Mac's Ctrl-click arrives as an
 * ordinary primary-button mousedown beside the context menu event, so the
 * editor's own rule of moving the selection only on the primary button
 * does not spare it.
 */
export function shouldPreserveSelection(
  sel: { from: number; to: number; empty: boolean },
  pos: number,
  event: { button: number; ctrlKey: boolean },
  isMac: boolean,
): boolean {
  const isContextClick = event.button === 2 || isMacContextClick(event, isMac);
  return isContextClick && selectionCoversPos(sel, pos);
}

/**
 * A context click inside the selection opens the menu for that selection.
 * The selection is held as it is for the whole mouse gesture, so it is
 * still there when the context menu handler reads it.
 */
function preserveSelectionOnContextClick(view: EditorView, event: MouseEvent): MouseSelectionStyle | null {
  const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
  if (pos == null || !shouldPreserveSelection(view.state.selection.main, pos, event, isMacPlatform())) {
    return null;
  }
  const preserved = view.state.selection;
  return {
    get: () => preserved,
    update: () => false,
  };
}

/**
 * The format menu: a right-click in the editor opens it in place of the
 * browser's own menu. "Copy text" writes through the host's clipboard.
 */
export function formatMenuExtension(host: Pick<EditorHost, "writeClipboard" | "icons">): Extension {
  const tooltipFor = (menu: FormatMenuState): Tooltip => ({
    pos: menu.pos,
    above: false,
    create: (view) => buildMenuView(host, view, menu),
  });
  const formatMenuField = StateField.define<FormatMenuState | null>({
    create() {
      return null;
    },
    update(value, tr) {
      for (const effect of tr.effects) {
        if (effect.is(setFormatMenu)) {
          return effect.value;
        }
      }
      // Any change to the document closes the menu.
      return value && tr.docChanged ? null : value;
    },
    provide: (field) => showTooltip.from(field, (value) => (value ? tooltipFor(value) : null)),
  });
  return [
    formatMenuField,
    EditorView.mouseSelectionStyle.of(preserveSelectionOnContextClick),
    EditorView.domEventHandlers({
      contextmenu(event, view) {
        const coordsPos = view.posAtCoords({ x: event.clientX, y: event.clientY });
        // The cursor's position stands in for a missing one only to place
        // the menu. Whether the click was on the selection is decided from
        // the real answer, which may be null: the cursor is inside the
        // selection by definition, so using it there would say that every
        // click outside the content landed on the selection.
        const onSelection = selectionCoversPos(view.state.selection.main, coordsPos);
        if (!openFormatMenu(view, coordsPos ?? view.state.selection.main.head, onSelection)) {
          // Nothing to offer, so the browser's own menu is left to open.
          return false;
        }
        event.preventDefault();
        return true;
      },
    }),
  ];
}

/**
 * Key bindings for the menu's actions that have one: `Mod-b` bold, `Mod-i`
 * italic, `Mod-e` code. They do nothing in a read-only editor.
 *
 * They have the highest precedence, so they are tried before any other
 * keymap. A default keymap binds `Mod-i` to "select the enclosing syntax",
 * which grows the selection and then passes the key on once it can grow no
 * further. Run first, it would have widened the selection to a whole line
 * by the time this binding saw the key, and a single word could never be
 * made italic from the keyboard.
 */
export const formatShortcutsExtension: Extension = Prec.highest(
  keymap.of(
    ACTIONS.filter((action): action is MenuAction & { key: string } => Boolean(action.key)).map(
      (action): KeyBinding => ({
        key: action.key,
        run(view) {
          if (view.state.readOnly) {
            return false;
          }
          action.run(view);
          return true;
        },
        preventDefault: true,
      }),
    ),
  ),
);
