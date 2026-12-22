// SPDX-License-Identifier: MIT
/**
 * The sources the browser tests draw: one ordinary diagram of each kind, and
 * every way found so far of making a diagram ask for an address. The tests
 * of drawing in the page and of drawing in the diagram frame use the same
 * lists.
 */

export const CHART = JSON.stringify({
  description: "Sales by region",
  data: { values: [{ region: "North", sales: 12 }, { region: "South", sales: 7 }, { region: "East", sales: 9 }] },
  transform: [{ calculate: "datum.sales * 2", as: "doubled" }, { filter: "datum.sales > 1" }],
  mark: "bar",
  encoding: { x: { field: "region", type: "nominal" }, y: { field: "doubled", type: "quantitative" } },
});

export const WIREFRAME = 'screen "Sign in"\n  h1 "Welcome back"\n  input "Email"\n  button "Continue" primary\n';

/** One diagram of each kind the diagram library draws as SVG text alone. */
export const DIAGRAMS: Record<string, string> = {
  flowchart: 'flowchart LR\n  A["Write <b>the</b> plan #9829;"] -->|yes| B{Approved?}\n  B -.->|no| A',
  "flowchart with Markdown labels and a group": 'flowchart LR\n  A["`**Bold** and _italic_`"] --> B[fa:fa-car Car]\n  subgraph one [Group]\n  B\n  end',
  sequence: "sequenceDiagram\n  autonumber\n  participant A as Alice\n  A->>B: Hello<br/>there\n  Note over A,B: A note\n  loop Every minute\n    B-->>A: ok\n  end",
  class: 'classDiagram\n  class Animal {\n    +String name\n    +eat()\n  }\n  Animal <|-- Dog\n  note for Dog "can bark"',
  state: "stateDiagram-v2\n  [*] --> Idle\n  Idle --> Busy: start\n  Busy --> [*]\n  note right of Busy: working",
  "entity relationship": "erDiagram\n  CUSTOMER ||--o{ ORDER : places\n  CUSTOMER {\n    string name\n  }",
  gantt: "gantt\n  title A plan\n  dateFormat YYYY-MM-DD\n  section One\n  Task A :a1, 2030-01-01, 3d\n  Task B :after a1, 2d",
  pie: 'pie title Pets\n  "Dogs" : 40\n  "Cats" : 60',
  journey: "journey\n  title A visit\n  section Go\n    Reads a long post about the product on a forum: 5: Visitor",
  "git graph": "gitGraph\n  commit\n  branch dev\n  commit\n  checkout main\n  merge dev",
  mindmap: "mindmap\n  root((Plan))\n    One\n    Two",
  timeline: "timeline\n  title History\n  2030 : First\n  2031 : Second",
  quadrant: "quadrantChart\n  title Reach\n  x-axis Low --> High\n  y-axis Low --> High\n  A: [0.3, 0.6]",
  "xy chart": 'xychart-beta\n  title "Sales"\n  x-axis [a, b]\n  y-axis "N" 0 --> 10\n  bar [3, 7]',
  sankey: "sankey-beta\nA,B,5\nA,C,3",
  block: 'block-beta\n  columns 2\n  a["A"] b["B"]',
  packet: 'packet-beta\n  0-7: "Head"\n  8-15: "Tail"',
  kanban: "kanban\n  Todo\n    t1[Write]\n  Done\n    t2[Ship]",
  requirement: "requirementDiagram\n  requirement test_req {\n    id: 1\n    text: the test text.\n    risk: high\n    verifymethod: test\n  }",
  C4: 'C4Context\n  title System\n  Person(a, "A person")\n  System(b, "A system")\n  Rel(a, b, "Uses")',
  radar: 'radar-beta\n  axis a["A"], b["B"], c["C"]\n  curve x["X"]{1, 2, 3}',
  treemap: 'treemap-beta\n"Root"\n    "A": 10\n    "B": 20',
  "architecture without icons": "architecture-beta\n  service db[Database]\n  service s[Server]\n  db:L -- R:s",
};

