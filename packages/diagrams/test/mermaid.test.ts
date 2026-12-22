// SPDX-License-Identifier: MIT
// @vitest-environment jsdom
// The real diagram library, with no mock. jsdom has no layout, so sizes come
// from a fixed stand-in box: positions are not real, but the markup is what
// the library writes, and it goes through the real sanitizer.
import mermaid from "mermaid";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { DIAGRAM_LOADS_MESSAGE, errorLine, errorMessage, mermaidRenderer } from "../src/mermaid.js";
import { clearDiagramCache, renderDiagram } from "../src/render.js";
import { namesStyleLoader, spellsLoader } from "../src/style-loaders.js";
import { LIGHT, stubSvgLayout } from "./helpers.js";

beforeAll(stubSvgLayout);
beforeEach(clearDiagramCache);

describe("error messages", () => {
  it("finds the line a message names", () => {
    expect(errorLine("Parse error on line 3:\n...")).toBe(3);
    expect(errorLine("Lexical error on line 2, column 5")).toBe(2);
    expect(errorLine("No diagram type detected")).toBeNull();
  });

  it("keeps the first line and the token it stopped at, without the caret drawing or the list of expected tokens", () => {
    const raw = "Parse error on line 3:\n...LR  A -->\n----------^\nExpecting 'AMP', 'COLON', 'DOWN', got 'EOF'";
    expect(errorMessage(new Error(raw))).toBe("Parse error: unexpected 'EOF'");
    expect(errorMessage(new Error(""))).toBe("Unknown error");
    expect(errorMessage("x".repeat(1000))).toHaveLength(300);
  });

  it("a source the library cannot read is a syntax error with its line, and never a drawing of the error", async () => {
    await expect(mermaidRenderer.renderSvg("flowchart LR\n  A -->", LIGHT, "mica-diagram-900")).rejects.toMatchObject({
      name: "DiagramSyntaxError",
      message: "Parse error: unexpected 'EOF'",
      line: 3,
    });
    expect(document.querySelector("svg")).toBeNull();
    expect(await renderDiagram("mermaid", "flowchart LR\n  A -->", LIGHT)).toEqual({
      ok: false,
      lang: "mermaid",
      message: "Parse error: unexpected 'EOF'",
      line: 3,
    });
  });
});

describe("drawing", () => {
  it("draws a flowchart under the id it was given, with labels as SVG text", async () => {
    const markup = (await mermaidRenderer.renderSvg("flowchart LR\n  A[Start] --> B[End]", LIGHT, "mica-diagram-901")) as string;
    expect(markup).toMatch(/^<svg[^>]* id="mica-diagram-901"/);
    expect(markup).not.toContain("<foreignObject");
    expect(markup).toContain("Start");
    // Nothing is left behind in the page.
    expect(document.getElementById("dmica-diagram-901")).toBeNull();
  });

  it("comes out of renderDiagram sanitized, sized, and styled only under its own id", async () => {
    const result = await renderDiagram("mermaid", "flowchart LR\n  A[Start] --> B[End]", LIGHT);
    if (!result.ok) throw new Error(result.message);
    expect(result.width).toBeGreaterThan(0);
    expect(result.height).toBeGreaterThan(0);
    expect(result.svg.textContent).toContain("Start");
    const css = result.svg.querySelector("style")!.textContent!;
    expect(css.length).toBeGreaterThan(100);
    for (const rule of css.split("\n")) expect(rule.startsWith(`#${result.svg.id}`)).toBe(true);
    expect(css).not.toContain("@");
  });

  it("draws a journey's labels as SVG text, wrapped to their boxes", async () => {
    const source = "journey\n  title A visit\n  section Discover\n    Sees a customer's post about the product on a social network: 5: Visitor\n";
    const markup = (await mermaidRenderer.renderSvg(source, LIGHT, "mica-diagram-902")) as string;
    expect(markup).not.toContain("<foreignObject");
    expect(markup).toContain("<tspan");
    const result = await renderDiagram("mermaid", source, LIGHT);
    expect(result.ok).toBe(true);
  });
});

