// SPDX-License-Identifier: MIT
/**
 * The Mermaid renderer. This is the only module that imports the library,
 * and it is reached only through the registry's dynamic import, so a document
 * without a `mermaid` fence never loads it.
 *
 * Its output is raw renderer markup and goes straight to the sanitizer. The
 * configuration here is the first layer, not the last:
 *
 * - `securityLevel: "strict"`: no click handlers, no script links.
 * - `htmlLabels: false`: labels are SVG `<text>` and `<tspan>`, so there is
 *   no `<foreignObject>` (HTML inside SVG) to sanitize, and the result can be
 *   drawn to a canvas for a PNG without tainting it. Markdown strings still
 *   give bold and italic, and `<br/>` still breaks a line.
 * - `secure` lists every key a document's own init directive must not
 *   change: the defaults, plus `htmlLabels`, `themeCSS` (author CSS),
 *   `fontFamily` and `altFontFamily` (free text that the library writes into
 *   the drawing's style sheet), the sanitizer configuration the library uses
 *   inside, and the id and math settings. The library drops a secure key
 *   wherever it stands in a directive, so the font cannot be set through the
 *   theme variables or a diagram's own section either. A directive may still
 *   choose a theme, colours, curves and layout.
 * - `suppressErrorRendering`: a parse error is thrown to the caller, never
 *   drawn as the library's own error graphic.
 * - Journeys draw their labels as SVG text, wrapped to their boxes, and two
 *   drawing faults are corrected around the render (see `mermaid-fixes.ts`).
 *
 * One thing has to be settled before the library draws at all. It lays a
 * diagram out in the page itself, so whatever in a diagram names an address
 * is asked for by the browser then, long before the sanitizer sees the
 * result. `loadsAnAddress` finds every way a source has of naming one, and
 * such a source is refused before anything is drawn.
 */
import mermaid, { type MermaidConfig } from "mermaid";
import { diagramFontStack } from "./font.js";
import {
  canvasTextMeasurer,
  JOURNEY_BOX,
  restoreHoppedEdgeDashes,
  wrapJourneyLabels,
  type TextMeasurer,
  type WrappedJourney,
} from "./mermaid-fixes.js";
import { DiagramSyntaxError } from "./errors.js";
import type { DiagramRenderer, DiagramTheme } from "./registry.js";
import { namesStyleLoader, referenceInFrontMatter, referenceInStyleStatement, spellsLoader, unreadableSetting } from "./style-loaders.js";

const SECURE_KEYS = [
  "secure", "securityLevel", "startOnLoad", "maxTextSize", "suppressErrorRendering", "maxEdges",
  "htmlLabels", "themeCSS", "dompurifyConfig", "arrowMarkerAbsolute", "deterministicIds",
  "deterministicIDSeed", "legacyMathML", "forceLegacyMathML", "fontFamily", "altFontFamily",
];

/** What a source that names an address to load is refused with. Nothing of the source is in it. */
export const DIAGRAM_LOADS_MESSAGE = "This diagram could not be displayed: it names an address to load, and a diagram loads nothing.";

/** The most values looked at in what the library parsed. A source that makes more is refused. */
const MAX_PARSED_VALUES = 500_000;

/**
 * Walk everything reachable from `root` by its own properties and through
 * arrays, maps and sets, and say whether `found` holds for any value.
 * `found` is given each value with the property name it sits under and the
 * name its holder sits under. Running out of the budget answers true.
 */
