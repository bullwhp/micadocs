// SPDX-License-Identifier: MIT
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { diagramFontFaceCss, diagramFontName, diagramFontStack, ensureDiagramFont, facesFor, needsRange, workerFontFaces } from "../src/font.js";
import { configureDiagrams } from "../src/settings.js";

const WOFF2 = new Uint8Array([0x77, 0x4f, 0x46, 0x32, 1, 2, 3, 4]);
const FAMILY = "Example Sans";

// The subset ranges of an example font split into a Latin file and a Latin
// Extended file, upright and italic. The two ranges overlap at a few points.
const LATIN =
  "U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, " +
  "U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD";
const LATIN_EXT =
  "U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+0304, U+0308, U+0329, " +
  "U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20AB, U+20AD-20C4, U+2113, U+2C60-2C7F, U+A720-A7FF";

const FACES = [
  { source: "/fonts/latin.woff2", style: "normal", weight: "400 700", unicodeRange: LATIN },
  { source: "/fonts/latin-italic.woff2", style: "italic", weight: "400 700", unicodeRange: LATIN },
  { source: "/fonts/latin-ext.woff2", style: "normal", weight: "400 700", unicodeRange: LATIN_EXT },
  { source: "/fonts/latin-ext-italic.woff2", style: "italic", weight: "400 700", unicodeRange: LATIN_EXT },
] as const;

function svgWith(text: string, italic = false): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  const label = document.createElementNS("http://www.w3.org/2000/svg", "text");
  label.textContent = text;
  if (italic) label.setAttribute("font-style", "italic");
  svg.appendChild(label);
  return svg;
}

const names = (svg: SVGSVGElement) => facesFor(svg).map((face) => String(face.source).replace(/^\/fonts\/|\.woff2$/g, ""));

let fetched: string[];
beforeEach(() => {
  fetched = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      fetched.push(url);
      return new Response(WOFF2);
    }),
  );
  configureDiagrams({ font: { family: FAMILY, faces: FACES } });
});
afterEach(() => {
  vi.unstubAllGlobals();
  configureDiagrams({ font: null });
});

describe("with no font from the host", () => {
  it("drawings use system fonts, nothing is fetched and nothing is embedded", async () => {
    configureDiagrams({ font: null });
    expect(diagramFontName()).toBeNull();
    expect(diagramFontStack()).toMatch(/^ui-sans-serif, system-ui/);
    expect(facesFor(svgWith("Łódź", true))).toEqual([]);
    expect(await diagramFontFaceCss(svgWith("Łódź", true))).toBe("");
    expect(await workerFontFaces()).toBeNull();
    expect(fetched).toEqual([]);
  });
});

describe("which of the host's faces an image embeds", () => {
  it("the first upright face always; a later subset only for a character it alone covers; italic only when drawn", () => {
    expect(names(svgWith("Owner → Account"))).toEqual(["latin"]);
    expect(names(svgWith("Łódź"))).toEqual(["latin", "latin-ext"]);
    expect(names(svgWith("note", true))).toEqual(["latin", "latin-italic"]);
  });

  it("needsRange knows Latin-1 and the punctuation the first file also covers", () => {
    expect(needsRange("café — “quotes” € ™", LATIN_EXT, [LATIN])).toBe(false);
    expect(needsRange("Ğ", LATIN_EXT, [LATIN])).toBe(true);
  });
});

