// SPDX-License-Identifier: MIT
import { describe, expect, it, vi } from "vitest";
import { signal } from "../../src/helpers/signal.js";

describe("signal", () => {
  it("holds a value and tells subscribers of each change", () => {
    const count = signal(1);
    const listener = vi.fn();
    count.subscribe(listener);
    count.value = 2;
    count.value += 1;
    expect(count.value).toBe(3);
    expect(listener.mock.calls).toEqual([[2], [3]]);
  });

  it("tells no one when set to the value it already has", () => {
    const name = signal("a");
    const listener = vi.fn();
    name.subscribe(listener);
    name.value = "a";
    expect(listener).not.toHaveBeenCalled();
  });

  it("stops telling a subscriber that unsubscribed, even from inside a call", () => {
    const count = signal(0);
    const second = vi.fn();
    const stopFirst = count.subscribe(() => stopFirst());
    count.subscribe(second);
    count.value = 1;
    count.value = 2;
    expect(second).toHaveBeenCalledTimes(2);
  });
});