/** Diagrams for which the diagram library sets markup, or a handler, from a plain string. */
export const NEEDS_MORE: Array<[name: string, source: string, type: string, sink: string]> = [
  ["an architecture diagram with icons", "architecture-beta\n  group api(cloud)[API]\n  service db(database)[Database] in api", "TrustedHTML", "Element innerHTML"],
  ["a flowchart node drawn as an icon", 'flowchart LR\n  A@{ icon: "fa:user", label: "User" } --> B', "TrustedHTML", "Element innerHTML"],
  ["math in a sequence diagram", "sequenceDiagram\n  A->>B: $$x^2$$", "TrustedHTML", "Element innerHTML"],
  ["a sequence diagram actor with links", 'sequenceDiagram\n  participant A\n  A->>B: hi\n  links A: {"Home": "https://example.com"}', "TrustedScript", "Element onclick"],
];

export const REFUSAL = "Mermaid: This diagram could not be displayed: it names an address to load, and a diagram loads nothing.";

/** Every way the pinned diagram library has of loading an address, each with `at` as the address. */
export const loaders = (at: (tag: string) => string): Array<[name: string, source: string]> => {
  const init = (config: object, body: string) => `%%{init: ${JSON.stringify(config)}}%%\n${body}`;
  const FLOW = "flowchart LR\n  A --> B";
  const STATE = "stateDiagram-v2\n  [*] --> A\n";
  return [
    ["a node drawn as an image", `flowchart LR\n  A@{ img: "${at("img")}" } --> B`],
    ["a node drawn as an image, its key quoted", `flowchart LR\n  A@{ "img": "${at("img-quoted")}", label: "x", pos: "t", w: 60, h: 60 } --> B`],
    ["a node drawn as an image, its key escaped", `flowchart LR\n  A@{ "\\u0069mg": "${at("img-escaped")}" } --> B`],
    ["a node drawn as an image from the page's own site", 'flowchart LR\n  A@{ img: "own-site-image.png" } --> B'],
    ["a participant's icon", `sequenceDiagram\n  participant A\n  A->>B: hi\n  properties A: {"icon": "${at("participant-icon")}"}`],
    ["a state's class definition", `${STATE}  classDef k fill:url(${at("state-fill")}),mask-image:url(${at("state-mask")}),filter:url(${at("state-filter")}#f)\n  class A k`],
    ["a class definition with escapes", `${STATE}  classDef k fill:\\75rl(${at("hex-escape")}),mask-image:URL(${at("capitals")}),stroke:u\\rl(${at("character-escape")})\n  class A k`],
    ["a class definition with image-set()", `${STATE}  classDef k mask-image:image-set("${at("image-set")}" 1x)\n  class A k`],
    ["a class definition with a clip, a mask and a marker", `${STATE}  classDef k mask:url(${at("mask")}#m),clip-path:url(${at("clip")}#c),marker-start:url(${at("marker")}#k)\n  class A k`],
    ["a style statement in a class diagram", `classDiagram\n  class A\n  style A fill:url(${at("class-fill")}),mask-image:url(${at("class-mask")})`],
    ["a class definition in a block diagram", `block-beta\n  a["A"] b["B"]\n  classDef k fill:url(${at("block-fill")});\n  class b k`],
    ["a theme value of one kind of diagram", init({ themeVariables: { xyChart: { backgroundColor: `url(${at("theme-chart")})` } } }, 'xychart-beta\n  title "S"\n  x-axis [a, b]\n  y-axis "N" 0 --> 10\n  bar [3, 7]')],
    ["a theme value from the page's own site", init({ themeVariables: { mainBkg: "url(own-site-theme.png)", lineColor: "url(own-site-line)" } }, FLOW)],
    ["a theme value in a list", init({ themeVariables: { lineColor: [`url(${at("theme-list")})`] } }, FLOW)],
    ["a theme value written with an escape", `%%{init: {"themeVariables": {"mainBkg": "\\u0075rl(ownsiteescaped)"}}}%%\n${FLOW}`],
    ["a setting in front matter", `---\nconfig:\n  themeVariables:\n    mainBkg: "url(own-site-front-matter)"\n---\n${FLOW}`],
    ["a font name", init({ fontFamily: `x;mask-image:url(${at("font")})` }, FLOW)],
    ["a style sheet in a directive", init({ themeCSS: `@import url(${at("import")}); .node rect { mask-image: url(${at("theme-css")}) }` }, FLOW)],
  ];
};

