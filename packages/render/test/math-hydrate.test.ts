// SPDX-License-Identifier: MIT
// @vitest-environment jsdom
/**
 * Drawing math placeholders: Copy gives back LaTeX however the selection
 * falls, markers inside math never reach the typesetter, and the lazy
 * observer lets go of expressions a later render replaced.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  LAZY_MATH_THRESHOLD,
  anchorPlaceholder,
  drawMathIn,
  hydrateMathIn,
  installMathCopy,
  loadKatex,
  mathSourceOf,
  prepareMathIn,
  renderMarkdown,
  renderMarkdownToHtml,
  splitMathMarkers,
  splitMathPlaceholders,
} from "../src/index.js";

beforeAll(async () => {
  await loadKatex();
});

afterEach(() => {
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

async function mount(markdown: string): Promise<HTMLElement> {
  const root = document.createElement("div");
  root.innerHTML = renderMarkdownToHtml(markdown, { math: true });
  document.body.appendChild(root);
  await hydrateMathIn(root);
  installMathCopy(root);
  return root;
}

function copy(root: HTMLElement, range: Range): { text: string; prevented: boolean } {
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  const data = new Map<string, string>();
  const event = new Event("copy", { bubbles: true, cancelable: true }) as ClipboardEvent;
  Object.defineProperty(event, "clipboardData", {
    value: { setData: (k: string, v: string) => data.set(k, v), getData: (k: string) => data.get(k) ?? "" },
  });
  root.dispatchEvent(event);
  return { text: data.get("text/plain") ?? "", prevented: event.defaultPrevented };
}

describe("drawing", () => {
  it("draws inline, display and fenced math, and keeps what was written for Copy", async () => {
    const root = await mount("Inline $x^2$.\n\n$$\ny = 1\n$$\n\n```math\nz = 2\n```\n");
    const drawn = Array.from(root.querySelectorAll<HTMLElement>(".md-math[data-math-drawn]"));
    expect(drawn.map((el) => el.dataset.math)).toEqual(["inline", "display", "fence"]);
    for (const el of drawn) {
      expect(el.querySelector(".katex")).not.toBeNull();
    }
    expect(mathSourceOf(drawn[0]!)).toBe("$x^2$");
    expect(mathSourceOf(drawn[2]!)).toBe("$$\nz = 2\n$$");
  });

  it("shows an error as the source with a message, never as markup", async () => {
    const root = await mount("Bad $\\frac{a}{$ here.\n\n$$\n\\frac{<img src=x onerror=alert(1)>}{\n$$\n");
    const [inline, block] = Array.from(root.querySelectorAll<HTMLElement>(".md-math"));
    expect(inline!.classList.contains("md-math-error")).toBe(true);
    expect(inline!.textContent).toBe("$\\frac{a}{$");
    expect(inline!.getAttribute("title")).toBeTruthy();
    expect(block!.classList.contains("md-math-error")).toBe(true);
    expect(block!.querySelector(".md-math-source")!.textContent).toContain("<img src=x onerror=alert(1)>");
    expect(block!.querySelector(".md-math-message")!.textContent).toBeTruthy();
    expect(root.querySelector("img")).toBeNull();
  });

  it("shows a failed inline expression as text even when its source could open a tag", async () => {
    // No closing angle bracket follows, so this is math, and its source holds the start of a tag.
    const root = await mount("Bad $x<b onmouseover=alert(1) \\frac{$ here");
    const inline = root.querySelector<HTMLElement>(".md-math")!;
    expect(inline.classList.contains("md-math-error")).toBe(true);
    expect(inline.textContent).toBe("$x<b onmouseover=alert(1) \\frac{$");
    expect(inline.children).toHaveLength(0);
    expect(root.querySelector("b, [onmouseover]")).toBeNull();
  });

  it("leaves math as its source when the render did not mark it", () => {
    expect(renderMarkdownToHtml("An $x_1$ and $y_2$.")).toBe("<p>An $x_1$ and $y_2$.</p>");
    expect(renderMarkdownToHtml("An $x_1$.", { math: true })).toBe('<p>An <span class="md-math" data-math="inline">$x_1$</span>.</p>');
  });
});

describe("markers inside math", () => {
  const T = "abcdefghij";
  const KEY = "fedcba9876543210fedcba9876543210";

  it("are taken apart: comments lifted out, a suggestion as the expression before and after", () => {
    const source = `a<!--mica:c:${T}-->b<!--/mica:c:${T}--> <!--mica:s-:${T}0-->x<!--/mica:s:${T}0--><!--mica:s+:${T}0-->y<!--/mica:s:${T}0-->`;
    expect(splitMathMarkers(source)).toEqual({ plain: "ab xy", before: "ab x", after: "ab y", comments: [T], suggestions: [`${T}0`] });
    const placeholders =
      `a${anchorPlaceholder(KEY, "c", "open", T)}b${anchorPlaceholder(KEY, "c", "close", T)} ` +
      `${anchorPlaceholder(KEY, "s-", "open", `${T}0`)}x${anchorPlaceholder(KEY, "s-", "close", `${T}0`)}` +
      `${anchorPlaceholder(KEY, "s+", "open", `${T}0`)}y${anchorPlaceholder(KEY, "s+", "close", `${T}0`)}`;
    expect(splitMathPlaceholders(placeholders, KEY)).toEqual({ plain: "ab xy", before: "ab x", after: "ab y", comments: [T], suggestions: [`${T}0`] });
  });

  it("takes apart only the placeholders written with the render's own key", () => {
    const other = "0".repeat(32);
    const source = `a${anchorPlaceholder(other, "c", "open", T)}b${anchorPlaceholder(KEY, "s-", "open", `${T}0`)}x${anchorPlaceholder(KEY, "s-", "close", `${T}0`)}`;
    const parts = splitMathPlaceholders(source, KEY);
    expect(parts.comments).toEqual([]);
    expect(parts.suggestions).toEqual([`${T}0`]);
    expect(parts.after).toBe(`a${anchorPlaceholder(other, "c", "open", T)}b`);
    expect(() => splitMathPlaceholders(source, "not a key")).toThrow(TypeError);
  });

  it("removes a marker even when its partner is outside the expression", () => {
    expect(splitMathMarkers(`x<!--/mica:c:${T}--> + 1`).plain).toBe("x + 1");
    expect(splitMathMarkers(`&#8288;<!--mica:c:${T}-->x`).plain).toBe("x");
  });

  it("never reach the typesetter from a render that keeps placeholders", async () => {
    const markdown = `Rate $a<!--mica:c:${T}-->b<!--/mica:c:${T}-->$ and $<!--mica:s-:${T}0-->x<!--/mica:s:${T}0--><!--mica:s+:${T}0-->y<!--/mica:s:${T}0-->$.`;
    const root = document.createElement("div");
    const rendered = renderMarkdown(markdown, { math: true, markers: "placeholder" });
    const key = rendered.anchorKey!;
    root.innerHTML = rendered.html;
    document.body.appendChild(root);
    const ready = prepareMathIn(root, document, key);
    // One expression for the comment, two for the suggestion: before and after.
    expect(ready).toHaveLength(3);
    for (const el of ready) {
      expect(el.textContent).not.toContain("mica-anchor");
    }
    await drawMathIn(ready);
    expect(ready.map((el) => mathSourceOf(el))).toEqual(["$ab$", "$x$", "$y$"]);
    // The placeholders now sit around the math, for the host to turn into elements.
    expect(root.textContent).toContain(anchorPlaceholder(key, "c", "open", T));
    expect(root.textContent).toContain(anchorPlaceholder(key, "s+", "close", `${T}0`));
    for (const el of ready) {
      expect(el.querySelector(".katex")).not.toBeNull();
    }
  });
});

describe("Copy on drawn math", () => {
  it("a selection starting deep inside an expression and ending after it copies the whole source", async () => {
    const root = await mount("Rate $r = \\frac{a}{b}$ today, and $x^2$ too.");
    const first = root.querySelector(".md-math .katex-html")!;
    const inner = document.createTreeWalker(first, NodeFilter.SHOW_TEXT).nextNode()!;
    const range = document.createRange();
    range.setStart(inner, 0);
    const tail = Array.from(root.querySelector("p")!.childNodes).find((n) => n.nodeType === 3 && n.textContent!.includes("today"))!;
    range.setEnd(tail, tail.textContent!.indexOf("today") + 5);
    const { text, prevented } = copy(root, range);
    expect(text).toBe("$r = \\frac{a}{b}$ today");
    expect(prevented).toBe(true);
  });

  it("a selection spanning two expressions keeps both sources in order", async () => {
    const root = await mount("A $p$ and $q$ end.");
    const range = document.createRange();
    range.selectNodeContents(root.querySelector("p")!);
    expect(copy(root, range).text).toBe("A $p$ and $q$ end.");
  });

  it("a selection wholly inside one expression copies that expression", async () => {
    const root = await mount("A $\\frac{a}{b}$ end.");
    const range = document.createRange();
    range.selectNodeContents(root.querySelector(".md-math .katex-html")!);
    expect(copy(root, range).text).toBe("$\\frac{a}{b}$");
  });

  it("a selection with no math is left to the browser", async () => {
    const root = await mount("Plain words only.");
    const range = document.createRange();
    range.selectNodeContents(root.querySelector("p")!);
    expect(copy(root, range).prevented).toBe(false);
  });
});

describe("the lazy observer", () => {
  it("stops watching expressions a later render removed", async () => {
    const observed = new Set<Element>();
    class FakeObserver {
      observe(el: Element): void {
        observed.add(el);
      }
      unobserve(el: Element): void {
        observed.delete(el);
      }
      disconnect(): void {
        observed.clear();
      }
    }
    vi.stubGlobal("IntersectionObserver", FakeObserver);
    const many = Array.from({ length: LAZY_MATH_THRESHOLD + 5 }, (_, i) => `$y_{${i}} + 1$`).join(" ");
    const first = document.createElement("div");
    first.innerHTML = renderMarkdownToHtml(`Lazy: ${many}`, { math: true });
    document.body.appendChild(first);
    await drawMathIn(prepareMathIn(first));
    expect(observed.size).toBeGreaterThan(LAZY_MATH_THRESHOLD);
    // A later render replaces the tree: the old nodes never intersect again.
    first.remove();
    const second = document.createElement("div");
    second.innerHTML = renderMarkdownToHtml(`Lazy again: ${many.replaceAll("+ 1", "+ 2")}`, { math: true });
    document.body.appendChild(second);
    await drawMathIn(prepareMathIn(second));
    expect(Array.from(observed).every((el) => el.isConnected)).toBe(true);
  });
});