describe("what a document's own directive cannot change", () => {
  it("keeps strict security, SVG labels and its own CSS out, whatever the directive asks", async () => {
    const source =
      '%%{init: {"securityLevel": "loose", "htmlLabels": true, "flowchart": {"htmlLabels": true}, ' +
      '"themeCSS": "body { display: none } .planted { color: red }", "maxTextSize": 99999999}}%%\n' +
      'flowchart LR\n  A["<b>bold</b> label"] --> B\n  click A href "javascript:alert(1)"\n  click B call alert(1)';
    const markup = (await mermaidRenderer.renderSvg(source, LIGHT, "mica-diagram-903")) as string;
    expect(markup).not.toContain("<foreignObject");
    expect(markup).not.toContain(".planted");
    expect(markup).not.toContain("javascript:");
    const result = await renderDiagram("mermaid", source, LIGHT);
    if (!result.ok) throw new Error(result.message);
    expect(result.svg.querySelector("a, script, foreignObject")).toBeNull();
    const serialized = new XMLSerializer().serializeToString(result.svg);
    expect(serialized).not.toMatch(/\son[a-z]+=/i);
    expect(serialized).not.toContain("javascript:");
    expect(serialized).not.toContain("planted");
  });

  it("keeps the font this package set: a font name is free text the library writes into the style sheet", async () => {
    const planted = "Planted; position: fixed; top: 0; left: 0; width: 100vw; height: 100vh; z-index: 2147483647";
    const directive = (config: object) => `%%{init: ${JSON.stringify(config)}}%%\n`;
    const sources = [
      directive({ fontFamily: planted }) + "flowchart LR\n  A --> B",
      directive({ altFontFamily: planted }) + "flowchart LR\n  A --> B",
      directive({ themeVariables: { fontFamily: "Planted" } }) + "flowchart LR\n  A --> B",
      directive({ gantt: { fontFamily: "Planted" } }) + "gantt\n  title A plan\n  dateFormat YYYY-MM-DD\n  section One\n  Task A :a1, 2030-01-01, 3d",
      `---\nconfig:\n  fontFamily: "${planted}"\n---\nflowchart LR\n  A --> B`,
    ];
    let id = 910;
    for (const source of sources) {
      const markup = (await mermaidRenderer.renderSvg(source, LIGHT, `mica-diagram-${id++}`)) as string;
      expect(markup, source).not.toContain("Planted");
      expect(markup, source).not.toContain("z-index: 2147483647");
      expect(markup, source).not.toContain("z-index:2147483647");
    }
    const result = await renderDiagram("mermaid", sources[0]!, LIGHT);
    if (!result.ok) throw new Error(result.message);
    expect(result.svg.querySelector("style")?.textContent).not.toMatch(/Planted|position: ?fixed/);
  });
});

