// SPDX-License-Identifier: MIT
/**
 * The stylesheets the package ships: that each is well-formed plain CSS, uses
 * no framework syntax, loads nothing from anywhere, and reads only custom
 * properties that are defined.
 */
import fs from "node:fs";
import { describe, expect, it } from "vitest";

const STYLES = new URL("../src/styles/", import.meta.url);
const NAMES = fs
  .readdirSync(STYLES)
  .filter((name) => name.endsWith(".css"))
  .sort();
const read = (name: string): string => fs.readFileSync(new URL(name, STYLES), "utf8");

interface Rule {
  /** The selector list, or an at-rule's own line (`@media print`). */
  prelude: string;
  /** Declarations of a style rule, as `[property, value]`. */
  declarations: [string, string][];
  /** Rules nested in an at-rule. */
  rules: Rule[];
}

/**
 * A small reader for the CSS these files use: comments, strings, style rules
 * and at-rules that hold rules. It throws on anything unbalanced or
 * misplaced, which is how a file is shown to parse.
 */
function parseCss(source: string): Rule[] {
  let i = 0;
  const fail = (what: string): never => {
    throw new Error(`${what} at line ${source.slice(0, i).split("\n").length}`);
  };

  /** Read up to one of `stops` at nesting depth zero, skipping comments and strings. */
  function readUntil(stops: string): string {
    let out = "";
    const open: string[] = [];
    while (i < source.length) {
      const ch = source[i]!;
      if (ch === "/" && source[i + 1] === "*") {
        const end = source.indexOf("*/", i + 2);
        if (end === -1) fail("unclosed comment");
        i = end + 2;
        continue;
      }
      if (ch === '"' || ch === "'") {
        let j = i + 1;
        while (j < source.length && source[j] !== ch) {
          if (source[j] === "\n") fail("unclosed string");
          j += source[j] === "\\" ? 2 : 1;
        }
        if (j >= source.length) fail("unclosed string");
        out += source.slice(i, j + 1);
        i = j + 1;
        continue;
      }
      if (ch === "(" || ch === "[") open.push(ch === "(" ? ")" : "]");
      else if (ch === ")" || ch === "]") {
        if (open.pop() !== ch) fail(`unbalanced ${ch}`);
      } else if (open.length === 0 && stops.includes(ch)) {
        return out;
      }
      out += ch;
      i++;
    }
    if (open.length) fail("unclosed bracket");
    return out;
  }

  function readDeclarations(): [string, string][] {
    const declarations: [string, string][] = [];
    for (;;) {
      const text = readUntil(";{}").trim();
      const stop = source[i];
      if (stop === "{") fail("a block inside a style rule");
      if (text) {
        const match = /^(-{0,2}[a-zA-Z][a-zA-Z0-9-]*)\s*:\s*(\S[\s\S]*)$/.exec(text);
        if (!match) fail(`not a declaration: ${text.slice(0, 40)}`);
        declarations.push([match![1]!, match![2]!]);
      }
      if (stop === undefined) fail("unclosed block");
      i++;
      if (stop === "}") return declarations;
    }
  }

  function readRules(nested: boolean): Rule[] {
    const rules: Rule[] = [];
    for (;;) {
      const prelude = readUntil("{};").replace(/\s+/g, " ").trim();
      const stop = source[i];
      if (stop === undefined) {
        if (nested) fail("unclosed block");
        if (prelude) fail(`text outside a rule: ${prelude.slice(0, 40)}`);
        return rules;
      }
      i++;
      if (stop === "}") {
        if (!nested) fail("a closing brace with no block");
        if (prelude) fail(`text outside a rule: ${prelude.slice(0, 40)}`);
        return rules;
      }
      if (stop === ";") fail(`a statement outside a rule: ${prelude.slice(0, 40)}`);
      if (!prelude) fail("a block with no selector");
      if (/^@(media|supports)\b/.test(prelude)) rules.push({ prelude, declarations: [], rules: readRules(true) });
      else if (/^@keyframes\b/.test(prelude)) rules.push({ prelude, declarations: [], rules: readRules(true) });
      else if (prelude.startsWith("@")) fail(`an at-rule this package does not use: ${prelude}`);
      else rules.push({ prelude, declarations: readDeclarations(), rules: [] });
    }
  }

  return readRules(false);
}

