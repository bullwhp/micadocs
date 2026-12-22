// SPDX-License-Identifier: MIT
/**
 * How the renderer treats the format's comment and suggestion markers:
 * stripped by default, or swapped for inert text placeholders that a view
 * turns into elements itself. No attribute ever derives from a marker.
 */
import { markers } from "@micadocs/core";
import { describe, expect, it, vi } from "vitest";
import {
  ANCHOR_PLACEHOLDER_DELIMITER,
  anchorPlaceholder,
  anchorPlaceholderPattern,
  isAnchorKey,
  mintAnchorKey,
  parseAnchorPlaceholder,
  placeholderMarkers,
  renderMarkdown,
  renderMarkdownToHtml,
  stripMarkers,
  type RenderOptions,
} from "../src/index.js";

const T = "V1StGXR8_Z";
const KEY = "0123456789abcdef0123456789abcdef";
const commented = (text: string): string => `<!--mica:c:${T}-->${text}<!--/mica:c:${T}-->`;
const inserted = (text: string): string => `<!--mica:s+:${T}-->${text}<!--/mica:s:${T}-->`;

/** A render that keeps placeholders: its HTML and its key. */
function kept(source: string, options: RenderOptions = {}): { html: string; key: string } {
  const result = renderMarkdown(source, { ...options, markers: "placeholder" });
  if (result.anchorKey === null) throw new Error("a render that keeps placeholders returns their key");
  return { html: result.html, key: result.anchorKey };
}

describe("markers in a render", () => {
  it("are stripped by default: a marker never shows as text", () => {
    const html = renderMarkdownToHtml(`Some ${commented("bold")} words and ${inserted("new")} text.`);
    expect(html).toBe("<p>Some bold words and new text.</p>");
    expect(html).not.toContain("mica:");
    expect(html).not.toContain(ANCHOR_PLACEHOLDER_DELIMITER);
  });

  it("leave no placeholder behind in the default output", () => {
    const html = renderMarkdownToHtml(`${commented("a")} b`, { tableAlign: true });
    expect(html).not.toContain("mica-anchor");
    expect(html).not.toContain(ANCHOR_PLACEHOLDER_DELIMITER);
  });

  it("in placeholder mode become only inert text: no new element and no new attribute", () => {
    const hostile = `x <!--mica:c:${T}-->"><img src=x onerror=alert(1)><!--/mica:c:${T}--> y`;
    const { html, key } = kept(hostile);
    expect(html).not.toContain("<img");
    expect(html).not.toContain("data-comment-anchor");
    expect(html).toContain(`${ANCHOR_PLACEHOLDER_DELIMITER}mica-anchor:${key}:c:o:${T}${ANCHOR_PLACEHOLDER_DELIMITER}`);
    expect(html).toContain(`${ANCHOR_PLACEHOLDER_DELIMITER}mica-anchor:${key}:c:x:${T}${ANCHOR_PLACEHOLDER_DELIMITER}`);
    // The text between the markers is escaped exactly as any document text is.
    expect(html).toContain("&quot;&gt;&lt;img");
  });

  // The placeholders must be in the source before it is parsed.
  it("a comment anchor at the start of a line still gives a paragraph, not an HTML block", () => {
    const html = renderMarkdownToHtml(`${commented("A **bold** start")} to the line.`, { markers: "placeholder" });
    expect(html.startsWith("<p>")).toBe(true);
    expect(html).toContain("<strong>bold</strong>");
    const stripped = renderMarkdownToHtml(`${commented("A **bold** start")} to the line.`);
    expect(stripped).toBe("<p>A <strong>bold</strong> start to the line.</p>");
  });

  it("keep the source lines right after a marker on an earlier line", () => {
    const doc = `first ${commented("one")}\n\nsecond`;
    const html = renderMarkdownToHtml(doc, { lineAttribute: true, markers: "placeholder" });
    expect(html).toContain('<p data-md-line="3" data-md-line-end="3">second</p>');
    const strippedHtml = renderMarkdownToHtml(doc, { lineAttribute: true });
    expect(strippedHtml).toContain('<p data-md-line="3" data-md-line-end="3">second</p>');
  });

  it("an orphan is dropped in placeholder mode, not placed", () => {
    const html = renderMarkdownToHtml(`a <!--mica:c:${T}--> b`, { markers: "placeholder" });
    expect(html).toBe("<p>a  b</p>");
  });

  it("an orphan at the start of a line does not turn the line into an HTML block", () => {
    const html = renderMarkdownToHtml(`<!--mica:c:${T}-->**bold** start\n\n<!--/mica:c:${T}0--> a *close* with no open`, { markers: "placeholder" });
    expect(html.startsWith("<p><strong>bold</strong> start</p>")).toBe(true);
    expect(placeholderMarkers(`a <!--mica:c:${T}--> b`, KEY)).toBe("a  b");
  });

  it("go with their guard, in either spelling", () => {
    const guarded = `${markers.GUARD}<!--mica:c:${T}-->A start<!--/mica:c:${T}--> here.\n\n${markers.GUARD_CHAR}<!--mica:s+:${T}0-->New<!--/mica:s:${T}0--> line.`;
    expect(renderMarkdownToHtml(guarded)).toBe("<p>A start here.</p>\n\n<p>New line.</p>");
    const { html, key } = kept(guarded);
    expect(html).not.toContain("8288");
    expect(html).not.toContain(markers.GUARD_CHAR);
    expect(html.startsWith(`<p>${anchorPlaceholder(key, "c", "open", T)}A start`)).toBe(true);
  });
});