// The library lays a diagram out in the page, so an address in a diagram
// would be asked for while it draws, before the sanitizer sees anything.
describe("a source that names an address to load", () => {
  const ADDRESS = "https://evil.example/x";
  const directive = (config: object) => `%%{init: ${JSON.stringify(config)}}%%\n`;
  const FLOW = "flowchart LR\n  A --> B";
  const STATE = "stateDiagram-v2\n  [*] --> A\n";

  const XY = 'xychart-beta\n  title "S"\n  x-axis [a, b]\n  y-axis "N" 0 --> 10\n  bar [3, 7]';
  /** A theme value that the library writes onto the drawing as it is. */
  const themed = (value: string) => directive({ themeVariables: { xyChart: { backgroundColor: value } } }) + XY;

  /**
   * `url(` as a style sheet could be handed it, one way of writing it each:
   * what ends a hex escape, how long one may be, what else a backslash may
   * stand before, and what a style sheet drops from the middle of a name.
   */
  const ESCAPED: Array<[name: string, value: string]> = [
    ["an escape ended by a carriage return and a line feed", `\\75\r\nrl(${ADDRESS})`],
    ["three escapes, each ended by a carriage return and a line feed", `\\75\r\n\\72\r\n\\6c\r\n(${ADDRESS})`],
    ["an escape ended by a carriage return", `\\75\rrl(${ADDRESS})`],
    ["an escape ended by a line feed", `\\75\nrl(${ADDRESS})`],
    ["an escape ended by a form feed", `\\75\frl(${ADDRESS})`],
    ["an escape ended by a tab", `\\75\trl(${ADDRESS})`],
    ["an escape ended by a space", `\\75 rl(${ADDRESS})`],
    ["an escape of six digits", `\\000075rl(${ADDRESS})`],
    ["an escape of six digits and a space", `\\000075 rl(${ADDRESS})`],
    ["an escape of seven digits", `\\0000075rl(${ADDRESS})`],
    ["an escape in capitals", `\\55RL(${ADDRESS})`],
    ["an escape of a letter that is no hex digit", `u\\rl(${ADDRESS})`],
    ["every letter escaped", `\\75\\72\\6C(${ADDRESS})`],
    ["an escaped bracket", `url\\28 ${ADDRESS})`],
    ["an escaped line feed in the name", `u\\\nrl(${ADDRESS})`],
    ["an escaped line feed inside a string", `"u\\\nrl(${ADDRESS})"`],
    ["an escape of no character", `u\\0 rl(${ADDRESS})`],
    ["an escape past the last character", `u\\110000 rl(${ADDRESS})`],
    ["an escape of half a pair", `u\\d800 rl(${ADDRESS})`],
    ["a NUL in the name", `u\0rl(${ADDRESS})`],
    ["a comment in the name", `u/**/rl(${ADDRESS})`],
    ["a comment with text in the name", `u/* x */rl(${ADDRESS})`],
    ["a comment that ends in the next value", `u/*,stroke:*/rl(${ADDRESS})`],
  ];

  /** A reference as the library marks it for itself while it works. */
  const MARKED = (name: string) => `${String.fromCharCode(0xfb02, 0xb0)}${name}${String.fromCharCode(0xb6, 0xdf)}`;

  /**
   * `url(` and an address with a character reference in the way, or made
   * of them. A comment between `u` and `rl(` is taken out by the library's
   * style sheet step, and a reference can write the comment. Those marked
   * are read by the state diagram's grammar alone; the others' grammars
   * stop at them with a syntax error.
   */
  const REFERENCED: Array<[name: string, value: string, only?: "state"]> = [
    ["a comment written by name", `u#sol;#ast;#ast;#sol;rl(${ADDRESS})`],
    ["a comment written by other names", `u#sol;#midast;x#midast;#sol;rl(${ADDRESS})`],
    ["a comment written by number", `u#47;#42;#42;#47;rl(${ADDRESS})`],
    ["a comment written by number with zeros before it", `u#0000000047;#0000000042;#42;#47;rl(${ADDRESS})`],
    ["a comment written by hex number", `u&#x2f;&#x2a;&#X2A;&#x2F;rl(${ADDRESS})`],
    ["a comment written as markup has references", `u&sol;&ast;&ast;&sol;rl(${ADDRESS})`, "state"],
    ["a comment written by name and number together", `u#sol;#42;&ast;#47;rl(${ADDRESS})`, "state"],
    ["a comment whose references are themselves written by reference", `u#35;sol;#35;ast;#35;ast;#35;sol;rl(${ADDRESS})`, "state"],
    ["a comment whose references are written by reference twice over", `u#35;35;sol;#35;35;ast;#35;35;ast;#35;35;sol;rl(${ADDRESS})`, "state"],
    ["a comment whose references are written by an ampersand's number", `u#38;sol;#38;ast;#38;ast;#38;sol;rl(${ADDRESS})`, "state"],
    ["a comment that holds a reference, in front of a letter by number", `u/*#42;/*/#114;l(${ADDRESS})`, "state"],
    ["a comment inside a reference", `u#11/**/4;l(${ADDRESS})`, "state"],
    ["a letter by a number of many digits", `u#00000000114;l(${ADDRESS})`],
    ["a letter by number and the bracket by name", `u#114;l#lpar;${ADDRESS})`],
    ["the bracket by a name in capitals", `url#LPAR;${ADDRESS})`],
    ["a backslash by name before a hex code", `#bsol;75rl(${ADDRESS})`],
    ["a backslash by number before a hex code", `#92;75 rl(${ADDRESS})`],
    ["an escape of the number sign before a reference's name", `u\\23 sol;\\23 ast;\\23 ast;\\23 sol;rl(${ADDRESS})`, "state"],
  ];

  const REFUSED: Array<[name: string, source: string]> = [
    ["a node drawn as an image", `flowchart LR\n  A@{ img: "${ADDRESS}" } --> B`],
    ["a node drawn as an image, its key quoted", `flowchart LR\n  A@{ "img": "${ADDRESS}", label: "x" } --> B`],
    ["a node drawn as an image, its key written with an escape", `flowchart LR\n  A@{ "\\u0069mg": "${ADDRESS}" } --> B`],
    ["a node drawn as an image from a path of the page's own site", 'flowchart LR\n  A@{ img: "logout" } --> B'],
    ["a participant with an icon", `sequenceDiagram\n  participant A\n  A->>B: hi\n  properties A: {"icon": "${ADDRESS}"}`],
    ["a class definition with url()", `${STATE}  classDef k fill:url(${ADDRESS})\n  class A k`],
    ["a class definition with URL() in capitals", `${STATE}  classDef k mask-image:URL(${ADDRESS})\n  class A k`],
    ["a class definition with url( spelled by a hex escape", `${STATE}  classDef k fill:\\75rl(${ADDRESS})\n  class A k`],
    ["a class definition with url( spelled by a character escape", `${STATE}  classDef k fill:u\\rl(${ADDRESS})\n  class A k`],
    ["a class definition with url( spelled by a numbered character", `${STATE}  classDef k fill:#117;rl(${ADDRESS})\n  class A k`],
    ["a class definition with image-set()", `${STATE}  classDef k mask-image:image-set("${ADDRESS}" 1x)\n  class A k`],
    ["a class definition with cross-fade()", `${STATE}  classDef k mask-image:-webkit-cross-fade("a.png", "b.png", 50%)\n  class A k`],
    ["a style statement in a class diagram", `classDiagram\n  class A\n  style A fill:url(${ADDRESS})`],
    ["a style statement in a block diagram", `block-beta\n  a["A"]\n  classDef k fill:url(${ADDRESS});\n  class a k`],
    ["a theme value with url()", directive({ themeVariables: { mainBkg: "url(logout)" } }) + FLOW],
    ["a theme value in a list", directive({ themeVariables: { lineColor: [`url(${ADDRESS})`] } }) + FLOW],
    ["a theme value of one kind of diagram", directive({ themeVariables: { xyChart: { backgroundColor: `url(${ADDRESS})` } } }) + 'xychart-beta\n  x-axis [a, b]\n  bar [3, 7]'],
    ["a theme value written with a JSON escape", `%%{init: {"themeVariables": {"mainBkg": "\\u0075rl(logout)"}}}%%\n${FLOW}`],
    ["a setting in front matter", `---\nconfig:\n  themeVariables:\n    mainBkg: "\\x75rl(logout)"\n---\n${FLOW}`],
    ...ESCAPED.map(([name, value]): [string, string] => [`a theme value with ${name}`, themed(value)]),
    ["a theme value in front matter with an escape ended by a carriage return and a line feed", `---\nconfig:\n  themeVariables:\n    xyChart:\n      backgroundColor: "\\\\75\\r\\nrl(${ADDRESS})"\n---\n${XY}`],
    ["a theme value with a backslash and nothing to load", themed("\\72 ed")],
    ["a theme value with a comment that does not end", themed("#fff/*")],
    ["a theme value with a line break", themed("#fff\n")],
    ...ESCAPED.filter(([, value]) => !/[\n\r]/.test(value)).map(([name, value]): [string, string] => [`a class definition with ${name}`, `${STATE}  classDef k fill:${value}\n  class A k`]),
    ["a class definition with a backslash and nothing to load", `${STATE}  classDef k fill:\\72 ed\n  class A k`],
    ["a style statement with a backslash", "classDiagram\n  class A\n  style A fill:#f96,stroke-dasharray:5\\,5"],
    ["a style statement after another statement on its line", `block-beta\n  a["A"] b["B"] style a fill:\\72 ed`],
    ["a link style with a backslash", "flowchart LR\n  A --> B\n  linkStyle 0 stroke:\\72 ed"],
    ["a class definition whose backslash is a numbered character", `${STATE}  classDef k fill:#92;72 ed\n  class A k`],
    ["a colour outside a style statement, its escape ended by two spaces", `sequenceDiagram\n  rect \\75  rl(${ADDRESS})\n  A->>B: hi\n  end`],
    ["a colour outside a style statement, with zeros before its escape", `sequenceDiagram\n  rect \\0000075rl(${ADDRESS})\n  A->>B: hi\n  end`],
    ["a colour outside a style statement, split by a comment", `sequenceDiagram\n  rect u/**/rl(${ADDRESS})\n  A->>B: hi\n  end`],
    ["a colour outside a style statement, with image-set( in escapes", `sequenceDiagram\n  rect \\69mage\\2d\tset("${ADDRESS}" 1x)\n  A->>B: hi\n  end`],
    ["a colour outside a style statement, with a named character for the bracket", `sequenceDiagram\n  rect url#lpar;${ADDRESS})\n  A->>B: hi\n  end`],
    ["an import with an escape and a named character", `sequenceDiagram\n  A->>B: #commat;\\69mport "${ADDRESS}"`],
    ["image() with a direction and no space before its string", `${STATE}  classDef k mask-image:image(rtl"${ADDRESS}")\n  class A k`],
    // What the library takes out of a source before a style is written, which joins what stood on either side.
    ["a directive in the middle of url(, in a state's class definition", `${STATE}  classDef k fill:u%%{init: {}}%%rl(${ADDRESS})\n  class A k`],
    ["a wrap directive in the middle of url(", `${STATE}  classDef k fill:u%%{wrap}%%rl(${ADDRESS})\n  class A k`],
    ["a directive in the middle of url(, in a class diagram's style statement", `classDiagram\n  class A\n  style A fill:u%%{init: {}}%%rl(${ADDRESS})`],
    ["a directive in the middle of url(, in a block diagram", `block-beta\n  a["A"] b["B"]\n  classDef k fill:u%%{init: {}}%%rl(${ADDRESS});\n  class b k`],
    ["a directive in the middle of a style statement's word", `${STATE}  class%%{init: {}}%%Def k fill:\\72 ed\n  class A k`],
    ["a semicolon in the middle of url(, in a state's class definition", `${STATE}  classDef k fill:u;rl(${ADDRESS})\n  class A k`],
    ["a semicolon in the middle of url(, in a block diagram", `block-beta\n  a["A"] b["B"]\n  classDef k fill:u;rl(${ADDRESS})\n  class b k`],
    ["a semicolon in the middle of url(, after a colour, in a state's class definition", `${STATE}  classDef k stroke:#000,fill:u;rl(${ADDRESS})\n  class A k`],
    ["a semicolon in the middle of url(, after a colour, in a class diagram's style statement", `classDiagram\n  class A\n  style A stroke:#000,fill:u;rl(${ADDRESS})`],
    ["a semicolon in the middle of url(, after a colour, in a block diagram", `block-beta\n  a["A"] b["B"]\n  classDef k stroke:#000,fill:u;rl(${ADDRESS})\n  class b k`],
    // Character references: every name and number the browser's parser knows, in each way of writing one.
    ...REFERENCED.filter(([, , only]) => !only).map(([name, value]): [string, string] => [`a class diagram's style statement with ${name}`, `classDiagram\n  class A\n  style A fill:${value};`]),
    ...REFERENCED.map(([name, value]): [string, string] => [`a state's class definition with ${name}`, `${STATE}  classDef k fill:${value};\n  class A k`]),
    ...REFERENCED.filter(([, , only]) => !only).map(([name, value]): [string, string] => [`a colour outside a style statement with ${name}`, `sequenceDiagram\n  rect ${value}\n  A->>B: hi\n  end`]),
    ["a colour outside a style statement with a comment inside a reference", `sequenceDiagram\n  rect u#11/**/4;l(${ADDRESS})\n  A->>B: hi\n  end`],
    ["a colour outside a style statement with the library's own marks for a comment", `sequenceDiagram\n  rect u${MARKED("sol")}${MARKED("ast")}${MARKED("ast")}${MARKED("sol")}rl(${ADDRESS})\n  A->>B: hi\n  end`],
    ["a class definition with a reference and nothing to load", `${STATE}  classDef k fill:#quot;red#quot;;\n  class A k`],
    ["a class definition with a reference as markup has it", `${STATE}  classDef k fill:&quot;red&quot;\n  class A k`],
    ["a style statement with a numbered reference and nothing to load", "classDiagram\n  class A\n  style A fill:#114;ed;"],
    ["a class definition whose styles stand on the next line, with a backslash", `${STATE}  classDef k\n  fill:\\72 ed\n  class A k`],
    ["a class definition whose name and styles stand on lines of their own, with a reference", `${STATE}  classDef\n  k\n\n  fill:#quot;red#quot;;\n  class A k`],
    ["a block diagram's style statement over a line break, with a backslash", 'block-beta\n  a["A"] b["B"]\n  style\n  a fill:\\72 ed'],
    // The cost of going by the word: these load nothing, and are taken for style statements.
    ["a label with the word style and a backslash after it", 'flowchart LR\n  A["Old style guide\\nv2"] --> B'],
    ["a label with the word style and a reference after it", 'flowchart LR\n  A["house style #quot;strict#quot;"] --> B'],
    ["a message that ends with the word style and one more, before a line with a reference", "sequenceDiagram\n  A->>B: house style guide\n  B->>A: #quot;ok#quot;"],
    ["a theme value with a reference", themed("#quot;red#quot;")],
    ["a theme value with a reference as markup has it", themed("&lpar;red")],
    ["a title in front matter with a reference", `---\ntitle: "a #lpar;b"\n---\n${FLOW}`],
  ];

  let made: unknown[];
  beforeEach(() => {
    made = [];
    const RealImage = globalThis.Image;
    vi.stubGlobal(
      "Image",
      class extends RealImage {
        constructor() {
          super();
          made.push(this);
        }
      },
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  it.each(REFUSED)("refuses %s before anything is drawn or loaded", async (_name, source) => {
    const created = vi.spyOn(document, "createElementNS");
    await expect(mermaidRenderer.renderSvg(source, LIGHT, "mica-diagram-950")).rejects.toMatchObject({
      name: "DiagramSyntaxError",
      message: DIAGRAM_LOADS_MESSAGE,
      line: null,
    });
    expect(made).toEqual([]);
    // Nothing was drawn into the page: no image, and no drawing at all.
    expect(created.mock.calls.filter(([, name]) => name === "image" || name === "svg")).toEqual([]);
    expect(document.querySelector("svg, img, image")).toBeNull();
    created.mockRestore();
    expect(await renderDiagram("mermaid", source, LIGHT)).toEqual({ ok: false, lang: "mermaid", message: DIAGRAM_LOADS_MESSAGE, line: null });
  });

  it("repeats nothing from the source in its message", () => {
    expect(DIAGRAM_LOADS_MESSAGE).toBe("This diagram could not be displayed: it names an address to load, and a diagram loads nothing.");
  });

  it.each([
    ["a label that reads like a call", 'flowchart LR\n  A["fetch(url) and image(s)"] --> B["an element(s) list"]'],
    ["a link on a node, which the sanitizer removes", `flowchart LR\n  A --> B\n  click A href "${ADDRESS}"`],
    ["a node drawn as an icon", 'flowchart LR\n  A@{ icon: "fa:user", label: "User" } --> B'],
    ["a class definition with plain colours", `${STATE}  classDef k fill:#f96,stroke:#333\n  class A k`],
    ["theme colours", directive({ theme: "forest", themeVariables: { primaryColor: "#ff0000", lineColor: "rgb(1, 2, 3)" } }) + FLOW],
    ["a label with a line break written as a backslash and a letter", 'flowchart LR\n  A["Service\\n(v2)"] --> B["C:\\tools\\run (old)"]'],
    ["math in a label", "sequenceDiagram\n  A->>B: $$\\left(\\frac{a}{b}\\right) + \\sqrt(x)$$"],
    ["a label with a backslash beside a class definition", `${STATE}  classDef k fill:#f96\n  A: one\\ntwo\n  class A k`],
    ["a label that speaks of style", 'flowchart LR\n  A["house style"] --> B["restyle\\nit"]'],
    ["a setting that is a plain address", '---\nconfig:\n  kanban:\n    ticketBaseUrl: "https://tickets.example/#TICKET#"\n---\nkanban\n  Todo\n    t1[Write]@{ ticket: "T1" }'],
    ["a look of the library's own that shadows its nodes", "---\nconfig:\n  look: neo\n  theme: redux-color\n---\nflowchart LR\n  A --> B\n  subgraph one [Group]\n  B\n  end"],
    ["a class definition that ends with a colour and a semicolon", `${STATE}  classDef k fill:#f96,stroke:#333;\n  class A k`],
    ["a style statement that ends with a width and a semicolon", "flowchart LR\n  A --> B\n  style A fill:#f9f,stroke:#333,stroke-width:4px;"],
    ["references in a label", 'flowchart LR\n  A["#quot;quoted#quot; #9829; #35;1 &amp; one; two"] --> B["see https://example.com/a #quot;here#quot;"]'],
    ["a reference and a semicolon in a message", "sequenceDiagram\n  A->>B: three #lpar;four#rpar; #35;5 #59; six"],
    ["a directive between two statements", `flowchart LR\n  A --> B\n%%{init: {"theme": "forest"}}%%\n  B --> C`],
    ["a semicolon between two statements", "flowchart LR\n  A --> B; B --> C; style A fill:#f96"],
    ["a note with a semicolon and a class definition beside it", `${STATE}  classDef k fill:#f96\n  note right of A: first; second\n  class A k`],
  ])("still draws %s", async (_name, source) => {
    const markup = (await mermaidRenderer.renderSvg(source, LIGHT, "mica-diagram-951")) as string;
    expect(markup).toMatch(/^<svg/);
    expect(made).toEqual([]);
  });
});

describe("what the check is given by the library", () => {
  it("the text its grammar read: directives and front matter out, a deleted semicolon gone, references marked", async () => {
    const mark = (name: string) => `${String.fromCharCode(0xfb02, 0xb0)}${name}${String.fromCharCode(0xb6, 0xdf)}`;
    const source = '---\ntitle: T\n---\nstateDiagram-v2\n  [*] --> A\n%% a comment\n  A: say #quot;hi#quot; #9829;\n  classDef k stroke:#000,fill:r%%{init: {}}%%e;d\n  class A k';
    const diagram = await mermaid.mermaidAPI.getDiagramFromText(source);
    expect(diagram.text).toBe(`stateDiagram-v2\n  [*] --> A\n  A: say ${mark("quot")}hi${mark("quot")} ${mark(`${String.fromCharCode(0xb0)}9829`)}\n  classDef k stroke:#000,fill:red\n  class A k\n`);
  });
});

describe("the text check, against every way CSS has of writing a name", () => {
  const BACKSLASH = "\\";
  const HEX = /[0-9a-f]/i;
  /** What may end a hex escape: nothing, or one white space, where a carriage return and a line feed count as one. */
  const ENDS = ["", " ", "\t", "\n", "\r", "\f", "\r\n"];

  /** Every way of writing one character of a name, before text that starts with `next`. */
  function spellings(character: string, next: string): string[] {
    if (!/[a-z-]/.test(character)) return [character];
    const forms = [...new Set([character, character.toUpperCase()])];
    const out = new Set(forms);
    for (const form of forms) {
      // A backslash before a hex digit starts a hex escape, so only the other letters can be written this way.
      if (!HEX.test(form)) out.add(BACKSLASH + form);
      const code = form.charCodeAt(0).toString(16);
      for (const digits of [2, 3, 6]) {
        for (const end of ENDS) {
          // A short escape with nothing to end it takes a hex digit that follows as its own.
          if (end === "" && digits < 6 && HEX.test(next)) continue;
          out.add(BACKSLASH + code.padStart(digits, "0") + end);
          out.add(BACKSLASH + code.toUpperCase().padStart(digits, "0") + end);
        }
      }
    }
    return [...out];
  }

  it("finds url( however its three letters are written", () => {
    const missed: string[] = [];
    let tried = 0;
    for (const l of spellings("l", "("))
      for (const r of spellings("r", l[0]!))
        for (const u of spellings("u", r[0]!)) {
          tried++;
          const text = `fill:${u}${r}${l}(x)`;
          if (!namesStyleLoader(text)) missed.push(JSON.stringify(text));
        }
    expect(tried).toBeGreaterThan(100_000);
    expect(missed).toEqual([]);
  });

  it.each(["image-set(", "cross-fade(", "src(", "@import", "@font-face", 'image("', "image(rtl '"])("finds %s in two thousand ways of writing it", (name) => {
    // A fixed sequence, so that a failure can be had again.
    let seed = 20_301;
    const pick = <T>(from: T[]): T => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return from[seed % from.length]!;
    };
    const missed: string[] = [];
    for (let sample = 0; sample < 2_000; sample++) {
      let text = "x) 1x";
      for (const character of [...name].reverse()) text = (/[ "']/.test(character) ? character : pick(spellings(character, text[0]!))) + text;
      if (!namesStyleLoader(`mask-image:${text}`)) missed.push(JSON.stringify(text));
    }
    expect(missed).toEqual([]);
  });

  it.each([
    "u#sol;#ast;#ast;#sol;rl(x)",
    "u&sol;&ast;&ast;&sol;rl(x)",
    "u&#47;&#42;&#42;&#47;rl(x)",
    "u#35;sol;#35;ast;#35;ast;#35;sol;rl(x)",
    "u#38;sol;#38;ast;#38;ast;#38;sol;rl(x)",
    "u#00000000114;l(x)",
    "u&#114l(x)",
    "u&#x72l(x)",
    "url&lpar;x)",
    "url&LPAR;x)",
    "#commat;import 'x'",
    "@&#105;mport 'x'",
    "image(&quot;x&quot;)",
    "image(&quotx&quot)",
    "#bsol;75rl(x)",
    "u#11/**/4;l(x)",
    "u;rl(x)",
    "u;;rl(x)",
    `u${String.fromCharCode(0xfb02, 0xb0)}sol${String.fromCharCode(0xb6, 0xdf)}${String.fromCharCode(0xfb02, 0xb0, 0xb0)}42${String.fromCharCode(0xb6, 0xdf)}*/rl(x)`,
    `u${String.fromCharCode(0xfb02, 0xb0, 0xb0)}114${String.fromCharCode(0xb6, 0xdf)}l(x)`,
  ])("finds what %s comes to once its references are resolved", (text) => {
    expect(namesStyleLoader(text)).toBe(true);
  });

  it("still resolves a reference it has read before, in a text with more new ones than it remembers", () => {
    const hidden = "u#sol;#ast;#ast;#sol;rl(x)";
    expect(namesStyleLoader(hidden)).toBe(true);
    // Enough references never seen before to fill what is remembered more than once over.
    for (let round = 0; round < 2; round++) {
      const fresh = Array.from({ length: 2_500 }, (_value, index) => `#n${round}x${index};`).join(" ");
      expect(spellsLoader(`${fresh} ${hidden} ${fresh}`)).toBe(true);
      expect(spellsLoader(fresh)).toBe(false);
    }
    expect(namesStyleLoader(hidden)).toBe(true);
  }, 30_000);

  it("refuses a text with more readings than it looks at", () => {
    // Each resolving of `#35;` leaves a number sign in front of the next one.
    expect(spellsLoader(`#${"35;".repeat(5)}`)).toBe(false);
    expect(spellsLoader(`#${"35;".repeat(70)}`)).toBe(true);
  });

  it.each(["u r l(x)", "ur l(x)", "\\75 r l(x)", "curl (x)", "hourly (rate)", "@ import", "image(s)", "\\left(\\frac{a}{b}\\right)", "one\\ntwo (three)", "#quot;hours#quot; l(eft)", "fill:#f96;stroke:#333;", "a &amp; b; c", "u#sol;rl(x)", "&notaname;rl(x)"])("leaves %s alone", (text) => {
    expect(namesStyleLoader(text)).toBe(false);
  });
});