/** Every style rule of a sheet, those inside at-rules included. Keyframe steps are left out. */
function styleRules(rules: Rule[]): Rule[] {
  return rules.flatMap((rule) => (rule.prelude.startsWith("@keyframes") ? [] : rule.prelude.startsWith("@") ? styleRules(rule.rules) : [rule]));
}

const allRules = (rules: Rule[]): Rule[] => rules.flatMap((rule) => [rule, ...allRules(rule.rules)]);

describe("the reader these tests use", () => {
  it("reads rules, at-rules, strings and comments", () => {
    const rules = parseCss(`/* a { */ .a, .b:is(.c, .d) { color: red; content: "}"; }\n@media print { .a { margin: 0 } }`);
    expect(rules).toEqual([
      { prelude: ".a, .b:is(.c, .d)", declarations: [["color", "red"], ["content", '"}"']], rules: [] },
      { prelude: "@media print", declarations: [], rules: [{ prelude: ".a", declarations: [["margin", "0"]], rules: [] }] },
    ]);
  });

  it.each([
    [".a { color: red;"],
    [".a { color: red; } }"],
    [".a { color: rgb(1, 2; }"],
    [".a { color red; }"],
    [".a { .b { color: red; } }"],
    ["/* never closed"],
    ['.a { content: "never closed; }'],
    ["{ color: red; }"],
    ["stray text"],
    ['@import "other.css";'],
  ])("refuses %j", (source) => {
    expect(() => parseCss(source)).toThrow();
  });
});

