// SPDX-License-Identifier: MIT
/**
 * Drawing the math placeholders the renderer writes under its `math` option:
 * `.md-math[data-math]`, each holding its source as escaped text.
 *
 * Two passes:
 *
 * 1. `prepareMathIn`, synchronous, to run before a host turns marker
 *    placeholders into elements. It reads each placeholder's source once.
 *    Given the render's `anchorKey`, it lifts comment placeholders out of
 *    the source and turns a pending suggestion into a replacement of the
 *    whole expression (`anchors.ts`): two math placeholders, the expression
 *    before and after, each wrapped in the suggestion's own marker
 *    placeholders. Afterwards no marker placeholder is left inside math, so
 *    a host can wrap a math element as one unit. Without the key nothing is
 *    a marker placeholder, and the source is typeset as it is.
 * 2. `drawMathIn`: the typesetter, loaded lazily, under the fixed settings,
 *    then the closed sanitizer (`render.ts`). A cached expression draws at
 *    once. Otherwise every expression draws when the typesetter arrives or,
 *    in a document with more than `LAZY_MATH_THRESHOLD` of them, as it nears
 *    the viewport.
 *
 * An error shows the source in an error style, with the message as a tooltip
 * (inline) or under it (a block). Both are set with `textContent` and
 * `setAttribute`, never as markup.
 */
import { anchorPlaceholder, isAnchorKey } from "../anchors.js";
import { normalizeMathTex } from "../markdown/math.js";
import { splitMathPlaceholders } from "./anchors.js";
import { katexIfLoaded, loadKatex, peekMath, renderMath, type KatexModule, type MathResult } from "./render.js";

/** Past this many expressions, a document draws them as they near the viewport. */
export const LAZY_MATH_THRESHOLD = 100;

type MathKind = "inline" | "display" | "fence";

interface PreparedMath {
  kind: MathKind;
  /** Normalized LaTeX: what the typesetter is given. */
  tex: string;
  /** The source as written, delimiters included: what an error shows and what Copy puts on the clipboard. */
  written: string;
}

const prepared = new WeakMap<Element, PreparedMath>();

const DELIMITERS: Record<MathKind, [string, string]> = { inline: ["$", "$"], display: ["$$", "$$"], fence: ["", ""] };

function kindOf(el: HTMLElement): MathKind | null {
  const kind = el.dataset.math;
  return kind === "inline" || kind === "display" || kind === "fence" ? kind : null;
}

/** The source between the delimiters of a placeholder's text. */
function innerSource(kind: MathKind, text: string): string {
  const [open, close] = DELIMITERS[kind];
  let inner = text;
  if (open && inner.startsWith(open)) inner = inner.slice(open.length);
  if (close && inner.endsWith(close)) inner = inner.slice(0, inner.length - close.length);
  return inner;
}

function placeholderFor(template: HTMLElement, kind: MathKind, inner: string): HTMLElement {
  const el = template.cloneNode(false) as HTMLElement;
  const [open, close] = DELIMITERS[kind];
  const written = kind === "fence" ? inner : `${open}${inner}${close}`;
  el.textContent = written;
  el.dataset.mathReady = "true";
  prepared.set(el, { kind, tex: normalizeMathTex(inner), written });
  return el;
}

/**
 * The first pass (see the module comment). Running it twice changes nothing
 * more. `anchorKey` is the key of the render that wrote `root`'s HTML, for a
 * view that keeps marker placeholders.
 */
export function prepareMathIn(root: ParentNode, doc: Document = document, anchorKey: string | null = null): HTMLElement[] {
  const key = isAnchorKey(anchorKey) ? anchorKey : null;
  const ready: HTMLElement[] = [];
  for (const el of Array.from(root.querySelectorAll<HTMLElement>(".md-math[data-math]"))) {
    if (el.dataset.mathReady) {
      ready.push(el);
      continue;
    }
    const kind = kindOf(el);
    if (!kind) continue;
    const text = el.textContent ?? "";
    if (key === null || !text.includes(key)) {
      el.dataset.mathReady = "true";
      const inner = innerSource(kind, text);
      prepared.set(el, { kind, tex: normalizeMathTex(inner), written: text });
      ready.push(el);
      continue;
    }
    const parts = splitMathPlaceholders(innerSource(kind, text), key);
    const fragment = doc.createDocumentFragment();
    const add = (value: string): void => {
      fragment.appendChild(doc.createTextNode(value));
    };
    for (const token of parts.comments) add(anchorPlaceholder(key, "c", "open", token));
    if (parts.suggestions.length > 0) {
      for (const token of parts.suggestions) add(anchorPlaceholder(key, "s-", "open", token));
      const before = placeholderFor(el, kind, parts.before);
      fragment.appendChild(before);
      ready.push(before);
      for (const token of [...parts.suggestions].reverse()) add(anchorPlaceholder(key, "s-", "close", token));
      for (const token of parts.suggestions) add(anchorPlaceholder(key, "s+", "open", token));
      const after = placeholderFor(el, kind, parts.after);
      fragment.appendChild(after);
      ready.push(after);
      for (const token of [...parts.suggestions].reverse()) add(anchorPlaceholder(key, "s+", "close", token));
    } else {
      const only = placeholderFor(el, kind, parts.plain);
      fragment.appendChild(only);
      ready.push(only);
    }
    for (const token of [...parts.comments].reverse()) add(anchorPlaceholder(key, "c", "close", token));
    el.replaceWith(fragment);
  }
  return ready;
}