function anyValue(root: unknown, found: (value: unknown, key: string | null, holderKey: string | null) => boolean): boolean {
  const seen = new Set<object>();
  let budget = MAX_PARSED_VALUES;
  const stack: Array<[value: unknown, key: string | null, holderKey: string | null]> = [[root, null, null]];
  while (stack.length) {
    const [value, key, holderKey] = stack.pop()!;
    if (--budget < 0) return true;
    if (found(value, key, holderKey)) return true;
    if (typeof value !== "object" || value === null || seen.has(value)) continue;
    seen.add(value);
    // The library's parsers hold no page nodes, and a node's properties lead to the whole page.
    if (typeof Node !== "undefined" && value instanceof Node) continue;
    if (value instanceof Map) {
      for (const [entryKey, entry] of value) {
        stack.push([entry, typeof entryKey === "string" ? entryKey : key, holderKey]);
        if (typeof entryKey !== "string") stack.push([entryKey, key, holderKey]);
      }
    } else if (value instanceof Set || Array.isArray(value)) {
      for (const entry of value) stack.push([entry, key, holderKey]);
    } else {
      for (const name of Object.keys(value)) stack.push([(value as Record<string, unknown>)[name], name, key]);
    }
  }
  return false;
}

const isSet = (value: unknown): boolean => value !== undefined && value !== null && value !== "" && value !== false;

