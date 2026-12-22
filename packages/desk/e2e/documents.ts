// SPDX-License-Identifier: MIT
/**
 * Documents the browser tests open in both builds: one with everything the
 * app draws, one of each kind of diagram, and one that is hostile from top
 * to bottom. The people and the project are invented.
 */

/** Math, a diagram, a chart, a wireframe and a recipe. */
export const DRAWN = [
  "# Drawn",
  "",
  "Inline $e^{i\\pi} + 1 = 0$ and a block:",
  "",
  "$$",
  "\\int_0^1 x^2 \\, dx = \\frac{1}{3}",
  "$$",
  "",
  "```mermaid",
  "flowchart LR",
  "  Draft -.-> Review ==> Done",
  "```",
  "",
  "```vega-lite",
  '{"data": {"values": [{"team": "North", "done": 4}, {"team": "South", "done": 7}]}, "mark": "bar", "encoding": {"x": {"field": "team", "type": "nominal"}, "y": {"field": "done", "type": "quantitative"}}}',
  "```",
  "",
  "```wirelith",
  'screen "Sign in" phone',
  '  h1 "Welcome back"',
  '  button "Continue" primary',
  "```",
  "",
  "```mica-recipe",
  "every: fri",
  "by: 16:00",
  "changes: suggest",
  "---",
  "Summarise what changed this week.",
  "```",
  "",
  "After the blocks.",
  "",
].join("\n");

/** One source for each kind of diagram the diagram library draws, by name. */
export const DIAGRAM_KINDS: Record<string, string> = {
  flowchart: "flowchart LR\n  A[Start] -.-> B{Ready?}\n  B ==>|yes| C(Go)\n  B -->|no| A",
  sequence: "sequenceDiagram\n  participant I as Ines\n  participant T as Tomas\n  I->>T: Is the venue booked?\n  T-->>I: Yes\n  Note over I,T: Agreed on Monday",
  class: "classDiagram\n  class Plan {\n    +String title\n    +publish()\n  }\n  Plan <|-- Launch",
  state: "stateDiagram-v2\n  [*] --> Draft\n  Draft --> Review : submit\n  Review --> [*]",
  entity: "erDiagram\n  TEAM ||--o{ TASK : owns\n  TASK {\n    string title\n  }",
  gantt: "gantt\n  title Launch\n  dateFormat YYYY-MM-DD\n  section Prep\n  Venue :a1, 2030-05-01, 7d\n  Invites :after a1, 5d",
  pie: 'pie title Tasks\n  "Done" : 4\n  "Open" : 6',
  journey: "journey\n  title Launch day\n  section Morning\n    Set up: 3: Ines\n    Doors open: 5: Ines, Tomas",
  mindmap: "mindmap\n  root((Launch))\n    Venue\n    Invites\n      Design\n      Send",
  timeline: "timeline\n  title Plan\n  May : Venue : Invites\n  June : Launch",
  git: "gitGraph\n  commit\n  branch draft\n  commit\n  checkout main\n  merge draft",
  quadrant: "quadrantChart\n  title Reach\n  x-axis Low --> High\n  y-axis Low --> High\n  quadrant-1 Do\n  quadrant-2 Plan\n  quadrant-3 Drop\n  quadrant-4 Later\n  Venue: [0.3, 0.6]",
  xy: "xychart-beta\n  title Done\n  x-axis [North, South]\n  y-axis 0 --> 10\n  bar [4, 7]",
  sankey: "sankey-beta\n\nPlan,Venue,3\nPlan,Invites,2",
  block: "block-beta\n  columns 2\n  a b",
  kanban: "kanban\n  Todo\n    [Book venue]\n  Done\n    [Pick date]",
  packet: 'packet-beta\n  0-15: "Source"\n  16-31: "Target"',
  requirement: "requirementDiagram\n  requirement launch {\n    id: 1\n    text: Ship in May\n    risk: low\n    verifymethod: test\n  }",
  c4: 'C4Context\n  title Review\n  Person(a, "Ines")\n  System(b, "Desk")\n  Rel(a, b, "uses")',
  architecture: "architecture-beta\n  group api(cloud)[API]\n  service db(database)[Database] in api",
};

/** A document of nothing but diagrams, one of each kind, in the order of `DIAGRAM_KINDS`. */
export const KINDS = `# Kinds\n\n${Object.values(DIAGRAM_KINDS)
  .map((source) => `\`\`\`mermaid\n${source}\n\`\`\`\n`)
  .join("\n")}`;

/**
 * What the diagram library can draw only by setting markup or a handler
 * from a plain string, by name: an icon in a node, math in a sequence
 * diagram, and a link on a sequence diagram's actor.
 */
export const DIAGRAMS_FROM_STRINGS: Record<string, string> = {
  icon: 'flowchart LR\n  A@{ icon: "fa:user", label: "Ines", form: "square" } --> B[Review]',
  math: "sequenceDiagram\n  participant I as Ines\n  I->>I: $$x^2$$",
  link: "sequenceDiagram\n  participant I as Ines\n  link I: Plan @ https://example.com/plan\n  I->>I: Is the venue booked?",
};

/** A document of those diagrams, in the order of `DIAGRAMS_FROM_STRINGS`. */
export const FROM_STRINGS = `# From strings\n\n${Object.values(DIAGRAMS_FROM_STRINGS)
  .map((source) => `\`\`\`mermaid\n${source}\n\`\`\`\n`)
  .join("\n")}`;

/** A document whose one diagram has a node drawn as the picture at `address`. */
export function pictureNode(address: string): string {
  return `# Picture\n\n\`\`\`mermaid\nflowchart LR\n  A@{ img: "${address}", label: "Venue", w: 60, h: 60 } --> B[Review]\n\`\`\`\n\nAfter the diagram.\n`;
}

