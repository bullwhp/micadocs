// SPDX-License-Identifier: MIT
// @vitest-environment jsdom
/** The live preview's decorations, over bare states and in a mounted view. */
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { EditorSelection, EditorState, Prec, type Extension } from "@codemirror/state";
import { Decoration, EditorView, WidgetType } from "@codemirror/view";
import { links, type LinkRef, type LinkResolution, type Tree } from "@micadocs/core";
import { LINK_TITLES } from "@micadocs/render";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  computeLiveDecorations,
  docChipClickAction,
  docChipIgnoresEventType,
  docLinkClickHandler,
  fencedCodeTextAt,
  findLinkAt,
  linkClickHandler,
  liveMarkdownPlugin,
  refreshLivePreview,
  scrollToSectionLink,
  sectionLinkAt,
  shouldOpenLinkClick,
} from "../../src/extensions/decorations.js";
import { flashField } from "../../src/extensions/flash.js";
import { printedTablesFacet, tableStateField, toggleTableMarkdown } from "../../src/extensions/tableState.js";
import type { EditorHost } from "../../src/host.js";
import { MICA_MARKDOWN_EXTENSIONS } from "../../src/markdown/parser.js";
import { at, must } from "../support/at.js";
import { testHost } from "../support/host.js";
import "../support/layout.js";

const mica = () => markdown({ base: markdownLanguage, extensions: MICA_MARKDOWN_EXTENSIONS });

function stateFor(doc: string, selection?: number, ...extra: Extension[]): EditorState {
  return EditorState.create({
    doc,
    selection: selection === undefined ? undefined : EditorSelection.cursor(selection),
    extensions: [mica(), ...extra],
  });
}

interface Drawn {
  from: number;
  to: number;
  class?: string;
  hidden: boolean;
}

function decorate(state: EditorState, host: EditorHost = testHost()): Drawn[] {
  const set = computeLiveDecorations(host, state, [{ from: 0, to: state.doc.length }]);
  const ranges: Drawn[] = [];
  set.between(0, state.doc.length, (from, to, deco) => {
    ranges.push({ from, to, class: deco.spec.class, hidden: !deco.spec.class && !deco.spec.widget });
  });
  return ranges;
}

interface Found {
  from: number;
  to: number;
  dom?: HTMLElement;
  class?: string;
  title?: string;
  href?: string;
}

/** Every decoration with its widget drawn. `view` stands in for the editor view a widget is drawn in. */
function decos(state: EditorState, host: EditorHost = testHost(), view: unknown = { state, requestMeasure: () => {}, posAtDOM: () => 0 }): Found[] {
  const found: Found[] = [];
  computeLiveDecorations(host, state, [{ from: 0, to: state.doc.length }]).between(0, state.doc.length, (from, to, deco) => {
    found.push({
      from,
      to,
      dom: deco.spec.widget ? (deco.spec.widget.toDOM(view as EditorView) as HTMLElement) : undefined,
      class: deco.spec.class,
      title: deco.spec.attributes?.title,
      href: deco.spec.attributes?.["data-href"],
    });
  });
  return found;
}

const linkMarks = (state: EditorState, host?: EditorHost) =>
  decos(state, host)
    .filter((d) => d.class === "cm-live-link")
    .map(({ from, to, href }) => ({ from, to, href }));

describe("computeLiveDecorations: headings", () => {
  it("hides the leading # and its space when the cursor is elsewhere", () => {
    const ranges = decorate(stateFor("# Title\nSecond line", 12));
    expect(ranges).toContainEqual({ from: 0, to: 2, class: undefined, hidden: true });
    expect(ranges.some((r) => r.class === "cm-live-h1" && r.from === 0)).toBe(true);
  });

  it("shows the # mark, dimmed and not hidden, when the cursor is on the heading", () => {
    const ranges = decorate(stateFor("# Title\nSecond line", 3));
    expect(ranges).toContainEqual({ from: 0, to: 1, class: "cm-live-mark", hidden: false });
  });

  it("gives each level its own class", () => {
    const ranges = decorate(stateFor("# a\n\n## b\n\n### c\n\n#### d\n\n##### e\n\n###### f\n\nend", 44));
    expect(ranges.filter((r) => r.class?.startsWith("cm-live-h")).map((r) => r.class)).toEqual([
      "cm-live-h1",
      "cm-live-h2",
      "cm-live-h3",
      "cm-live-h4",
      "cm-live-h5",
      "cm-live-h6",
    ]);
  });
});

describe("computeLiveDecorations: emphasis", () => {
  it("hides ** markers and styles the span bold when the cursor is elsewhere", () => {
    const ranges = decorate(stateFor("Some **bold** text", 0));
    expect(ranges).toContainEqual({ from: 5, to: 7, class: undefined, hidden: true });
    expect(ranges).toContainEqual({ from: 11, to: 13, class: undefined, hidden: true });
    expect(ranges.some((r) => r.class === "cm-live-strong" && r.from === 5 && r.to === 13)).toBe(true);
  });

  it("shows both ** markers when the cursor is inside the bold span", () => {
    const ranges = decorate(stateFor("Some **bold** text", 9));
    expect(ranges).toContainEqual({ from: 5, to: 7, class: "cm-live-mark", hidden: false });
    expect(ranges).toContainEqual({ from: 11, to: 13, class: "cm-live-mark", hidden: false });
  });

  it("styles italic, struck and inline code spans the same way", () => {
    const classes = decorate(stateFor("*a* ~~b~~ `c` end", 17)).map((r) => r.class);
    expect(classes).toEqual(expect.arrayContaining(["cm-live-em", "cm-live-strike", "cm-live-code"]));
  });
});

describe("computeLiveDecorations: links", () => {
  const doc = "[hello](http://example.com) tail";

  it("leaves just the link text, hiding the brackets and the address, with the address attached", () => {
    const state = stateFor(doc, 0);
    expect(linkMarks(state)).toEqual([{ from: 1, to: 6, href: "http://example.com" }]);
    const ranges = decorate(state);
    expect(ranges).toContainEqual({ from: 0, to: 1, class: undefined, hidden: true });
    expect(ranges).toContainEqual({ from: 6, to: 27, class: undefined, hidden: true });
  });

  it("leaves the source alone while the cursor is inside the link", () => {
    const ranges = decorate(stateFor(doc, 3));
    expect(ranges.some((r) => r.hidden)).toBe(false);
    expect(ranges.some((r) => r.class === "cm-live-link")).toBe(false);
  });

  it("leaves a link with no label as written, since there is nothing to show for it", () => {
    expect(decorate(stateFor("see [](http://example.com) there", 0))).toEqual([]);
  });

  it("finds the link around a position", () => {
    const state = stateFor(doc, 0);
    expect(findLinkAt(state, 3)).toMatchObject({ from: 0, to: 27 });
    expect(findLinkAt(state, 30)).toBeNull();
  });
});

describe("computeLiveDecorations: bare addresses", () => {
  it("styles a bare https address as a link to itself", () => {
    expect(linkMarks(stateFor("See https://example.com for details", 0))).toEqual([{ from: 4, to: 23, href: "https://example.com" }]);
  });

  it("styles the address inside angle brackets too, and leaves the brackets alone", () => {
    expect(linkMarks(stateFor("go <https://example.com> now", 0))).toEqual([{ from: 4, to: 23, href: "https://example.com" }]);
  });

  it("does not decorate the address of a [text](url) link a second time", () => {
    expect(linkMarks(stateFor("[hello](http://example.com) tail", 0))).toHaveLength(1);
  });

  it("does not decorate an image's address as a link", () => {
    expect(linkMarks(stateFor("![alt](http://example.com/x.png)", 0))).toHaveLength(0);
  });
});

