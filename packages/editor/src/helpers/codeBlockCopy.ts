// SPDX-License-Identifier: MIT
/**
 * The copy button drawn on a code block, and on a heading as its "copy link
 * to this section" button.
 *
 * The same button is built for two renderers: the editor's live preview and
 * the reading view. Its elements and behaviour are shared here. Each
 * renderer styles it in its own stylesheet, so only the class prefix
 * differs, and that is a parameter.
 *
 * Two things the button never does:
 *
 * 1. It never shows a tick for a write that did not happen. A clipboard
 *    write can be refused, and then the button says so.
 * 2. It holds no copy of the text. The caller passes a function that is
 *    read at click time and handed the button itself, so the button never
 *    has to be rebuilt, and its confirmation never thrown away, because the
 *    document changed.
 */
import type { EditorHost } from "../host.js";
import { iconsOf } from "../icons.js";

/**
 * The class-name prefix of a renderer's own button styles: `cm-code-copy`
 * in the editor, `code-copy` in the reading view, and the `heading-link`
 * pair for the section-link button of a heading.
 */
export type CodeCopyClassPrefix = "cm-code-copy" | "code-copy" | "cm-heading-link" | "heading-link";

/**
 * What a click copies: the block's code, a link to the block, or a link to a
 * heading's section. One state machine serves all three, since a link is
 * also text the clipboard may refuse. A `code-link` button also takes the
 * `<prefix>-link` class, so it shares the copy button's styles and only its
 * position differs.
 */
export type CopyButtonKind = "code" | "code-link" | "section-link";

/** How long the confirmation shows before the button returns to its copy icon. */
export const COPY_FEEDBACK_MS = 3000;

/**
 * Gives the text to copy. Called on each click and handed the button, so a
 * widget in the editor can find its own block from where the button sits
 * without storing a position.
 */
export type CodeSource = (button: HTMLButtonElement) => string | null;

/** The values of `data-state`. The stylesheet picks the glyph from it, so a change of state is one attribute. */
type CopyState = "idle" | "copied" | "failed";

const TOOLTIP: Record<CopyButtonKind, Record<CopyState, string>> = {
  code: { idle: "Copy", copied: "Copied", failed: "Couldn't copy" },
  "code-link": { idle: "Copy link", copied: "Link copied", failed: "Couldn't copy" },
  "section-link": { idle: "Copy link to section", copied: "Link copied", failed: "Couldn't copy" },
};

const LABEL: Record<CopyButtonKind, Record<CopyState, string>> = {
  code: { idle: "Copy code", copied: "Code copied", failed: "Couldn't copy code" },
  "code-link": { idle: "Copy link to this code block", copied: "Link copied", failed: "Couldn't copy link" },
  "section-link": { idle: "Copy link to this section", copied: "Link copied", failed: "Couldn't copy link" },
};

// One timer per button, so a second click restarts the window. Without it
// the first click's timer would end the second confirmation early. Weak, so
// a button that is thrown away takes its entry with it.
const revertTimers = new WeakMap<HTMLElement, ReturnType<typeof setTimeout>>();

const SVG_NS = "http://www.w3.org/2000/svg";

/** All three glyphs in one SVG. The stylesheet shows one of them at a time. */
function copyGlyphs(host: Pick<EditorHost, "icons">, prefix: CodeCopyClassPrefix, kind: CopyButtonKind): SVGSVGElement {
  const icons = iconsOf(host);
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "16");
  svg.setAttribute("height", "16");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  const glyphs: [string, string][] = [
    [kind === "code" ? icons.copy : icons.link, "copy"],
    [icons.done, "done"],
    [icons.failed, "fail"],
  ];
  for (const [d, suffix] of glyphs) {
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", d);
    path.setAttribute("fill", "currentColor");
    path.setAttribute("class", `${prefix}-glyph-${suffix}`);
    svg.appendChild(path);
  }
  return svg;
}

/** Set the button's state, with the tooltip text and the accessible name that go with it. */
function setCopyState(button: HTMLElement, state: CopyState): void {
  const kind = (button.dataset.copyKind as CopyButtonKind | undefined) ?? "code";
  button.dataset.state = state;
  button.dataset.tooltip = TOOLTIP[kind][state];
  button.setAttribute("aria-label", LABEL[kind][state]);
}

/**
 * What a click does, apart from the button's construction so it can be
 * tested alone.
 *
 * Never throws and never rejects. A refused write, or a host whose write
 * fails, shows the failed state and not a tick. A block with nothing in it
 * writes nothing at all: "copied" for no characters would also be untrue.
 */
export async function runCodeCopy(host: Pick<EditorHost, "writeClipboard">, button: HTMLButtonElement, getCode: CodeSource): Promise<void> {
  const code = getCode(button);
  if (!code) {
    return;
  }
  let written = false;
  try {
    written = (await host.writeClipboard(code)) === true;
  } catch {
    written = false;
  }
  setCopyState(button, written ? "copied" : "failed");
  clearTimeout(revertTimers.get(button));
  revertTimers.set(
    button,
    setTimeout(() => {
      revertTimers.delete(button);
      setCopyState(button, "idle");
    }, COPY_FEEDBACK_MS),
  );
}

/**
 * Build the button for one block. `getCode` is read at click time; the text
 * is never captured here.
 *
 * Its label is a stylesheet tooltip (`::after { content: attr(data-tooltip) }`
 * in each renderer's styles) and not a native `title`, which appears after a
 * delay wherever the pointer is and not directly under the button.
 */
export function createCodeCopyButton(
  host: Pick<EditorHost, "writeClipboard" | "icons">,
  prefix: CodeCopyClassPrefix,
  getCode: CodeSource,
  kind: CopyButtonKind = "code",
): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = kind === "code-link" ? `${prefix} ${prefix}-link` : prefix;
  if (kind !== "code") {
    button.dataset.copyKind = kind;
  }
  setCopyState(button, "idle");
  button.appendChild(copyGlyphs(host, prefix, kind));
  // In the editor the button sits inside an editable surface.
  // `contenteditable=false` keeps typing and the selection out of it, and
  // cancelling mousedown leaves the caret and the focus where they were, so
  // a click on Copy never interrupts editing. Neither matters in the
  // reading view.
  button.setAttribute("contenteditable", "false");
  button.addEventListener("mousedown", (event) => event.preventDefault());
  button.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    // Not awaited: `runCodeCopy` never rejects, and a listener has nothing to wait for.
    void runCodeCopy(host, button, getCode);
  });
  return button;
}