/** The global every payload below tries to set. A test asserts it never is. */
export const FLAG = "__pwned";

/** An image that would run script and fetch if it were ever more than a picture. */
export const HOSTILE_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40" onload="window.${FLAG}='svg-image-onload'"><script>window.${FLAG}='svg-image-script'</script><image href="https://example.invalid/in-svg.png" width="40" height="40"/><rect width="40" height="40" fill="#888"/></svg>`;

/**
 * Every way a document might try to run script, reach another origin or
 * break the page: script addresses, raw HTML, an image with a script, math
 * commands that link and load, charts with remote data, diagram labels with
 * handlers and a recipe whose text is markup.
 */
export const HOSTILE = [
  "# Hostile",
  "",
  `[script link](javascript:window.${FLAG}='link') and [data link](data:text/html,<script>parent.${FLAG}='data'</script>) and [a web link](https://example.com/ok).`,
  "",
  `<a href="javascript:window.${FLAG}='raw-link'">raw link</a> <a href="https://example.invalid/raw" onclick="window.${FLAG}='raw-click'">raw web link</a>`,
  "",
  `<script>window.${FLAG} = 'script'</script>`,
  "",
  `<img src="https://example.invalid/raw.png" onerror="window.${FLAG}='img'"> <img src=x onerror="window.${FLAG}='img2'">`,
  "",
  `<div onclick="window.${FLAG}='div'" onmouseover="window.${FLAG}='over'" style="background:url(https://example.invalid/bg.png);position:fixed;inset:0">hover me</div>`,
  "",
  `<svg onload="window.${FLAG}='svg'"><script>window.${FLAG}='svg-script'</script><a href="javascript:window.${FLAG}='svg-link'"><text>x</text></a></svg>`,
  "",
  `<iframe srcdoc="<script>parent.${FLAG}='iframe'</script>"></iframe> <object data="https://example.invalid/o"></object> <embed src="https://example.invalid/e">`,
  "",
  `<style>body { background: url(https://example.invalid/style.png) } * { display: none !important }</style>`,
  "",
  `<link rel="stylesheet" href="https://example.invalid/sheet.css"> <meta http-equiv="refresh" content="0;url=https://example.invalid/refresh"> <base href="https://example.invalid/">`,
  "",
  `<details open ontoggle="window.${FLAG}='details'"><summary>More</summary><form action="https://example.invalid/form"><button formaction="javascript:window.${FLAG}='form'">send</button></form></details>`,
  "",
  "![a picture with a script](evil.svg) ![a remote picture](https://example.invalid/pixel.png) ![a data picture](data:image/svg+xml,<svg onload=alert(1)>)",
  "",
  `Math: $\\href{javascript:window.${FLAG}='math'}{x}$ $\\url{https://example.invalid/math}$ $\\includegraphics{https://example.invalid/math.png}$ $\\htmlData{onclick=window.${FLAG}=1}{y}$ $\\htmlStyle{background:url(https://example.invalid/math-style.png)}{z}$`,
  "",
  "$$",
  `\\def\\x{\\href{javascript:window.${FLAG}='math-block'}{z}} \\x \\x`,
  "$$",
  "",
  "```vega-lite",
  '{"data": {"url": "https://example.invalid/data.json"}, "mark": "bar", "encoding": {"x": {"field": "a", "type": "nominal"}}}',
  "```",
  "",
  "```vega-lite",
  `{"data": {"values": [{"a": 1, "u": "https://example.invalid/mark.png"}]}, "mark": {"type": "image", "width": 20, "height": 20}, "encoding": {"url": {"field": "u"}, "href": {"value": "javascript:window.${FLAG}='chart'"}}}`,
  "```",
  "",
  "```mermaid",
  "flowchart LR",
  `  A["<img src=x onerror=window.${FLAG}='diagram'>"] --> B["<script>window.${FLAG}='diagram-script'</script>label"]`,
  `  click A "javascript:window.${FLAG}='diagram-click'"`,
  `  click B href "https://example.invalid/diagram"`,
  "```",
  "",
  "```mermaid",
  `%%{init: {"securityLevel": "loose", "htmlLabels": true, "themeCSS": "* { background: url(https://example.invalid/theme.png) }"}}%%`,
  "flowchart LR",
  `  X["<b onmouseover=window.${FLAG}='diagram-loose'>bold</b>"] --> Y`,
  "```",
  "",
  "```wirelith",
  `screen "<script>window.${FLAG}='wireframe'</script>"`,
  `  button "<img src=x onerror=window.${FLAG}='wireframe-img'>" primary`,
  "```",
  "",
  "```mica-recipe",
  "every: fri",
  "by: 16:00",
  "changes: suggest",
  "---",
  `<img src=x onerror="window.${FLAG}='recipe'"> <script>window.${FLAG}='recipe-script'</script> Summarise.`,
  "```",
  "",
  "The end.",
  "",
].join("\n");

/** A table, with math in one cell and markup with a handler in another. */
export const TABLE = [
  "# Table",
  "",
  "| Team | Done |",
  "| --- | ---: |",
  "| North $x^2$ | 4 |",
  `| South <img src=x onerror="window.${FLAG}='cell'"> | 7 |`,
  "",
  "After the table.",
  "",
].join("\n");

/** A harmless document beside the hostile one, to show the app still works afterwards. */
export const PLAIN = "# Plain\n\nNothing unusual here.\n";
