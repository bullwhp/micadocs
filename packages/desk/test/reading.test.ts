// SPDX-License-Identifier: MIT
// @vitest-environment jsdom
import type { LinkRef, LinkResolution } from "@micadocs/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ReadingView, type ReadingContext } from "../src/app/reading.js";

const views: ReadingView[] = [];

afterEach(() => {
  for (const v of views.splice(0)) v.dispose();
  document.body.replaceChildren();
});

interface Made {
  view: ReadingView;
  root: HTMLElement;
  openLink: ReturnType<typeof vi.fn>;
  openDocument: ReturnType<typeof vi.fn>;
}

function make(md: string, host: Partial<ReadingContext["host"]> = {}): Made {
  const openLink = vi.fn();
  const openDocument = vi.fn();
  const view = new ReadingView({ host: { openLink, ...host }, openDocument });
  views.push(view);
  document.body.append(view.root);
  view.show(md);
  return { view, root: view.root, openLink, openDocument };
}

/** Click an element as a person does. Returns whether the browser would still follow it. */
function click(el: Element): boolean {
  return el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
}

describe("reading view: untrusted documents", () => {
  it("never creates a script, a frame, an image or a handler from raw HTML", () => {
    const { root } = make(
      [
        'Hi <img src=x onerror="window.__ran = 1"> there',
        "",
        "<script>window.__ran = 2</script>",
        "",
        '<iframe src="https://example.invalid"></iframe>',
        "",
        '<div onclick="window.__ran = 3" style="position:fixed;background:url(https://example.invalid/x)">box</div>',
        "",
        '<svg><script>window.__ran = 4</script></svg> <style>body{display:none}</style> <a href="javascript:window.__ran=5">go</a>',
        "",
      ].join("\n"),
    );
    expect(root.querySelector("script, iframe, img, svg, style, object, embed, form, link, meta, base")).toBeNull();
    for (const el of root.querySelectorAll("*")) {
      for (const attr of el.getAttributeNames()) {
        expect(attr.startsWith("on"), attr).toBe(false);
        expect(el.getAttribute(attr)).not.toMatch(/javascript:|example\.invalid/i);
      }
    }
    expect(root.textContent).toContain("box");
    expect((window as unknown as { __ran?: number }).__ran).toBeUndefined();
  });

  it("leaves out HTML comments and markers", () => {
    const { root } = make("The launch moves to &#8288;<!--mica:c:q7Lw2RtY9pXa-->May<!--/mica:c:q7Lw2RtY9pXa-->.\n\n<!-- a note -->\n");
    expect(root.textContent?.trim()).toBe("The launch moves to May.");
  });

  it("opens a web link through the host, after the navigation policy, and never lets the browser follow it", () => {
    const { root, openLink } = make("[site](https://example.com/a) and [plain](http://example.com)");
    const [site, plain] = [...root.querySelectorAll("a")];
    expect(site?.getAttribute("href")).toBe("https://example.com/a");
    expect(site?.getAttribute("target")).toBe("_blank");
    expect(site?.getAttribute("rel")).toBe("noopener noreferrer");
    expect(click(site!)).toBe(false);
    expect(openLink).toHaveBeenLastCalledWith("https://example.com/a");
    expect(click(plain!)).toBe(false);
    expect(openLink).toHaveBeenLastCalledWith("http://example.com/");
  });

  it("never links or opens a script, data or file address", () => {
    const { root, openLink } = make("[x](javascript:alert(1)) [y](data:text/html,hi) [z](vbscript:x) [f](file:///etc/passwd) [t](java\tscript:alert(1))");
    for (const a of root.querySelectorAll("a")) {
      expect(a.getAttribute("href")).toBe("#");
      expect(click(a)).toBe(false);
    }
    expect(openLink).not.toHaveBeenCalled();
    expect(root.textContent).toContain("x");
  });

  it("opens a document of the folder in the app, at the section the link names", () => {
    const answers = new Map<string, LinkResolution>([
      ["../plans/Q1.md#goals", { status: "resolved", docId: "plans/Q1.md", fragment: "goals" }],
      ["[[Budget]]", { status: "resolved", docId: "Budget.md", fragment: null }],
    ]);
    const { root, openDocument, openLink } = make("[plan](../plans/Q1.md#goals) and [[Budget]]", { links: (link: LinkRef) => (link.key === null ? null : answers.get(link.key)) });
    const [plan, budget] = [...root.querySelectorAll("a.doc-chip-reading")];
    expect(plan?.getAttribute("href")).toBe("#");
    expect(click(plan!)).toBe(false);
    expect(openDocument).toHaveBeenLastCalledWith("plans/Q1.md", "goals");
    click(budget!);
    expect(openDocument).toHaveBeenLastCalledWith("Budget.md", null);
    expect(openLink).not.toHaveBeenCalled();
  });

  it("does not link what the folder cannot answer: a broken or outside path, or a host's own id", () => {
    const { root } = make("[gone](Gone.md) [up](../../../etc/passwd.md) [host](mica://doc/abc)", {
      links: (link: LinkRef) => ({ status: link.key === "Gone.md" ? "broken" : "outside" }),
    });
    expect(root.querySelector("a")).toBeNull();
    expect(root.querySelectorAll(".link-unresolved").length).toBe(3);
  });

  it("shows an image only when the host answers for it, and never from the address as written", () => {
    const asked: string[] = [];
    const { root } = make("![chart](img/a.png) ![remote](https://example.com/b.png) ![data](data:image/png;base64,AA==) ![late](img/late.png)", {
      images: (src: string) => {
        asked.push(src);
        return src === "img/a.png" ? "blob:local-a" : null;
      },
    });
    const imgs = [...root.querySelectorAll("img")];
    expect(imgs.map((i) => i.getAttribute("src"))).toEqual(["blob:local-a"]);
    expect(imgs[0]?.getAttribute("referrerpolicy")).toBe("no-referrer");
    expect(asked).toContain("https://example.com/b.png");
    expect(root.textContent).toContain("remote");
    expect(root.textContent).toContain("late");
  });

  it("refuses an image address a host must not give", () => {
    const { root } = make("![a](a.png) ![b](b.png)", { images: (src: string) => (src === "a.png" ? "javascript:alert(1)" : "data:image/svg+xml,<svg onload=alert(1)>") });
    expect(root.querySelector("img")).toBeNull();
  });
});

