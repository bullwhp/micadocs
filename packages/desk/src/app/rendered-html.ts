// SPDX-License-Identifier: MIT
/**
 * The one place where the app hands the browser a string to parse as HTML.
 *
 * `renderInto` takes Markdown, never HTML: it calls the renderer itself and
 * inserts what the renderer returns, so no other string can reach the
 * insertion. The renderer writes every tag itself, escapes the document's
 * text, checks every address and passes raw HTML through an allowlist (see
 * `@micadocs/render`, "Security model"). The page's content security policy
 * is the second layer under it: no inline script, no script or frame from
 * anywhere else, and Trusted Types, under which this module's policy is the
 * only way a string becomes HTML in the app's own code.
 */
import { renderMarkdown, type RenderOptions, type RenderResult } from "@micadocs/render";
import { HTML_POLICY, trustedPolicy, type TrustedPolicy } from "./trusted.js";

/** The string `renderInto` is inserting now. The policy passes nothing else. */
let inserting: string | null = null;
let policy: TrustedPolicy | null | undefined;

function asHtml(html: string): string {
  if (policy === undefined) {
    policy = trustedPolicy(HTML_POLICY, {
      createHTML(input) {
        if (inserting === null || input !== inserting) throw new TypeError("only rendered Markdown is inserted as HTML");
        return input;
      },
    });
  }
  return policy ? policy.createHTML(html) : html;
}

/** Render `markdown` and make the result the content of `container`. Returns what the renderer reports besides the HTML. */
export function renderInto(container: HTMLElement, markdown: string, options: RenderOptions): Omit<RenderResult, "html"> {
  const { html, ...found } = renderMarkdown(markdown, options);
  inserting = html;
  try {
    container.innerHTML = asHtml(html);
  } finally {
    inserting = null;
  }
  return found;
}
