// SPDX-License-Identifier: MIT
/**
 * The one link from the app to hosted Mica. It is a plain link: the app
 * asks that site for nothing, adds nothing to the address, and opens it
 * the way it opens any web link, in a new tab with no opener and no
 * referrer.
 */
import { openSafeUrl, type EditorHost } from "@micadocs/editor";
import { h } from "./dom.js";

export const MICA_URL = "https://micadocs.com";
export const MICA_LINK_TEXT = "Open this folder in Mica";
export const MICA_LINK_NOTE = "Hosted Mica opens the same files and adds what needs a server, such as sharing and live co-editing.";

/** A paragraph with the link and the sentence beside it. */
export function micaLink(host: Pick<EditorHost, "openLink">): HTMLElement {
  const link = h(
    "a",
    {
      href: MICA_URL,
      target: "_blank",
      rel: "noopener noreferrer",
      referrerpolicy: "no-referrer",
      onclick: (event: Event) => {
        event.preventDefault();
        openSafeUrl(host, MICA_URL);
      },
    },
    MICA_LINK_TEXT,
  );
  return h("p", { class: "mica-link" }, link, ". ", MICA_LINK_NOTE);
}
