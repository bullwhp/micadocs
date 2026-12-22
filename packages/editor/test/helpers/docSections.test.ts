// SPDX-License-Identifier: MIT
import fs from "node:fs";
import { links, markers } from "@micadocs/core";
import { describe, expect, it } from "vitest";
import {
  docSections,
  encodeFragment,
  normalizeFragment,
  resolveDocFragment,
  sectionAtLine,
  sectionAtPos,
  sectionUrl,
  slugifyHeading,
} from "../../src/helpers/docSections.js";

const fragments = (source: string) => docSections(source).map((section) => section.fragment);

describe("slugifyHeading", () => {
  it.each([
    ["Install", "install"],
    ["Install & Run (beta)", "install--run-beta"],
    ["What’s new in v2.0?", "whats-new-in-v20"],
    ["snake_case and kebab-case", "snake_case-and-kebab-case"],
    ["Résumé für Ärzte", "résumé-für-ärzte"],
    ["日本語の見出し", "日本語の見出し"],
    ["🚀 Launch", "-launch"],
    ["  padded  ", "padded"],
  ])("%s gives %s", (text, slug) => {
    expect(slugifyHeading(text)).toBe(slug);
  });

  it("ignores comment anchors, so commenting on a heading never breaks a link to it", () => {
    expect(slugifyHeading("<!--mica:c:abc123-->Install<!--/mica:c:abc123-->")).toBe("install");
    expect(slugifyHeading("&#8288;<!--mica:c:abc123-->Install<!--/mica:c:abc123-->")).toBe("install");
    expect(slugifyHeading("\u2060<!--mica:c:abc123-->Install")).toBe("install");
  });
});

describe("docSections", () => {
  it("slugs headings after inline markdown is flattened, as the outline shows them", () => {
    expect(fragments("# The **big** [plan](https://x.test)\n")).toEqual(["the-big-plan"]);
  });

  it("numbers a repeated heading: foo, foo-1, foo-2", () => {
    expect(fragments("## Notes\n\n## Notes\n\n## Notes\n")).toEqual(["notes", "notes-1", "notes-2"]);
  });

  it("skips a suffix a real heading already claimed", () => {
    expect(fragments("## Foo 1\n\n## Foo\n\n## Foo\n")).toEqual(["foo-1", "foo", "foo-2"]);
  });

  it("gives a heading with nothing to slug the empty fragment, as the format does, so a Section heading keeps its own", () => {
    expect(fragments("##\n\n## 🎉\n\n## Section\n")).toEqual(["", "-1", "section"]);
    expect(fragments("# !!!\n\n```\nx\n```\n")).toEqual(["", "/code-1"]);
    expect(resolveDocFragment("##\n\n## Section\n", "#section")?.line).toBe(3);
  });

  it("reads a title with a line under it as a heading, and numbers the code blocks below it from 1", () => {
    const source = "Title\n=====\n\n```\nx\n```\n\nSub part\n---\n\n```\ny\n```\n";
    expect(docSections(source)).toMatchObject([
      { kind: "heading", fragment: "title", index: 0, line: 1, from: 0, to: 11 },
      { kind: "code", fragment: "title/code-1", line: 4 },
      { kind: "heading", fragment: "sub-part", index: 1, line: 8 },
      { kind: "code", fragment: "sub-part/code-1", line: 11 },
    ]);
    expect(resolveDocFragment(source, "#sub-part")?.line).toBe(8);
  });

  it("slugs such a title without its comment markers, its quote marks or its indentation", () => {
    expect(fragments("&#8288;<!--mica:c:abc123-->Title<!--/mica:c:abc123-->\n===\n")).toEqual(["title"]);
    expect(fragments("> Quoted title\n> ===\n")).toEqual(["quoted-title"]);
    expect(fragments("- item\n  Listed\n  ---\n")).toEqual(["itemlisted"]);
  });

  it("numbers code blocks per heading, and from 1 again under the next", () => {
    const source = ["# Install", "", "```sh", "npm i", "```", "", "```sh", "npm run dev", "```", "", "## Deploy", "", "```", "make deploy", "```", ""].join(
      "\n",
    );
    expect(fragments(source)).toEqual(["install", "install/code-1", "install/code-2", "deploy", "deploy/code-1"]);
  });

  it('names a code block above the first heading plain code-N, which a later "Code 1" heading does not step aside for', () => {
    const source = "```\nfirst\n```\n\n# Code 1\n\n```\nsecond\n```\n";
    expect(fragments(source)).toEqual(["code-1", "code-1", "code-1/code-1"]);
    // The first section with a fragment is the one a link opens.
    expect(resolveDocFragment(source, "#code-1")?.kind).toBe("code");
  });

  it("never treats a # inside a code block as a heading", () => {
    expect(fragments("# Real\n\n```sh\n# a shell comment\n```\n")).toEqual(["real", "real/code-1"]);
  });

  it("carries a heading's place among the headings, and each section's line", () => {
    const sections = docSections("intro\n\n# A\n\n```\nx\n```\n\n# B\n");
    expect(sections).toMatchObject([
      { kind: "heading", fragment: "a", index: 0, line: 3 },
      { kind: "code", fragment: "a/code-1", line: 5 },
      { kind: "heading", fragment: "b", index: 1, line: 9 },
    ]);
  });
});

