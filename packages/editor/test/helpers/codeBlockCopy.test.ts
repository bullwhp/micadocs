// SPDX-License-Identifier: MIT
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { browserHost } from "../../src/browserHost.js";
import { COPY_FEEDBACK_MS, createCodeCopyButton, runCodeCopy } from "../../src/helpers/codeBlockCopy.js";
import type { EditorHost } from "../../src/host.js";
import { defaultIcons } from "../../src/icons.js";

// The test page has no clipboard, so each test installs its own. What is under
// test is what the button shows once that write settles.
function stubClipboard(writeText: (text: string) => Promise<void>) {
  Object.defineProperty(navigator, "clipboard", { value: { writeText: vi.fn(writeText) }, configurable: true });
  return navigator.clipboard.writeText as ReturnType<typeof vi.fn>;
}

const ok = () => stubClipboard(() => Promise.resolve());

const refused = () => stubClipboard(() => Promise.reject(new Error("NotAllowedError")));
beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("createCodeCopyButton", () => {
  it("is a real button with the copy affordance, its tooltip text and an accessible name", () => {
    const button = createCodeCopyButton(browserHost, "code-copy", () => "x");
    expect(button.tagName).toBe("BUTTON");
    expect(button.type).toBe("button");
    expect(button.className).toBe("code-copy");
    expect(button.dataset.state).toBe("idle");
    expect(button.dataset.tooltip).toBe("Copy");
    expect(button.getAttribute("aria-label")).toBe("Copy code");
  });

  it("carries all three glyphs at once, prefixed for the calling renderer, so a change of state rebuilds nothing", () => {
    const svg = createCodeCopyButton(browserHost, "cm-code-copy", () => "x").querySelector("svg");
    expect(svg?.getAttribute("aria-hidden")).toBe("true");
    expect(Array.from(svg?.querySelectorAll("path") ?? []).map((path) => path.getAttribute("class"))).toEqual([
      "cm-code-copy-glyph-copy",
      "cm-code-copy-glyph-done",
      "cm-code-copy-glyph-fail",
    ]);
  });

  it("is inert to the editing surface it may be embedded in", () => {
    const button = createCodeCopyButton(browserHost, "cm-code-copy", () => "x");
    expect(button.getAttribute("contenteditable")).toBe("false");
    const mousedown = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    button.dispatchEvent(mousedown);
    expect(mousedown.defaultPrevented).toBe(true);
  });

  it("resolves the code on each click rather than capturing it when built", async () => {
    const writeText = ok();
    let code = "first";
    const button = createCodeCopyButton(browserHost, "code-copy", () => code);
    button.click();
    await vi.runOnlyPendingTimersAsync();
    code = "second";
    button.click();
    await vi.runOnlyPendingTimersAsync();
    expect(writeText.mock.calls).toEqual([["first"], ["second"]]);
  });

  it("hands the button itself to the code source, which is how an editor widget finds its own block", () => {
    const getCode = vi.fn(() => "x");
    const button = createCodeCopyButton(browserHost, "cm-code-copy", getCode);
    button.click();
    expect(getCode).toHaveBeenCalledWith(button);
  });
});

describe("createCodeCopyButton: link kinds", () => {
  it("a code-block link reuses the copy button’s styling, one slot over, with a link glyph and its own words", () => {
    const button = createCodeCopyButton(browserHost, "code-copy", () => "x", "code-link");
    expect(button.className).toBe("code-copy code-copy-link");
    expect(button.dataset.tooltip).toBe("Copy link");
    expect(button.getAttribute("aria-label")).toBe("Copy link to this code block");
    expect(button.querySelector(".code-copy-glyph-copy")?.getAttribute("d")).not.toBe(
      createCodeCopyButton(browserHost, "code-copy", () => "x")
        .querySelector(".code-copy-glyph-copy")
        ?.getAttribute("d"),
    );
  });

  it("a section link confirms like any copy, and never claims a refused write", async () => {
    refused();
    const button = createCodeCopyButton(browserHost, "heading-link", () => "https://docs.example/notes/launch#b", "section-link");
    expect(button.getAttribute("aria-label")).toBe("Copy link to this section");
    await runCodeCopy(browserHost, button, () => "https://docs.example/notes/launch#b");
    expect(button.dataset.state).toBe("failed");
    expect(button.getAttribute("aria-label")).toBe("Couldn't copy link");
    ok();
    await runCodeCopy(browserHost, button, () => "https://docs.example/notes/launch#b");
    expect(button.dataset.tooltip).toBe("Link copied");
    vi.advanceTimersByTime(COPY_FEEDBACK_MS);
    expect(button.dataset.tooltip).toBe("Copy link to section");
  });
});

