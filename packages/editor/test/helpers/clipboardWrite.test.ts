// SPDX-License-Identifier: MIT
// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { writeToClipboard } from "../../src/helpers/clipboardWrite.js";
import { at, must } from "../support/at.js";

// The test page has no clipboard and no ClipboardItem, so each test installs its own pair.
function stubClipboard(clipboard: { write?: unknown; writeText?: unknown }) {
  Object.defineProperty(navigator, "clipboard", { value: clipboard, configurable: true });
}

class FakeClipboardItem {
  readonly items: Record<string, Blob>;
  constructor(items: Record<string, Blob>) {
    this.items = items;
  }
}

function stubClipboardItem(available: boolean) {
  vi.stubGlobal("ClipboardItem", available ? FakeClipboardItem : undefined);
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("writeToClipboard", () => {
  it("writes both forms through ClipboardItem when html is given", async () => {
    const write = vi.fn().mockResolvedValue(undefined);
    const writeText = vi.fn().mockResolvedValue(undefined);
    stubClipboard({ write, writeText });
    stubClipboardItem(true);
    await expect(writeToClipboard("**hi**", "<p><strong>hi</strong></p>")).resolves.toBe(true);
    expect(write).toHaveBeenCalledTimes(1);
    const [items] = write.mock.calls[0] as [FakeClipboardItem[]];
    const item = at(items, 0);
    expect(Object.keys(item.items)).toEqual(["text/plain", "text/html"]);
    expect(await must(item.items["text/plain"], "text/plain blob").text()).toBe("**hi**");
    expect(await must(item.items["text/html"], "text/html blob").text()).toBe("<p><strong>hi</strong></p>");
    expect(writeText).not.toHaveBeenCalled();
  });

  it("writes plain text only when no html is given, even where ClipboardItem exists", async () => {
    const write = vi.fn().mockResolvedValue(undefined);
    const writeText = vi.fn().mockResolvedValue(undefined);
    stubClipboard({ write, writeText });
    stubClipboardItem(true);
    await expect(writeToClipboard("just text")).resolves.toBe(true);
    expect(write).not.toHaveBeenCalled();
    expect(writeText).toHaveBeenCalledWith("just text");
  });

  it("falls back to writeText when ClipboardItem is unavailable", async () => {
    const write = vi.fn().mockResolvedValue(undefined);
    const writeText = vi.fn().mockResolvedValue(undefined);
    stubClipboard({ write, writeText });
    stubClipboardItem(false);
    await expect(writeToClipboard("**hi**", "<b>hi</b>")).resolves.toBe(true);
    expect(write).not.toHaveBeenCalled();
    expect(writeText).toHaveBeenCalledWith("**hi**");
  });

  it("falls back to writeText when the rich write is refused", async () => {
    const write = vi.fn().mockRejectedValue(new Error("NotAllowedError"));
    const writeText = vi.fn().mockResolvedValue(undefined);
    stubClipboard({ write, writeText });
    stubClipboardItem(true);
    await expect(writeToClipboard("**hi**", "<b>hi</b>")).resolves.toBe(true);
    expect(writeText).toHaveBeenCalledWith("**hi**");
  });

  it("returns false, and never throws, when both writes are refused", async () => {
    stubClipboard({
      write: vi.fn().mockRejectedValue(new Error("NotAllowedError")),
      writeText: vi.fn().mockRejectedValue(new Error("NotAllowedError")),
    });
    stubClipboardItem(true);
    await expect(writeToClipboard("**hi**", "<b>hi</b>")).resolves.toBe(false);
  });
});