/**
 * `url(` and its address as a style sheet could be handed them, one way of
 * writing each: what ends a hex escape, how long one may be, what else a
 * backslash may stand before, and what is dropped from the middle of a name.
 * `write` is given the address and answers the value.
 */
const SPELLINGS: Array<[name: string, write: (address: string) => string]> = [
  ["an escape ended by a carriage return and a line feed", (a) => `\\75\r\nrl(${a})`],
  ["three escapes, each ended by a carriage return and a line feed", (a) => `\\75\r\n\\72\r\n\\6c\r\n(${a})`],
  ["an escape ended by a carriage return", (a) => `\\75\rrl(${a})`],
  ["an escape ended by a line feed", (a) => `\\75\nrl(${a})`],
  ["an escape ended by a form feed", (a) => `\\75\frl(${a})`],
  ["an escape ended by a tab", (a) => `\\75\trl(${a})`],
  ["an escape ended by a space", (a) => `\\75 rl(${a})`],
  ["an escape of six digits", (a) => `\\000075rl(${a})`],
  ["an escape of six digits and a space", (a) => `\\000075 rl(${a})`],
  ["an escape of seven digits", (a) => `\\0000075rl(${a})`],
  ["an escape in capitals", (a) => `\\55RL(${a})`],
  ["an escape of a letter that is no hex digit", (a) => `u\\rl(${a})`],
  ["every letter escaped", (a) => `\\75\\72\\6C(${a})`],
  ["an escaped bracket", (a) => `url\\28 ${a})`],
  ["an escaped line feed in the name", (a) => `u\\\nrl(${a})`],
  ["an escaped line feed inside a string", (a) => `"u\\\nrl(${a})"`],
  ["an escape of no character", (a) => `u\\0 rl(${a})`],
  ["an escape past the last character", (a) => `u\\110000 rl(${a})`],
  ["an escape of half a pair", (a) => `u\\d800 rl(${a})`],
  ["a NUL in the name", (a) => `u\0rl(${a})`],
  ["a comment in the name", (a) => `u/**/rl(${a})`],
  ["a comment that ends in the next value", (a) => `u/*,stroke:*/rl(${a})`],
];

/** Each spelling as a theme value the library writes onto the drawing, and each that fits on one line in a class definition. */
export const spelled = (at: (tag: string) => string): Array<[name: string, source: string]> => {
  const XY = 'xychart-beta\n  title "S"\n  x-axis [a, b]\n  y-axis "N" 0 --> 10\n  bar [3, 7]';
  const themed = (value: string) => `%%{init: ${JSON.stringify({ themeVariables: { xyChart: { backgroundColor: value } } })}}%%\n${XY}`;
  return [
    ...SPELLINGS.map(([name, write], index): [string, string] => [`a theme value with ${name}`, themed(write(at(`theme-spelling-${index}`)))]),
    [
      "a theme value in front matter with an escape ended by a carriage return and a line feed",
      `---\nconfig:\n  themeVariables:\n    xyChart:\n      backgroundColor: "\\\\75\\r\\nrl(${at("front-matter-spelling")})"\n---\n${XY}`,
    ],
    ...SPELLINGS.map(([name, write], index): [string, string] => [name, write(at(`class-spelling-${index}`))])
      .filter(([, value]) => !/[\n\r]/.test(value))
      .map(([name, value]): [string, string] => [`a class definition with ${name}`, `stateDiagram-v2\n  [*] --> A\n  classDef k fill:${value}\n  class A k`]),
    ["a style statement after another on its line", `block-beta\n  a["A"] b["B"] style a fill:\\75 rl(${at("block-line")})`],
    ["a colour outside a style statement, its escape ended by two spaces", `sequenceDiagram\n  rect \\75  rl(${at("rect-spaces")})\n  A->>B: hi\n  end`],
    ["a colour outside a style statement, split by a comment", `sequenceDiagram\n  rect u/**/rl(${at("rect-comment")})\n  A->>B: hi\n  end`],
  ];
};

/**
 * `url(` that is not in the source as written and is there once the library
 * has worked on it: the library takes a directive out of the middle of a
 * line and deletes a semicolon from a style statement, its parsers delete
 * another, and it resolves character references, which can write a comment
 * that its style sheet step then takes out.
 */