/** A reference to something inside the drawing, written plainly. A source that writes one is refused before the parser is asked. */
const OWN_REFERENCE_RE = /url\(#[\w-]+\)/g;

/**
 * The names of the calls on a parser that take no argument and give back
 * something it holds. Some parsers keep what they read where no property
 * leads, and give it only through such a call.
 */
function readersOf(db: object): string[] {
  const names = new Set<string>();
  for (let holder: object | null = db; holder && holder !== Object.prototype; holder = Object.getPrototypeOf(holder) as object | null) {
    for (const name of Object.getOwnPropertyNames(holder)) {
      if (!name.startsWith("get")) continue;
      const value = Object.getOwnPropertyDescriptor(holder, name)?.value as unknown;
      if (typeof value === "function" && value.length === 0) names.add(name);
    }
  }
  return [...names];
}

/**
 * Whether drawing `source` would make the browser ask for an address. These
 * are the ways the pinned library has, each found in a browser with no
 * content security policy:
 *
 * - A flowchart node drawn as an image (`A@{ img: "…" }`): the library
 *   loads the image to measure it. The node's data is YAML, where a key can
 *   be quoted or escaped, so this is read from what the parser made of it,
 *   not from the text: any parsed value under the name `img`.
 * - A sequence diagram participant with an icon
 *   (`properties A: {"icon": "…"}`): drawn as an image by its address.
 *   Read from the parsed diagram too: an `icon` among a participant's
 *   `properties`.
 * - A style statement or a theme value that holds `url()` or another CSS
 *   function that loads (`classDef`, `style`, `themeVariables`): it reaches
 *   the page's styles.
 *
 * For the third, the library changes a source several times before a style
 * is written, and each change can make a name that was not there: it takes
 * directives out of the middle of a line, deletes a semicolon from a style
 * statement, and its parsers delete another. So the name is looked for at
 * every stage the library gives a view of, by every reading
 * (`style-loaders.ts`), and a name found anywhere, in a label too, refuses
 * the diagram:
 *
 * 1. the source as it is written;
 * 2. the configuration as the library parsed it, after JSON and YAML
 *    escapes, where a value or a name with a backslash, a comment, a
 *    control character or a character reference is refused outright, as is
 *    a reference in front matter;
 * 3. the text the library hands its grammar, with front matter, directives
 *    and comment lines taken out and its marks put where it will resolve a
 *    character reference. A style statement in it with a backslash or a
 *    reference is refused outright;
 * 4. every text the parser then holds, which is what the style sheet and
 *    the drawing are written from, and the class definitions the library's
 *    renderer asks the parser for.
 *
 * Anything that cannot be checked counts as naming an address.
 */
async function loadsAnAddress(source: string, config: unknown): Promise<boolean> {
  try {
    if (namesStyleLoader(source) || referenceInFrontMatter(source)) return true;
    const setting = (value: unknown, key: string | null): boolean => (typeof value === "string" && unreadableSetting(value)) || (key !== null && unreadableSetting(key));
    if (anyValue(config, setting)) return true;
    const diagram = await mermaid.mermaidAPI.getDiagramFromText(source);
    // What the grammar read: the library keeps it on the diagram.
    const read: unknown = diagram.text;
    if (typeof read !== "string" || namesStyleLoader(read) || referenceInStyleStatement(read)) return true;
    const db = diagram.db as Record<string, unknown>;
    // What a parser holds is reached through its own properties and through the calls that give back what it holds.
    const parsed: unknown[] = [db];
    for (const reader of readersOf(db)) {
      try {
        const held = (db[reader] as () => unknown).call(db);
        // A call that answers later has nothing to look at now, and its failure is no one's to handle.
        if (held instanceof Promise) held.catch(() => undefined);
        else parsed.push(held);
      } catch {
        // The call needs an argument after all, or has nothing to give for this diagram.
      }
    }
    const renderer = diagram.renderer as { getClasses?: (text: string, diagram: unknown) => unknown } | undefined;
    // Asked as the library asks, and looked at before anything else can change what the parser holds.
    if (typeof renderer?.getClasses === "function") parsed.push(renderer.getClasses(read, diagram));
    const spelled = new Map<string, boolean>();
    const spells = (text: string): boolean => {
      let answer = spelled.get(text);
      if (answer === undefined) {
        // The library's own themes hold references into the drawing itself (`url(#drop-shadow)`), which load nothing.
        answer = spellsLoader(text.replace(OWN_REFERENCE_RE, " "));
        spelled.set(text, answer);
      }
      return answer;
    };
    return anyValue(
      parsed,
      (value, key, holderKey) =>
        (isSet(value) && (key === "img" || (key === "icon" && holderKey === "properties"))) || (typeof value === "string" && spells(value)) || (key !== null && spells(key)),
    );
  } catch {
    return true;
  }
}

/** The longest source rendered at all. Past it the block shows its source with a note. */
export const MAX_DIAGRAM_SOURCE_CHARS = 50_000;

function config(theme: DiagramTheme, journey: WrappedJourney | null, fontFamily: string): MermaidConfig {
  return {
    startOnLoad: false,
    securityLevel: "strict",
    htmlLabels: false,
    suppressErrorRendering: true,
    maxTextSize: MAX_DIAGRAM_SOURCE_CHARS,
    maxEdges: 500,
    secure: SECURE_KEYS,
    theme: "base",
    darkMode: theme.dark,
    fontFamily,
    // Natural size: a wide diagram scrolls inside its block instead of shrinking until it cannot be read.
    flowchart: { useMaxWidth: false },
    sequence: { useMaxWidth: false },
    er: { useMaxWidth: false },
    gantt: { useMaxWidth: false },
    state: { useMaxWidth: false },
    class: { useMaxWidth: false },
    journey: {
      useMaxWidth: false,
      // SVG text, not a <foreignObject> the sanitizer would remove. The wrapping is done in mermaid-fixes.ts.
      textPlacement: "tspan",
      taskFontFamily: fontFamily,
      taskFontSize: JOURNEY_BOX.fontSize,
      width: journey?.width ?? JOURNEY_BOX.width,
      height: journey?.height ?? JOURNEY_BOX.height,
    },
    // This package's own CSS, never a document's (`themeCSS` is a secure key).
    // The library colours a journey's section title with its box's own fill,
    // so as SVG text it would vanish into the box.
    themeCSS: `text.journey-section { fill: ${theme.text}; }`,
    pie: { useMaxWidth: false },
    mindmap: { useMaxWidth: false },
    timeline: { useMaxWidth: false },
    themeVariables: {
      darkMode: theme.dark,
      fontFamily,
      fontSize: "14px",
      background: theme.background,
      primaryColor: theme.subtle,
      primaryTextColor: theme.text,
      primaryBorderColor: theme.primary,
      secondaryColor: theme.surface,
      tertiaryColor: theme.background,
      lineColor: theme.text,
      textColor: theme.text,
      mainBkg: theme.subtle,
      nodeBorder: theme.primary,
      clusterBkg: theme.surface,
      clusterBorder: theme.border,
      edgeLabelBackground: theme.background,
      noteBkgColor: theme.surface,
      noteBorderColor: theme.border,
      noteTextColor: theme.text,
      actorBkg: theme.subtle,
      actorBorder: theme.primary,
      actorTextColor: theme.text,
      signalColor: theme.text,
      signalTextColor: theme.text,
      labelBoxBkgColor: theme.subtle,
      labelBoxBorderColor: theme.primary,
      labelTextColor: theme.text,
    },
  };
}

/** The 1-based line an error message names ("Parse error on line 3", "line 2, column 5"), if it names one. */
export function errorLine(message: string): number | null {
  const match = /\bline (\d+)/i.exec(message);
  return match ? Number(match[1]) : null;
}

/**
 * A short message that can be read: the library's first line without its
 * "on line N:" (the caller adds the line itself), and the token it stopped
 * at when it names one. The caret drawing and the long list of expected
 * tokens that follow are left out.
 */
export function errorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  const lines = raw
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  const first = (lines[0] ?? "Unknown error").replace(/\s*on line \d+\s*:?\s*$/i, "").replace(/[:\s]+$/, "") || "Unknown error";
  const got = /\bgot '([^']{1,40})'/.exec(raw);
  return (got ? `${first}: unexpected '${got[1]}'` : first).slice(0, 300);
}

