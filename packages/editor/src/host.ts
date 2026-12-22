// SPDX-License-Identifier: MIT
/**
 * What the editor needs from the application that mounts it.
 *
 * The editor never reaches for the page around it on its own: it does not
 * open a window, change the page's address or write to the clipboard except
 * through the host it was given. A page that wants the plain browser
 * behaviour passes `browserHost`.
 *
 * Later parts of the package add to this interface. A member that is
 * optional stays optional, so a host written against an earlier version keeps
 * working.
 */
import type { ImageLookup, LinkLookup } from "@micadocs/render";

/**
 * The icons the editor draws, each as SVG path data for a 24 by 24 view box,
 * filled with the current text colour. Path data is only ever set as a
 * path's `d` attribute; it is never parsed as markup.
 */
export interface EditorIcons {
  /** The copy button at rest. */
  copy: string;
  /** A copy button that copies a link. */
  link: string;
  /** Shown for a moment after a copy that worked. */
  done: string;
  /** Shown for a moment after a copy the browser refused. */
  failed: string;
  /** The mark on a menu row that opens a submenu. */
  chevronRight: string;
  /** The sheet drawn at the start of a link to another document. */
  document: string;
  /** The button on an image that shows it full screen. */
  fullScreen: string;
  /** The context menu's "Format Text" row. */
  formatText: string;
  /** The "Heading" row of the format menu. */
  heading: string;
  /** The "List" row of the format menu. */
  list: string;
  /** The context menu's "Insert callout" row. */
  callout: string;
}

export interface EditorHost {
  /**
   * Open an address for the reader, somewhere that leaves the document in
   * place: a new tab, the system browser, or whatever suits the application.
   *
   * The editor calls this only with an absolute `http:` or `https:` address
   * that has already passed its navigation policy (see `safeNavigationUrl`).
   * An implementation that opens a browser window should keep the opened
   * page from reaching back into this one and from learning this page's
   * address.
   */
  openLink(url: string): void;

  /**
   * Put text on the clipboard, with an HTML form of it when one is given.
   * Resolves true when something was written and false when the write was
   * refused. The editor shows "copied" only on true.
   */
  writeClipboard(text: string, html?: string): Promise<boolean>;

  /** Icons to draw in place of the package's own. Any left out keep the default. */
  icons?: Partial<EditorIcons>;

  /**
   * Answers for the document's links to other documents: relative path
   * links (`[x](../a/b.md)`) and wiki links (`[[Name]]`). It has the shape
   * the renderer's `links` option has, so one resolver serves the editor and
   * a rendered view: a function called with each link, or a map keyed by
   * `LinkRef.key`. `links.resolveLink` of `@micadocs/core` is such a
   * function once a tree is bound to it.
   *
   * A link answered `resolved` is drawn as a chip that opens the document
   * through `openDocument`. One answered `broken`, `ambiguous` or `outside`
   * is marked as unresolved, with a fixed title. A link with no answer, and
   * every such link when this member is absent, reads as written.
   *
   * The member is read each time the preview is drawn. A host whose answers
   * change calls `refreshLivePreview(view)` to have them drawn.
   */
  links?: LinkLookup;

  /**
   * Where an image loads from: the renderer's `images` shape, a function or
   * a map from an image's destination as written (angle brackets removed)
   * to an address the page can show.
   *
   * The editor asks only about a path relative to the document. An image
   * with an absolute address is never asked about and stays as written, so
   * opening a document in the editor makes no request to an address its
   * author chose. An answer is used only if it passes `isSafeImageSrc` of
   * `@micadocs/render`. With no usable answer the image's alt text is shown
   * in its place. When this member is absent, images stay as written.
   *
   * Read each time the preview is drawn, like `links`.
   */
  images?: ImageLookup;

  /**
   * Open another document of the folder: the target of a link that `links`
   * answered `resolved`, by the id and fragment in that answer. `newTab` is
   * true when the reader asked for the document beside this one (Cmd-click
   * on a Mac, Ctrl-click elsewhere) and false for a plain click.
   *
   * Without this member a document chip is still drawn, and a click on it
   * only places the cursor.
   */
  openDocument?(docId: string, fragment: string | null, options: { newTab: boolean }): void;

  /**
   * The address of the open document, for the "copy link" buttons on
   * headings and code blocks: a button copies this address with the
   * section's fragment appended. Null, or no such member, and the buttons
   * are not drawn.
   */
  documentUrl?(): string | null | undefined;

  /**
   * Show an image full screen. When given, each image the preview draws
   * gets a button that calls this with the image's element. Without it
   * there is no button.
   */
  zoomImage?(image: HTMLImageElement): void;
}