describe("placeholders", () => {
  it("are found and paired by the format library", () => {
    const text = `a ${commented("b")} c <!--mica:s-:${T}1-->d<!--/mica:s:${T}1--> <!--/mica:c:neveropened-->`;
    const out = placeholderMarkers(text, KEY);
    expect(out).toBe(
      `a ${anchorPlaceholder(KEY, "c", "open", T)}b${anchorPlaceholder(KEY, "c", "close", T)} c ` +
        `${anchorPlaceholder(KEY, "s-", "open", `${T}1`)}d${anchorPlaceholder(KEY, "s-", "close", `${T}1`)} <!--/mica:c:neveropened-->`,
    );
    expect(out.split("\n")).toHaveLength(text.split("\n").length);
    expect(stripMarkers(text)).toBe(markers.strip(text));
    expect(placeholderMarkers("no markers here", KEY)).toBe("no markers here");
  });

  it("a render writes the same placeholders the format library's pairs give, in the same places", () => {
    const text = `a ${commented("b")} c <!--mica:s-:${T}1-->d<!--/mica:s:${T}1--> e`;
    const { html, key } = kept(text);
    expect(html).toBe(`<p>${placeholderMarkers(text, key)}</p>`);
  });

  it("decode back to what they stand for, and to nothing when they name no marker", () => {
    const found = [...anchorPlaceholder(KEY, "s+", "close", T).matchAll(anchorPlaceholderPattern(KEY))];
    expect(found).toHaveLength(1);
    expect(parseAnchorPlaceholder(found[0]![1]!, found[0]![2]!, found[0]![3]!)).toEqual({ kind: "s+", edge: "close", token: T });
    expect(parseAnchorPlaceholder("zz", "o", T)).toBeNull();
    expect(parseAnchorPlaceholder("constructor", "o", T)).toBeNull();
    expect(parseAnchorPlaceholder("c", "o", "short")).toBeNull();
  });
});