describe("computeLiveDecorations: links by a host's own document id", () => {
  const doc = "See [the roadmap](mica://doc/aBc-123_XYZ) for details";

  it("marks the label as a link that cannot be followed here, with a fixed title, and draws no chip", () => {
    const found = decos(stateFor(doc, 0));
    expect(found.some((d) => d.dom)).toBe(false);
    expect(found.filter((d) => d.class === "cm-link-unresolved")).toEqual([
      { from: 5, to: 16, dom: undefined, class: "cm-link-unresolved", title: LINK_TITLES.needsHost, href: undefined },
    ]);
    // Nothing of the address reaches an attribute.
    expect(found.some((d) => d.href !== undefined)).toBe(false);
  });

  it("never asks the host about one", () => {
    const lookup = vi.fn(() => ({ status: "resolved", docId: "d1" }) as LinkResolution);
    const found = decos(stateFor(doc, 0), testHost({ links: lookup }));
    expect(lookup).not.toHaveBeenCalled();
    expect(found.some((d) => d.dom)).toBe(false);
  });

  it("leaves the source alone while the cursor is inside the link", () => {
    const ranges = decorate(stateFor(doc, 8));
    expect(ranges.some((r) => r.hidden)).toBe(false);
    expect(ranges.some((r) => r.class === "cm-link-unresolved")).toBe(false);
  });

  it("treats another address of that scheme as a plain link", () => {
    const found = decos(stateFor("[x](mica://other/x)", 0));
    expect(found.filter((d) => d.dom)).toHaveLength(0);
    expect(found.filter((d) => d.class === "cm-live-link")).toHaveLength(1);
  });
});

describe("computeLiveDecorations: images", () => {
  const RELATIVE = "![The hall](pictures/hall.png)";
  const images = new Map([["pictures/hall.png", "/files/pictures/hall.png"]]);

  function firstWidget(state: EditorState, host: EditorHost, view: unknown = { requestMeasure: vi.fn() }): HTMLElement | undefined {
    return decos(state, host, view).find((d) => d.dom)?.dom;
  }

  it("draws an image at a relative path from the host's address", () => {
    const dom = firstWidget(stateFor(RELATIVE, 0), testHost({ images })) as HTMLImageElement | undefined;
    expect(dom?.tagName).toBe("IMG");
    expect(dom?.className).toBe("cm-live-image");
    expect(dom?.alt).toBe("The hall");
    expect(dom?.getAttribute("src")).toBe("/files/pictures/hall.png");
    expect(dom?.referrerPolicy).toBe("no-referrer");
  });

  it("asks a function the same question as a map, with angle brackets removed", () => {
    const lookup = vi.fn((src: string) => (src === "my pictures/hall.png" ? "blob:local-1" : null));
    const dom = firstWidget(stateFor("![x](<my pictures/hall.png>)", 0), testHost({ images: lookup })) as HTMLImageElement | undefined;
    expect(lookup).toHaveBeenCalledWith("my pictures/hall.png");
    expect(dom?.getAttribute("src")).toBe("blob:local-1");
  });

  it("asks for line heights to be read again when the picture loads or fails", () => {
    const view = { requestMeasure: vi.fn() };
    const img = firstWidget(stateFor(RELATIVE, 0), testHost({ images }), view) as HTMLImageElement;
    view.requestMeasure.mockClear();
    img.dispatchEvent(new Event("load"));
    expect(view.requestMeasure).toHaveBeenCalledTimes(1);
    img.dispatchEvent(new Event("error"));
    expect(view.requestMeasure).toHaveBeenCalledTimes(2);
  });

  it("wraps the image in a zoom frame when the host can show it full screen, with a button hidden until the image has loaded", () => {
    const zoomImage = vi.fn();
    const frame = must(firstWidget(stateFor(RELATIVE, 0), testHost({ images, zoomImage })), "the frame");
    expect(frame.tagName).toBe("SPAN");
    expect(frame.className).toBe("cm-image-zoom-frame");
    expect([...frame.children].map((child) => child.getAttribute("class"))).toEqual(["cm-live-image", "cm-image-zoom"]);
    const button = must(frame.querySelector("button"), "the button");
    expect(button.getAttribute("aria-label")).toBe("View image full screen");
    expect(button.textContent).toBe("");
    // Not loaded yet, so no button.
    expect(frame.hasAttribute("data-zoom-ready")).toBe(false);

    const img = must(frame.querySelector("img"), "the image");
    Object.defineProperty(img, "complete", { value: true });
    Object.defineProperty(img, "naturalWidth", { value: 1600 });
    Object.defineProperty(img, "naturalHeight", { value: 900 });
    img.dispatchEvent(new Event("load"));
    expect(frame.hasAttribute("data-zoom-ready")).toBe(true);

    button.click();
    expect(zoomImage).toHaveBeenCalledTimes(1);
    expect(zoomImage).toHaveBeenCalledWith(img);
  });

  it("draws no frame and no button for a host that cannot zoom", () => {
    expect(firstWidget(stateFor(RELATIVE, 0), testHost({ images }))?.tagName).toBe("IMG");
  });

  it("shows the alt text for an image the host has no address for", () => {
    const dom = firstWidget(stateFor("![The garden](pictures/garden.png)", 0), testHost({ images }));
    expect(dom?.tagName).toBe("SPAN");
    expect(dom?.className).toBe("cm-live-image-alt");
    expect(dom?.textContent).toBe("The garden");
    expect(dom?.querySelector("img")).toBeNull();
  });

  it("writes the alt text as text, never as markup", () => {
    const dom = firstWidget(stateFor("![<b>x</b>&amp;](pictures/garden.png)", 0), testHost({ images }));
    expect(dom?.textContent).toBe("<b>x</b>&amp;");
    expect(dom?.children).toHaveLength(0);
  });

  it("leaves an image with no address and no alt text as written", () => {
    expect(decorate(stateFor("![](pictures/garden.png)", 0), testHost({ images }))).toEqual([]);
  });

  it("does nothing for a host with no lookup for images", () => {
    expect(decorate(stateFor(RELATIVE, 0))).toEqual([]);
  });

  it("leaves the source alone while the cursor is inside the image", () => {
    expect(decos(stateFor(RELATIVE, 3), testHost({ images })).filter((d) => d.dom)).toHaveLength(0);
  });

  it.each([
    "https://elsewhere.example/px.png",
    "http://elsewhere.example/px.png",
    "//elsewhere.example/px.png",
    "/root/px.png",
    "data:image/png;base64,AAAA",
    "javascript:alert(1)",
    "file:///etc/hosts",
    "#fragment",
    "a\\b.png",
  ])("never asks the host about %s, and leaves it as written", (src) => {
    const lookup = vi.fn(() => "/files/anything.png");
    const state = stateFor(`![x](${src})`, 0);
    expect(decos(state, testHost({ images: lookup })).filter((d) => d.dom)).toHaveLength(0);
    expect(lookup).not.toHaveBeenCalled();
  });

  it.each(["javascript:alert(1)", "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=", "data:text/html,<script>1</script>", "vbscript:x", "/a b.png", ""])(
    "refuses the host's answer %j and shows the alt text",
    (answer) => {
      const dom = firstWidget(stateFor(RELATIVE, 0), testHost({ images: () => answer }));
      expect(dom?.tagName).toBe("SPAN");
      expect(dom?.querySelector("img")).toBeNull();
    },
  );

  it("accepts a blob address and base64 data of a raster image from the host", () => {
    for (const answer of ["blob:https://app.example/0b6c2f6e", "data:image/png;base64,iVBORw0KGgo="]) {
      const dom = firstWidget(stateFor(RELATIVE, 0), testHost({ images: () => answer })) as HTMLImageElement;
      expect(dom.getAttribute("src")).toBe(answer);
    }
  });

  it("draws the same widget again for an unrelated pass, and a new one when the address changes", () => {
    const widgetOf = (host: EditorHost) => {
      const state = stateFor(RELATIVE, 0);
      let widget: { eq(other: unknown): boolean } | undefined;
      computeLiveDecorations(host, state, [{ from: 0, to: state.doc.length }]).between(0, state.doc.length, (_f, _t, deco) => {
        widget ??= deco.spec.widget as unknown as { eq(other: unknown): boolean };
      });
      return must(widget, "the widget");
    };
    const host = testHost({ images });
    expect(widgetOf(host).eq(widgetOf(host))).toBe(true);
    const first = widgetOf(host);
    host.images = new Map([["pictures/hall.png", "/files/v2/hall.png"]]);
    expect(first.eq(widgetOf(host))).toBe(false);
  });
});