/** Put one result into its placeholder. */
function apply(el: HTMLElement, math: PreparedMath, result: MathResult, doc: Document): void {
  el.dataset.mathDrawn = "true";
  el.classList.remove("md-math-error");
  el.removeAttribute("title");
  if (result.ok) {
    el.replaceChildren(result.node);
    return;
  }
  el.classList.add("md-math-error");
  if (math.kind === "inline") {
    el.textContent = math.written;
    el.setAttribute("title", result.message);
    return;
  }
  const source = doc.createElement("span");
  source.className = "md-math-source";
  source.textContent = math.written;
  const message = doc.createElement("span");
  message.className = "md-math-message";
  message.textContent = result.message;
  el.replaceChildren(source, message);
}

function draw(engine: KatexModule, el: HTMLElement, doc: Document): void {
  const math = prepared.get(el);
  // An element of the page that has since left it (the page was drawn again) has nothing to draw into.
  if (!math || (!el.isConnected && el.ownerDocument === document)) return;
  apply(el, math, renderMath(engine, math.tex, math.kind !== "inline", doc), doc);
}

let observer: IntersectionObserver | null = null;
/** What the lazy observer watches. Detached nodes never intersect, so they are swept out. */
const observed = new Set<Element>();

function forgetDetached(): void {
  for (const el of observed) {
    if (!el.isConnected) {
      observer?.unobserve(el);
      observed.delete(el);
    }
  }
}

/**
 * The second pass (see the module comment). Resolves once every expression
 * that was going to draw now has; ones watched lazily draw later on their
 * own. `eager` draws everything whatever the viewport, as for print.
 */
export async function drawMathIn(elements: HTMLElement[], doc: Document = document, eager = false): Promise<void> {
  forgetDetached();
  const pending: HTMLElement[] = [];
  for (const el of elements) {
    if (el.dataset.mathDrawn) continue;
    const math = prepared.get(el);
    if (!math) continue;
    const cached = peekMath(math.tex, math.kind !== "inline", doc);
    if (cached) apply(el, math, cached, doc);
    else pending.push(el);
  }
  if (pending.length === 0) return;
  let engine = katexIfLoaded();
  if (!engine) {
    try {
      engine = await loadKatex();
    } catch {
      // The typesetter failed to load: the source stays as text.
      return;
    }
  }
  const lazy = !eager && elements.length > LAZY_MATH_THRESHOLD && typeof IntersectionObserver !== "undefined";
  if (!lazy) {
    for (const el of pending) draw(engine, el, doc);
    return;
  }
  const ready = engine;
  observer ??= new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          observer?.unobserve(entry.target);
          observed.delete(entry.target);
          draw(ready, entry.target as HTMLElement, document);
        }
      }
    },
    { rootMargin: "800px 0px" },
  );
  for (const el of pending) {
    observer.observe(el);
    observed.add(el);
  }
}

/** Both passes over `root`, for a view with no marker placeholders to turn into elements. */
export function hydrateMathIn(root: ParentNode, doc: Document = document, eager = false): Promise<void> {
  return drawMathIn(prepareMathIn(root, doc), doc, eager);
}

/** The source as written for a math element, or the nearest one around `node`: what Copy gives. */
export function mathSourceOf(node: Node | null): string | null {
  for (let n: Node | null = node; n; n = n.parentNode) {
    if (n.nodeType === 1) {
      const math = prepared.get(n as Element);
      if (math) return math.kind === "fence" ? `$$\n${math.written}\n$$` : math.written;
    }
  }
  return null;
}

/**
 * Make Copy inside `root` put typeset math on the clipboard as its LaTeX
 * source with its delimiters. The listener is on `root` alone, not on the
 * whole document. Returns the function that removes it.
 */
export function installMathCopy(root: HTMLElement): () => void {
  const onCopy = (event: ClipboardEvent): void => {
    const selection = root.ownerDocument.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount === 0 || !event.clipboardData) return;
    const range = selection.getRangeAt(0);
    if (!root.contains(range.commonAncestorContainer)) return;
    const touched = Array.from(root.querySelectorAll<HTMLElement>(".md-math[data-math-drawn]")).filter((el) => range.intersectsNode(el));
    if (touched.length === 0) return;
    // Tag each touched original before cloning, so every clone names its own
    // source, even one that is partly selected and lost its annotation.
    touched.forEach((el, index) => el.setAttribute("data-math-copy", String(index)));
    let fragment: DocumentFragment;
    try {
      fragment = range.cloneContents();
    } finally {
      touched.forEach((el) => el.removeAttribute("data-math-copy"));
    }
    const clones = Array.from(fragment.querySelectorAll<HTMLElement>("[data-math-copy]"));
    // A selection wholly inside one expression copies the whole of it.
    const startMath = mathSourceOf(range.startContainer);
    if (clones.length === 0) {
      if (startMath !== null && startMath === mathSourceOf(range.endContainer)) {
        event.clipboardData.setData("text/plain", startMath);
        event.preventDefault();
      }
      // Nothing to swap: the browser's own copy stands.
      return;
    }
    for (const clone of clones) {
      const original = touched[Number(clone.getAttribute("data-math-copy"))];
      clone.replaceWith(root.ownerDocument.createTextNode((original && mathSourceOf(original)) ?? clone.textContent ?? ""));
    }
    const text = fragment.textContent ?? "";
    event.clipboardData.setData("text/plain", text);
    event.preventDefault();
  };
  root.addEventListener("copy", onCopy);
  return () => root.removeEventListener("copy", onCopy);
}
