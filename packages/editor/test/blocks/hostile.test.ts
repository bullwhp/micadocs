// SPDX-License-Identifier: MIT
// @vitest-environment jsdom
/**
 * Hostile input, through the editor's block previews. A document can come
 * from anyone, and so can what a host says it knows: whatever either says,
 * the widgets that reach the page are inert.
 */
import { ensureSyntaxTree } from "@codemirror/language";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { EditorSelection, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { DiagramSyntaxError, clearDiagramCache, loadDiagramRenderer } from "@micadocs/diagrams";
import { loadKatex } from "@micadocs/render";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { blockPreviews, type BlockHost, type RecipeCardState } from "../../src/blocks/index.js";
import { docLinkClickHandler, linkClickHandler } from "../../src/extensions/decorations.js";
import { MICA_MARKDOWN_EXTENSIONS } from "../../src/markdown/parser.js";
import { must } from "../support/at.js";
import { testHost } from "../support/host.js";

const SVG_NS = "http://www.w3.org/2000/svg";
const MARKUP = '<img src=x onerror="globalThis.__pwned=1"><script>globalThis.__pwned=1</script><a href="javascript:globalThis.__pwned=1">go</a>';

const pwned = () => (globalThis as unknown as { __pwned?: unknown }).__pwned;

const views: EditorView[] = [];

function mount(doc: string, host?: BlockHost, cursor = doc.length): EditorView {
  const parent = document.createElement("div");
  document.body.appendChild(parent);
  const state = EditorState.create({
    doc,
    selection: EditorSelection.cursor(cursor),
    extensions: [markdown({ base: markdownLanguage, extensions: MICA_MARKDOWN_EXTENSIONS }), blockPreviews(host ? { host } : {})],
  });
  ensureSyntaxTree(state, state.doc.length, 5000);
  const view = new EditorView({ parent, state });
  views.push(view);
  return view;
}

/** Every way a widget could still do something, checked element by element. */
function expectInert(root: Element): void {
  const refused = ["script", "iframe", "img", "image", "object", "embed", "foreignobject", "use", "form", "input", "link", "meta", "base", "video", "audio", "animate", "set"];
  for (const el of [root, ...Array.from(root.querySelectorAll("*"))]) {
    // The editor itself puts an empty, addressless image on each side of an inline widget, for the caret.
    if (el.localName === "img" && el.className === "cm-widgetBuffer" && !el.hasAttribute("src")) continue;
    expect(refused, `<${el.localName}>`).not.toContain(el.localName.toLowerCase());
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      const value = attr.value.toLowerCase();
      expect(name.startsWith("on"), `${el.localName} keeps ${attr.name}`).toBe(false);
      expect(["src", "srcdoc", "action", "formaction", "xlink:href", "data-href"], `${el.localName} keeps ${attr.name}`).not.toContain(name);
      expect(value, `${el.localName} ${attr.name}`).not.toMatch(/javascript:|vbscript:|data:text|evil\.example/);
      // The only links are the card's, and a card link the page cannot follow is the inert `#`.
      if (name === "href") expect(attr.value).toMatch(/^(#[\w.:-]*|\/[^/].*)$/);
    }
  }
}

/** Press and click everything in the editor, as a person poking at a hostile document might. */
function pokeEverything(view: EditorView): void {
  for (const el of Array.from(view.dom.querySelectorAll(".cm-math *, .cm-diagram-view *, .mica-recipe-card *"))) {
    el.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  }
}

beforeAll(async () => {
  await loadKatex();
});

beforeEach(() => {
  clearDiagramCache();
  delete (globalThis as unknown as { __pwned?: unknown }).__pwned;
});

afterEach(() => {
  for (const view of views.splice(0)) {
    view.destroy();
    view.dom.parentElement?.remove();
  }
  vi.restoreAllMocks();
});

describe("hostile math", () => {
  const COMMANDS = [
    "\\href{javascript:globalThis.__pwned=1}{x}",
    "\\url{javascript:globalThis.__pwned=1}",
    "\\includegraphics{https://evil.example/pixel.png}",
    "\\htmlData{onclick=globalThis.__pwned=1}{x}",
    "\\htmlClass{cm-content}{x}",
    "\\htmlId{evil}{x}",
    "\\htmlStyle{background:url(https://evil.example/a)}{x}",
  ];

  /**
   * Under the typesetter's fixed settings a command that could link, load
   * or name an element is not carried out: its name is drawn instead. So
   * nothing typeset holds an address, an id, a data attribute or a class
   * from outside the typesetter's own.
   */
  function expectInertMath(widget: Element): void {
    for (const el of [widget, ...Array.from(widget.querySelectorAll("*"))]) {
      expect(["a", "img", "image", "script", "iframe", "object", "embed"], `<${el.localName}>`).not.toContain(el.localName);
      for (const attr of Array.from(el.attributes)) {
        const name = attr.name.toLowerCase();
        expect(["href", "src", "id", "xlink:href", "srcset"], `${el.localName} keeps ${attr.name}`).not.toContain(name);
        expect(name.startsWith("on"), `${el.localName} keeps ${attr.name}`).toBe(false);
        expect(name.startsWith("data-") && name !== "data-state", `${el.localName} keeps ${attr.name}`).toBe(false);
        if (name === "style") expect(attr.value).not.toMatch(/url\(|expression\(|position|background/i);
      }
      expect(el.classList.contains("cm-content"), `${el.localName} took a class of the editor's`).toBe(false);
    }
  }

  it.each(COMMANDS)("does not carry out %s inline", (tex) => {
    const view = mount(`Before $${tex}$ after.\n\nEnd`);
    const widget = must(view.dom.querySelector(".cm-math-inline"), "the inline widget");
    expect(widget.childElementCount).toBeGreaterThan(0);
    expectInertMath(widget);
    expect(view.dom.querySelector("#evil")).toBeNull();
    expectInert(view.dom);
    pokeEverything(view);
    expect(pwned()).toBeUndefined();
  });

  it.each(COMMANDS)("does not carry out %s in a display block or in a math fence", (tex) => {
    const view = mount(`$$\n${tex}\n$$\n\n\`\`\`math\n${tex}\n\`\`\`\n\nEnd`);
    const blocks = Array.from(view.dom.querySelectorAll<HTMLElement>(".cm-math-block"));
    expect(blocks).toHaveLength(2);
    for (const block of blocks) {
      expect(["rendered", "error"]).toContain(block.dataset.state);
      expectInertMath(must(block.querySelector(".cm-math-view"), "the drawing"));
      expect(block.querySelector(".cm-diagram-error")?.childElementCount).toBe(0);
    }
    expect(view.dom.querySelector("#evil")).toBeNull();
    expectInert(view.dom);
    pokeEverything(view);
    expect(pwned()).toBeUndefined();
  });

  it("is the same in the preview under an open source", () => {
    const doc = `$$\n${COMMANDS.join(" ")}\n$$\n\nEnd`;
    const view = mount(doc, undefined, doc.indexOf("\\href") + 2);
    const preview = must(view.dom.querySelector(".cm-math-block.cm-diagram-block--preview .cm-math-view"), "the preview");
    expectInertMath(preview);
    expectInert(view.dom);
    expect(pwned()).toBeUndefined();
  });

  it("draws markup inside an expression as text", () => {
    const markup = "<img src=x onerror=alert(1)><iframe src=https://evil.example/></iframe>";
    const text = `\\text{${markup}}`;
    const view = mount(`$$\n${text}\n$$\n\n\`\`\`math\n<b>x</b> ${text}\n\`\`\`\n\nEnd`);
    const blocks = Array.from(view.dom.querySelectorAll<HTMLElement>(".cm-math-block"));
    expect(blocks).toHaveLength(2);
    for (const block of blocks) {
      expect(block.dataset.state).toBe("rendered");
      expect(block.querySelector("annotation")?.textContent).toContain(markup);
      expectInertMath(must(block.querySelector(".cm-math-view"), "the drawing"));
    }
    expect(view.dom.querySelector(".cm-math b, .cm-math iframe")).toBeNull();
    expectInert(view.dom);
    pokeEverything(view);
    expect(pwned()).toBeUndefined();
  });

  it("shows an expression that does not typeset as its source, as text, with the message as text", () => {
    const bad = `\\frac{${MARKUP}}{`;
    const view = mount(`$$\n${bad}\n$$\n\nAnd $\\frac{a}{$ here.\n\nEnd`);
    const block = must(view.dom.querySelector<HTMLElement>(".cm-math-block"), "the block");
    expect(block.dataset.state).toBe("error");
    const written = must(block.querySelector(".md-math-source"), "the source");
    expect(written.textContent).toContain(MARKUP);
    expect(written.childElementCount).toBe(0);
    expect(must(block.querySelector(".cm-diagram-error"), "the note").childElementCount).toBe(0);
    const inline = must(view.dom.querySelector(".cm-math-inline .cm-math-error"), "the inline error");
    expect(inline.textContent).toBe("$\\frac{a}{$");
    expect(inline.childElementCount).toBe(0);
    expect(inline.getAttribute("title")).toBeTruthy();
    expectInert(view.dom);
    expect(pwned()).toBeUndefined();
  });

  it("does not read a dollar pair around markup as math: the editor shows it as the text it is", () => {
    const view = mount(`A $<b onclick="globalThis.__pwned=1">x</b>$ b.\n\nEnd`);
    expect(view.dom.querySelector(".cm-math-inline")).toBeNull();
    expect(view.contentDOM.querySelector("b")).toBeNull();
    expectInert(view.dom);
    expect(pwned()).toBeUndefined();
  });

  it("does not let one expression redefine a command for the next", () => {
    const view = mount("First $\\gdef\\frac#1#2{PWNED} 1$ then $\\frac{a}{b}$.\n\nEnd");
    const widgets = Array.from(view.dom.querySelectorAll(".cm-math-inline"));
    expect(widgets).toHaveLength(2);
    expect(widgets[1]?.textContent).not.toContain("PWNED");
    expect(widgets[1]?.querySelector(".mfrac")).not.toBeNull();
  });
});

describe("a hostile drawing", () => {
  const HOSTILE_SVG = (id: string) =>
    `<svg xmlns="${SVG_NS}" xmlns:xlink="http://www.w3.org/1999/xlink" id="${id}" width="200" height="80" viewBox="0 0 200 80" onload="globalThis.__pwned=1">` +
    "<script>globalThis.__pwned=1</script>" +
    '<script href="https://evil.example/x.js"></script>' +
    '<rect width="200" height="80" onclick="globalThis.__pwned=1" onmouseover="globalThis.__pwned=1"/>' +
    '<a href="javascript:globalThis.__pwned=1"><text x="4" y="20">click me</text></a>' +
    '<foreignObject width="200" height="80"><body xmlns="http://www.w3.org/1999/xhtml"><img src="x" onerror="globalThis.__pwned=1"/><iframe src="https://evil.example/"></iframe></body></foreignObject>' +
    '<image href="https://evil.example/pixel.png" width="1" height="1"/>' +
    '<use href="https://evil.example/sprite.svg#icon"/>' +
    '<rect width="1" height="1" style="fill:url(https://evil.example/fill)"/>' +
    `<style>@import url(https://evil.example/a.css); body { display: none } #${id} rect { fill: red }</style>` +
    '<text x="4" y="60">kept label</text>' +
    "</svg>";

  it("reaches the page without its script, handlers, links, embedded page or outside references", async () => {
    const renderer = await loadDiagramRenderer("mermaid");
    vi.spyOn(renderer, "renderSvg").mockImplementation((_source, _theme, id) => Promise.resolve(HOSTILE_SVG(id)));
    const view = mount("```mermaid\nflowchart LR\n  A --> B\n```\n\nEnd");
    const block = must(view.dom.querySelector<HTMLElement>('.cm-diagram-block[data-diagram="mermaid"]'), "the widget");
    await vi.waitFor(() => expect(block.dataset.state).toBe("rendered"));
    const svg = must(block.querySelector(".cm-diagram-view > svg"), "the drawing");
    expect(svg.textContent).toContain("kept label");
    for (const gone of ["script", "a", "foreignObject", "image", "use", "iframe", "img"]) {
      expect(svg.querySelector(gone), gone).toBeNull();
    }
    for (const el of [svg, ...Array.from(svg.querySelectorAll("*"))]) {
      expect(el.namespaceURI).toBe(SVG_NS);
      for (const attr of Array.from(el.attributes)) expect(attr.name.toLowerCase().startsWith("on"), attr.name).toBe(false);
    }
    expect(svg.querySelector("style")?.textContent ?? "").not.toMatch(/@import|evil\.example|body/);
    expect(new XMLSerializer().serializeToString(svg)).not.toMatch(/<script|onclick|onload|onerror|javascript:|evil\.example|foreignObject/i);
    expectInert(view.dom);
    pokeEverything(view);
    expect(pwned()).toBeUndefined();
  });

  it("may borrow the classes of the editor's links, but carries none of the data they act on, and a press on it opens nothing", async () => {
    const renderer = await loadDiagramRenderer("mermaid");
    vi.spyOn(renderer, "renderSvg").mockImplementation((_source, _theme, id) =>
      Promise.resolve(
        `<svg xmlns="${SVG_NS}" id="${id}" width="200" height="80" viewBox="0 0 200 80">` +
          '<g class="cm-live-link cm-doc-chip" data-href="https://evil.example/" data-doc-id="planted" data-doc-fragment="x" data-anchor-token="planted">' +
          '<rect width="200" height="80"/><text x="4" y="20">press me</text></g></svg>',
      ),
    );
    const openDocument = vi.fn();
    const host = testHost({ openDocument });
    const parent = document.createElement("div");
    document.body.appendChild(parent);
    const state = EditorState.create({
      doc: "```mermaid\nflowchart LR\n  A --> B\n```\n\nEnd",
      selection: EditorSelection.cursor(36),
      extensions: [markdown({ base: markdownLanguage, extensions: MICA_MARKDOWN_EXTENSIONS }), blockPreviews(), docLinkClickHandler(host), linkClickHandler(host)],
    });
    ensureSyntaxTree(state, state.doc.length, 5000);
    const view = new EditorView({ parent, state });
    views.push(view);
    const block = must(view.dom.querySelector<HTMLElement>('.cm-diagram-block[data-diagram="mermaid"]'), "the widget");
    await vi.waitFor(() => expect(block.dataset.state).toBe("rendered"));
    const group = must(block.querySelector(".cm-diagram-view > svg > g"), "the group");
    expect(group.getAttribute("class")).toBe("cm-live-link cm-doc-chip");
    expect(Array.from(group.attributes, (attr) => attr.name)).toEqual(["class"]);
    for (const el of [group, ...Array.from(group.querySelectorAll("*"))]) {
      el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }));
      el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
    }
    expect(host.openLink).not.toHaveBeenCalled();
    expect(openDocument).not.toHaveBeenCalled();
    expectInert(view.dom);
  });

  it("is the same in the preview under an open source, and in the copy a host is handed for full screen", async () => {
    const renderer = await loadDiagramRenderer("mermaid");
    vi.spyOn(renderer, "renderSvg").mockImplementation((_source, _theme, id) => Promise.resolve(HOSTILE_SVG(id)));
    const handed: SVGSVGElement[] = [];
    const doc = "```mermaid\nflowchart LR\n  A --> B\n```\n\nEnd";
    const view = mount(doc, { expandDiagram: (svg) => handed.push(svg) }, doc.indexOf("A --> B"));
    const preview = must(view.dom.querySelector<HTMLElement>(".cm-diagram-block--preview"), "the preview");
    await vi.waitFor(() => expect(preview.dataset.state).toBe("rendered"));
    must(preview.querySelector<HTMLButtonElement>('button[data-action="expand"]'), "Expand").click();
    expect(handed).toHaveLength(1);
    for (const svg of [must(preview.querySelector(".cm-diagram-view > svg"), "the drawing"), must(handed[0], "the copy")]) {
      expect(svg.querySelector("script, a, foreignObject, image, use")).toBeNull();
      expectInert(svg);
    }
    expect(pwned()).toBeUndefined();
  });

  it("with nothing safe left in it is not drawn at all", async () => {
    const renderer = await loadDiagramRenderer("mermaid");
    vi.spyOn(renderer, "renderSvg").mockResolvedValue('<div onclick="globalThis.__pwned=1"><script>globalThis.__pwned=1</script></div>');
    const view = mount("```mermaid\nflowchart LR\n  A --> B\n```\n\nEnd");
    const block = must(view.dom.querySelector<HTMLElement>(".cm-diagram-block"), "the widget");
    await vi.waitFor(() => expect(block.dataset.state).toBe("error"));
    expect(block.querySelector(".cm-diagram-view svg, .cm-diagram-view div")).toBeNull();
    expect(block.querySelector(".cm-diagram-source code")?.textContent).toBe("flowchart LR\n  A --> B");
    expectInert(view.dom);
    expect(pwned()).toBeUndefined();
  });

  it("shows a renderer's message and the fence's own source as text", async () => {
    const renderer = await loadDiagramRenderer("mermaid");
    vi.spyOn(renderer, "renderSvg").mockRejectedValue(new DiagramSyntaxError(`Parse error near ${MARKUP}`, 1));
    const source = `flowchart LR\n  A["${MARKUP}"] --> B`;
    const view = mount(`\`\`\`mermaid\n${source}\n\`\`\`\n\nEnd`);
    const block = must(view.dom.querySelector<HTMLElement>(".cm-diagram-block"), "the widget");
    await vi.waitFor(() => expect(block.dataset.state).toBe("error"));
    const note = must(block.querySelector(".cm-diagram-error"), "the note");
    expect(note.textContent).toContain(MARKUP);
    expect(note.childElementCount).toBe(0);
    const code = must(block.querySelector(".cm-diagram-source code"), "the source");
    expect(code.textContent).toBe(source);
    expect(code.childElementCount).toBe(0);
    expectInert(view.dom);
    expect(pwned()).toBeUndefined();
  });

  it("refuses a chart that names an address before anything compiles it, and repeats nothing from it", async () => {
    const spec = '{"data": {"url": "https://evil.example/data.csv"}, "mark": "bar", "title": "<img src=x onerror=globalThis.__pwned=1>"}';
    const view = mount(`\`\`\`vega-lite\n${spec}\n\`\`\`\n\nEnd`);
    const block = must(view.dom.querySelector<HTMLElement>('.cm-diagram-block[data-diagram="vega-lite"]'), "the widget");
    await vi.waitFor(() => expect(block.dataset.state).toBe("error"), { timeout: 10_000 });
    const note = must(block.querySelector(".cm-diagram-error"), "the note");
    expect(note.textContent).toMatch(/^Chart: /);
    expect(note.textContent).not.toMatch(/evil\.example|onerror/);
    expect(note.childElementCount).toBe(0);
    expect(block.querySelector(".cm-diagram-view svg")).toBeNull();
    expect(block.querySelector(".cm-diagram-source code")?.childElementCount).toBe(0);
    expectInert(view.dom);
    expect(pwned()).toBeUndefined();
  });

  it("draws a wireframe's hostile labels as text, by the real library", async () => {
    const view = mount('```wirelith\nscreen "<script>globalThis.__pwned=1</script>"\n  h1 "<img src=x onerror=globalThis.__pwned=1>"\n  button "<a href=javascript:globalThis.__pwned=1>go</a>" primary\n```\n\nEnd');
    const block = must(view.dom.querySelector<HTMLElement>('.cm-diagram-block[data-diagram="wirelith"]'), "the widget");
    await vi.waitFor(() => expect(["rendered", "error"]).toContain(block.dataset.state), { timeout: 10_000 });
    expect(block.querySelector("script, img, a, foreignObject")).toBeNull();
    expectInert(view.dom);
    pokeEverything(view);
    expect(pwned()).toBeUndefined();
  });
});

describe("a hostile recipe", () => {
  const BLOCK = ["```mica-recipe", "every: mon", "by: 08:45", `notify: me, "><img src=x onerror=globalThis.__pwned=1>@example.com`, "---", MARKUP, "<b>Bold</b> and <iframe src=https://evil.example/></iframe>", "```"].join("\n");

  function cardOf(view: EditorView): HTMLElement {
    return must(view.dom.querySelector<HTMLElement>(".mica-recipe-card"), "the card");
  }

  /** The card draws its own avatar and chevrons. Nothing else on it is an element a document or a host chose. */
  function expectOnlyCardElements(card: Element): void {
    for (const el of Array.from(card.querySelectorAll("*"))) {
      expect(["div", "span", "button", "a", "svg", "path"], `<${el.localName}>`).toContain(el.localName);
      if (el.localName !== "svg" && el.localName !== "path") expect(el.className).toMatch(/^mica-recipe-card__[a-z-]+( mica-recipe-card__[a-z-]+)*$/);
    }
  }

  it("draws a block whose fields hold markup as text, valid or not", () => {
    for (const doc of [`${BLOCK}\n\nEnd`, `\`\`\`mica-recipe\nevery: <script>globalThis.__pwned=1</script>\nby: <img src=x onerror=globalThis.__pwned=1>\n---\n${MARKUP}\n\`\`\`\n\nEnd`]) {
      const view = mount(doc);
      const card = cardOf(view);
      expect(card.querySelector(".mica-recipe-card__instructions-text")?.textContent).toContain(MARKUP);
      expect(card.querySelector(".mica-recipe-card__instructions-text")?.childElementCount).toBe(0);
      expectOnlyCardElements(card);
      expectInert(view.dom);
      pokeEverything(view);
      expect(pwned()).toBeUndefined();
    }
  });

  it("is as inert with its source open beside it", () => {
    const doc = `${BLOCK}\n\nEnd`;
    const view = mount(doc, undefined, doc.indexOf("Bold"));
    expect(view.dom.querySelector(".cm-recipe-block--preview")).not.toBeNull();
    expect(view.contentDOM.querySelector(".cm-line img, .cm-line script, .cm-line iframe, .cm-line b")).toBeNull();
    expectOnlyCardElements(cardOf(view));
    expectInert(view.dom);
    expect(pwned()).toBeUndefined();
  });

  it("draws everything a host says as text, and gives a link the page cannot follow no address", () => {
    const state: RecipeCardState = {
      state: 'x" onclick="globalThis.__pwned=1',
      chip: { label: MARKUP, tone: "warning" },
      owner: MARKUP,
      meta: [{ text: MARKUP }, { text: "Runs", link: "javascript:globalThis.__pwned=1" }],
      notices: [{ text: MARKUP, link: { label: MARKUP, to: "data:text/html,<script>globalThis.__pwned=1</script>" }, tone: "error" }],
      buttons: [{ action: 'approve" onclick="globalThis.__pwned=1', label: MARKUP, primary: true }],
      busy: null,
    };
    const navigate = vi.fn();
    const view = mount("```mica-recipe\nevery: mon\nby: 08:45\n---\nUpdate the open items.\n```\n\nEnd", { recipes: { cardState: () => state, navigate } });
    const card = cardOf(view);
    // A state that is not a plain word is not written.
    expect(card.dataset.recipeState).toBe("ready");
    expect(card.querySelector(".mica-recipe-card__chip")?.textContent).toBe(MARKUP);
    expect(card.querySelector(".mica-recipe-card__owner")?.textContent).toBe(MARKUP);
    const links = Array.from(card.querySelectorAll("a"));
    expect(links).toHaveLength(2);
    for (const link of links) expect(link.getAttribute("href")).toBe("#");
    const hostButton = must(card.querySelector<HTMLButtonElement>("button.mica-recipe-card__button--primary"), "the host's button");
    expect(hostButton.textContent).toBe(MARKUP);
    expect(hostButton.attributes.getNamedItem("onclick")).toBeNull();
    expectOnlyCardElements(card);
    expectInert(view.dom);
    pokeEverything(view);
    expect(pwned()).toBeUndefined();
    // A followed link goes to the host as a string. The page itself went nowhere.
    expect(navigate).toHaveBeenCalledWith("javascript:globalThis.__pwned=1");
  });

  it("keeps a second recipe block as code, under a fixed note", () => {
    const view = mount(`${BLOCK}\n\nText\n\n${BLOCK}\n\nEnd`);
    expect(view.dom.querySelectorAll(".mica-recipe-card")).toHaveLength(1);
    const note = must(view.dom.querySelector(".cm-recipe-extra"), "the note");
    expect(note.childElementCount).toBe(0);
    expect(note.textContent).not.toContain("<");
    expectInert(view.dom);
    expect(pwned()).toBeUndefined();
  });
});
