// SPDX-License-Identifier: MIT
/**
 * Section links: a `#install` fragment opens a document at its "Install"
 * heading, and `#install/code-2` at the second fenced code block under it.
 *
 * A fragment resolves to a position: a heading's place among the headings,
 * or a source line and offset. It never resolves to an element id, so no
 * heading text has to become an attribute anywhere.
 *
 * Fragments are the format's own, the ones `links.sections` in
 * `@micadocs/core` gives, so a link copied here opens the same section in
 * any other tool of the format. A heading's slug is `links.slugify` of its
 * text: lower case, punctuation dropped, each space a `-`, and `-1`, `-2`
 * on a repeat. A code block is `<heading>/code-N` under the heading above
 * it, and plain `code-N` above the first heading. A heading with nothing to
 * slug has the empty fragment, which no link can name.
 *
 * Headings are read from the parse, so a `#` inside a code block is never
 * one. Both spellings count: `# Title`, and a title with a line of `=` or
 * `-` under it.
 *
 * Pure: no page and no editor view.
 */
import { links, markers } from "@micadocs/core";
import { micaMarkdownParser } from "../markdown/parser.js";

export type DocSection =
  | {
      kind: "heading";
      fragment: string;
      /** 0-based place among the document's headings. */
      index: number;
      from: number;
      to: number;
      /** 1-based source line: for a title with a line under it, the title's first line. */
      line: number;
    }
  | {
      kind: "code";
      fragment: string;
      from: number;
      to: number;
      /** 1-based source line of the opening fence. */
      line: number;
    };

const ATX_HEADING = /^ATXHeading[1-6]$/;
const SETEXT_HEADING = /^SetextHeading[12]$/;

/**
 * A heading's slug: `Install & Run (beta)` gives `install--run-beta`.
 * Markers and other HTML comments are left out first, with their guards, so
 * a link does not change when someone comments on the heading it points at.
 */
export function slugifyHeading(text: string): string {
  return links.slugify(text.trim());
}

/**
 * The repeat rule: the second `foo` is `foo-1`, unless `foo-1` is already
 * taken. Only headings take part. A heading with nothing to slug is the
 * empty fragment, and the next such heading is `-1`.
 */
function claimSlug(seen: Map<string, number>, base: string): string {
  let slug = base;
  while (seen.has(slug)) {
    const next = (seen.get(base) ?? 0) + 1;
    seen.set(base, next);
    slug = `${base}-${next}`;
  }
  seen.set(slug, 0);
  return slug;
}

