// SPDX-License-Identifier: MIT
// @vitest-environment jsdom
/** The flash over a range: it is marked, the mark is taken away after a while, and no timer outlives the editor. */
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FLASH_DURATION_MS, flashField, flashRange } from "../../src/extensions/flash.js";
import "../support/layout.js";

const views: EditorView[] = [];

function mount(extensions = [flashField]): EditorView {
  const parent = document.createElement("div");
  document.body.appendChild(parent);
  const view = new EditorView({ parent, state: EditorState.create({ doc: "One line of text.", extensions }) });
  views.push(view);
  return view;
}

/**
 * The flash timers still waiting: those started for the flash's length and
 * not cleared since. The editor runs timers of its own, which this leaves out.
 */
let waiting: () => number;

beforeEach(() => {
  vi.useFakeTimers();
  const started = vi.spyOn(globalThis, "setTimeout");
  const cleared = vi.spyOn(globalThis, "clearTimeout");
  waiting = () => {
    const done = new Set(cleared.mock.calls.map(([id]) => id));
    return started.mock.results.filter((result, index) => started.mock.calls[index]?.[1] === FLASH_DURATION_MS && !done.has(result.value as never)).length;
  };
});

afterEach(() => {
  for (const view of views.splice(0)) {
    view.destroy();
    view.dom.parentElement?.remove();
  }
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("flashRange", () => {
  it("marks the range and takes the mark away after the flash", () => {
    const view = mount();
    flashRange(view, 4, 8);
    expect(view.contentDOM.querySelector(".cm-live-flash")?.textContent).toBe("line");
    vi.advanceTimersByTime(FLASH_DURATION_MS);
    expect(view.contentDOM.querySelector(".cm-live-flash")).toBeNull();
  });

  it("a second flash replaces the first one's timer", () => {
    const view = mount();
    flashRange(view, 0, 3);
    vi.advanceTimersByTime(FLASH_DURATION_MS - 100);
    flashRange(view, 4, 8);
    expect(waiting()).toBe(1);
    vi.advanceTimersByTime(200);
    expect(view.contentDOM.querySelector(".cm-live-flash")?.textContent).toBe("line");
  });

  it("leaves no timer behind when the editor is destroyed during a flash", () => {
    const view = mount();
    flashRange(view, 4, 8);
    expect(waiting()).toBe(1);
    const dispatch = vi.spyOn(view, "dispatch");
    views.splice(views.indexOf(view), 1);
    view.destroy();
    view.dom.parentElement?.remove();
    expect(waiting()).toBe(0);
    vi.advanceTimersByTime(FLASH_DURATION_MS);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("does nothing, and starts no timer, in an editor without the field", () => {
    const view = mount([]);
    flashRange(view, 4, 8);
    expect(view.contentDOM.querySelector(".cm-live-flash")).toBeNull();
    expect(waiting()).toBe(0);
  });
});
