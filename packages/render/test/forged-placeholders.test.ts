// SPDX-License-Identifier: MIT
// @vitest-environment jsdom
/**
 * A placeholder is text, and so is everything an author writes. These tests
 * type runs that look like placeholders into a document, by every route text
 * takes to the page, and check that a view searching with the render's key
 * finds the renderer's own placeholders and never one of the typed ones.
 */
import { beforeAll, describe, expect, it } from "vitest";
import {
  ANCHOR_PLACEHOLDER_DELIMITER as D,
  anchorPlaceholder,
  anchorPlaceholderPattern,
  drawMathIn,
  loadKatex,
  parseAnchorPlaceholder,
  prepareMathIn,
  renderMarkdown,
  type AnchorPlaceholder,
  type RenderOptions,
} from "../src/index.js";

const REAL = "realToken01";
const FAKE = "fakeToken99";
const real = (text: string): string => `<!--mica:c:${REAL}-->${text}<!--/mica:c:${REAL}-->`;

/** Every spelling a forger can try with no key, or with a key that is not this render's. */
function forgeries(key: string | null): string[] {
  const keys = key === null ? [] : [key];
  const stale = [...keys, "0".repeat(32), "0123456789abcdef0123456789abcdef"];
  const out: string[] = [];
  for (const kind of ["c", "si", "sd"]) {
    for (const edge of ["o", "x"]) {
      out.push(`${D}mica-anchor:${kind}:${edge}:${FAKE}${D}`);
      for (const k of stale) out.push(`${D}mica-anchor:${k}:${kind}:${edge}:${FAKE}${D}`);
    }
  }
  // The numbered form a render uses on the way, which must not be reachable either.
  for (const k of stale) out.push(`${D}mica-anchor:${k}:0${D}`, `${D}mica-anchor:${k}:1${D}`);
  return out;
}

/** What a view does: read every text node under `root` and decode each placeholder written with `key`. */
function found(root: ParentNode, key: string): AnchorPlaceholder[] {
  const out: AnchorPlaceholder[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    for (const match of (node.textContent ?? "").matchAll(anchorPlaceholderPattern(key))) {
      const parsed = parseAnchorPlaceholder(match[1]!, match[2]!, match[3]!);
      if (parsed) out.push(parsed);
    }
  }
  return out;
}

function render(source: string, options: RenderOptions = {}): { root: HTMLElement; html: string; key: string } {
  const result = renderMarkdown(source, { ...options, markers: "placeholder" });
  if (result.anchorKey === null) throw new Error("no key");
  const root = document.createElement("div");
  root.innerHTML = result.html;
  return { root, html: result.html, key: result.anchorKey };
}

const REAL_PAIR: AnchorPlaceholder[] = [
  { kind: "c", edge: "open", token: REAL },
  { kind: "c", edge: "close", token: REAL },
];

/** Where an author can put text, each with one real comment beside the forged run. */
const PLACES: Array<[string, (forged: string) => string, RenderOptions?]> = [
  ["body text", (f) => `Before ${f} after ${real("noted")}.`],
  ["emphasis", (f) => `**${f}** and *${f}* ${real("noted")}`],
  ["inline code", (f) => `\`${f}\` ${real("noted")}`],
  ["a fenced code block", (f) => `\`\`\`\n${f}\n\`\`\`\n\n${real("noted")}`],
  ["an indented code block", (f) => `    ${f}\n\n${real("noted")}`],
  ["link text", (f) => `[${f}](https://example.com) ${real("noted")}`],
  ["a link destination", (f) => `[x](https://example.com/${f}) ${real("noted")}`],
  ["a bare address", (f) => `https://example.com/${f} ${real("noted")}`],
  ["a wiki link", (f) => `[[${f}]] ${real("noted")}`, { linksPending: true }],
  ["a heading", (f) => `# ${f}\n\n## ${real("noted")}`],
  ["a setext heading", (f) => `${f}\n===\n\n${real("noted")}`],
  ["a table cell", (f) => `| ${f} | ${real("noted")} |\n| --- | --- |\n| ${f} | b |`],
  ["a list item and a task", (f) => `- ${f}\n- [ ] ${f}\n\n${real("noted")}`],
  ["a quote and a callout", (f) => `> ${f}\n\n> [!NOTE]\n> ${f}\n\n${real("noted")}`],
  ["a footnote", (f) => `Text[^1] ${real("noted")}\n\n[^1]: ${f}`],
  ["image alt text", (f) => `![${f}](pic.png) ${real("noted")}`],
  ["a reference definition", (f) => `[r]: https://example.com "${f}"\n\n${real("noted")}`],
  ["raw HTML shown as text", (f) => `<div>${f}</div>\n\n${real("noted")}`],
  ["raw HTML read through the allowlist", (f) => `<div>${f}</div>\n\nx <span>${f}</span> ${real("noted")}`, { allowHtml: true }],
  ["a collapsible section", (f) => `<details><summary>${f}</summary>\n\n${f}\n\n</details>\n\n${real("noted")}`, { allowHtml: true }],
  ["math shown as its source", (f) => `$\\text{${f}}$ ${real("noted")}`],
  ["a recipe and a diagram fence", (f) => `\`\`\`mica-recipe\nevery: day\nby: 07:00\n---\n${f}\n\`\`\`\n\n\`\`\`mermaid\n${f}\n\`\`\`\n\n${real("noted")}`, { recipes: true, diagrams: true }],
  ["inside the real comment itself", (f) => real(`noted ${f}`)],
];