describe("runCodeCopy", () => {
  it("writes the code and confirms it", async () => {
    const writeText = ok();
    const button = createCodeCopyButton(browserHost, "code-copy", () => "npm run dev\n");
    await runCodeCopy(browserHost, button, () => "npm run dev\n");
    expect(writeText).toHaveBeenCalledWith("npm run dev\n");
    expect(button.dataset.state).toBe("copied");
    expect(button.dataset.tooltip).toBe("Copied");
    expect(button.getAttribute("aria-label")).toBe("Code copied");
  });

  it("reverts to the copy icon after exactly the feedback window", async () => {
    ok();
    const button = createCodeCopyButton(browserHost, "code-copy", () => "x");
    await runCodeCopy(browserHost, button, () => "x");
    vi.advanceTimersByTime(COPY_FEEDBACK_MS - 1);
    expect(button.dataset.state).toBe("copied");
    vi.advanceTimersByTime(1);
    expect(button.dataset.state).toBe("idle");
    expect(button.dataset.tooltip).toBe("Copy");
    expect(button.getAttribute("aria-label")).toBe("Copy code");
  });

  it("a second copy restarts the window instead of inheriting the first one", async () => {
    ok();
    const button = createCodeCopyButton(browserHost, "code-copy", () => "x");
    await runCodeCopy(browserHost, button, () => "x");
    vi.advanceTimersByTime(2000);
    await runCodeCopy(browserHost, button, () => "x");
    vi.advanceTimersByTime(2000);
    expect(button.dataset.state).toBe("copied");
    vi.advanceTimersByTime(1000);
    expect(button.dataset.state).toBe("idle");
  });

  it("never shows a checkmark for a write that was refused", async () => {
    refused();
    const button = createCodeCopyButton(browserHost, "code-copy", () => "x");
    await runCodeCopy(browserHost, button, () => "x");
    expect(button.dataset.state).toBe("failed");
    expect(button.dataset.tooltip).toBe("Couldn't copy");
    expect(button.getAttribute("aria-label")).toBe("Couldn't copy code");
    vi.advanceTimersByTime(COPY_FEEDBACK_MS);
    expect(button.dataset.state).toBe("idle");
  });

  it("writes nothing at all for an empty block", async () => {
    const writeText = ok();
    const button = createCodeCopyButton(browserHost, "code-copy", () => "");
    await runCodeCopy(browserHost, button, () => "");
    await runCodeCopy(browserHost, button, () => null);
    expect(writeText).not.toHaveBeenCalled();
    expect(button.dataset.state).toBe("idle");
  });
});

describe("the host", () => {
  const hostWith = (writeClipboard: EditorHost["writeClipboard"], icons?: EditorHost["icons"]) => ({ writeClipboard, icons });

  it("copies through the host it was given, not the page's clipboard", async () => {
    const pageClipboard = ok();
    const writeClipboard = vi.fn().mockResolvedValue(true);
    const button = createCodeCopyButton(hostWith(writeClipboard), "code-copy", () => "x");
    button.click();
    await vi.runOnlyPendingTimersAsync();
    expect(writeClipboard).toHaveBeenCalledWith("x");
    expect(pageClipboard).not.toHaveBeenCalled();
  });

  it("shows the failed state when the host says nothing was written", async () => {
    const host = hostWith(() => Promise.resolve(false));
    const button = createCodeCopyButton(host, "code-copy", () => "x");
    await runCodeCopy(host, button, () => "x");
    expect(button.dataset.state).toBe("failed");
  });

  it("shows the failed state, and does not throw, when the host's write fails", async () => {
    const host = hostWith(() => Promise.reject(new Error("refused")));
    const button = createCodeCopyButton(host, "code-copy", () => "x");
    await expect(runCodeCopy(host, button, () => "x")).resolves.toBeUndefined();
    expect(button.dataset.state).toBe("failed");
  });

  it("draws the host's icons where it gives them, and the package's own elsewhere", () => {
    const host = hostWith(() => Promise.resolve(true), { copy: "M0 0h24v24H0z" });
    const paths = Array.from(createCodeCopyButton(host, "code-copy", () => "x").querySelectorAll("path")).map((path) => path.getAttribute("d"));
    expect(paths).toEqual(["M0 0h24v24H0z", defaultIcons.done, defaultIcons.failed]);
  });
});
