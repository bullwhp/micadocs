// SPDX-License-Identifier: MIT
/**
 * The small toolbar of a drawn fence: copy its source, open it full screen,
 * download it as SVG or PNG and, for a chart, look at its data.
 *
 * It is built with DOM calls, and no document text reaches the DOM here. The
 * source and the drawing are read through callbacks at the moment of a
 * click, so the toolbar is never rebuilt just because the drawing was.
 *
 * What belongs to the host comes in as options: icons, the full-screen view,
 * and how a file is saved or text is copied.
 */
import { openChartDataDialog } from "./chart-data.js";
import { DIAGRAM_LABELS, DIAGRAM_NOUNS, type DiagramLanguage } from "./registry.js";
import { diagramToPng, instantiateDiagram, standaloneDiagramSvg, type DrawnDiagram } from "./render.js";

/** The buttons a toolbar may hold. */
export type DiagramAction = "copy" | "expand" | "svg" | "png" | "data";

export interface DiagramToolbarOptions {
  /**
   * The class-name prefix: the toolbar is `<prefix>-actions` and a button is
   * `<prefix>-action`. Default `diagram`.
   */
  classPrefix?: string;
  /**
   * An icon for each button, as SVG path data for a 24 by 24 view box.
   * `copied` and `failed` are shown on the copy button for a moment after a
   * click. A button with no icon shows a short word instead.
   */
  icons?: Partial<Record<DiagramAction | "copied" | "failed", string>>;
  /**
   * Show a drawing full screen. It is given a fresh copy of the drawing, the
   * result it came from and its accessible name. With none given there is no
   * full-screen button.
   */
  onExpand?: (svg: SVGSVGElement, result: DrawnDiagram, label: string) => void;
  /** Save a file. By default the browser downloads it. */
  save?: (blob: Blob, filename: string) => void;
  /** Copy text, answering whether it was copied. By default the page's clipboard is written. */
  copyText?: (text: string) => Promise<boolean>;
}

/** What a toolbar acts on, read at the moment of a click. */
export interface DiagramActionTarget {
  lang: DiagramLanguage;
  /** The fence's source, exactly as the document has it. */
  source: () => string;
  /** The drawing shown now, or null while there is none: still rendering, or the source has an error. */
  result: () => DrawnDiagram | null;
}

const PREFIX_RE = /^[A-Za-z_][\w-]*$/;
const WORDS: Record<DiagramAction, string> = { copy: "Copy", expand: "Expand", svg: "SVG", png: "PNG", data: "Data" };

function glyph(path: string): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "16");
  svg.setAttribute("height", "16");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  const shape = document.createElementNS("http://www.w3.org/2000/svg", "path");
  shape.setAttribute("d", path);
  shape.setAttribute("fill", "currentColor");
  svg.appendChild(shape);
  return svg;
}

function saveByDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.style.display = "none";
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

async function copyByClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

function fileStem(lang: DiagramLanguage): string {
  return `${lang}-${DIAGRAM_NOUNS[lang]}`;
}

const revertTimers = new WeakMap<HTMLElement, ReturnType<typeof setTimeout>>();

/**
 * The toolbar for one drawn fence. `extra` buttons go first. The buttons
 * that need a drawing carry `data-needs-render`, so a style sheet can hide
 * them while there is none.
 */
export function createDiagramToolbar(
  target: DiagramActionTarget,
  options: DiagramToolbarOptions = {},
  extra: HTMLButtonElement[] = [],
): HTMLElement {
  const prefix = options.classPrefix && PREFIX_RE.test(options.classPrefix) ? options.classPrefix : "diagram";
  const icons = options.icons ?? {};
  const save = options.save ?? saveByDownload;
  const copyText = options.copyText ?? copyByClipboard;
  const noun = DIAGRAM_NOUNS[target.lang];
  const name = `${DIAGRAM_LABELS[target.lang]} ${noun}`;

  /** Show an icon when the host gave one for `key`, or else a word. */
  const face = (button: HTMLButtonElement, key: DiagramAction | "copied" | "failed", word: string) => {
    const path = icons[key];
    button.replaceChildren(path ? glyph(path) : document.createTextNode(word));
  };

  /**
   * One button. `contenteditable=false` and a swallowed mousedown keep an
   * editor's caret and focus where they were; in a reading view they do nothing.
   */
  const make = (action: DiagramAction, label: string, tooltip: string, onClick: (button: HTMLButtonElement) => void) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `${prefix}-action`;
    button.dataset.action = action;
    button.setAttribute("aria-label", label);
    button.dataset.tooltip = tooltip;
    button.contentEditable = "false";
    face(button, action, WORDS[action]);
    button.addEventListener("mousedown", (event) => event.preventDefault());
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      onClick(button);
    });
    return button;
  };

  /** Show for three seconds whether the copy happened. Never a tick for a write that did not happen. */
  const showCopyOutcome = (button: HTMLButtonElement, ok: boolean) => {
    face(button, ok ? "copied" : "failed", ok ? "Copied" : "Not copied");
    button.dataset.state = ok ? "copied" : "failed";
    button.dataset.tooltip = ok ? "Copied" : "Couldn't copy";
    clearTimeout(revertTimers.get(button));
    revertTimers.set(
      button,
      setTimeout(() => {
        face(button, "copy", WORDS.copy);
        delete button.dataset.state;
        button.dataset.tooltip = "Copy source";
      }, 3000),
    );
  };

  const bar = document.createElement("div");
  bar.className = `${prefix}-actions`;
  bar.setAttribute("role", "toolbar");
  bar.setAttribute("aria-label", name);
  bar.contentEditable = "false";
  bar.append(...extra);

  bar.appendChild(
    make("copy", `Copy ${noun} source`, "Copy source", (button) => {
      copyText(target.source()).then(
        (ok) => showCopyOutcome(button, ok),
        () => showCopyOutcome(button, false),
      );
    }),
  );

  const needRender: HTMLButtonElement[] = [];
  const onExpand = options.onExpand;
  if (onExpand) {
    needRender.push(
      make("expand", `View ${noun} full screen`, "View full screen", () => {
        const result = target.result();
        if (result) onExpand(instantiateDiagram(result), result, result.label ?? name);
      }),
    );
  }
  needRender.push(
    make("svg", `Download ${noun} as SVG`, "Download SVG", () => {
      const result = target.result();
      if (!result) return;
      // A wireframe's file carries its own source, so that it can be turned back into text.
      const embedSource = target.lang === "wirelith" ? target.source() : undefined;
      standaloneDiagramSvg(result, { embedSource }).then(
        (svg) => save(new Blob([svg], { type: "image/svg+xml" }), `${fileStem(target.lang)}.svg`),
        () => undefined,
      );
    }),
    make("png", `Download ${noun} as PNG`, "Download PNG", () => {
      const result = target.result();
      if (!result) return;
      diagramToPng(result, 2).then(
        (blob) => save(blob, `${fileStem(target.lang)}.png`),
        () => undefined,
      );
    }),
  );
  if (target.lang === "vega-lite") {
    // The chart's inline data as a plain table: the exact values a static chart cannot show.
    needRender.push(
      make("data", "View chart data", "View data", (button) => {
        const result = target.result();
        // The button anchors the dialog: once it leaves the document, the dialog closes.
        if (result?.table) openChartDataDialog(result.table, result.label ?? name, button);
      }),
    );
  }
  for (const button of needRender) {
    button.dataset.needsRender = "true";
    bar.appendChild(button);
  }
  return bar;
}
