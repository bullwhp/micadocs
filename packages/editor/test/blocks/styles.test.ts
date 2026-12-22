// SPDX-License-Identifier: MIT
/**
 * The block previews' stylesheet, held to what the package's shipped sheets
 * are held to: the license line, plain rules only, nothing loaded from
 * anywhere, and only custom properties that the tokens define. It also
 * checks that every class the previews write is styled somewhere.
 */
import fs from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string): string => fs.readFileSync(new URL(path, import.meta.url), "utf8");
const SHEET = read("../../src/styles/blocks.css");
const SHIPPED = ["editor.css", "recipe-card.css"].map((name) => read(`../../src/styles/${name}`)).join("\n");
const TOKENS = read("../../src/styles/tokens.css");

/** The sheet without its comments. */
const bare = SHEET.replace(/\/\*[\s\S]*?\*\//g, "");

describe("the block previews' stylesheet", () => {
  it("starts with the license line", () => {
    expect(SHEET.startsWith("/* SPDX-License-Identifier: MIT */\n")).toBe(true);
  });

  it("is plain rules: balanced, with no at-rule and no nesting", () => {
    expect(bare).not.toContain("@");
    const blocks = bare.split("}").slice(0, -1);
    expect(blocks.length).toBeGreaterThan(0);
    for (const block of blocks) {
      const [selector, declarations, ...rest] = block.split("{");
      expect(rest).toEqual([]);
      expect(selector?.trim()).toMatch(/^\.[\w .,-]+$/);
      for (const declaration of (declarations ?? "").split(";").map((part) => part.trim()).filter(Boolean)) {
        expect(declaration).toMatch(/^[a-z-]+\s*:\s*\S/);
      }
    }
    expect(bare.split("}").at(-1)?.trim()).toBe("");
  });

  it("loads nothing: no address anywhere", () => {
    expect(SHEET).not.toMatch(/url\s*\(|image-set\s*\(|(?:https?:)?\/\/[a-z0-9]/i);
  });

  it("reads only custom properties the tokens define, and writes no colour of its own", () => {
    for (const match of bare.matchAll(/var\(\s*(--[a-zA-Z0-9-]+)/g)) {
      expect(TOKENS, match[1]).toContain(`${match[1]}:`);
    }
    expect(bare).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(/);
  });

  it("styles nothing the shipped sheets already style", () => {
    for (const match of bare.matchAll(/\.((?:cm|md)-[\w-]+)/g)) {
      if (match[1] === "cm-math") continue;
      expect(SHIPPED, match[1]).not.toContain(`.${match[1]}`);
    }
  });
});

describe("the classes the previews write", () => {
  const sources = ["mathPreview.ts", "diagramBlocks.ts", "recipeBlocks.ts", "support.ts"].map((name) => read(`../../src/blocks/${name}`)).join("\n");
  const styled = `${SHIPPED}\n${SHEET}`;

  it("are each styled, in the shipped sheets or in this one", () => {
    const written = new Set<string>();
    for (const match of sources.matchAll(/["'`]((?:cm|md)-[a-z-]+(?: (?:cm|md)-[a-z-]+)*)[ "'`]/g)) {
      for (const name of match[1]!.split(" ")) written.add(name);
    }
    expect(written.size).toBeGreaterThan(10);
    // A class that ends with a kind is written from a template, so it is listed here by hand.
    for (const name of ["cm-diagram-block--preview", "cm-recipe-block--preview"]) written.add(name);
    const unstyled = [...written].filter((name) => !styled.includes(`.${name}`));
    expect(unstyled).toEqual([]);
    expect([...written]).toEqual(expect.arrayContaining(["cm-math-error", "md-math-source", "md-math-message", "cm-math-inline", "cm-diagram-view", "cm-recipe-extra"]));
  });
});
