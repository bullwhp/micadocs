// SPDX-License-Identifier: MIT
// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { JOURNEY_BOX, restoreHoppedEdgeDashes, wrapJourneyLabels, wrapLabel } from "../src/mermaid-fixes.js";

/** Every character 7 px wide: a 134 px task label fits 19 characters a line. */
const measure = (text: string) => text.length * 7;

// The shape of a real journey, with invented labels.
const JOURNEY = [
  '%%{init: {"theme": "base"}}%%',
  "journey",
  "    title A visitor who wants to see the product before talking to sales",
  "    section Discover",
  "      Sees a customer's post about the product on a social network: 5: Visitor",
  "      Lands on the homepage: 4: Visitor",
  "    section Evaluate",
  "      Looks for a sample to try: 2: Visitor",
  "      Checks pricing: 2: Visitor, Partner",
  "",
].join("\n");

describe("wrapLabel", () => {
  it("breaks at spaces to fit, keeps an over-long word whole, and keeps an author's own <br>", () => {
    expect(wrapLabel("Lands on the homepage", 134, measure)).toEqual(["Lands on the", "homepage"]);
    expect(wrapLabel("Short", 134, measure)).toEqual(["Short"]);
    expect(wrapLabel("Supercalifragilisticexpialidocious yes", 134, measure)).toEqual(["Supercalifragilisticexpialidocious", "yes"]);
    expect(wrapLabel("One<br/>Two three", 134, measure)).toEqual(["One", "Two three"]);
  });
});

describe("wrapJourneyLabels", () => {
  it("leaves every other diagram type alone", () => {
    expect(wrapJourneyLabels('flowchart LR\n  A["A very long label that would wrap"] --> B', measure)).toBeNull();
    expect(wrapJourneyLabels("sequenceDiagram\n  A->>B: journey: 5: x", measure)).toBeNull();
    expect(wrapJourneyLabels("", measure)).toBeNull();
  });

  it("wraps task labels with <br>, changing nothing else on any line", () => {
    const wrapped = wrapJourneyLabels(JOURNEY, measure)!;
    const lines = wrapped.source.split("\n");
    expect(lines[0]).toBe('%%{init: {"theme": "base"}}%%');
    expect(lines[2]).toBe("    title A visitor who wants to see the product before talking to sales");
    // Four lines at 150 px, so the boxes widened (15 px a step) to 180 px: three lines, and the next task fits on one.
    expect(wrapped.width).toBe(180);
    expect(lines[4]).toBe("      Sees a customer's post<br>about the product on a<br>social network: 5: Visitor");
    expect(lines[5]).toBe("      Lands on the homepage: 4: Visitor");
    expect(lines[7]).toBe("      Looks for a sample to<br>try: 2: Visitor");
    expect(lines[8]).toBe("      Checks pricing: 2: Visitor, Partner");
    // Removing the breaks gives back the source, apart from the spaces they replaced.
    expect(wrapped.source.replace(/<br>/g, " ")).toBe(JOURNEY);
  });

  it("wraps a section title to its section's width, which spans its tasks", () => {
    const source = "journey\n  section A section title too long for one box\n    Task: 3: Me\n";
    const twoTasks = "journey\n  section A section title too long for one box\n    Task: 3: Me\n    Another: 3: Me\n";
    expect(wrapJourneyLabels(source, measure)!.source).toContain("<br>");
    expect(wrapJourneyLabels(twoTasks, measure)!.source).not.toContain("<br>");
  });

  it("widens the boxes before a label takes more than three lines, then grows them taller", () => {
    const plain = wrapJourneyLabels("journey\n  section S\n    Short: 3: Me\n", measure)!;
    expect(plain).toMatchObject({ width: JOURNEY_BOX.width, height: JOURNEY_BOX.height });

    const threeLines = wrapJourneyLabels("journey\n  section S\n    Looks for a sample to try out before talking to sales: 3: Me\n", measure)!;
    expect(threeLines).toMatchObject({ width: JOURNEY_BOX.width, height: 60 });

    const huge = wrapJourneyLabels(`journey\n  section S\n    ${"word ".repeat(60).trim()}: 3: Me\n`, measure)!;
    expect(huge.width).toBe(JOURNEY_BOX.maxWidth);
    expect(huge.height).toBe(JOURNEY_BOX.maxHeight);
  });

  it("skips YAML front matter, comments, accessibility text and lines it cannot read", () => {
    const source = [
      "---",
      "config: {journey: {taskMargin: 50}}",
      "title: a long front-matter title that is not a task at all",
      "---",
      "journey",
      "  %% a comment that is long enough to wrap: 1: x",
      "  accTitle: an accessible title that is long enough to wrap",
      "  accDescr {",
      "    a description block: long enough to wrap: 1: x",
      "  }",
      "  section S",
      "    A task with a hash # comment that is long: 3: Me",
      "    A task with a semicolon; that is long: 3: Me",
      "    A plain task that is long enough to wrap: 3: Me",
    ].join("\n");
    const lines = wrapJourneyLabels(source, measure)!.source.split("\n");
    expect(lines.slice(0, 12)).toEqual(source.split("\n").slice(0, 12));
    expect(lines[12]).toBe(source.split("\n")[12]);
    expect(lines[13]).toContain("<br>");
  });
});

