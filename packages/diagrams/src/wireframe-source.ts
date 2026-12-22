// SPDX-License-Identifier: MIT
/**
 * Small facts about wireframe fences that need no library, and the source a
 * downloaded wireframe carries.
 *
 * A wireframe file can hold its own source, so that any tool for the language
 * can turn the file back into text. The source is added to the standalone
 * copy of a drawing AFTER sanitizing, with DOM calls, set as text and never
 * parsed. A drawing in a page never carries it, and nothing here reads an
 * embedded source back.
 */

/** A small starting wireframe: one screen. It is one of the clean cases of the shared diagnostics fixture. */
export const WIREFRAME_STARTER_SOURCE =
  'screen "New screen"\n' + '  h1 "Title"\n' + '  text "Describe the screen here."\n' + '  button "Continue" primary\n';

/**
 * The version of the wireframe language's specification that the pinned
 * library implements: the `version` of the source element a downloaded SVG
 * carries. A test holds it to the library's own constant.
 */
export const WIRELITH_SPEC_VERSION = "0.1";

const SVG_NS = "http://www.w3.org/2000/svg";
export const WIRELITH_SOURCE_NS = "urn:wirelith:source";

/** Add `<metadata><wl:source>…</wl:source></metadata>` holding `source` to `svg`, after its `<title>` and `<desc>`. */
export function embedWirelithSource(svg: SVGSVGElement, source: string): void {
  const metadata = document.createElementNS(SVG_NS, "metadata");
  const element = document.createElementNS(WIRELITH_SOURCE_NS, "wl:source");
  element.setAttribute("version", WIRELITH_SPEC_VERSION);
  element.textContent = source.replace(/\r\n?/g, "\n");
  metadata.appendChild(element);
  const anchor = svg.querySelector(":scope > desc") ?? svg.querySelector(":scope > title");
  svg.insertBefore(metadata, anchor ? anchor.nextSibling : svg.firstChild);
}
