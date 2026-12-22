// SPDX-License-Identifier: MIT
/**
 * The package's own icons: plain shapes on a 24 by 24 grid, drawn for this
 * package. A host may replace any of them through `EditorHost.icons`.
 */
import type { EditorHost, EditorIcons } from "./host.js";

export const defaultIcons: EditorIcons = {
  // Two overlapping sheets.
  copy: "M8 3h11a2 2 0 0 1 2 2v11h-2V5H8V3zM5 7h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2zm0 2v10h10V9H5z",
  // Two half links joined by a bar.
  link: "M10 7H7a5 5 0 0 0 0 10h3v-2H7a3 3 0 0 1 0-6h3V7zm4 0v2h3a3 3 0 0 1 0 6h-3v2h3a5 5 0 0 0 0-10h-3zm-6 4h8v2H8v-2z",
  // A tick.
  done: "M4 12.5l1.5-1.5L9.5 15l9-9L20 7.5 9.5 18z",
  // A ring around an exclamation mark.
  failed: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zm0 2a7 7 0 1 1 0 14 7 7 0 0 1 0-14zm-1 2.5h2v6h-2zm0 7.5h2v2h-2z",
  // An arrowhead pointing right.
  chevronRight: "M9.5 6L8 7.5l4.5 4.5L8 16.5 9.5 18l6-6z",
  // A sheet with a folded corner and two lines of text.
  document: "M6 2h8l6 6v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zm0 2v16h12V9h-5V4H6zm2 8h8v2H8v-2zm0 4h8v2H8v-2z",
  // Four corner brackets.
  fullScreen: "M4 4h6v2H6v4H4V4zm10 0h6v6h-2V6h-4V4zM4 14h2v4h4v2H4v-6zm14 0h2v6h-6v-2h4v-4z",
  // A capital T.
  formatText: "M5 4h14v4h-2V6h-4v12h2v2H9v-2h2V6H7v2H5V4z",
  // A capital H.
  heading: "M5 4h2v7h10V4h2v16h-2v-7H7v7H5V4z",
  // Three dots, each with a line.
  list: "M3.5 6a1.5 1.5 0 1 0 3 0 1.5 1.5 0 0 0-3 0zM9 5h12v2H9V5zm-5.5 7a1.5 1.5 0 1 0 3 0 1.5 1.5 0 0 0-3 0zM9 11h12v2H9v-2zm-5.5 7a1.5 1.5 0 1 0 3 0 1.5 1.5 0 0 0-3 0zM9 17h12v2H9v-2z",
  // A box with a bar down its left side and two lines of text.
  callout: "M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zm0 2v12h16V6H4zm2 2h2v8H6V8zm4 1h8v2h-8V9zm0 4h6v2h-6v-2z",
};

/** The icons to draw for `host`: its own where it gives one, the defaults elsewhere. */
export function iconsOf(host: Pick<EditorHost, "icons">): EditorIcons {
  const icons = { ...defaultIcons };
  for (const name of Object.keys(defaultIcons) as (keyof EditorIcons)[]) {
    const own = host.icons?.[name];
    if (typeof own === "string" && own !== "") icons[name] = own;
  }
  return icons;
}