describe("docChipClickAction", () => {
  it("opens in place on a plain click, on either platform", () => {
    expect(docChipClickAction({ button: 0, ctrlKey: false, metaKey: false }, true)).toBe("navigate");
    expect(docChipClickAction({ button: 0, ctrlKey: false, metaKey: false }, false)).toBe("navigate");
  });

  it("opens beside on Cmd-click on a Mac and Ctrl-click elsewhere", () => {
    expect(docChipClickAction({ button: 0, ctrlKey: false, metaKey: true }, true)).toBe("open");
    expect(docChipClickAction({ button: 0, ctrlKey: true, metaKey: false }, false)).toBe("open");
  });

  it("leaves a Ctrl-click on a Mac alone, since that asks for the context menu", () => {
    expect(docChipClickAction({ button: 0, ctrlKey: true, metaKey: false }, true)).toBeNull();
  });

  it("leaves a right-click alone", () => {
    expect(docChipClickAction({ button: 2, ctrlKey: false, metaKey: false }, false)).toBeNull();
  });
});

describe("docChipIgnoresEventType", () => {
  it("lets mousedown through, which opens the chip", () => {
    expect(docChipIgnoresEventType("mousedown")).toBe(false);
  });

  it("lets contextmenu through, which opens the menu", () => {
    expect(docChipIgnoresEventType("contextmenu")).toBe(false);
  });

  it("keeps every other event to the widget, as a widget does by default", () => {
    expect(docChipIgnoresEventType("mouseout")).toBe(true);
    expect(docChipIgnoresEventType("mouseover")).toBe(true);
    expect(docChipIgnoresEventType("dragstart")).toBe(true);
    expect(docChipIgnoresEventType("click")).toBe(true);
  });
});