describe("reading view: what is drawn", () => {
  it("draws tables, task boxes, strikethrough and callouts", () => {
    const { root } = make("# Title\n\n| a | b |\n|:-:|--:|\n| 1 | 2 |\n\n- [x] done\n- [ ] todo\n\n~~old~~\n\n> [!WARNING]\n> Careful\n");
    expect(root.classList.contains("mica-reading-view")).toBe(true);
    expect(root.querySelector("h1")?.textContent).toBe("Title");
    expect(root.querySelector("h1")?.id).toBe("");
    expect(root.querySelector("th")?.className).toBe("align-center");
    const boxes = [...root.querySelectorAll<HTMLInputElement>("input[type=checkbox]")];
    expect(boxes.map((b) => [b.checked, b.disabled])).toEqual([
      [true, true],
      [false, true],
    ]);
    expect(root.querySelector("del, s")?.textContent).toBe("old");
    expect(root.querySelector("blockquote.md-alert.md-alert-warning")?.textContent).toContain("Careful");
  });

  it("typesets math, and keeps a price as text", async () => {
    const { root } = make("Euler: $e^{i\\pi} + 1 = 0$.\n\nIt costs $5 and $10.\n\n$$\nx^2\n$$\n");
    expect(root.querySelectorAll(".md-math[data-math]").length).toBe(2);
    await vi.waitFor(() => expect(root.querySelectorAll(".md-math .katex").length).toBe(2), { timeout: 10_000 });
    expect(root.textContent).toContain("It costs $5 and $10.");
    // Typeset math is rebuilt from closed lists: nothing in it can run or load.
    expect(root.querySelector(".md-math script, .md-math a, .md-math img")).toBeNull();
  });

  it("hands diagram, chart and wireframe fences to the drawing package, source kept as text", () => {
    const { root } = make("```mermaid\nflowchart LR\n  A --> B\n```\n\n```vega-lite\n{}\n```\n\n```wirelith\nscreen \"Home\"\n```\n\n```js\nlet a = '<b>';\n```\n");
    expect([...root.querySelectorAll("pre[data-diagram]")].map((p) => p.getAttribute("data-diagram"))).toEqual(["mermaid", "vega-lite", "wirelith"]);
    expect(root.querySelector("pre:not([data-diagram]) code")?.textContent).toBe("let a = '<b>';");
    expect(root.querySelector("b")).toBeNull();
  });

  it("shows the document's recipe as its card, and says a second block does not run", () => {
    const recipe = (text: string): string => `\`\`\`mica-recipe\nevery: fri\nby: 16:00\nchanges: suggest\n---\n${text}\n\`\`\`\n`;
    const { root } = make(`# Weekly\n\n${recipe("Summarise <b>what</b> changed.")}\n${recipe("A second one.")}`);
    const cards = root.querySelectorAll(".mica-recipe-card");
    expect(cards.length).toBe(1);
    expect(cards[0]?.textContent).toContain("Every Friday, ready by 4:00 pm UTC");
    expect(cards[0]?.textContent).toContain("Summarise <b>what</b> changed.");
    expect(cards[0]?.querySelector("b")).toBeNull();
    // The card is read-only here: approving is the Recipe panel's.
    expect([...(cards[0]?.querySelectorAll("button") ?? [])].map((b) => b.textContent)).not.toContain("Approve");
    // The card sits in the first fence's own block, in front of its code; the second keeps its code and gets a note.
    const fences = [...root.querySelectorAll("pre[data-recipe]")];
    expect(fences.map((pre) => [pre.classList.contains("recipe-block"), pre.firstElementChild === cards[0]])).toEqual([
      [true, true],
      [false, false],
    ]);
    expect(fences[1]?.nextElementSibling?.className).toBe("mica-recipe-extra reading-recipe-extra");
    expect(root.querySelector(".mica-recipe-extra")?.textContent).toBe("Only the first recipe in a document runs. This one is plain text.");
  });

  it("says why a recipe block that does not follow the format cannot run", () => {
    const { root } = make("```mica-recipe\nevery: someday\n---\nDo things.\n```\n");
    expect(root.querySelector(".mica-recipe-card")?.textContent).toContain("This recipe can’t run yet");
  });

  it("follows a link to a section of the same document by scrolling to it", () => {
    const { root, view, openLink, openDocument } = make("# One\n\n[down](#second-part)\n\ntext\n\n## Second part\n\nmore\n");
    const target = root.querySelector("h2") as HTMLElement;
    target.scrollIntoView = vi.fn();
    const a = root.querySelector("a") as HTMLAnchorElement;
    expect(a.getAttribute("href")).toBe("#second-part");
    expect(click(a)).toBe(false);
    expect(target.scrollIntoView).toHaveBeenCalledTimes(1);
    expect(view.goTo("second-part")).toBe(true);
    expect(view.goTo("nowhere")).toBe(false);
    expect(openLink).not.toHaveBeenCalled();
    expect(openDocument).not.toHaveBeenCalled();
  });

  it("renders again from new text, replacing what was shown", () => {
    const { root, view } = make("# First\n");
    view.show("# Second\n\nBody.\n");
    expect(root.querySelectorAll("h1").length).toBe(1);
    expect(root.querySelector("h1")?.textContent).toBe("Second");
  });
});