export const assembled = (at: (tag: string) => string): Array<[name: string, source: string]> => {
  const STATE = "stateDiagram-v2\n  [*] --> A\n";
  const BLOCK = 'block-beta\n  a["A"] b["B"]\n';
  const mark = (name: string) => `${String.fromCharCode(0xfb02, 0xb0)}${name}${String.fromCharCode(0xb6, 0xdf)}`;
  /** One way of writing `url(` with references, in each place that takes it. */
  const referenced = (name: string, tag: string, write: (address: string) => string): Array<[string, string]> => [
    [`a state's class definition with ${name}`, `${STATE}  classDef k fill:${write(at(`state-${tag}`))};\n  class A k`],
    [`a class diagram's style statement with ${name}`, `classDiagram\n  class A\n  style A fill:${write(at(`class-${tag}`))};`],
    [`a colour outside a style statement with ${name}`, `sequenceDiagram\n  rect ${write(at(`rect-${tag}`))}\n  A->>B: hi\n  end`],
  ];
  return [
    ["a directive in the middle of url(, in a state's class definition", `${STATE}  classDef k fill:u%%{init: {}}%%rl(${at("directive-state")})\n  class A k`],
    ["a wrap directive in the middle of url(", `${STATE}  classDef k fill:u%%{wrap}%%rl(${at("directive-wrap")})\n  class A k`],
    ["a directive in the middle of url(, in a class diagram's style statement", `classDiagram\n  class A\n  style A fill:u%%{init: {}}%%rl(${at("directive-class")})`],
    ["a directive in the middle of url(, in a block diagram", `${BLOCK}  classDef k fill:u%%{init: {}}%%rl(${at("directive-block")});\n  class b k`],
    ["a directive in the middle of a node's image key", `flowchart LR\n  A@{ i%%{init: {}}%%mg: "${at("directive-img")}" } --> B`],
    ["a semicolon in the middle of url(, in a state's class definition", `${STATE}  classDef k fill:u;rl(${at("semicolon-state")})\n  class A k`],
    ["a semicolon in the middle of url(, in a block diagram", `${BLOCK}  classDef k fill:u;rl(${at("semicolon-block")})\n  class b k`],
    ["a semicolon in the middle of url(, after a colour, in a state's class definition", `${STATE}  classDef k stroke:#000,fill:u;rl(${at("colour-state")})\n  class A k`],
    ["a semicolon in the middle of url(, after a colour, in a class diagram's style statement", `classDiagram\n  class A\n  style A stroke:#000,fill:u;rl(${at("colour-class")})`],
    ["a semicolon in the middle of url(, after a colour, in a block diagram", `${BLOCK}  classDef k stroke:#000,fill:u;rl(${at("colour-block")})\n  class b k`],
    ...referenced("a comment written by name", "names", (a) => `u#sol;#ast;#ast;#sol;rl(${a})`),
    ...referenced("a comment written by number", "numbers", (a) => `u#47;#42;#42;#47;rl(${a})`),
    ...referenced("a comment written by number with zeros before it", "zeros", (a) => `u#0000000047;#0000000042;#42;#47;rl(${a})`),
    ...referenced("a comment written by hex number", "hex", (a) => `u&#x2f;&#x2a;&#X2A;&#x2F;rl(${a})`),
    ...referenced("a letter by a number of many digits", "digits", (a) => `u#00000000114;l(${a})`),
    ...referenced("a letter by number and the bracket by name", "bracket", (a) => `u#114;l#lpar;${a})`),
    ...referenced("a backslash by name before a hex code", "backslash", (a) => `#bsol;75rl(${a})`),
    ["a state's class definition with a comment written as markup has references", `${STATE}  classDef k fill:u&sol;&ast;&ast;&sol;rl(${at("state-markup")})\n  class A k`],
    ["a state's class definition with a comment written by name and number together", `${STATE}  classDef k fill:u#sol;#42;&ast;#47;rl(${at("state-mixed")});\n  class A k`],
    ["a state's class definition with a comment whose references are themselves written by reference", `${STATE}  classDef k fill:u#35;sol;#35;ast;#35;ast;#35;sol;rl(${at("state-nested")});\n  class A k`],
    ["a state's class definition with a comment whose references are written by an ampersand's number", `${STATE}  classDef k fill:u#38;sol;#38;ast;#38;ast;#38;sol;rl(${at("state-ampersand")});\n  class A k`],
    ["a state's class definition with a comment inside a reference", `${STATE}  classDef k fill:u#11/**/4;l(${at("state-inside")});\n  class A k`],
    ["a state's class definition with an escape of the number sign before a reference's name", `${STATE}  classDef k fill:u\\23 sol;\\23 ast;\\23 ast;\\23 sol;rl(${at("state-escaped")});\n  class A k`],
    ["a colour outside a style statement with the library's own marks for a comment", `sequenceDiagram\n  rect u${mark("sol")}${mark("ast")}${mark("ast")}${mark("sol")}rl(${at("rect-marks")})\n  A->>B: hi\n  end`],
    ["a class definition whose styles stand on the next line, with an escape", `${STATE}  classDef k\n  fill:\\75 rl(${at("next-line")})\n  class A k`],
    ["a theme value with a comment written by name", `%%{init: ${JSON.stringify({ themeVariables: { xyChart: { backgroundColor: `u#sol;#ast;#ast;#sol;rl(${at("theme-names")})` } } })}}%%\nxychart-beta\n  title "S"\n  x-axis [a, b]\n  y-axis "N" 0 --> 10\n  bar [3, 7]`],
  ];
};

/** Sources that hold an address the library does not load: each still draws, and nothing is asked for. */
export const inert = (at: (tag: string) => string): Array<[name: string, source: string]> => [
  ["markup in labels", `flowchart LR\n  A["<img src='${at("label-img")}'> <video poster='${at("label-poster")}'></video>"] -->|"<img src='${at("label-edge")}'>"| B`],
  ["a Markdown image in a label", `flowchart LR\n  A["\`![alt](${at("label-markdown")}) **b**\`"] --> B`],
  ["links on nodes", `flowchart LR\n  A --> B\n  click A href "${at("click")}" "tip"\n  click B "${at("click-2")}"`],
  ["links on a participant", `sequenceDiagram\n  participant A as <img src='${at("participant-label")}'>\n  A->>B: hi\n  link A: Docs @ ${at("participant-link")}`],
  ["icons", 'flowchart LR\n  A@{ icon: "fa:user", label: "User" } --> B@{ icon: "logos:unknown", label: "x" }'],
  ["math that asks for a picture", `sequenceDiagram\n  A->>B: $$\\includegraphics{${at("math")}}$$`],
  ["a ticket link in a board", `---\nconfig:\n  kanban:\n    ticketBaseUrl: "${at("ticket")}/#TICKET#"\n---\nkanban\n  Todo\n    t1[Write]@{ ticket: "T1" }`],
];

/** Fences that try to run something or to change the page: markup and handlers in labels, a directive that asks for looser settings. */
export const HOSTILE = [
  { lang: "mermaid", source: 'flowchart LR\n  A["<img src=x onerror=window.__pwned=1>"] --> B["<script>window.__pwned=1</script>"]\n  click A href "javascript:window.__pwned=1"' },
  { lang: "mermaid", source: '%%{init: {"securityLevel": "loose", "htmlLabels": true, "themeCSS": "body { display: none }"}}%%\nflowchart LR\n  A["<b onmouseover=window.__pwned=1>x</b>"] --> B' },
  { lang: "mermaid", source: 'sequenceDiagram\n  Alice->>Bob: <img src=x onerror=window.__pwned=1>\n  Note over Alice,Bob: <script>window.__pwned=1</script>' },
  { lang: "wirelith", source: 'screen "<script>window.__pwned=1</script>"\n  h1 "<img src=x onerror=window.__pwned=1>"\n' },
  { lang: "vega-lite", source: JSON.stringify({ title: "<img src=x onerror=window.__pwned=1>", data: { values: [{ a: "<script>window.__pwned=1</script>", n: 1 }] }, transform: [{ calculate: "datum.constructor.constructor('window.__pwned=1')()", as: "x" }], mark: "bar", encoding: { x: { field: "a", type: "nominal" }, y: { field: "n", type: "quantitative" } } }) },
];
