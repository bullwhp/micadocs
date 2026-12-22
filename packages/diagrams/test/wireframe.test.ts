// SPDX-License-Identifier: MIT
// @vitest-environment jsdom
// Wireframes: the page's theme, the real wireframe library through the real
// sanitizer (hostile sources included), the shared diagnostics fixture, and
// the source a downloaded SVG carries.
import { extractSource, render, SPEC_VERSION, validate } from "@wirelith/core";
import { afterEach, describe, expect, it } from "vitest";
import { DiagramSyntaxError, MAX_SOURCE_LENGTH } from "../src/registry.js";
import { clearDiagramCache, diagramCacheKey, PRINT_DIAGRAM_THEME, renderDiagram, standaloneDiagramSvg } from "../src/render.js";
import { sanitizeDiagramSvg } from "../src/sanitize-svg.js";
import { configureDiagrams } from "../src/settings.js";
import { micaWireframeTheme, toHexColor, wirelithRenderer } from "../src/wireframe.js";
import { WIREFRAME_STARTER_SOURCE, WIRELITH_SPEC_VERSION } from "../src/wireframe-source.js";
import { readFixture } from "./helpers.js";

interface Expected {
  code: string;
  severity: string;
  line: number;
  suggestion?: string;
}
interface Case {
  name: string;
  source: string;
  expected: Expected[];
}
const fixture = readFixture<{ good: Case[]; bad: Case[] }>("wireframe-diagnostics.json");

const LIGHT = PRINT_DIAGRAM_THEME;
const DARK = { dark: true, background: "#17151c", surface: "rgb(33, 31, 41)", subtle: "#1d1b24", text: "hsl(250, 12%, 93%)", border: "#34313e", primary: "#9583e4" };
const TWO_SCREENS = fixture.good.find((c) => c.name === "two-screen flow")!.source;
const WOFF2 = new Uint8Array([0x77, 0x4f, 0x46, 0x32, 1, 2, 3, 4]);

afterEach(() => {
  configureDiagrams({ font: null });
  clearDiagramCache();
});