let lastConfigKey = "";
let measure: { font: string; measurer: TextMeasurer } | null = null;

/** Configure the library for `theme`, and for a journey's box size, unless it already is. */
function initialize(theme: DiagramTheme, journey: WrappedJourney | null): void {
  const fontFamily = diagramFontStack();
  const key = JSON.stringify([theme, journey?.width, journey?.height, fontFamily]);
  if (key !== lastConfigKey) {
    // The configuration is global, which is why renders run one at a time.
    mermaid.initialize(config(theme, journey, fontFamily));
    lastConfigKey = key;
  }
}

/** How a renderer of the diagram library is made. */
export interface MermaidRendererOptions {
  /**
   * Whether a source that names an address to load is refused before it is
   * drawn. Only a document that can load nothing may go without: the
   * browser tests draw every such source in the diagram frame this way, to
   * show that the frame holds by itself.
   */
  checkSource: boolean;
}

export function createMermaidRenderer(options: MermaidRendererOptions): DiagramRenderer {
  return {
    async renderSvg(source: string, theme: DiagramTheme, id: string): Promise<string> {
      initialize(theme, null);
      try {
        // Parse what the document says, so that an error names its own line; draw the wrapped copy.
        const parsed = await mermaid.parse(source);
        if (options.checkSource && (await loadsAnAddress(source, parsed.config))) throw new DiagramSyntaxError(DIAGRAM_LOADS_MESSAGE, null);
        let journey: WrappedJourney | null = null;
        if (parsed.diagramType === "journey") {
          // Measured once the drawing font is ready (the caller waits for it
          // first), and wrapped for the document's own box sizes when it sets
          // them: its directive applies over this configuration.
          const font = `${JOURNEY_BOX.fontSize}px ${diagramFontStack()}`;
          if (measure?.font !== font) measure = { font, measurer: canvasTextMeasurer(font) };
          journey = wrapJourneyLabels(source, measure.measurer, parsed.config?.journey ?? {});
          initialize(theme, journey);
        }
        const { svg } = await mermaid.render(id, journey?.source ?? source);
        return restoreHoppedEdgeDashes(svg);
      } catch (error) {
        if (error instanceof DiagramSyntaxError) throw error;
        const message = errorMessage(error);
        throw new DiagramSyntaxError(message, errorLine(error instanceof Error ? error.message : message));
      } finally {
        // The library draws in a temporary element that it normally removes. Make sure.
        document.getElementById(`d${id}`)?.remove();
      }
    },
  };
}

/** The renderer every caller but those tests uses: it checks each source. */
export const mermaidRenderer: DiagramRenderer = createMermaidRenderer({ checkSource: true });