describe("the stylesheets", () => {
  it("are the ones the package exports", () => {
    const pkg = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { exports: Record<string, unknown> };
    const exported = Object.entries(pkg.exports)
      .filter(([key]) => key.startsWith("./styles/"))
      .map(([key, target]) => {
        expect(target).toBe(`./dist/styles/${key.slice("./styles/".length)}`);
        return key.slice("./styles/".length);
      })
      .sort();
    expect(NAMES).toEqual(["blocks.css", "editor.css", "reading.css", "recipe-card.css", "review.css", "tokens.css"]);
    expect(exported).toEqual(NAMES);
  });

  describe.each(NAMES)("%s", (name) => {
    const source = read(name);

    it("starts with the license line", () => {
      expect(source.startsWith("/* SPDX-License-Identifier: MIT */\n")).toBe(true);
    });

    it("parses as CSS and holds rules", () => {
      const rules = parseCss(source);
      expect(styleRules(rules).length).toBeGreaterThan(0);
      for (const rule of styleRules(rules)) expect(rule.declarations.length, rule.prelude).toBeGreaterThan(0);
    });

    it("holds no framework syntax", () => {
      expect(source).not.toContain(":deep(");
      expect(source).not.toContain("::v-deep");
      expect(source).not.toContain(":slotted(");
      expect(source).not.toContain(":global(");
      expect(source).not.toContain("v-bind(");
      expect(source).not.toContain("[data-v-");
      // No class and no custom property of a component library.
      for (const rule of allRules(parseCss(source))) expect(rule.prelude).not.toMatch(/\.v-[a-z]/);
      expect(source).not.toMatch(/--v-[a-z]/);
    });

    it("loads nothing: no @import, no @font-face and no address in a url()", () => {
      expect(source).not.toMatch(/@import/i);
      expect(source).not.toMatch(/@font-face/i);
      expect(source).not.toMatch(/url\s*\(/i);
      expect(source).not.toMatch(/image-set\s*\(/i);
      expect(source).not.toMatch(/(?:https?:)?\/\/[a-z0-9]/i);
    });
  });
});

describe("custom properties", () => {
  const tokens = parseCss(read("tokens.css"));
  const defined = (selector: string): Set<string> =>
    new Set(
      tokens
        .filter((rule) => rule.prelude === selector)
        .flatMap((rule) => rule.declarations.map(([name]) => name))
        .filter((name) => name.startsWith("--")),
    );
  const light = defined(":root");
  const dark = defined("[data-theme='dark']");

  it("gives every colour a dark value", () => {
    const colours = [...light].filter((name) => name.startsWith("--color-"));
    expect(colours.length).toBeGreaterThan(20);
    expect(colours.filter((name) => !dark.has(name))).toEqual([]);
    // Dark sets nothing that light does not also define.
    expect([...dark].filter((name) => !light.has(name))).toEqual([]);
  });

  it("names the colour scheme for each theme", () => {
    const scheme = (selector: string) => tokens.filter((rule) => rule.prelude === selector).flatMap((rule) => rule.declarations.filter(([name]) => name === "color-scheme").map(([, value]) => value));
    expect(scheme(":root")).toEqual(["light"]);
    expect(scheme("[data-theme='dark']")).toEqual(["dark"]);
  });

  it.each(NAMES)("%s reads only properties that are defined, set in the same file, or given a fallback", (name) => {
    const source = read(name);
    const rules = styleRules(parseCss(source));
    const setHere = new Set(rules.flatMap((rule) => rule.declarations.map(([property]) => property)).filter((property) => property.startsWith("--")));
    const unknown = new Set<string>();
    for (const rule of rules) {
      for (const [, value] of rule.declarations) {
        for (const match of value.matchAll(/var\(\s*(--[a-zA-Z0-9-]+)\s*(,)?/g)) {
          const property = match[1]!;
          if (!light.has(property) && !setHere.has(property) && match[2] === undefined) unknown.add(property);
        }
      }
    }
    expect([...unknown]).toEqual([]);
  });

  it("keeps colours in the tokens: the other files take theme colours from custom properties", () => {
    // What may be written as a literal colour: black and white glass over a picture, shadows, and one fixed tint.
    const allowed = /^(#fff|rgba\(0, 0, 0, 0\.\d+\)|rgba\(255, 255, 255, 0\.\d+\)|rgba\(20, 20, 20, 0\.\d+\)|rgba\(245, 166, 35, 0\.\d+\))$/;
    for (const name of NAMES.filter((n) => n !== "tokens.css")) {
      const literals = styleRules(parseCss(read(name))).flatMap((rule) => rule.declarations.flatMap(([, value]) => value.match(/#[0-9a-fA-F]{3,8}\b|rgba?\([^()]*\)/g) ?? []));
      expect(literals.filter((literal) => !allowed.test(literal)), name).toEqual([]);
    }
  });
});

// The editor's base theme is not told that a page is dark, so it keeps its
// light colours there. Three of them are wrong on a dark surface, and plain
// rules in the sheet put them right. Nothing that mounts an editor can see
// those rules, so they are pinned here.
describe("the editing surface on a dark page", () => {
  const rules = styleRules(parseCss(read("editor.css")));
  const declarationsOf = (prelude: string): Map<string, string> => {
    const rule = rules.find((candidate) => candidate.prelude === prelude);
    expect(rule, `no rule for ${prelude}`).toBeDefined();
    return new Map(rule!.declarations);
  };

  it("draws the caret in the text colour, 2px wide", () => {
    const caret = declarationsOf("[data-theme='dark'] .cm-cursor, [data-theme='dark'] .cm-cursor-primary");
    expect(caret.get("border-left-color")).toBe("var(--color-text) !important");
    expect(caret.get("border-left-width")).toBe("2px !important");
    expect(caret.get("margin-left")).toBe("-1px !important");
    expect([...caret.values()].join(" ")).not.toContain("--color-primary");
  });

  it("tints the active line faintly rather than with the light page's blue", () => {
    const line = declarationsOf("[data-theme='dark'] .cm-activeLine");
    expect(line.get("background-color")).toMatch(/^color-mix\(in srgb, var\(--color-text\) [1-9]%, transparent\) !important$/);
  });

  it("gives the selection a tint for a dark surface, focused and not", () => {
    expect(declarationsOf("[data-theme='dark'] .cm-selectionBackground").get("background")).toBe(
      "color-mix(in srgb, var(--color-text) 12%, transparent) !important",
    );
    expect(declarationsOf("[data-theme='dark'] .cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground").get("background")).toBe(
      "color-mix(in srgb, var(--color-primary) 35%, transparent) !important",
    );
  });
});

describe("the classes the code writes", () => {
  const selectors = (name: string): string =>
    allRules(parseCss(read(name)))
      .map((rule) => rule.prelude)
      .join("\n");
  const hasClass = (sheet: string, className: string): boolean => new RegExp(`\\.${className}(?![a-zA-Z0-9_-])`).test(sheet);

  it("are styled by the editor's sheet", () => {
    const editor = selectors("editor.css");
    const written = ["cm-live-mark", "cm-live-highlight", "cm-live-comment", "cm-live-comment-mark"];
    for (const prefix of ["cm-code-copy", "cm-heading-link"]) {
      written.push(prefix, `${prefix}-glyph-copy`, `${prefix}-glyph-done`, `${prefix}-glyph-fail`);
    }
    written.push("cm-code-copy-link");
    // The live preview.
    for (const level of [1, 2, 3, 4, 5, 6]) written.push(`cm-live-h${level}`);
    written.push("cm-live-strong", "cm-live-em", "cm-live-strike", "cm-live-code", "cm-live-link", "cm-link-unresolved");
    written.push("cm-doc-chip", "cm-doc-chip-icon", "cm-doc-chip-label", "cm-section-unknown");
    written.push("cm-live-image", "cm-live-image-alt", "cm-image-zoom", "cm-image-zoom-frame");
    written.push("cm-live-quote", "cm-live-callout", "cm-live-callout-header", "cm-live-callout-icon");
    for (const type of ["note", "tip", "important", "warning", "caution"]) written.push(`cm-live-callout-${type}`);
    written.push("cm-live-footnote-ref", "cm-live-footnote-label", "cm-live-bullet", "cm-live-list-mark", "cm-live-task-mark", "cm-live-task-checkbox");
    written.push("cm-live-codeblock", "cm-live-codeblock-mark", "cm-live-codeblock-lang", "cm-live-hr");
    written.push("cm-live-table", "cm-live-table-header", "cm-live-table-delimiter");
    written.push("cm-live-pagebreak", "cm-live-pagebreak-rule", "cm-live-flash", "cm-live-link-tooltip");
    // The context menus. (`cm-live-format-menu` only names the format menu's root; it takes its look from `mica-doc-menu`.)
    written.push("mica-doc-menu", "mica-doc-submenu", "mica-doc-menu-lead", "mica-doc-menu-icon", "mica-doc-menu-label");
    written.push("mica-doc-menu-hint", "mica-doc-menu-chevron", "mica-doc-menu-divider", "mica-doc-menu-destructive");
    expect(written.filter((className) => !hasClass(editor, className))).toEqual([]);
  });

  it("show the image zoom button only once its frame says the image has loaded, and read its tooltip from the button", () => {
    const editor = selectors("editor.css");
    expect(editor).toContain(".cm-image-zoom-frame[data-zoom-ready] > .cm-image-zoom");
    expect(read("editor.css")).toMatch(/\.cm-image-zoom::after \{\s*content: attr\(data-tooltip\);/);
  });

  it("mark an open submenu's row the way the code marks it", () => {
    expect(selectors("editor.css")).toContain(".mica-doc-menu button[aria-expanded='true']");
  });

  it("are styled by the reading view's sheet", () => {
    const reading = selectors("reading.css");
    const written: string[] = [];
    for (const prefix of ["code-copy", "heading-link"]) {
      written.push(prefix, `${prefix}-glyph-copy`, `${prefix}-glyph-done`, `${prefix}-glyph-fail`);
    }
    written.push("code-copy-link");
    expect(written.filter((className) => !hasClass(reading, className))).toEqual([]);
  });

  it("switch the copy button's glyph on the states the code sets", () => {
    for (const [name, prefix] of [
      ["editor.css", "cm-code-copy"],
      ["editor.css", "cm-heading-link"],
      ["reading.css", "code-copy"],
      ["reading.css", "heading-link"],
    ] as const) {
      const sheet = selectors(name);
      expect(sheet).toContain(`.${prefix}[data-state='copied']`);
      expect(sheet).toContain(`.${prefix}[data-state='failed']`);
      expect(read(name)).toMatch(new RegExp(`\\.${prefix}::after \\{\\s*content: attr\\(data-tooltip\\);`));
    }
  });
});