describe("wrapJourneyLabels and the document's own configuration", () => {
  const LONG = "    Remembers the homepage said no long-term contracts: 1: Me";

  it("finds the journey under a directive that spans lines, and leaves every directive line alone", () => {
    const source = [
      "%%{init: {",
      '  "theme": "base",',
      '  "themeVariables": {"primaryColor": "#ede9fe"}',
      "}}%%",
      "journey",
      "  section S",
      LONG,
      "  %%{init: {",
      '    "journey": "x: 1"',
      "  }}%%",
    ].join("\n");
    const lines = wrapJourneyLabels(source, measure)!.source.split("\n");
    expect(lines.slice(0, 6)).toEqual(source.split("\n").slice(0, 6));
    expect(lines[6]).toContain("<br>");
    expect(lines.slice(7)).toEqual(source.split("\n").slice(7));
  });

  it("reads directives as the library does: an unclosed %%{ costs only its own line, and front matter is never a directive", () => {
    const unclosed = ["journey", "  section S", "  %%{ note: unclosed", LONG, "    Short: 3: Me"].join("\n");
    const lines = wrapJourneyLabels(unclosed, measure)!.source.split("\n");
    expect(lines[2]).toBe("  %%{ note: unclosed");
    expect(lines[3]).toContain("<br>");

    const frontMatter = ["---", "%%{ not a directive", "title: x", "---", "journey", "  section S", LONG].join("\n");
    const wrapped = wrapJourneyLabels(frontMatter, measure)!.source.split("\n");
    expect(wrapped.slice(0, 6)).toEqual(frontMatter.split("\n").slice(0, 6));
    expect(wrapped[6]).toContain("<br>");
  });

  it("wraps for the document's own box width and height, and never widens or heightens past them", () => {
    const source = `journey\n  section S\n${LONG}\n`;
    const narrow = wrapJourneyLabels(source, measure, { width: 100, height: 40 })!;
    expect(narrow).toMatchObject({ width: 100, height: 40 });
    // 100 px less padding fits 12 characters a line.
    for (const part of narrow.source.split("\n")[2]!.replace(/: 1: Me$/, "").trim().split("<br>")) {
      expect(part.length * 7).toBeLessThanOrEqual(100 - 2 * JOURNEY_BOX.padding);
    }
    // 350 px of label fits one line of a 400 px box (a size given as a string counts too).
    expect(wrapJourneyLabels(source, measure, { width: "400" })!.source).not.toContain("<br>");
    // Nonsense sizes are ignored, as the library would fall back too.
    expect(wrapJourneyLabels(source, measure, { width: -5, height: "tall" })).toMatchObject({ width: JOURNEY_BOX.width });
  });

  it("sizes a section by the document's own gap between tasks", () => {
    const source = "journey\n  section A section title too long for one box\n    Task: 3: Me\n    Another: 3: Me\n";
    expect(wrapJourneyLabels(source, measure)!.source).not.toContain("<br>");
    expect(wrapJourneyLabels(source, measure, { width: 120, diagramMarginX: 0 })!.source).toContain("<br>");
  });
});

/** A flowchart edge path as the library writes one. */
function edge(classes: string, dash: string): string {
  return `<path d="M0,0L100,0" class="${classes}" style="stroke-dasharray: ${dash}; stroke-dashoffset: 0;;" data-edge="true"></path>`;
}

function svg(...paths: string[]): string {
  return `<svg id="mica-diagram-1" xmlns="http://www.w3.org/2000/svg"><g class="edgePaths">${paths.join("")}</g></svg>`;
}

describe("restoreHoppedEdgeDashes", () => {
  it("puts the dotted pattern back on a dotted edge the edge-crossing pass flattened", () => {
    const out = restoreHoppedEdgeDashes(svg(edge("edge-thickness-normal edge-pattern-dotted edge-pattern-solid flowchart-link", "0 0 17.5 2")));
    const style = new DOMParser().parseFromString(out, "text/html").querySelector("path")!.getAttribute("style");
    expect(style).toBe("stroke-dasharray: 0 0 2 2 2 2 2 2 2 2 2; stroke-dashoffset: 0;;");
  });

  it("treats a dashed edge the same way, and leaves solid and already-patterned edges alone", () => {
    const solid = edge("edge-pattern-solid flowchart-link", "0 0 370.3 4");
    const patterned = edge("edge-pattern-dotted flowchart-link", "0 0 2 2 2 2 4");
    const dashed = edge("edge-pattern-dashed flowchart-link", "0 1 8 3");
    const paths = new DOMParser().parseFromString(restoreHoppedEdgeDashes(svg(solid, patterned, dashed)), "text/html").querySelectorAll("path");
    expect(paths[0]!.getAttribute("style")).toContain("stroke-dasharray: 0 0 370.3 4;");
    expect(paths[1]!.getAttribute("style")).toContain("stroke-dasharray: 0 0 2 2 2 2 4;");
    expect(paths[2]!.getAttribute("style")).toContain("stroke-dasharray: 0 1 2 2 2 2 3;");
  });

  it("returns markup without a dotted or dashed edge untouched, without parsing it", () => {
    const markup = svg(edge("edge-pattern-solid", "0 0 10 4"));
    expect(restoreHoppedEdgeDashes(markup)).toBe(markup);
    const dottedUnflattened = svg(edge("edge-pattern-dotted", "0 0 2 2 4"));
    expect(restoreHoppedEdgeDashes(dottedUnflattened)).toBe(dottedUnflattened);
  });
});
