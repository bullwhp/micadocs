// SPDX-License-Identifier: MIT
/**
 * A cell that is not being edited, as nodes: the cell's text goes through
 * the renderer, and the renderer's HTML is parsed here. This is the one
 * place in the package where a string becomes markup, so it is also where
 * the package's one Trusted Types policy lives, `micadocs-editor`.
 *
 * A page that sends `require-trusted-types-for 'script'` has the browser
 * refuse a plain string set as an element's HTML. The string set here is
 * always the renderer's own output for one cell: the renderer writes every
 * tag itself and escapes everything a document says, and raw HTML is not
 * turned on for a cell, so a tag typed in a cell is text.
 *
 * The policy is held to that one string three ways:
 *
 * - It passes only the string `cellNodes` is setting at that moment, which
 *   `cellNodes` has just had from the renderer or from its own cache of the
 *   renderer's answers. A call with any other string, or at any other time,
 *   throws.
 * - Nothing exports the policy, and no function here takes HTML or hands a
 *   caller back a trusted value. What comes in is a cell's Markdown text;
 *   what goes out is nodes.
 * - It has no rule for script or for a script's address, so it can never
 *   pass either.
 *
 * It is made once, the first time a cell is drawn, and only where the
 * browser has Trusted Types. Where the page's `trusted-types` directive does
 * not list the name, the browser refuses to make it; the plain string is
 * then set as before, and the page's other policies decide.
 */
import { renderMarkdown } from "@micadocs/render";
import type { TableHost } from "./host.js";

/** The policy's name, for a page's `trusted-types` directive. */
export const TRUSTED_TYPES_POLICY_NAME = "micadocs-editor";

/** The part of the browser's Trusted Types this module calls. A trusted value is typed as the string the page's own interfaces declare. */
interface PolicyFactory {
  createPolicy(name: string, rules: { createHTML(input: string): string }): { createHTML(input: string): string };
}

/** The one string the policy passes: the renderer's HTML for the cell being drawn right now. */
let drawing: string | null = null;
/** The policy, null where there is none to be had, undefined until the first try. */
let made: { createHTML(input: string): string } | null | undefined;

function policy(): { createHTML(input: string): string } | null {
  if (made !== undefined) {
    return made;
  }
  made = null;
  const factory = typeof window === "undefined" ? undefined : (window as unknown as { trustedTypes?: PolicyFactory }).trustedTypes;
  if (factory && typeof factory.createPolicy === "function") {
    try {
      made = factory.createPolicy(TRUSTED_TYPES_POLICY_NAME, {
        createHTML(input) {
          if (drawing === null || input !== drawing) {
            throw new TypeError(`${TRUSTED_TYPES_POLICY_NAME} passes only the renderer's HTML for a table cell`);
          }
          return input;
        },
      });
    } catch {
      // The page does not allow the name. Nothing here is trusted on its behalf.
      made = null;
    }
  }
  return made;
}

/** A cell's HTML from the renderer, with the key its marker placeholders were written under. */
interface RenderedCell {
  html: string;
  anchorKey: string | null;
}

// A cell's HTML depends on the host's answers about links as well as on
// its text, so each host has a cache of its own, kept in memory, bounded,
// and emptied when the host says its answers changed.
const caches = new WeakMap<TableHost, Map<string, RenderedCell>>();
const CACHE_LIMIT = 4000;

/**
 * A cell's HTML from the renderer. The text is rendered as a table of one
 * cell, so it is parsed as a table row parses it: inline only, with `# x`
 * left as text. Comment and suggestion markers come out as placeholders.
 * Links between documents are answered by the host, as they are in the
 * rest of the document.
 */
function renderCell(host: TableHost, math: boolean, text: string): RenderedCell {
  let cache = caches.get(host);
  if (!cache) {
    cache = new Map();
    caches.set(host, cache);
  }
  // One character says whether math was marked, so the two renders of a text never share an entry.
  const key = `${math ? "m" : "t"}${text}`;
  const cached = cache.get(key);
  if (cached !== undefined) {
    return cached;
  }
  const rendered = renderMarkdown(`| ${text} |\n| --- |`, { markers: "placeholder", math, links: host.links });
  const cell: RenderedCell = { html: rendered.html, anchorKey: rendered.anchorKey };
  if (cache.size >= CACHE_LIMIT) {
    cache.clear();
  }
  cache.set(key, cell);
  return cell;
}

/** Forget what was rendered with `host`'s answers. Called when the host says they changed. */
export function forgetCells(host: TableHost): void {
  caches.delete(host);
}

/**
 * The nodes of a drawn cell for `text`, a cell's Markdown, with the key
 * `restoreCellAnchors` needs to find the marker placeholders among them.
 * `math` says whether math is marked for typesetting.
 */
export function cellNodes(host: TableHost, math: boolean, text: string): { nodes: Node[]; anchorKey: string | null } {
  const { html, anchorKey } = renderCell(host, math, text);
  const template = document.createElement("template");
  const own = policy();
  if (own) {
    drawing = html;
    try {
      // The trusted value goes straight into the template and nowhere else.
      template.innerHTML = own.createHTML(html);
    } finally {
      drawing = null;
    }
  } else {
    template.innerHTML = html;
  }
  const cell = template.content.querySelector("th");
  return { nodes: cell ? Array.from(cell.childNodes) : [], anchorKey };
}