describe("diagramFontFaceCss", () => {
  it("embeds the host's bytes as data: URLs only, under the host's family", async () => {
    const css = await diagramFontFaceCss(svgWith("Ł", true));
    const rules = css.split("\n");
    expect(rules).toHaveLength(4);
    for (const rule of rules) {
      expect(rule).toContain(`font-family:"${FAMILY}"`);
      expect(rule).toMatch(/src:url\(data:font\/woff2;base64,[A-Za-z0-9+/=]+\) format\("woff2"\)/);
      expect(rule).not.toMatch(/url\((?!data:font\/woff2;base64,)/);
    }
    // Only the page's own origin was asked, for the faces the host named.
    expect(fetched).toHaveLength(4);
    expect(fetched.every((url) => url.startsWith(`${location.origin}/fonts/`))).toBe(true);
  });

  it("takes bytes as they are, with no request at all", async () => {
    configureDiagrams({ font: { family: FAMILY, faces: [{ source: WOFF2 }, { source: WOFF2.buffer.slice(0), style: "italic" }] } });
    const css = await diagramFontFaceCss(svgWith("x", true));
    expect(css.split("\n")).toHaveLength(2);
    expect(css).toContain("font-weight:400;");
    expect(css).not.toContain("unicode-range");
    expect(fetched).toEqual([]);
    const forWorker = await workerFontFaces();
    expect(forWorker?.family).toBe(FAMILY);
    expect(forWorker?.faces).toHaveLength(2);
  });

  it("never embeds bytes that are not WOFF2, and an unreadable face just falls back", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("<html>not a font</html>")));
    configureDiagrams({ font: { family: FAMILY, faces: FACES } });
    expect(await diagramFontFaceCss(svgWith("x"))).toBe("");
    vi.stubGlobal("fetch", vi.fn(async () => new Response("gone", { status: 404 })));
    configureDiagrams({ font: { family: FAMILY, faces: FACES } });
    expect(await diagramFontFaceCss(svgWith("x"))).toBe("");
    configureDiagrams({ font: { family: FAMILY, faces: [{ source: new TextEncoder().encode("<svg onload=alert(1)>") }] } });
    expect(await diagramFontFaceCss(svgWith("x"))).toBe("");
  });
});

describe("registering the host's faces with the page", () => {
  // jsdom has neither FontFace nor document.fonts, so both are stood in for.
  let added: Array<{ family: string; weight: string | undefined }>;
  let loads: number;
  let failLoad: boolean;

  beforeEach(() => {
    added = [];
    loads = 0;
    failLoad = false;
    vi.stubGlobal(
      "FontFace",
      class {
        readonly weight: string | undefined;
        constructor(
          readonly family: string,
          _source: ArrayBuffer,
          descriptors?: { weight?: string },
        ) {
          this.weight = descriptors?.weight;
        }
        async load() {
          loads++;
          if (failLoad) throw new Error("not a font");
          return this;
        }
      },
    );
    Object.defineProperty(document, "fonts", { configurable: true, value: { add: (face: (typeof added)[number]) => added.push(face) } });
  });
  afterEach(() => {
    delete (document as unknown as { fonts?: unknown }).fonts;
  });

  const UPRIGHT = [{ source: "/fonts/latin.woff2", weight: "400" }, { source: "/fonts/latin-bold.woff2", weight: "700" }];

  it("adds each face once, however many drawings ask", async () => {
    configureDiagrams({ font: { family: FAMILY, faces: UPRIGHT } });
    await Promise.all([ensureDiagramFont(), ensureDiagramFont()]);
    await ensureDiagramFont();
    expect(added.map((face) => [face.family, face.weight])).toEqual([[FAMILY, "400"], [FAMILY, "700"]]);
    expect(loads).toBe(2);
    expect(fetched).toHaveLength(2);
  });

  it("tries a face again when its bytes could not be read the first time", async () => {
    let online = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        fetched.push(url);
        if (!online) throw new TypeError("Failed to fetch");
        return new Response(WOFF2);
      }),
    );
    configureDiagrams({ font: { family: FAMILY, faces: UPRIGHT } });
    await ensureDiagramFont();
    expect(added).toEqual([]);
    online = true;
    await ensureDiagramFont();
    expect(added.map((face) => face.weight)).toEqual(["400", "700"]);
    // And once they are in, they are not asked for or added again.
    await ensureDiagramFont();
    expect(added).toHaveLength(2);
    expect(fetched).toHaveLength(4);
  });

  it("tries only the face that failed, and leaves the one that loaded alone", async () => {
    let boldStatus = 503;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        fetched.push(url);
        return url.includes("bold") ? new Response(boldStatus === 200 ? WOFF2 : "busy", { status: boldStatus }) : new Response(WOFF2);
      }),
    );
    configureDiagrams({ font: { family: FAMILY, faces: UPRIGHT } });
    await ensureDiagramFont();
    expect(added.map((face) => face.weight)).toEqual(["400"]);
    boldStatus = 200;
    await ensureDiagramFont();
    expect(added.map((face) => face.weight)).toEqual(["400", "700"]);
    expect(fetched.filter((url) => url.includes("bold"))).toHaveLength(2);
    expect(fetched.filter((url) => !url.includes("bold"))).toHaveLength(1);
  });

  it("does not register again bytes that were read but would not load as a font", async () => {
    failLoad = true;
    configureDiagrams({ font: { family: FAMILY, faces: [{ source: WOFF2 }] } });
    await ensureDiagramFont();
    await ensureDiagramFont();
    expect(loads).toBe(1);
    expect(added).toHaveLength(1);
  });

  it("starts over when the host changes the font", async () => {
    configureDiagrams({ font: { family: FAMILY, faces: [{ source: WOFF2 }] } });
    await ensureDiagramFont();
    configureDiagrams({ font: { family: "Other Sans", faces: [{ source: WOFF2 }] } });
    await ensureDiagramFont();
    expect(added.map((face) => face.family)).toEqual([FAMILY, "Other Sans"]);
  });
});