describe("scrollToSectionLink: a #section link clicked in the editor", () => {
  const DOC = "# Intro\n\ntext\n\n## Install\n\n```sh\nnpm i\n```\n";
  const fakeView = () => {
    const state = EditorState.create({ doc: DOC, extensions: [markdown({ base: markdownLanguage })] });
    return { state, dispatch: vi.fn() } as unknown as EditorView & { dispatch: ReturnType<typeof vi.fn> };
  };

  it("scrolls to the section without moving the cursor, and takes the click", () => {
    vi.useFakeTimers();
    try {
      const view = fakeView();
      const event = { preventDefault: vi.fn() };
      expect(scrollToSectionLink(view, "#install/code-1", event)).toBe(true);
      expect(event.preventDefault).toHaveBeenCalled();
      const [first] = must(view.dispatch.mock.calls[0], "first dispatch");
      expect(first.selection).toBeUndefined();
      expect(first.effects).toBeDefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("leaves a fragment that names no section to an ordinary click", () => {
    const view = fakeView();
    const event = { preventDefault: vi.fn() };
    expect(scrollToSectionLink(view, "#nope", event)).toBe(false);
    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(view.dispatch).not.toHaveBeenCalled();
  });
});

describe("shouldOpenLinkClick", () => {
  it("opens on a plain click", () => {
    expect(shouldOpenLinkClick({ button: 0, ctrlKey: false }, false)).toBe(true);
    expect(shouldOpenLinkClick({ button: 0, ctrlKey: false }, true)).toBe(true);
  });

  it("opens on a Ctrl-click where that is not the context menu", () => {
    expect(shouldOpenLinkClick({ button: 0, ctrlKey: true }, false)).toBe(true);
  });

  it("does not open on a Ctrl-click on a Mac", () => {
    expect(shouldOpenLinkClick({ button: 0, ctrlKey: true }, true)).toBe(false);
  });

  it("does not open on a right-click", () => {
    expect(shouldOpenLinkClick({ button: 2, ctrlKey: false }, false)).toBe(false);
  });
});

describe("computeLiveDecorations: block quotes and lists", () => {
  it("styles a quoted line and hides its > with one space after it when the cursor is elsewhere", () => {
    const ranges = decorate(stateFor("> quoted line\nsecond line", 20));
    expect(ranges.some((r) => r.class === "cm-live-quote")).toBe(true);
    expect(ranges).toContainEqual({ from: 0, to: 2, class: undefined, hidden: true });
  });

  it("shows the >, dimmed, when the cursor is on that quoted line", () => {
    expect(decorate(stateFor("> quoted line", 5))).toContainEqual({ from: 0, to: 1, class: "cm-live-mark", hidden: false });
  });

  it("draws a bullet in place of the list marker when the cursor is elsewhere", () => {
    const bullet = decos(stateFor("- item one\nsecond line", 15)).find((d) => d.from === 0 && d.to === 1 && d.dom);
    expect(bullet?.dom?.textContent).toBe("•");
    expect(bullet?.dom?.className).toBe("cm-live-bullet");
  });

  it("shows the - when the cursor is on that item", () => {
    expect(decorate(stateFor("- item one", 3))).toContainEqual({ from: 0, to: 1, class: "cm-live-list-mark", hidden: false });
  });

  it("never draws a bullet in place of an ordered list's number", () => {
    expect(decorate(stateFor("1. item one", 8))).toContainEqual({ from: 0, to: 2, class: "cm-live-list-mark", hidden: false });
    expect(decorate(stateFor("1. item one\n\nend", 15))).toContainEqual({ from: 0, to: 2, class: "cm-live-list-mark", hidden: false });
  });

  it("draws a rule in place of ---, and shows the source under the cursor", () => {
    const rule = decos(stateFor("above\n\n---\n\nbelow", 0)).find((d) => d.dom);
    expect(rule?.dom?.className).toBe("cm-live-hr");
    expect(decos(stateFor("above\n\n---\n\nbelow", 8)).some((d) => d.dom)).toBe(false);
  });
});

describe("computeLiveDecorations: task lists", () => {
  const checkbox = (doc: string, cursor: number, view: unknown = {}) =>
    decos(stateFor(doc, cursor), testHost(), view).find((d) => d.from === 2 && d.to === 5 && d.dom)?.dom as HTMLInputElement | undefined;

  it("draws an unchecked task as a checkbox when the cursor is elsewhere", () => {
    const input = checkbox("- [ ] todo\nsecond line", 15);
    expect(input?.type).toBe("checkbox");
    expect(input?.className).toBe("cm-live-task-checkbox");
    expect(input?.checked).toBe(false);
  });

  it("draws a checked task as a checked checkbox", () => {
    expect(checkbox("- [x] done\nsecond line", 15)?.checked).toBe(true);
  });

  it("shows [ ] as text while its line is being edited", () => {
    expect(decorate(stateFor("- [ ] todo", 3))).toContainEqual({ from: 2, to: 5, class: "cm-live-task-mark", hidden: false });
  });

  it("hides the - of a task item, so it has a checkbox and no bullet", () => {
    expect(decorate(stateFor("- [ ] todo\nsecond line", 15))).toContainEqual({ from: 0, to: 1, class: undefined, hidden: true });
  });

  it("shows the -, dimmed, beside the [ ] while the line is being edited", () => {
    expect(decorate(stateFor("- [ ] todo", 3))).toContainEqual({ from: 0, to: 1, class: "cm-live-list-mark", hidden: false });
  });

  it("checks the task in the document when an unchecked box is clicked, and the other way round", () => {
    const view = { state: { readOnly: false }, dispatch: vi.fn() };
    must(checkbox("- [ ] todo\nsecond line", 15, view), "the box").dispatchEvent(new Event("click", { cancelable: true }));
    expect(view.dispatch).toHaveBeenCalledWith({ changes: { from: 3, to: 4, insert: "x" } });
    view.dispatch.mockClear();
    must(checkbox("- [x] done\nsecond line", 15, view), "the box").dispatchEvent(new Event("click", { cancelable: true }));
    expect(view.dispatch).toHaveBeenCalledWith({ changes: { from: 3, to: 4, insert: " " } });
  });

  it("changes nothing when a box is clicked in a read-only editor, and the box stays as it was", () => {
    const view = { state: { readOnly: true }, dispatch: vi.fn() };
    const box = must(checkbox("- [ ] todo\nsecond line", 15, view), "the box");
    const event = new Event("click", { cancelable: true });
    box.dispatchEvent(event);
    expect(view.dispatch).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(true);
  });
});

describe("computeLiveDecorations: tables", () => {
  const table = "| A | B |\n| --- | --- |\n| x ||";
  const doc = `Intro\n\n${table}\n\nOutro`;
  const tableStart = doc.indexOf(table);
  const headerFrom = tableStart;
  const headerTo = tableStart + "| A | B |".length;

  it("styles a table as the pipe text it is, with its header marked", () => {
    const ranges = decorate(stateFor(doc, tableStart + 2));
    expect(ranges.filter((r) => r.class === "cm-live-table")).toHaveLength(3);
    expect(ranges).toContainEqual({ from: headerFrom, to: headerTo, class: "cm-live-table-header", hidden: false });
    expect(ranges.some((r) => r.class === "cm-live-table-delimiter")).toBe(true);
  });

  it("leaves a table that is drawn as a table alone: no raw styling and no marks", () => {
    // With the table state installed, a table outside the selection belongs to the table widget.
    const state = stateFor(doc, 0, tableStateField);
    expect(decorate(state).some((r) => r.class?.startsWith("cm-live-table"))).toBe(false);
  });

  it("styles a table as raw text when it was switched to raw text", () => {
    const base = stateFor(doc, 0, tableStateField);
    const state = base.update({ effects: toggleTableMarkdown.of(tableStart), selection: { anchor: tableStart + 2 } }).state;
    expect(decorate(state).filter((r) => r.class === "cm-live-table")).toHaveLength(3);
  });

  it("styles every table as raw text when the preference is off", () => {
    const state = stateFor(doc, 0, tableStateField, printedTablesFacet.of(false));
    expect(decorate(state).filter((r) => r.class === "cm-live-table")).toHaveLength(3);
  });
});

describe("computeLiveDecorations: callouts", () => {
  it("draws an icon and title in place of the [!type] marker when the cursor is elsewhere", () => {
    const state = stateFor("> [!warning]\n> Careful here.", 20);
    const header = decos(state).find((d) => d.dom);
    expect(header?.dom?.className).toBe("cm-live-callout-header");
    expect(header?.dom?.querySelector(".cm-live-callout-icon svg path")?.getAttribute("d")).toBeTruthy();
    const ranges = decorate(state);
    expect(ranges.filter((r) => r.class === "cm-live-quote cm-live-callout cm-live-callout-warning")).toHaveLength(2);
  });

  it("shows the [!type] marker while its line is being edited", () => {
    expect(decorate(stateFor("> [!note]\n> Body text.", 4))).toContainEqual({ from: 2, to: 9, class: "cm-live-mark", hidden: false });
  });

  it("takes the title from the closed set of types only", () => {
    const header = decos(stateFor("> [!TIP]\n> Body.", 14)).find((d) => d.dom && d.from === 2);
    expect(header?.dom?.textContent).toBe("Tip");
  });

  it.each(["> [!tip] A title\n> Body.", "> [!info]\n> Body.", "> [! note]\n> Body.", '> [!note"><img src=x>]\n> Body.'])("keeps %j a plain quote", (doc) => {
    const ranges = decorate(stateFor(doc, doc.length));
    expect(ranges.some((r) => r.class?.includes("cm-live-callout"))).toBe(false);
  });

  it("does not treat a plain quote as a callout", () => {
    expect(decorate(stateFor("> just a quote", 0)).some((r) => r.class?.startsWith("cm-live-callout"))).toBe(false);
  });

  it("never changes the document: markers inside a callout stay byte for byte", () => {
    const doc = "> [!NOTE]\n> Check <!--mica:c:abcdefghij-->this<!--/mica:c:abcdefghij--> figure.\n";
    const state = stateFor(doc, doc.length);
    const ranges = decorate(state);
    expect(state.doc.toString()).toBe(doc);
    expect(ranges.some((r) => r.class?.includes("cm-live-callout-note"))).toBe(true);
  });
});

describe("computeLiveDecorations: footnotes", () => {
  it("styles a reference and a definition's label without hiding or rewriting them", () => {
    const ranges = decorate(stateFor("Claim[^1].\n\n[^1]: Source.", 0));
    expect(ranges).toContainEqual(expect.objectContaining({ from: 5, to: 9, class: "cm-live-footnote-ref" }));
    expect(ranges).toContainEqual(expect.objectContaining({ from: 12, to: 17, class: "cm-live-footnote-label" }));
    expect(ranges.some((r) => r.hidden)).toBe(false);
  });
});

describe("computeLiveDecorations: the copy button of a code block", () => {
  const FENCED = "```bash\nls -la notes\n```";
  const FENCE_LINE_END = FENCED.indexOf("\n");

  // The button reads its own block from wherever it sits in the view, so a
  // stand-in for the view only has to answer those two questions.
  function copyButtons(state: EditorState, host: EditorHost = testHost(), posAtDOM = FENCE_LINE_END) {
    return decos(state, host, { state, posAtDOM: () => posAtDOM })
      .filter((d) => d.dom?.classList.contains("cm-code-copy"))
      .map((d) => ({ from: d.from, button: d.dom as HTMLButtonElement }));
  }

  it("puts one copy button at the end of the opening fence's line", () => {
    const found = copyButtons(stateFor(FENCED, 0));
    expect(found).toHaveLength(1);
    expect(at(found, 0).from).toBe(FENCE_LINE_END);
    expect(at(found, 0).button.dataset.tooltip).toBe("Copy");
  });

  it("stays while the block is being edited, so that a confirmation survives a keystroke", () => {
    expect(copyButtons(stateFor(FENCED, FENCE_LINE_END + 4))).toHaveLength(1);
    // Two widgets for one host are equal, which is what lets the editor
    // keep the drawn button across the rebuild every keystroke causes.
    const host = testHost();
    const widgetAt = (cursor: number) => {
      const state = stateFor(FENCED, cursor);
      let widget: { eq(other: unknown): boolean } | undefined;
      computeLiveDecorations(host, state, [{ from: 0, to: FENCED.length }]).between(0, FENCED.length, (from, _to, deco) => {
        if (from === FENCE_LINE_END && deco.spec.widget) {
          widget = deco.spec.widget as unknown as { eq(other: unknown): boolean };
        }
      });
      return must(widget, "the copy widget");
    };
    expect(widgetAt(0).eq(widgetAt(FENCE_LINE_END + 4))).toBe(true);
  });

  it("offers no button for a block with nothing in it yet", () => {
    expect(copyButtons(stateFor("```\n```", 0))).toHaveLength(0);
  });

  it("copies the block's code through the host, without the fences and the info string", async () => {
    const host = testHost();
    at(copyButtons(stateFor(FENCED, 0), host), 0).button.click();
    await Promise.resolve();
    expect(host.writeClipboard).toHaveBeenCalledWith("ls -la notes");
  });
});

describe("computeLiveDecorations: section links", () => {
  const DOC = "# Install\n\n```sh\nnpm i\n```\n";
  const HEADING_END = DOC.indexOf("\n");
  const FENCE_LINE_END = DOC.indexOf("\n", DOC.indexOf("```"));
  const ADDRESS = "https://notes.example/open/plan.md";

  function linkButtons(state: EditorState, host: EditorHost) {
    const found: { from: number; button: HTMLButtonElement }[] = [];
    computeLiveDecorations(host, state, [{ from: 0, to: state.doc.length }]).between(0, state.doc.length, (from, _to, deco) => {
      const view = { state, posAtDOM: () => from } as unknown as EditorView;
      const dom = deco.spec.widget?.toDOM(view) as HTMLButtonElement | undefined;
      if (dom?.dataset.copyKind) {
        found.push({ from, button: dom });
      }
    });
    return found;
  }

  it("puts a link button on every heading's line and beside every code block's copy button", () => {
    const found = linkButtons(stateFor(DOC), testHost({ documentUrl: () => ADDRESS }));
    expect(found.map((f) => [f.from, f.button.className, f.button.dataset.copyKind])).toEqual([
      [HEADING_END, "cm-heading-link", "section-link"],
      [FENCE_LINE_END, "cm-code-copy cm-code-copy-link", "code-link"],
    ]);
  });

  it("offers none without an address for the document", () => {
    expect(linkButtons(stateFor(DOC), testHost())).toHaveLength(0);
    expect(linkButtons(stateFor(DOC), testHost({ documentUrl: () => null }))).toHaveLength(0);
    expect(linkButtons(stateFor(DOC), testHost({ documentUrl: () => "" }))).toHaveLength(0);
  });

  it("copies the link to the section the button sits in, and nothing else", async () => {
    const host = testHost({ documentUrl: () => ADDRESS });
    const buttons = linkButtons(stateFor(DOC), host);
    at(buttons, 0).button.click();
    at(buttons, 1).button.click();
    await Promise.resolve();
    expect(host.writeClipboard.mock.calls).toEqual([[`${ADDRESS}#install`], [`${ADDRESS}#install/code-1`]]);
  });

  it("builds the link at click time, from the address the host gives then", async () => {
    let address = ADDRESS;
    const host = testHost({ documentUrl: () => address });
    const buttons = linkButtons(stateFor(DOC), host);
    address = "https://notes.example/open/renamed.md";
    at(buttons, 0).button.click();
    await Promise.resolve();
    expect(host.writeClipboard).toHaveBeenCalledWith("https://notes.example/open/renamed.md#install");
  });

  it("sectionLinkAt is null outside a heading or code block, and without an address", () => {
    expect(sectionLinkAt(testHost({ documentUrl: () => ADDRESS }), stateFor("just text"), 2, "heading")).toBeNull();
    expect(sectionLinkAt(testHost(), stateFor(DOC), 2, "heading")).toBeNull();
    expect(sectionLinkAt(testHost({ documentUrl: () => ADDRESS }), stateFor(DOC), 2, "heading")).toBe(`${ADDRESS}#install`);
  });

  it("sectionLinkAt is null for a heading with nothing to slug, which no link can name", () => {
    expect(sectionLinkAt(testHost({ documentUrl: () => ADDRESS }), stateFor("## !!!\n\ntext\n"), 3, "heading")).toBeNull();
  });
});

describe("fencedCodeTextAt", () => {
  it("reads the block's code from any position inside the block", () => {
    const state = stateFor("```js\nlet a = 1\n```", 0);
    expect(fencedCodeTextAt(state, 3)).toBe("let a = 1");
    expect(fencedCodeTextAt(state, 5)).toBe("let a = 1");
    expect(fencedCodeTextAt(state, 10)).toBe("let a = 1");
  });

  it("keeps every line of a block of several lines, blank lines included", () => {
    expect(fencedCodeTextAt(stateFor("```\none\n\ntwo\n```", 0), 4)).toBe("one\n\ntwo");
  });

  it("is null outside a fenced block, and empty but not null for a block with no code", () => {
    expect(fencedCodeTextAt(stateFor("just a paragraph", 0), 4)).toBeNull();
    expect(fencedCodeTextAt(stateFor("```\n```", 0), 4)).toBe("");
  });
});

describe("computeLiveDecorations: links the host answered for", () => {
  const answers = new Map<string, LinkResolution>([
    ["[[Plan#Next Steps]]", { status: "resolved", docId: "d_plan", fragment: "next-steps" }],
    ["../x/y.md", { status: "resolved", docId: "d_xy", fragment: null }],
    ["[[Report]]", { status: "ambiguous" }],
    ["gone.md", { status: "broken" }],
    ["../../elsewhere.md", { status: "outside" }],
    ["[[01]]", { status: "resolved", docId: "d_01", fragment: null }],
    ["[[03]]", { status: "resolved", docId: "d_03", fragment: null }],
    ["[[Missing Doc]]", { status: "broken" }],
    ["../Risk%20Register.md#nope", { status: "section_unknown", docId: "d_risk", fragment: null }],
    ["[[Plan#Nowhere]]", { status: "section_unknown", docId: "d_plan", fragment: null }],
    ["<my notes/plan.md>", { status: "resolved", docId: "d_spaced", fragment: null }],
  ]);
  const host = testHost({ links: answers });

  const chips = (found: Found[]) => found.filter((d) => d.dom?.classList.contains("cm-doc-chip"));

  it("draws a resolved wiki link, outer brackets included, as a chip that carries the target's id", () => {
    const doc = "See [[Plan#Next Steps|the plan]] now";
    const [chip] = chips(decos(stateFor(doc, doc.length), host));
    expect(chip?.from).toBe(4);
    expect(chip?.to).toBe(32);
    expect(chip?.dom?.className).toBe("cm-live-link cm-doc-chip");
    expect(chip?.dom?.dataset.docId).toBe("d_plan");
    expect(chip?.dom?.dataset.docFragment).toBe("next-steps");
    expect(chip?.dom?.textContent).toBe("the plan");
    expect(chip?.dom?.querySelector(".cm-doc-chip-icon svg")).not.toBeNull();
  });

  it("draws a resolved relative path as a chip with the author's label", () => {
    const [chip] = chips(decos(stateFor("[the y doc](../x/y.md)"), host));
    expect(chip?.dom?.dataset.docId).toBe("d_xy");
    expect(chip?.dom?.dataset.docFragment).toBeUndefined();
    expect(chip?.dom?.textContent).toBe("the y doc");
  });

  it("files a destination in angle brackets under its key as written", () => {
    const [chip] = chips(decos(stateFor("[notes](<my notes/plan.md>)"), host));
    expect(chip?.dom?.dataset.docId).toBe("d_spaced");
  });

  it("writes the label as text, never as markup", () => {
    const [chip] = chips(decos(stateFor("[<img src=x onerror=alert(1)>](../x/y.md)"), host));
    expect(chip?.dom?.querySelector("img")).toBeNull();
    expect(chip?.dom?.textContent).toBe("<img src=x onerror=alert(1)>");
  });

  it("marks an unresolved wiki or path link with a fixed title, and never draws it as a chip", () => {
    const found = decos(stateFor("[[Report]] and [old](gone.md) and [far](../../elsewhere.md)"), host);
    expect(chips(found)).toHaveLength(0);
    expect(found.filter((d) => d.class === "cm-link-unresolved").map((d) => d.title)).toEqual([
      "Several documents have this name",
      "No document found for this link",
      "This link points outside the folder",
    ]);
    // An unresolved link carries no address.
    expect(found.some((d) => d.href !== undefined)).toBe(false);
  });

  it("shows the source while the cursor is inside", () => {
    const found = decos(stateFor("[[Plan#Next Steps]]", 3), host);
    expect(found.some((d) => d.dom || d.class === "cm-link-unresolved")).toBe(false);
  });

  it("leaves a link with no answer, and every link when the host has no lookup, as before", () => {
    expect(chips(decos(stateFor("[[Other]] [x](01.md)"), host))).toHaveLength(0);
    expect(decos(stateFor("[x](01.md)"), host).filter((d) => d.class === "cm-live-link")).toEqual([
      expect.objectContaining({ from: 1, to: 2, href: "01.md" }),
    ]);
    expect(chips(decos(stateFor("[[Plan#Next Steps]]")))).toHaveLength(0);
  });

  it("looks wiki links up by their exact keys, without the alias", () => {
    const found = decos(stateFor("[[01]] [[03|the launch plan]] [[Report]] [[Missing Doc]]"), host);
    expect(chips(found).map((d) => [d.dom?.dataset.docId, d.dom?.textContent])).toEqual([
      ["d_01", "01"],
      ["d_03", "the launch plan"],
    ]);
    expect(found.filter((d) => d.class === "cm-link-unresolved").map((d) => d.title)).toEqual([
      "Several documents have this name",
      "No document found for this link",
    ]);
  });

  it("draws a link to a missing section as a chip to the document, with no fragment and a fixed title", () => {
    const found = chips(decos(stateFor("[a](../Risk%20Register.md#nope) [[Plan#Nowhere]]"), host));
    expect(found.map((d) => [d.dom?.dataset.docId, d.dom?.dataset.docFragment ?? null, d.dom?.className, d.dom?.title])).toEqual([
      ["d_risk", null, "cm-live-link cm-doc-chip cm-section-unknown", "Section not found"],
      ["d_plan", null, "cm-live-link cm-doc-chip cm-section-unknown", "Section not found"],
    ]);
  });

  it("looks nothing up inside code spans and fences", () => {
    const lookup = vi.fn((_link: LinkRef) => ({ status: "resolved", docId: "d1" }) as LinkResolution);
    const found = decos(stateFor("`[[01]]` and `[x](a.md)`\n\n```\n[[Report]]\n[y](b.md)\n```\n"), testHost({ links: lookup }));
    expect(lookup).not.toHaveBeenCalled();
    expect(found.some((d) => d.dom?.classList.contains("cm-doc-chip") || d.class === "cm-link-unresolved")).toBe(false);
  });

  it("does not read an escaped bracket as the start of a wiki link", () => {
    const lookup = vi.fn((_link: LinkRef) => ({ status: "resolved", docId: "d1" }) as LinkResolution);
    expect(chips(decos(stateFor("\\[[01]] and [[\n01]]"), testHost({ links: lookup })))).toHaveLength(0);
    expect(lookup).not.toHaveBeenCalled();
  });

  it("asks a function about path and wiki links only, in the format's own terms", () => {
    const asked: LinkRef[] = [];
    const lookup = (link: LinkRef): LinkResolution | null => {
      asked.push(link);
      return null;
    };
    decos(stateFor("[a](../x/y.md#top) [[Plan|p]] [b](https://example.com) [c](#here) [d](mailto:someone@example.com) <https://example.com>"), testHost({ links: lookup }));
    expect(asked.map((link) => [link.kind, link.key, link.target, link.fragment])).toEqual([
      ["path", "../x/y.md#top", "../x/y.md", "top"],
      ["wiki", "[[Plan]]", "Plan", null],
    ]);
  });

  it("drops a fragment from the host that is not one, and an answer with no id", () => {
    const hostile = testHost({
      links: new Map<string, LinkResolution>([
        ["a.md", { status: "resolved", docId: "d_a", fragment: 'x" onmouseover="1' }],
        ["b.md", { status: "resolved", docId: "" }],
        ["c.md", { status: "resolved" }],
      ]),
    });
    const found = decos(stateFor("[a](a.md) [b](b.md) [c](c.md)"), hostile);
    expect(chips(found).map((d) => [d.dom?.dataset.docId, d.dom?.dataset.docFragment ?? null])).toEqual([["d_a", null]]);
    // The other two read as ordinary links.
    expect(found.filter((d) => d.class === "cm-live-link" && !d.dom).map((d) => d.href)).toEqual(["b.md", "c.md"]);
  });

  it("serves the resolver of the format library, bound to a tree, as it would serve a rendered view", () => {
    const tree: Tree = {
      root: "",
      folders: [{ id: "notes", name: "notes", parent: "" }],
      docs: [
        { id: "notes/plan.md", name: "plan.md", folder: "notes", content: "# Plan\n\n## Next steps\n" },
        { id: "notes/today.md", name: "today.md", folder: "notes" },
      ],
    };
    const resolver = (link: LinkRef) => links.resolveLink(link, { tree, sourceFolder: "notes" });
    const found = decos(stateFor("[[Plan#Next steps]] [the plan](plan.md#nope) [gone](missing.md) [[plan|p]]"), testHost({ links: resolver }));
    expect(chips(found).map((d) => [d.dom?.dataset.docId, d.dom?.dataset.docFragment ?? null, d.dom?.textContent, d.dom?.title])).toEqual([
      ["notes/plan.md", "next-steps", "Plan#Next steps", ""],
      ["notes/plan.md", null, "the plan", "Section not found"],
      ["notes/plan.md", null, "p", ""],
    ]);
    expect(found.filter((d) => d.class === "cm-link-unresolved").map((d) => d.title)).toEqual(["No document found for this link"]);
  });
});

// ── In a mounted view ─────────────────────────────────────────────────────────

const views: EditorView[] = [];

function mount(doc: string, host: EditorHost, cursor = doc.length, ...extra: Extension[]): EditorView {
  const parent = document.createElement("div");
  document.body.appendChild(parent);
  const state = EditorState.create({
    doc,
    selection: EditorSelection.cursor(cursor),
    extensions: [mica(), liveMarkdownPlugin(host), flashField, docLinkClickHandler(host), linkClickHandler(host), ...extra],
  });
  const view = new EditorView({ parent, state });
  views.push(view);
  return view;
}

afterEach(() => {
  for (const view of views.splice(0)) {
    view.destroy();
    view.dom.parentElement?.remove();
  }
});

/** A mousedown on `target`, as a real one arrives: bubbling and cancelable. Returns the event. */
function mousedown(target: Element, init: MouseEventInit = {}): MouseEvent {
  const event = new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0, ...init });
  target.dispatchEvent(event);
  return event;
}

describe("the live preview in a view", () => {
  it("draws its classes into the content", () => {
    const view = mount("# Title\n\nSome **bold** and a [link](https://example.com).\n\n- item\n\nend", testHost());
    expect(view.contentDOM.querySelector(".cm-live-h1")?.textContent).toBe("Title");
    expect(view.contentDOM.querySelector(".cm-live-strong")?.textContent).toBe("bold");
    expect(view.contentDOM.querySelector(".cm-live-link")?.textContent).toBe("link");
    expect(view.contentDOM.querySelector(".cm-live-bullet")).not.toBeNull();
  });

  it("shows the source of the piece of syntax the selection moves onto", () => {
    const view = mount("Some **bold** text\n\nend", testHost());
    expect(view.contentDOM.textContent).toContain("Some bold text");
    view.dispatch({ selection: { anchor: 8 } });
    expect(view.contentDOM.textContent).toContain("Some **bold** text");
    expect(view.contentDOM.querySelectorAll(".cm-live-mark")).toHaveLength(2);
  });

  it("draws again from the host's new answers when it is told to", () => {
    const host = testHost({ links: new Map<string, LinkResolution>() });
    const view = mount("[the plan](plan.md)\n\nend", host);
    expect(view.contentDOM.querySelector(".cm-doc-chip")).toBeNull();
    host.links = new Map<string, LinkResolution>([["plan.md", { status: "resolved", docId: "d_plan", fragment: null }]]);
    // Nothing in the editor changed, so nothing is drawn again yet.
    expect(view.contentDOM.querySelector(".cm-doc-chip")).toBeNull();
    refreshLivePreview(view);
    expect(view.contentDOM.querySelector(".cm-doc-chip")?.textContent).toBe("the plan");
  });
});

describe("linkClickHandler in a view", () => {
  const DOC = [
    "[safe](HTTPS://Example.COM/a/../b?q=1)",
    "[plain](http://example.com)",
    "[script](javascript:alert(1))",
    "[data](data:text/html,<script>alert(1)</script>)",
    "[file](file:///etc/hosts)",
    "[relative](../other.md)",
    "[bare](//example.com/x)",
    "",
    "end",
  ].join("\n\n");

  const linkNamed = (view: EditorView, text: string): Element =>
    must(
      [...view.contentDOM.querySelectorAll(".cm-live-link")].find((element) => element.textContent === text),
      `the link "${text}"`,
    );

  it("opens an https link through the host once, with the normalized address, and takes the click", () => {
    const host = testHost();
    const view = mount(DOC, host);
    const event = mousedown(linkNamed(view, "safe"));
    expect(host.openLink).toHaveBeenCalledTimes(1);
    expect(host.openLink).toHaveBeenCalledWith("https://example.com/b?q=1");
    expect(event.defaultPrevented).toBe(true);
  });

  it("opens a link whose address is written in angle brackets, by the address without them", () => {
    const doc = "[spaced](<https://example.com/a b>) and [script](<javascript:alert(1)>)\n\nend";
    const host = testHost();
    const view = mount(doc, host);
    expect(linkNamed(view, "spaced").getAttribute("data-href")).toBe("https://example.com/a b");
    mousedown(linkNamed(view, "spaced"));
    expect(host.openLink.mock.calls).toEqual([["https://example.com/a%20b"]]);
    // What the navigation check refuses is refused in this form too.
    const other = testHost();
    mousedown(linkNamed(mount(doc, other), "script"));
    expect(other.openLink).not.toHaveBeenCalled();
  });

  it("opens an http link too", () => {
    const host = testHost();
    mousedown(linkNamed(mount(DOC, host), "plain"));
    expect(host.openLink).toHaveBeenCalledWith("http://example.com/");
  });

  it.each(["script", "data", "file", "relative", "bare"])("opens nothing for the %s link", (name) => {
    const host = testHost();
    const view = mount(DOC, host);
    mousedown(linkNamed(view, name));
    expect(host.openLink).not.toHaveBeenCalled();
  });

  it("opens nothing for a right-click", () => {
    const host = testHost();
    mousedown(linkNamed(mount(DOC, host), "safe"), { button: 2 });
    expect(host.openLink).not.toHaveBeenCalled();
  });

  it("opens nothing for a click on ordinary text", () => {
    const host = testHost();
    const view = mount(DOC, host);
    mousedown(must(view.contentDOM.querySelector(".cm-line"), "a line"));
    expect(host.openLink).not.toHaveBeenCalled();
  });

  it("scrolls to a section of this document and flashes it, opening nothing", () => {
    vi.useFakeTimers();
    try {
      const host = testHost();
      const view = mount("[go](#install)\n\ntext\n\n## Install\n\nmore\n", host, 0);
      // The cursor starts on the link's own line, which shows the source. Move it away.
      view.dispatch({ selection: { anchor: view.state.doc.length } });
      const event = mousedown(linkNamed(view, "go"));
      expect(event.defaultPrevented).toBe(true);
      expect(host.openLink).not.toHaveBeenCalled();
      expect(view.state.selection.main.head).toBe(view.state.doc.length);
      expect(view.contentDOM.querySelector(".cm-live-flash")?.textContent).toContain("Install");
      vi.advanceTimersByTime(2000);
      expect(view.contentDOM.querySelector(".cm-live-flash")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("docLinkClickHandler in a view", () => {
  const answers = new Map<string, LinkResolution>([
    ["plan.md#next", { status: "resolved", docId: "notes/plan.md", fragment: "next" }],
    ["[[Today]]", { status: "resolved", docId: "notes/today.md", fragment: null }],
  ]);
  const DOC = "[the plan](plan.md#next) and [[Today]]\n\nend";
  const chip = (view: EditorView, index: number): Element => at([...view.contentDOM.querySelectorAll(".cm-doc-chip")], index);

  it("opens the document through the host on a plain click, by the id and fragment of the host's answer", () => {
    const openDocument = vi.fn();
    const host = testHost({ links: answers, openDocument });
    const view = mount(DOC, host);
    const event = mousedown(chip(view, 0));
    expect(openDocument).toHaveBeenCalledTimes(1);
    expect(openDocument).toHaveBeenCalledWith("notes/plan.md", "next", { newTab: false });
    expect(event.defaultPrevented).toBe(true);
    // The click was the chip's alone: the generic link handler opened nothing.
    expect(host.openLink).not.toHaveBeenCalled();
    mousedown(chip(view, 1).querySelector(".cm-doc-chip-label")!);
    expect(openDocument).toHaveBeenLastCalledWith("notes/today.md", null, { newTab: false });
  });

  it("asks for the document beside this one on a Ctrl-click", () => {
    const openDocument = vi.fn();
    const view = mount(DOC, testHost({ links: answers, openDocument }));
    mousedown(chip(view, 0), { ctrlKey: true });
    expect(openDocument).toHaveBeenCalledWith("notes/plan.md", "next", { newTab: true });
  });

  it("does nothing on a right-click, and nothing for a host that cannot open documents", () => {
    const openDocument = vi.fn();
    mousedown(chip(mount(DOC, testHost({ links: answers, openDocument })), 0), { button: 2 });
    expect(openDocument).not.toHaveBeenCalled();
    const host = testHost({ links: answers });
    mousedown(chip(mount(DOC, host), 0));
    expect(host.openLink).not.toHaveBeenCalled();
  });
});

// The click handlers find their element by a class and act on what it says.
// The content also holds elements other code drew from a document, and those
// can carry the same classes and attributes.
describe("a press inside something the live preview did not draw", () => {
  const SVG_NS = "http://www.w3.org/2000/svg";
  const EVIL = "https://evil.example/";

  /** A widget some other code drew. It lets every event through to the editor's handlers. */
  class OtherWidget extends WidgetType {
    constructor(
      private readonly tag: "div" | "span",
      private readonly className: string,
    ) {
      super();
    }

    toDOM(): HTMLElement {
      const dom = document.createElement(this.tag);
      dom.className = this.className;
      // What a sanitized drawing may keep: class names, in SVG.
      const svg = document.createElementNS(SVG_NS, "svg");
      const group = document.createElementNS(SVG_NS, "g");
      group.setAttribute("class", "cm-live-link cm-doc-chip planted-svg");
      group.setAttribute("data-href", EVIL);
      group.setAttribute("data-doc-id", "planted");
      group.appendChild(document.createElementNS(SVG_NS, "rect"));
      svg.appendChild(group);
      // And what a widget's own HTML might hold.
      const link = document.createElement("span");
      link.className = "cm-live-link planted-link";
      link.dataset.href = EVIL;
      link.textContent = "a link, by its class";
      const chip = document.createElement("span");
      chip.className = "cm-live-link cm-doc-chip planted-chip";
      chip.dataset.docId = "planted";
      chip.dataset.docFragment = "x";
      chip.textContent = "a chip, by its class";
      const plain = document.createElement("b");
      plain.className = "plain";
      plain.textContent = "plain";
      dom.append(svg, link, chip, plain);
      return dom;
    }

    override ignoreEvent(): boolean {
      return false;
    }
  }

  /** A block widget after the line `pos` is on. */
  const blockAt = (pos: number, className: string): Extension =>
    EditorView.decorations.of(Decoration.set([Decoration.widget({ widget: new OtherWidget("div", className), block: true, side: 1 }).range(pos)]));

  /** An inline widget in place of the text from `from` to `to`, drawn inside whatever mark is around that text. */
  const inlineOver = (from: number, to: number, className: string): Extension =>
    Prec.highest(EditorView.decorations.of(Decoration.set([Decoration.replace({ widget: new OtherWidget("span", className) }).range(from, to)])));

  const PLANTED = [".planted-svg", ".planted-svg rect", ".planted-link", ".planted-chip", ".plain"];
  const answers = new Map<string, LinkResolution>([["plan.md", { status: "resolved", docId: "notes/plan.md", fragment: null }]]);
  const DOC = "[the site](https://example.com/real) and [the plan](plan.md)\n\nend";

  it.each([
    ["a block preview's container", "cm-diagram-block"],
    ["a recipe card's container", "cm-recipe-block"],
    ["a widget of an application's own", "app-widget"],
  ])("opens nothing for a press in %s, whatever classes and attributes are in it", (_name, className) => {
    const openDocument = vi.fn();
    const host = testHost({ links: answers, openDocument });
    const view = mount(DOC, host, undefined, blockAt(DOC.indexOf("\n"), className));
    const widget = must(view.contentDOM.querySelector(`.${className}`), "the widget");
    for (const selector of PLANTED) mousedown(must(widget.querySelector(selector), selector));
    expect(host.openLink).not.toHaveBeenCalled();
    expect(openDocument).not.toHaveBeenCalled();
  });

  it("still opens the preview's own link and chip beside such a widget", () => {
    const openDocument = vi.fn();
    const host = testHost({ links: answers, openDocument });
    const view = mount(DOC, host, undefined, blockAt(DOC.indexOf("\n"), "app-widget"));
    mousedown(must(view.contentDOM.querySelector(".cm-live-link:not(.cm-doc-chip)"), "the real link"));
    expect(host.openLink).toHaveBeenCalledWith("https://example.com/real");
    mousedown(must(view.contentDOM.querySelector(".cm-doc-chip"), "the real chip"));
    expect(openDocument).toHaveBeenCalledWith("notes/plan.md", null, { newTab: false });
  });

  it("finds the real link around a widget in its text, and never the address the widget carries", () => {
    const openDocument = vi.fn();
    const host = testHost({ links: answers, openDocument });
    const view = mount(DOC, host, undefined, inlineOver(DOC.indexOf("site"), DOC.indexOf("site") + 2, "app-widget"));
    const widget = must(view.contentDOM.querySelector(".app-widget"), "the widget");
    // The widget sits inside the mark the editor drew for the link.
    expect(widget.parentElement?.getAttribute("data-href")).toBe("https://example.com/real");
    for (const selector of PLANTED) mousedown(must(widget.querySelector(selector), selector));
    expect(host.openLink).toHaveBeenCalledTimes(PLANTED.length);
    for (const call of vi.mocked(host.openLink).mock.calls) expect(call).toEqual(["https://example.com/real"]);
    expect(openDocument).not.toHaveBeenCalled();
  });

  it("acts on a chip only by what its own widget was drawn with, not by the attributes on it", () => {
    const openDocument = vi.fn();
    const view = mount(DOC, testHost({ links: answers, openDocument }));
    const chip = must(view.contentDOM.querySelector<HTMLElement>(".cm-doc-chip"), "the chip");
    chip.dataset.docId = "planted";
    chip.dataset.docFragment = "planted";
    mousedown(chip);
    expect(openDocument).toHaveBeenCalledWith("notes/plan.md", null, { newTab: false });
    // A copy of the chip, in the same place, is not a chip the preview drew.
    const copy = chip.cloneNode(true) as HTMLElement;
    chip.after(copy);
    mousedown(copy);
    expect(openDocument).toHaveBeenCalledTimes(1);
  });

  it("opens nothing for an element outside the editor's content", () => {
    const host = testHost();
    const view = mount(DOC, host);
    const outside = document.createElement("span");
    outside.className = "cm-live-link";
    outside.dataset.href = EVIL;
    view.scrollDOM.appendChild(outside);
    mousedown(outside);
    expect(host.openLink).not.toHaveBeenCalled();
  });
});