describe("the page's wireframe theme", () => {
  it("reads every page colour form as #rrggbb", () => {
    expect(toHexColor("#ABC")).toBe("#aabbcc");
    expect(toHexColor("#6e56cf")).toBe("#6e56cf");
    expect(toHexColor("#6e56cf80")).toBe("#6e56cf");
    expect(toHexColor("rgb(33, 31, 41)")).toBe("#211f29");
    expect(toHexColor("rgba(100%, 0%, 0%, 0.5)")).toBe("#ff0000");
    expect(toHexColor("hsl(0, 100%, 50%)")).toBe("#ff0000");
    expect(toHexColor("hsl(120deg 100% 25%)")).toBe("#008000");
    expect(toHexColor("red")).toBeNull();
    expect(toHexColor("url(#x)")).toBeNull();
  });

  it("extends paper in light mode and ink in dark, with a readable on-primary", () => {
    const light = micaWireframeTheme(LIGHT);
    expect(light.extends).toBe("paper");
    expect(light.tokens["color.primary"]).toBe("#6e56cf");
    expect(light.tokens["color.on-primary"]).toBe("#ffffff");
    const dark = micaWireframeTheme(DARK);
    expect(dark.extends).toBe("ink");
    expect(dark.tokens["color.surface"]).toBe("#211f29");
    expect(dark.tokens["color.text"]).toMatch(/^#[0-9a-f]{6}$/);
    for (const value of Object.values(dark.tokens)) expect(value).toMatch(/^#[0-9a-f]{6}$/);
  });

  it("is part of the cache key, so light and dark never share a drawing", () => {
    expect(diagramCacheKey("wirelith", TWO_SCREENS, LIGHT)).not.toBe(diagramCacheKey("wirelith", TWO_SCREENS, DARK));
  });
});

describe("the renderer (the real library, through the real sanitizer)", () => {
  it("draws a two-screen flow: per-block ids, the host's font, no embedded source, no dangling labelledby", async () => {
    configureDiagrams({ font: { family: "Example Sans", faces: [{ source: WOFF2 }] } });
    const out = await wirelithRenderer.renderSvg(TWO_SCREENS, LIGHT, "mica-diagram-3");
    const markup = typeof out === "string" ? out : out.svg;
    expect(markup.startsWith('<svg id="mica-diagram-3" ')).toBe(true);
    expect(markup).not.toContain("wl:source");
    expect(markup).not.toContain("<metadata");
    expect(markup).not.toContain("aria-labelledby");
    expect(markup).not.toContain('font-family="Inter, sans-serif"');
    expect(markup).toContain("font-family=\"'Example Sans', Inter, sans-serif\"");
    const clean = sanitizeDiagramSvg(markup, "mica-diagram-3")!;
    expect(clean).not.toBeNull();
    expect(clean.width).toBeGreaterThan(0);
    expect(clean.svg.querySelectorAll("text").length).toBeGreaterThan(4);
    expect(clean.svg.textContent).toContain("Welcome back");
    for (const el of Array.from(clean.svg.querySelectorAll("[id]"))) {
      expect(el.getAttribute("id")!.startsWith("mica-diagram-3")).toBe(true);
    }
  });

  it("leaves the library's own font alone when the host supplies none", async () => {
    const out = await wirelithRenderer.renderSvg(TWO_SCREENS, LIGHT, "mica-diagram-3");
    const markup = typeof out === "string" ? out : out.svg;
    expect(markup).toContain('font-family="Inter, sans-serif"');
  });

  it("lets a theme the source names win over the page's", async () => {
    const out = await wirelithRenderer.renderSvg(`wirelith 0.1\ntheme blueprint\n\n${WIREFRAME_STARTER_SOURCE}`, LIGHT, "mica-diagram-4");
    const markup = typeof out === "string" ? out : out.svg;
    expect(markup).toContain("#1d4a96");
    expect(markup).not.toContain("#6e56cf");
  });

  it("refuses a source with an error, naming its code and line (the line once)", async () => {
    const broken = fixture.bad.find((c) => c.name === "unknown component")!;
    await expect(wirelithRenderer.renderSvg(broken.source, LIGHT, "mica-diagram-5")).rejects.toMatchObject({
      name: "DiagramSyntaxError",
      line: 2,
      message: 'E201: there is no "textfield". Did you mean "input"?',
    });
    await expect(wirelithRenderer.renderSvg(broken.source, LIGHT, "mica-diagram-5")).rejects.toBeInstanceOf(DiagramSyntaxError);
  });

  it("through renderDiagram: a good source draws, a broken one is an error result, never a throw", async () => {
    const good = await renderDiagram("wirelith", TWO_SCREENS, LIGHT);
    expect(good.ok).toBe(true);
    const bad = await renderDiagram("wirelith", 'screen "A"\n  button "Go" -> #nowhere\n', LIGHT);
    expect(bad).toMatchObject({ ok: false, line: 2 });
  });
});

describe("hostile sources are neutralised", () => {
  const hostile = (source: string) =>
    sanitizeDiagramSvg(render(source, { idPrefix: "mica-diagram-9", embedSource: false }).svg ?? "<svg/>", "mica-diagram-9");

  it("markup and script in every string position stay text", () => {
    const source = [
      'screen "<script>alert(1)</script>" phone #a',
      '  h1 "<img src=x onerror=alert(1)>"',
      '  text "</svg><svg onload=alert(1)>"',
      '  input "Email" placeholder="\\"><script>alert(2)</script>" value="javascript:alert(3)"',
      '  button "<a href=javascript:alert(4)>go</a>" primary -> #b',
      '  list [<b>one</b>, "two, <i>three</i>"]',
      "",
      'screen "B" #b',
      '  note "<style>*{display:none}</style>" for=#a-missing',
      '  card "&lt;b&gt;"',
    ].join("\n");
    const diagnostics = validate(source).filter((d) => d.severity === "error");
    const out = diagnostics.length ? null : hostile(source);
    for (const svg of out ? [out.svg] : []) {
      expect(svg.querySelector("script, foreignObject, a, image, style, iframe")).toBeNull();
      for (const el of Array.from(svg.querySelectorAll("*"))) {
        for (const attr of Array.from(el.attributes)) {
          expect(attr.name.toLowerCase().startsWith("on")).toBe(false);
          expect(attr.value.toLowerCase()).not.toContain("javascript:");
        }
      }
      expect(svg.textContent).toContain("<script>alert(1)</script>");
    }
    // Whether or not the library accepts every line, nothing it emits carries markup.
    const raw = render(source, { idPrefix: "mica-diagram-9", embedSource: false }).svg ?? "";
    expect(raw).not.toMatch(/<script|<img|<a |onerror=|onload=/i);
  });

  it("a host theme with a URL, a CSS function or an oversized value is refused token by token", () => {
    const result = render(WIREFRAME_STARTER_SOURCE, {
      themes: {
        mica: {
          extends: "paper",
          tokens: {
            "color.primary": "url(https://evil.example/x)",
            "color.bg": "red;}</style><script>",
            "color.text": "expression(alert(1))",
            radius: 1e9,
            space: "8;x",
          },
        },
      },
      defaultTheme: "mica",
      embedSource: false,
    });
    expect(result.svg).not.toBeNull();
    // Only the library's own fragment references (clip paths, the arrow marker) may say url(.
    expect(result.svg).not.toMatch(/url\((?!#)|<script|expression\(|1000000000|evil/);
    expect(result.diagnostics.map((d) => d.code)).toContain("W504");
  });

  it("a source past each cap is refused before layout, and one past this package's length is never handed over", async () => {
    let deep = 'screen "A"\n';
    for (let i = 1; i <= 20; i++) deep += `${"  ".repeat(i)}column\n`;
    expect(validate(deep).map((d) => d.code)).toContain("E701");
    const many = `${Array.from({ length: 51 }, (_, i) => `screen "S${i}"\n  text "x"`).join("\n")}\n`;
    expect(validate(many).some((d) => d.severity === "error")).toBe(true);
    const tooLong = `screen "A"\n${'  text "aaaaaaaaaa"\n'.repeat(4000)}`;
    expect(tooLong.length).toBeGreaterThan(MAX_SOURCE_LENGTH.wirelith);
    expect(await renderDiagram("wirelith", tooLong, LIGHT)).toMatchObject({ ok: false, message: expect.stringContaining("too long") });
  });

  it("ids that collide with the page's and link targets that look like URLs are refused or scoped", () => {
    expect(validate('screen "A" #http://evil.example\n  text "x"').some((d) => d.severity === "error")).toBe(true);
    expect(validate('screen "A"\n  button "Go" -> #javascript').map((d) => d.code)).toContain("E401");
    const out = hostile('screen "A" #mica-diagram-1\n  button "Go" #app -> #mica-diagram-1')!;
    for (const el of Array.from(out.svg.querySelectorAll("[id]"))) {
      expect(el.getAttribute("id")!.startsWith("mica-diagram-9-")).toBe(true);
    }
    expect(out.svg.querySelector("[href]")).toBeNull();
  });
});

describe("the shared diagnostics fixture (fixtures/wireframe-diagnostics.json)", () => {
  it.each([...fixture.good, ...fixture.bad].map((c) => [c.name, c] as const))("%s", (_name, c) => {
    expect(validate(c.source).map((d) => ({ code: d.code, severity: d.severity, line: d.line }))).toEqual(
      c.expected.map(({ code, severity, line }) => ({ code, severity, line })),
    );
  });

  it("the starter wireframe is one of its clean cases", () => {
    expect(fixture.good.find((c) => c.name === "starter")!.source).toBe(WIREFRAME_STARTER_SOURCE);
  });
});

describe("a downloaded SVG carries its source", () => {
  it("in the element the language's tools read back; the drawing in the page never does", async () => {
    const result = await renderDiagram("wirelith", TWO_SCREENS, LIGHT);
    if (!result.ok) throw new Error(result.message);
    expect(result.svg.querySelector("metadata")).toBeNull();
    const file = await standaloneDiagramSvg(result, { embedSource: TWO_SCREENS });
    expect(extractSource(file)).toBe(TWO_SCREENS);
    expect(extractSource(await standaloneDiagramSvg(result))).toBeNull();
  });

  it("names the specification version the pinned library implements", () => {
    expect(WIRELITH_SPEC_VERSION).toBe(SPEC_VERSION);
  });
});