/** The inline content of an ATX heading line: no markers, no opening `#` run, no closing one. */
function headingContent(line: string): string {
  return markers
    .strip(line)
    .replace(/^#{1,6}[ \t]*/, "")
    .replace(/[ \t]+#+[ \t]*$/, "");
}

/**
 * The inline content of a title with a line under it: its lines without
 * markers, each without the indentation and quote marks it starts with,
 * joined by line breaks.
 */
function setextContent(title: string): string {
  return markers
    .strip(title)
    .split("\n")
    .map((line) => line.replace(/^[ \t>]+/, "").trim())
    .join("\n");
}

/** Every linkable section of `source`, headings and fenced code blocks, in document order. */
export function docSections(source: string): DocSection[] {
  if (!source) {
    return [];
  }
  const lineStarts = [0];
  for (let i = source.indexOf("\n"); i !== -1; i = source.indexOf("\n", i + 1)) {
    lineStarts.push(i + 1);
  }
  const lineOf = (offset: number): number => {
    let low = 0;
    let high = lineStarts.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if ((lineStarts[mid] as number) <= offset) {
        low = mid;
      } else {
        high = mid - 1;
      }
    }
    return low + 1;
  };

  const seen = new Map<string, number>();
  const sections: DocSection[] = [];
  let headings = 0;
  let headingSlug: string | null = null;
  let codeUnderHeading = 0;
  // The parse gives both kinds in document order, so each code block is
  // numbered under the heading that most recently came before it.
  micaMarkdownParser()
    .parse(source)
    .iterate({
      enter(node) {
        if (ATX_HEADING.test(node.name) || SETEXT_HEADING.test(node.name)) {
          let to = node.to;
          let content: string;
          if (ATX_HEADING.test(node.name)) {
            const lineEnd = source.indexOf("\n", node.from);
            to = lineEnd === -1 ? source.length : lineEnd;
            content = headingContent(source.slice(node.from, to));
          } else {
            // The section runs through the line under the title, and the title is what stands before that line.
            const underline = node.node.getChildren("HeaderMark").pop();
            content = setextContent(source.slice(node.from, underline ? underline.from : node.to));
          }
          headingSlug = claimSlug(seen, slugifyHeading(content));
          codeUnderHeading = 0;
          sections.push({ kind: "heading", fragment: headingSlug, index: headings++, from: node.from, to, line: lineOf(node.from) });
          return false;
        }
        if (node.name === "FencedCode") {
          codeUnderHeading++;
          const fragment = headingSlug === null ? `code-${codeUnderHeading}` : `${headingSlug}/code-${codeUnderHeading}`;
          sections.push({ kind: "code", fragment, from: node.from, to: node.to, line: lineOf(node.from) });
          return false;
        }
        return undefined;
      },
    });
  return sections;
}

/**
 * The section `rawHash` names (`#install`, `install`, `#Install/Code-2`,
 * percent-encoded or not), or null. A section that is unknown, or was edited
 * away, simply opens the document as usual.
 *
 * An exact match wins. Failing one, a fragment with no `_` also matches a
 * section whose slug equals it once that slug's `_` are dropped. An older
 * form of the slug dropped every underscore, and links written then still
 * open. This is for reading only: a new link is always written in the
 * current form.
 */
export function resolveDocFragment(source: string, rawHash: string | null | undefined): DocSection | null {
  const wanted = normalizeFragment(rawHash);
  if (!wanted) {
    return null;
  }
  const sections = docSections(source);
  const exact = sections.find((section) => section.fragment === wanted);
  if (exact || wanted.includes("_")) {
    return exact ?? null;
  }
  return sections.find((section) => section.fragment.includes("_") && section.fragment.replace(/_/g, "") === wanted) ?? null;
}

/** The linkable section that starts on 1-based `line`. A rendered block knows the line it came from. */
export function sectionAtLine(source: string, line: number, kind: DocSection["kind"]): DocSection | null {
  return docSections(source).find((section) => section.kind === kind && section.line === line) ?? null;
}

/** The linkable section that holds offset `pos`. An editor widget knows where it sits. */
export function sectionAtPos(source: string, pos: number, kind: DocSection["kind"]): DocSection | null {
  return docSections(source).find((section) => section.kind === kind && pos >= section.from && pos <= section.to) ?? null;
}

/** `#…` for an address: each part between `/` percent-encoded, the `/` itself kept readable. */
export function encodeFragment(fragment: string): string {
  return `#${fragment.split("/").map(encodeURIComponent).join("/")}`;
}

/**
 * The link a copy button writes: the document's own address, which the host
 * supplies, plus the fragment. A fragment already on the address is replaced.
 */
export function sectionUrl(documentUrl: string, fragment: string): string {
  const hash = documentUrl.indexOf("#");
  return `${hash === -1 ? documentUrl : documentUrl.slice(0, hash)}${encodeFragment(fragment)}`;
}

/** A hash as a fragment to look up: no `#`, decoded once, lower case. Empty when there is nothing usable. */
export function normalizeFragment(rawHash: string | null | undefined): string {
  if (!rawHash) {
    return "";
  }
  const bare = rawHash.startsWith("#") ? rawHash.slice(1) : rawHash;
  let decoded = bare;
  try {
    decoded = decodeURIComponent(bare);
  } catch {
    // A hash that was already decoded can hold a bare `%`. No slug has one, so it will not match.
  }
  return decoded.trim().toLowerCase();
}