describe("the key of a render's placeholders", () => {
  it("is returned only by a render that keeps placeholders", () => {
    expect(renderMarkdown(`${commented("a")} b`).anchorKey).toBeNull();
    expect(renderMarkdown(`${commented("a")} b`, { markers: "strip" }).anchorKey).toBeNull();
    expect(isAnchorKey(renderMarkdown(`${commented("a")} b`, { markers: "placeholder" }).anchorKey)).toBe(true);
    // A document with no marker gets one too, so a view has one way to work.
    expect(isAnchorKey(renderMarkdown("plain", { markers: "placeholder" }).anchorKey)).toBe(true);
  });

  it("is new for every render, of the same document too", () => {
    const keys = new Set(Array.from({ length: 50 }, () => kept(`${commented("a")} b`).key));
    expect(keys.size).toBe(50);
    expect(isAnchorKey(mintAnchorKey())).toBe(true);
    expect(mintAnchorKey()).not.toBe(mintAnchorKey());
  });

  it("is 32 hexadecimal digits and nothing else is accepted as one", () => {
    for (const bad of ["", "abc", KEY.toUpperCase(), `${KEY}0`, KEY.slice(1), "[0-9a-f]{32}", ".".repeat(32), "(?:a|b)".padEnd(32, "0")]) {
      expect(isAnchorKey(bad)).toBe(false);
      expect(() => anchorPlaceholderPattern(bad)).toThrow(TypeError);
      expect(() => anchorPlaceholder(bad, "c", "open", T)).toThrow(TypeError);
      expect(() => placeholderMarkers("x", bad)).toThrow(TypeError);
    }
    expect(isAnchorKey(undefined)).toBe(false);
  });

  it("is never one the document already holds", () => {
    const first = "11".repeat(16);
    const second = "22".repeat(16);
    const fills = [0x11, 0x11, 0x22];
    const spy = vi.spyOn(globalThis.crypto, "getRandomValues").mockImplementation((array) => {
      (array as Uint8Array).fill(fills.shift() ?? 0x33);
      return array;
    });
    try {
      // The generator hands out a key the document spells, twice. It is not used.
      const source = `${ANCHOR_PLACEHOLDER_DELIMITER}mica-anchor:${first}:c:o:${T}${ANCHOR_PLACEHOLDER_DELIMITER} and ${commented("real")}`;
      const result = renderMarkdown(source, { markers: "placeholder" });
      expect(result.anchorKey).toBe(second);
      expect([...result.html.matchAll(anchorPlaceholderPattern(second))]).toHaveLength(2);
      expect(result.html).toContain(`mica-anchor:${first}:c:o:${T}`);
      // A generator that only ever repeats the document's own text stops the render.
      spy.mockImplementation((array) => {
        (array as Uint8Array).fill(0x11);
        return array;
      });
      expect(() => renderMarkdown(source, { markers: "placeholder" })).toThrow(/key/);
      expect(renderMarkdown(source).anchorKey).toBeNull();
    } finally {
      spy.mockRestore();
    }
  });

  it("has no fallback when the platform has no cryptographic generator", () => {
    const spy = vi.spyOn(globalThis.crypto, "getRandomValues").mockImplementation(() => {
      throw new Error("no entropy");
    });
    try {
      expect(() => renderMarkdown("x", { markers: "placeholder" })).toThrow("no entropy");
      expect(renderMarkdown("x").html).toBe("<p>x</p>");
    } finally {
      spy.mockRestore();
    }
  });
});

describe("a token Markdown could read as syntax", () => {
  it.each(["_abcdef_", "__abcd__", "_ab-_-cdef", "ab-_cd_-ef", "-abcdef-", "abc_def"])("%s still gives both of its placeholders", (token) => {
    const { html, key } = kept(`x <!--mica:c:${token}-->word<!--/mica:c:${token}--> y, and *real* emphasis`);
    expect(html).toBe(`<p>x ${anchorPlaceholder(key, "c", "open", token)}word${anchorPlaceholder(key, "c", "close", token)} y, and <em>real</em> emphasis</p>`);
  });

  it("is left alone in a heading, a table cell, a link and code as well", () => {
    const token = "_abcdef_";
    const mark = (text: string): string => `<!--mica:s+:${token}-->${text}<!--/mica:s:${token}-->`;
    const { html, key } = kept(`# ${mark("Title")}\n\n| ${mark("cell")} |\n| --- |\n\n[${mark("label")}](https://example.com) \`${mark("code")}\``);
    expect([...html.matchAll(anchorPlaceholderPattern(key))]).toHaveLength(8);
    expect(html).not.toContain("<em>");
    expect(html.replace(anchorPlaceholderPattern(key), "")).not.toContain("mica-anchor");
  });
});
