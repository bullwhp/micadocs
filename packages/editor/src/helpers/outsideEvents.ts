// SPDX-License-Identifier: MIT
/**
 * Hearing an event that began outside an element, wherever the editor is
 * mounted.
 *
 * A menu closes on a press anywhere else on the page, so it listens on the
 * page. But a listener on the page is not told the truth about an event from
 * inside a shadow root: its `target` is the root's host. Asking whether the
 * menu contains that target says "no" for a press on one of the menu's own
 * rows, and the menu would close before the row hears its click.
 *
 * The event's own path is what to ask. From the page it lists every node the
 * event passes, through each open shadow root. A closed root hides its inside
 * from the page, so there the question is left to a listener on that root,
 * where the whole path shows.
 *
 * That listener hears the event only if the event gets that far. A handler
 * around a closed root can stop it first, and a press on the root's own
 * host never enters the root at all. So an event left to a closed root is
 * also looked at again once it has been delivered, and if nothing answered
 * for it by then, it is counted as outside.
 */

/** Whether `event` began at `el` or at something inside it, through any shadow root that shows its inside. */
export function eventBeganIn(event: Event, el: Node): boolean {
  const path = typeof event.composedPath === "function" ? event.composedPath() : [];
  if (path.length > 0) {
    return path.includes(el);
  }
  // An event with no path is not being dispatched, or comes from an older page: its target is all there is.
  const target = event.target as Node | null;
  return !!target && typeof target.nodeType === "number" && el.contains(target);
}

/** The shadow root or document `node` is in, or null while it is in neither. */
function scopeOf(node: Node): Document | ShadowRoot | null {
  const root = node.getRootNode();
  return root.nodeType === 9 || (root.nodeType === 11 && "host" in root) ? (root as Document | ShadowRoot) : null;
}

/**
 * Call `onOutside` for every `type` event on the page that began outside
 * `el`. The listeners are added in the capture phase, so a handler that
 * stops the event further in does not hide it. `el` must be in the page
 * when this is called.
 *
 * Where `el` is in the page or in open shadow roots, the answer comes while
 * the page's own capture listeners run. Where a closed root is in between,
 * the page cannot tell an event from inside that root from one on its host,
 * and the answer comes from further in. If the event is stopped before it
 * gets there, `onOutside` is called just after the event has been
 * delivered: nothing in the closed root heard it, so `el` did not.
 *
 * @returns The function that stops listening. Nothing is reported after it.
 */
export function listenOutside(el: Element, type: string, onOutside: (event: Event) => void): () => void {
  // The scopes `el` is in, innermost first, ending with the document.
  const scopes: (Document | ShadowRoot)[] = [];
  for (let scope = scopeOf(el); scope; scope = "host" in scope ? scopeOf(scope.host) : null) {
    scopes.push(scope);
  }
  if (scopes.length === 0) {
    scopes.push(el.ownerDocument);
  }
  const doc = scopes[scopes.length - 1] as Document;

  // Each event is answered once, however many scopes hear it.
  const answered = new WeakSet<Event>();
  const undecided = new WeakSet<Event>();
  // One timer for each event left to a closed root, until it has run.
  const pending = new Set<ReturnType<typeof setTimeout>>();
  const answer = (event: Event, outside: boolean): void => {
    if (answered.has(event)) {
      return;
    }
    answered.add(event);
    if (outside) {
      onOutside(event);
    }
  };

  const listeners = scopes.map((scope, index) => {
    // The closed roots between this scope and `el`: from here, an event from inside one looks like an event at its host.
    const closed = scopes.slice(0, index).filter((inner): inner is ShadowRoot => "host" in inner && inner.mode === "closed");
    const listener = (event: Event): void => {
      if (answered.has(event)) {
        return;
      }
      if (eventBeganIn(event, el)) {
        answer(event, false);
        return;
      }
      const path = event.composedPath();
      if (!closed.some((inner) => path.includes(inner.host))) {
        answer(event, true);
      } else if (!undecided.has(event)) {
        // It may have come from inside that root. The root's own listener
        // hears the event next, if so, and sees its whole path.
        undecided.add(event);
        // But the event may never get that far: a handler on the way can
        // stop it. A timer runs only after the event has been delivered,
        // stopped or not, so it is the one place that is sure to be
        // reached. An event nobody has answered for by then did not reach
        // `el`.
        const timer = setTimeout(() => {
          pending.delete(timer);
          answer(event, true);
        }, 0);
        pending.add(timer);
      }
    };
    scope.addEventListener(type, listener, true);
    return { scope, listener };
  });
  // An event still undecided on its way back up was a press on a closed
  // root's host itself, which no scope further in ever heard. Answered here
  // it is answered at once, where nothing stops the event on its way up.
  const settle = (event: Event): void => {
    if (undecided.has(event)) {
      answer(event, true);
    }
  };
  doc.addEventListener(type, settle);

  return () => {
    for (const { scope, listener } of listeners) {
      scope.removeEventListener(type, listener, true);
    }
    doc.removeEventListener(type, settle);
    for (const timer of pending) {
      clearTimeout(timer);
    }
    pending.clear();
  };
}
