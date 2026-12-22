// SPDX-License-Identifier: MIT
// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { defaultIcons, iconsOf } from "../../src/icons.js";
import { menuDivider, menuIcon, menuRow, menuRowLabel } from "../../src/extensions/menuRow.js";

describe("menuRow", () => {
  it("lays a row out as lead · label · hint · chevron", () => {
    const row = menuRow({ label: "Heading", glyph: "H", hint: "⌘H", submenu: true });
    expect(Array.from(row.children).map((el) => el.getAttribute("class"))).toEqual([
      "mica-doc-menu-lead",
      "mica-doc-menu-label",
      "mica-doc-menu-hint",
      "mica-doc-menu-chevron",
    ]);
    expect(row.type).toBe("button");
    expect(row.getAttribute("role")).toBe("menuitem");
    expect(row.getAttribute("aria-haspopup")).toBe("menu");
    expect(row.getAttribute("aria-expanded")).toBe("false");
    expect(menuRowLabel(row)).toBe("Heading");
  });

  it("draws an icon as an svg path, not markup", () => {
    const row = menuRow({ label: "Copy text", icon: defaultIcons.copy });
    const path = row.querySelector(".mica-doc-menu-lead svg path");
    expect(path?.getAttribute("d")).toBe(defaultIcons.copy);
    expect(row.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
    expect(row.querySelector(".mica-doc-menu-hint")).toBeNull();
    expect(row.hasAttribute("aria-haspopup")).toBe(false);
  });

  it("treats every string as text: a label or glyph that looks like markup stays text", () => {
    const row = menuRow({ label: "<img src=x onerror=alert(1)>", glyph: "<b>" });
    expect(row.querySelector("img")).toBeNull();
    expect(row.querySelector("b")).toBeNull();
    expect(menuRowLabel(row)).toBe("<img src=x onerror=alert(1)>");
    expect(row.querySelector(".mica-doc-menu-lead")?.textContent).toBe("<b>");
  });

  it("marks a destructive row", () => {
    expect(menuRow({ label: "Delete table", destructive: true }).classList.contains("mica-doc-menu-destructive")).toBe(true);
  });

  it("builds the shared divider and a bare icon", () => {
    expect(menuDivider().className).toBe("mica-doc-menu-divider");
    expect(menuIcon(defaultIcons.copy).getAttribute("viewBox")).toBe("0 0 24 24");
  });
});

describe("icons", () => {
  it("draws the package's chevron unless other icons are passed", () => {
    const own = menuRow({ label: "More", submenu: true });
    expect(own.querySelector(".mica-doc-menu-chevron path")?.getAttribute("d")).toBe(defaultIcons.chevronRight);
    const custom = menuRow({ label: "More", submenu: true }, iconsOf({ icons: { chevronRight: "M0 0h1v1z" } }));
    expect(custom.querySelector(".mica-doc-menu-chevron path")?.getAttribute("d")).toBe("M0 0h1v1z");
  });

  it("keeps a default for every icon a host leaves out, or gives as nothing", () => {
    const icons = iconsOf({ icons: { copy: "M1 1h2v2z", link: "", done: undefined } });
    expect(icons).toEqual({ ...defaultIcons, copy: "M1 1h2v2z" });
    expect(iconsOf({})).toEqual(defaultIcons);
  });

  it("gives each icon its own path data", () => {
    const paths = Object.values(defaultIcons);
    expect(new Set(paths).size).toBe(paths.length);
    for (const path of paths) expect(path).toMatch(/^M[0-9a-zA-Z .-]+z$/);
  });
});
