// SPDX-License-Identifier: MIT
/**
 * Which element a press in the editor is on, for the handlers that act on
 * something the live preview drew: a link, or the chip of a link to another
 * document.
 *
 * This is a security control. Those handlers find their element by a class
 * and read an address or a document's id from it. The editor's content also
 * holds elements that other code built from a document: a drawing, typeset
 * math, a recipe card, a table, anything an application's own widget puts
 * there. A drawing is sanitized, but it keeps its class names, so an element
 * in one can carry the class of a link. Nothing inside such a widget is the
 * live preview's, whatever its classes and attributes say.
 *
 * So an element counts only when the live preview drew it:
 *
 * - it is an HTML element inside the editor's content;
 * - it is not inside a widget, unless the widget is one of the live
 *   preview's own, recorded with `ownPreviewWidget` when it was built. The
 *   editor marks the element of every widget as not editable, which is how
 *   one is told from the spans it draws for marks;
 * - the press itself is not inside the preview of a block (a diagram, a
 *   chart, a wireframe, display math, a recipe card): there the press is
 *   ignored outright.
 *
 * A press on a widget that sits inside a real link, such as an image or
 * inline math in the link's text, still finds that link: the link is the
 * preview's own, and it is outside the widget.
 */
import type { EditorView } from "@codemirror/view";

const XHTML = "http://www.w3.org/1999/xhtml";

/** The containers the block previews draw in. */
const BLOCK_PREVIEWS = ".cm-diagram-block, .cm-recipe-block, .cm-recipe-extra";

const own = new WeakSet<Element>();

/** Record `dom` as the element of one of the live preview's own widgets, and give it back. */
export function ownPreviewWidget<T extends HTMLElement>(dom: T): T {
  own.add(dom);
  return dom;
}

/** Whether `dom` is the element of a widget: the editor sets this on each one it draws. */
function isWidgetElement(dom: Element): boolean {
  return (dom as Partial<HTMLElement>).contentEditable === "false" || dom.getAttribute("contenteditable") === "false";
}

/**
 * The nearest element at or above `target` that matches `selector` and that
 * the live preview drew, or null: see the top of this file.
 */
export function previewElementAt(view: EditorView, target: EventTarget | null, selector: string): HTMLElement | null {
  let node = target as Node | null;
  // A press can land on a text node.
  if (node && node.nodeType !== 1) node = node.parentNode;
  let found: HTMLElement | null = null;
  while (node && node !== view.contentDOM) {
    if (node.nodeType !== 1) return null;
    const el = node as Element;
    if (el.matches(BLOCK_PREVIEWS)) return null;
    if (isWidgetElement(el) && !own.has(el)) {
      // Whatever matched below here is inside a widget that is not the preview's.
      found = null;
    } else if (!found && el.namespaceURI === XHTML && el.matches(selector)) {
      found = el as HTMLElement;
    }
    node = el.parentNode;
  }
  // Only what is inside this editor's content counts.
  return node === view.contentDOM ? found : null;
}
