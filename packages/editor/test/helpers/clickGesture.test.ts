// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";
import { isMacContextClick, isMacPlatform } from "../../src/helpers/clickGesture.js";

describe("isMacPlatform", () => {
  it.each(["MacIntel", "iPhone", "iPad", "iPod"])("is true for %s", (platform) => {
    expect(isMacPlatform(platform)).toBe(true);
  });

  it.each(["Win32", "Linux x86_64", ""])("is false for %j", (platform) => {
    expect(isMacPlatform(platform)).toBe(false);
  });
});

describe("isMacContextClick", () => {
  it("is a primary-button Ctrl-click on a Mac", () => {
    expect(isMacContextClick({ button: 0, ctrlKey: true }, true)).toBe(true);
  });

  it("is not a Ctrl-click elsewhere, where Ctrl asks for a new tab", () => {
    expect(isMacContextClick({ button: 0, ctrlKey: true }, false)).toBe(false);
  });

  it("is not a plain click or a non-primary button on a Mac", () => {
    expect(isMacContextClick({ button: 0, ctrlKey: false }, true)).toBe(false);
    expect(isMacContextClick({ button: 1, ctrlKey: true }, true)).toBe(false);
  });
});