describe("a font from another origin", () => {
  it.each(["https://fonts.example/a.woff2", "//fonts.example/a.woff2", "http://localhost:9/a.woff2", "data:font/woff2;base64,d09GMg==", "javascript:alert(1)"])(
    "%s is never fetched",
    async (source) => {
      const fetchSpy = vi.fn(async () => new Response(WOFF2));
      vi.stubGlobal("fetch", fetchSpy);
      configureDiagrams({ font: { family: FAMILY, faces: [{ source }] } });
      expect(await diagramFontFaceCss(svgWith("x"))).toBe("");
      expect(await workerFontFaces()).toBeNull();
      expect(fetchSpy).not.toHaveBeenCalled();
    },
  );

  it("a request for a same-origin face refuses to follow a redirect", async () => {
    const fetchSpy = vi.fn(async (_url: string, _init?: RequestInit) => new Response(WOFF2));
    vi.stubGlobal("fetch", fetchSpy);
    configureDiagrams({ font: { family: FAMILY, faces: [{ source: "/fonts/a.woff2" }] } });
    await diagramFontFaceCss(svgWith("x"));
    expect(fetchSpy.mock.calls[0]![1]).toMatchObject({ redirect: "error" });
  });
});

describe("what the host may say about a face", () => {
  it("is checked, because it is written into CSS and SVG", () => {
    const face = { source: WOFF2 };
    expect(() => configureDiagrams({ font: { family: 'x"; } body { display: none', faces: [face] } })).toThrow(TypeError);
    expect(() => configureDiagrams({ font: { family: "x'</style>", faces: [face] } })).toThrow(TypeError);
    expect(() => configureDiagrams({ font: { faces: [{ ...face, weight: "400; src: url(https://evil.example/f)" }] } })).toThrow(TypeError);
    expect(() => configureDiagrams({ font: { faces: [{ ...face, unicodeRange: "U+0-FF; } body {" }] } })).toThrow(TypeError);
    expect(() => configureDiagrams({ font: { faces: [{ ...face, style: "oblique 10deg" as "italic" }] } })).toThrow(TypeError);
    // A refused font leaves the earlier settings in place.
    expect(diagramFontName()).toBe(FAMILY);
  });
});
