// SPDX-License-Identifier: MIT
/**
 * One row of the editor's own context menus, so every row in every menu has
 * the same lead column, label, shortcut hint and submenu mark, styled by
 * the `mica-doc-menu` classes.
 *
 * Rows are built from nodes only. An icon is an `<svg>` whose one `<path>`
 * takes its path data through `setAttribute("d", …)`, and every string
 * lands in `textContent`. Nothing here parses markup, so a label is text
 * whatever it holds.
 */
import type { EditorIcons } from "../host.js";
import { defaultIcons } from "../icons.js";

const SVG_NS = "http://www.w3.org/2000/svg";

export interface MenuRowSpec {
  label: string;
  /** SVG path data for a 24 by 24 view box. */
  icon?: string;
  /** A short piece of text in place of an icon (¶, H1, B…). */
  glyph?: string;
  /** A shortcut hint, set to the right (⌘B). */
  hint?: string;
  /** The row opens a submenu: it gets a chevron, and the ARIA of a menu button. */
  submenu?: boolean;
  destructive?: boolean;
}

/** A 16px icon as an inline `<svg>`, drawn in the current text colour. */
export function menuIcon(path: string, className = "mica-doc-menu-icon"): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("class", className);
  const shape = document.createElementNS(SVG_NS, "path");
  shape.setAttribute("d", path);
  svg.appendChild(shape);
  return svg;
}

/**
 * Build one row.
 *
 * @param icons - Where the submenu chevron comes from: pass `iconsOf(host)`
 *   to honour a host's own icons. The package's icons are the default.
 */
export function menuRow(spec: MenuRowSpec, icons: Pick<EditorIcons, "chevronRight"> = defaultIcons): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.setAttribute("role", "menuitem");
  if (spec.destructive) {
    button.classList.add("mica-doc-menu-destructive");
  }
  const lead = document.createElement("span");
  lead.className = "mica-doc-menu-lead";
  if (spec.icon) {
    lead.appendChild(menuIcon(spec.icon));
  } else if (spec.glyph) {
    lead.textContent = spec.glyph;
  }
  const label = document.createElement("span");
  label.className = "mica-doc-menu-label";
  label.textContent = spec.label;
  button.append(lead, label);
  if (spec.hint) {
    const hint = document.createElement("span");
    hint.className = "mica-doc-menu-hint";
    hint.textContent = spec.hint;
    button.appendChild(hint);
  }
  if (spec.submenu) {
    button.setAttribute("aria-haspopup", "menu");
    button.setAttribute("aria-expanded", "false");
    button.appendChild(menuIcon(icons.chevronRight, "mica-doc-menu-chevron"));
  }
  return button;
}

/** The line between groups of rows. */
export function menuDivider(): HTMLDivElement {
  const divider = document.createElement("div");
  divider.className = "mica-doc-menu-divider";
  divider.setAttribute("role", "separator");
  return divider;
}

/** A row's visible label. */
export function menuRowLabel(button: Element): string {
  return button.querySelector(".mica-doc-menu-label")?.textContent ?? "";
}