describe("resolveDocFragment", () => {
  const source = "# Install & Run\n\n```\nnpm i\n```\n\n## Résumé\n";

  it.each([
    ["#install--run", "install--run"],
    ["install--run", "install--run"],
    ["#Install--Run", "install--run"],
    ["#install--run/code-1", "install--run/code-1"],
    ["#install--run%2Fcode-1", "install--run/code-1"],
    ["#r%C3%A9sum%C3%A9", "résumé"],
    ["#résumé", "résumé"],
  ])("%s finds %s", (hash, fragment) => {
    expect(resolveDocFragment(source, hash)?.fragment).toBe(fragment);
  });

  it.each([["#nope"], ["#install--run/code-2"], [""], ["#"], [undefined], ["#%E0%A4%A"]])("%s finds nothing", (hash) => {
    expect(resolveDocFragment(source, hash)).toBeNull();
  });

  describe("a heading with underscores", () => {
    const underscored = "# Option `dry_run`\n\n## Snake_case_name\n\n## option-dryrun\n";

    it("finds the slug, underscores kept", () => {
      expect(resolveDocFragment(underscored, "#option-dry_run")?.line).toBe(1);
      expect(resolveDocFragment(underscored, "#snake_case_name")?.line).toBe(3);
    });

    it("still opens a link in the older form with no underscores", () => {
      expect(resolveDocFragment(underscored, "#snakecasename")?.line).toBe(3);
    });

    it("prefers an exact match over the form with no underscores", () => {
      expect(resolveDocFragment(underscored, "#option-dryrun")?.line).toBe(5);
    });

    it("never strips underscores from the fragment asked for", () => {
      expect(resolveDocFragment(underscored, "#snake_casename")).toBeNull();
    });
  });
});

describe("locating a section from a copy button", () => {
  const source = "# A\n\n```\nx\n```\n";

  it("by line and kind, as a rendered block knows them", () => {
    expect(sectionAtLine(source, 1, "heading")?.fragment).toBe("a");
    expect(sectionAtLine(source, 3, "code")?.fragment).toBe("a/code-1");
    expect(sectionAtLine(source, 3, "heading")).toBeNull();
  });

  it("by offset, as an editor widget knows it, including the heading line's end where the widget sits", () => {
    expect(sectionAtPos(source, 3, "heading")?.fragment).toBe("a");
    expect(sectionAtPos(source, 8, "code")?.fragment).toBe("a/code-1");
    expect(sectionAtPos(source, 8, "heading")).toBeNull();
  });
});

describe("building the link", () => {
  it("percent-encodes each part but keeps the / readable", () => {
    expect(encodeFragment("résumé/code-2")).toBe("#r%C3%A9sum%C3%A9/code-2");
  });

  it("is the document's own address plus the fragment", () => {
    expect(sectionUrl("https://docs.example/notes/launch", "install/code-1")).toBe("https://docs.example/notes/launch#install/code-1");
  });

  it("keeps the address's query and replaces a fragment already on it", () => {
    expect(sectionUrl("https://docs.example/notes/launch?view=source#old", "résumé")).toBe("https://docs.example/notes/launch?view=source#r%C3%A9sum%C3%A9");
  });

  it("round-trips through normalizeFragment", () => {
    expect(normalizeFragment(encodeFragment("résumé/code-2"))).toBe("résumé/code-2");
  });
});

// The conformance cases for sections say which fragment each heading and code
// block of a document has. Every implementation of the format is held to
// them, and so is this one. A missing folder fails the suite.
describe("the conformance cases for sections", () => {
  const casesDir = new URL("../../../../conformance/cases/links/", import.meta.url);
  const cases = fs
    .readdirSync(casesDir)
    .filter((name) => name.startsWith("sections-"))
    .sort()
    .map((name) => {
      const input = JSON.parse(fs.readFileSync(new URL(`${name}/input.json`, casesDir), "utf8")) as { name: string; op: string; markdown: string };
      const expected = JSON.parse(fs.readFileSync(new URL(`${name}/expected.json`, casesDir), "utf8")) as { sections: [string, number, string][] };
      return { ...input, sections: expected.sections };
    });

  it("has cases", () => {
    expect(cases.length).toBeGreaterThan(0);
    for (const testCase of cases) expect(testCase.op).toBe("sections");
  });

  for (const testCase of cases) {
    it(testCase.name, () => {
      expect(docSections(testCase.markdown).map((section) => [section.kind, section.line, section.fragment])).toEqual(testCase.sections);
    });
  }
});

// A link copied in the editor is followed by other tools of the format, and
// a rendered view finds a section with `links.sections` of the format
// library. So the two must give every section the same line and fragment.
describe("agreement with the format library's sections", () => {
  it.each([
    ["headings of both spellings with code blocks", "Title\n=====\n\ntext\n\n```\nx\n```\n\n## Part\n\n~~~\ny\n~~~\n\nSub\n---\n\n```\nz\n```\n"],
    ["headings with nothing to slug", "##\n\n## 🎉\n\n```\nx\n```\n\n## Section\n\n### ###\n"],
    ["a code block above a heading named like it", "```\na\n```\n\n# Code 1\n\n```\nb\n```\n"],
    ["repeats", "# Notes\n\nNotes\n-----\n\n## Notes 1\n\n## Notes\n"],
    ["a title of two lines", "Two\nlines\n===\n"],
    ["headings in a quote and in a list", "> Quoted\n> ===\n\n> ## Also quoted\n\n- ## Listed\n\n  ```\n  x\n  ```\n"],
    ["a commented title", "&#8288;<!--mica:c:abc123-->Title<!--/mica:c:abc123-->\n===\n\n## <!--mica:c:def456-->Next<!--/mica:c:def456-->\n"],
    ["a list before a title", "- a\n-\n\ntext\n---\n"],
    ["front matter before a code block", "---\ntitle: Plan\n---\n\n```\nx\n```\n\n# A\n"],
  ])("%s", (_name, source) => {
    const ours = docSections(source).map((section) => [section.kind, section.line, section.fragment]);
    expect(ours).toEqual(links.sections(markers.strip(source)).map((section) => [section.kind, section.line, section.fragment]));
    expect(ours.length).toBeGreaterThan(0);
  });
});