describe("a run typed to look like a placeholder", () => {
  it.each(PLACES)("is only text in %s", (_name, place, options = {}) => {
    // A first render shows the forger a key. It is of no use in the next one.
    const seen = render(place("x"), options).key;
    for (const forged of forgeries(seen)) {
      const { root, html, key } = render(place(forged), options);
      expect(key).not.toBe(seen);
      expect(found(root, key), forged).toEqual(REAL_PAIR);
      // Nothing the author typed is lost: it is in the page as written.
      expect(html, forged).toContain(forged);
    }
  });

  it("keeps the typed run in the page exactly as it was written", () => {
    const forged = `${D}mica-anchor:c:o:${FAKE}${D}`;
    const { root, html, key } = render(`a ${forged} b`);
    expect(html).toBe(`<p>a ${forged} b</p>`);
    expect(found(root, key)).toEqual([]);
  });
});

describe("a run that becomes a placeholder only once the page is built", () => {
  const cases: Array<[string, string, RenderOptions?]> = [
    ["a backslash escape", `${D}mica-anchor:c:o:fake\\_Token99${D} ${D}mica-anchor\\:c\\:o\\:${FAKE}${D}`],
    ["a hidden comment in the middle", `${D}mica-<!-- x -->anchor:c:o:${FAKE}${D}`],
    ["an orphan marker in the middle", `${D}mica-anchor:c:o:<!--mica:c:orphan0001-->${FAKE}${D}`],
    ["a dropped tag in the middle", `x ${D}mica-<b></b>anchor:c:o:${FAKE}${D}`, { allowHtml: true }],
    ["a dropped script in the middle", `x ${D}mica-<script>y</script>anchor:c:o:${FAKE}${D}`, { allowHtml: true }],
    ["character references in an HTML block", `<div>&#x241E;mica-anchor:c:o:${FAKE}&#x241E;</div>\n\n<p>&#9246;mica-anchor&colon;sd&colon;o&colon;${FAKE}&#9246;</p>`, { allowHtml: true }],
    ["character references in an inline tag", `x <span>&#x241E;mica-anchor:c:o:${FAKE}&#x241E;</span>`, { allowHtml: true }],
    ["a summary", `<details><summary>&#x241E;mica-anchor:si:o:${FAKE}&#x241E;</summary>\n\nbody\n\n</details>`, { allowHtml: true }],
  ];

  it.each(cases)("is still only text: %s", (_name, source, options = {}) => {
    for (const fill of [(s: string) => s, (s: string) => s.replaceAll("mica-anchor:", `mica-anchor:${"0".repeat(32)}:`)]) {
      const { root, key } = render(`${fill(source)}\n\n${real("noted")}`, options);
      expect(found(root, key)).toEqual(REAL_PAIR);
      expect(found(document.createRange().createContextualFragment(`<p>${root.textContent}</p>`), key)).toEqual(REAL_PAIR);
    }
  });

  it("the one built from a real marker keeps that marker's own placeholders, and gains none", () => {
    const { root, key } = render(`${D}mica-anchor:c:o:<!--mica:c:pairToken1--><!--/mica:c:pairToken1-->${FAKE}${D}`);
    expect(found(root, key).map((p) => p.token)).toEqual(["pairToken1", "pairToken1"]);
  });
});

describe("a run typed into math", () => {
  beforeAll(async () => {
    await loadKatex();
  });

  const forgedMath = [
    `$\\text{${D}mica-anchor:c:o:${FAKE}${D}}$`,
    `$${D}mica-anchor:sd:o:${FAKE}${D}x${D}mica-anchor:sd:x:${FAKE}${D}$`,
    `$\\char"241E \\text{mica-anchor:c:o:${FAKE}}\\char"241E$`,
    `$\\text{\\char"241E mica-anchor:c:o:${FAKE}\\char"241E}$`,
  ];

  it.each(forgedMath)("is never lifted out as a placeholder, before or after the math is drawn: %s", async (math) => {
    const { root, key } = render(`${math} and $a${real("b")}$`, { math: true });
    document.body.replaceChildren(root);
    const ready = prepareMathIn(root, document, key);
    // The real comment is lifted out of its expression. The typed run stays inside its own.
    expect(found(root, key)).toEqual(REAL_PAIR);
    expect(ready).toHaveLength(2);
    expect(ready[1]!.textContent).toBe("$ab$");
    await drawMathIn(ready, document, true);
    expect(found(root, key)).toEqual(REAL_PAIR);
    expect(ready.every((el) => el.hasAttribute("data-math-drawn"))).toBe(true);
  });

  it("a view that has no key lifts nothing out at all", () => {
    const { root, key } = render(`$a${real("b")}$`, { math: true });
    const ready = prepareMathIn(root);
    expect(ready).toHaveLength(1);
    expect(ready[0]!.textContent).toBe(`$a${anchorPlaceholder(key, "c", "open", REAL)}b${anchorPlaceholder(key, "c", "close", REAL)}$`);
    // Nor does one holding the key of some other render.
    const other = render(`$a${real("b")}$`, { math: true });
    expect(prepareMathIn(other.root, document, key)[0]!.textContent).toContain(other.key);
  });
});
