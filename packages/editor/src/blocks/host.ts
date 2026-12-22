// SPDX-License-Identifier: MIT
/**
 * What the block previews need from the application that mounts the editor.
 *
 * Everything here is optional. With no host at all, math is typeset,
 * diagrams are drawn with a toolbar that copies through the page's
 * clipboard and saves through a browser download, and a recipe block is the
 * read-only card.
 *
 * An application's `EditorHost` can be passed as it is: the members of
 * `BlockHost` are named so that the two fit together.
 */
import { Facet, type Text } from "@codemirror/state";
import type { DiagramTheme, DrawnDiagram } from "@micadocs/diagrams";
import type { ParsedRecipe, RecipeCardHost } from "@micadocs/render";
import type { EditorIcons } from "../host.js";
import { defaultIcons } from "../icons.js";

/**
 * The icons the block previews draw besides the editor's own, each as SVG
 * path data for a 24 by 24 view box. Path data is only ever set as a path's
 * `d` attribute.
 */
export interface BlockIcons {
  /** Show the source of a drawn block. */
  source: string;
  /** Hide the source again. */
  hideSource: string;
  /** View a drawing full screen. */
  expand: string;
  /** Download a drawing as SVG. */
  downloadSvg: string;
  /** Download a drawing as PNG. */
  downloadPng: string;
  /** Show a chart's data as a table. */
  chartData: string;
}

/** The package's own block icons: plain shapes drawn for it. */
export const defaultBlockIcons: BlockIcons = {
  // Two angle brackets.
  source: "M8.6 7.4 4 12l4.6 4.6L10 15.2 6.8 12 10 8.8zM15.4 7.4 14 8.8l3.2 3.2-3.2 3.2 1.4 1.4L20 12z",
  // An eye.
  hideSource:
    "M12 6C7 6 3.3 9.4 2 12c1.3 2.6 5 6 10 6s8.7-3.4 10-6c-1.3-2.6-5-6-10-6zm0 2c3.6 0 6.4 2.2 7.7 4-1.3 1.8-4.1 4-7.7 4s-6.4-2.2-7.7-4c1.3-1.8 4.1-4 7.7-4zm0 1.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z",
  // Four corners.
  expand: "M4 4h6v2H6v4H4V4zm10 0h6v6h-2V6h-4V4zM4 14h2v4h4v2H4v-6zm14 0h2v6h-6v-2h4v-4z",
  // An arrow down to a line.
  downloadSvg: "M11 4h2v8.2l2.6-2.6L17 11l-5 5-5-5 1.4-1.4L11 12.2V4zM5 18h14v2H5v-2z",
  // A framed picture.
  downloadPng:
    "M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zm0 2v12h14V6H5zm2 10 3.5-4.5 2.5 3 2-2.5L18 16H7zm1.5-8a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3z",
  // A table.
  chartData: "M4 5h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zm1 2v3h5V7H5zm7 0v3h7V7h-7zM5 12v5h5v-5H5zm7 0v5h7v-5h-7z",
};

/** What the recipe card is told about the block it draws. */
export interface RecipeBlockContext {
  /** The document as it is now. */
  doc: Text;
  /** The block's text between its fences as it stands: pending suggestions rejected, markers gone. */
  block: string;
  /** That text parsed for display. */
  recipe: ParsedRecipe;
  /** Whether the person may change the document in this editor. */
  canWrite: boolean;
}

/** What a host knows about a recipe beyond its block, and the action in flight. */
export interface RecipeCardState extends RecipeCardHost {
  /** The action being carried out now. Its button shows its `busyLabel` and every button waits. */
  busy?: string | null;
}

/**
 * A host that keeps a recipe's state: whether it is approved, who runs it,
 * when it last ran. The editor keeps none of that and asks no service. It
 * shows the host what block it is drawing, draws what the host answers, and
 * hands back the buttons a person presses.
 *
 * With no such host a recipe block is the read-only card.
 */
export interface RecipeBlockHost {
  /** False where the person may not change the document. True when left out. */
  canWrite?: boolean;
  /**
   * What the host knows about this block: its state, a chip, lines, notices
   * and buttons. Null or nothing gives the read-only card. Called every time
   * the card is drawn, so it should answer from what the host already holds.
   * Every string is drawn as text.
   *
   * The actions `edit` and `close` are the editor's own buttons; a host
   * button with either name is left out.
   */
  cardState?(context: RecipeBlockContext): RecipeCardState | null | undefined;
  /** A button the host put on the card was pressed. */
  act?(action: string, context: RecipeBlockContext): void;
  /**
   * Tell the card when the host's answer may have changed. `changed` draws
   * the card again. The function returned stops the calls; it is called when
   * the card goes away.
   */
  subscribe?(changed: () => void): () => void;
  /** A link the host put on the card was followed. Without this such a link does nothing. */
  navigate?(to: string): void;
}

/** The host pieces the block previews use. */
export interface BlockHost {
  /** Put text on the clipboard, resolving true when it was written. By default the page's clipboard is written. */
  writeClipboard?(text: string): Promise<boolean>;
  /** Icons to draw in place of the package's own. Any left out keep the default. */
  icons?: Partial<EditorIcons & BlockIcons>;
  /**
   * Show a drawing full screen. It is given a fresh, sanitized copy of the
   * drawing, the result it came from and its accessible name. Without this
   * a drawing has no full-screen button.
   */
  expandDiagram?(svg: SVGSVGElement, result: DrawnDiagram, label: string): void;
  /** Save a file a drawing's toolbar made. By default the browser downloads it. */
  saveFile?(blob: Blob, filename: string): void;
  /**
   * The colours drawings are made in. It is asked when the editor starts
   * and again whenever the page's root element changes its theme, class or
   * style. By default the colours are read from the page's custom
   * properties (`currentDiagramTheme` in `@micadocs/diagrams`).
   */
  diagramTheme?(): DiagramTheme;
  /** The recipe state this application keeps. */
  recipes?: RecipeBlockHost;
}

const NO_HOST: BlockHost = {};

/** The host the block previews of an editor were given. The last one provided wins. */
export const blockHostFacet = Facet.define<BlockHost, BlockHost>({
  combine: (values) => values[values.length - 1] ?? NO_HOST,
});

/** The icons to draw for `host`: its own where it gives one, the defaults elsewhere. */
export function blockIconsOf(host: Pick<BlockHost, "icons">): EditorIcons & BlockIcons {
  const icons: EditorIcons & BlockIcons = { ...defaultIcons, ...defaultBlockIcons };
  for (const name of Object.keys(icons) as (keyof (EditorIcons & BlockIcons))[]) {
    const own = host.icons?.[name];
    if (typeof own === "string" && own !== "") icons[name] = own;
  }
  return icons;
}
