// SPDX-License-Identifier: MIT
/**
 * A value that can be watched: read `value`, set it, and `subscribe` to hear
 * of each change. It stands in for a UI framework's reactive reference, so
 * the package needs no framework and a host can connect it to its own.
 */

export interface ReadonlySignal<T> {
  readonly value: T;
  /**
   * Call `listener` with the new value after each change. Returns a function
   * that stops the calls.
   */
  subscribe(listener: (value: T) => void): () => void;
}

export interface Signal<T> extends ReadonlySignal<T> {
  value: T;
}

/** A signal that starts at `initial`. Setting it to the value it already has tells no one. */
export function signal<T>(initial: T): Signal<T> {
  let current = initial;
  const listeners = new Set<(value: T) => void>();
  return {
    get value() {
      return current;
    },
    set value(next: T) {
      if (Object.is(next, current)) {
        return;
      }
      current = next;
      for (const listener of [...listeners]) {
        listener(next);
      }
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
