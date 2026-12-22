// SPDX-License-Identifier: MIT
/**
 * The frame around an image that can be shown full screen: the image, and a
 * button on its lower right corner. The package draws the button and calls
 * the host; what "full screen" looks like is the host's.
 */
import type { EditorHost } from "../host.js";
import { iconsOf } from "../icons.js";

const SVG_NS = "http://www.w3.org/2000/svg";

/** Whether an image has loaded and has a picture to show. */
function hasPicture(img: HTMLImageElement): boolean {
  return img.complete && img.naturalWidth > 0 && img.naturalHeight > 0;
}

/**
 * Put `img` in a frame with a "view full screen" button that hands the image
 * to `zoom`.
 *
 * The button is hidden until the image has loaded: the frame takes the
 * attribute `data-zoom-ready` then, and loses it if the image later fails.
 * Its label is a stylesheet tooltip read from `data-tooltip`, and its
 * accessible name is set apart from that, so the button holds no text.
 *
 * @param prefix - The class of the button; the frame's is `<prefix>-frame`.
 */
export function wrapImageForZoom(
  host: Pick<EditorHost, "icons">,
  img: HTMLImageElement,
  prefix: string,
  zoom: (image: HTMLImageElement) => void,
): HTMLSpanElement {
  const frame = document.createElement("span");
  frame.className = `${prefix}-frame`;

  const button = document.createElement("button");
  button.type = "button";
  button.className = prefix;
  button.setAttribute("aria-label", "View image full screen");
  button.dataset.tooltip = "View full screen";
  // Inside an editor the frame sits in an editable surface. This keeps typing and the selection out of the button.
  button.setAttribute("contenteditable", "false");
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "18");
  svg.setAttribute("height", "18");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  const path = document.createElementNS(SVG_NS, "path");
  path.setAttribute("d", iconsOf(host).fullScreen);
  path.setAttribute("fill", "currentColor");
  svg.appendChild(path);
  button.appendChild(svg);

  // A press on the button must not move the cursor or take the focus from the text.
  button.addEventListener("mousedown", (event) => event.preventDefault());
  button.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    zoom(img);
  });

  const mark = (): void => {
    frame.toggleAttribute("data-zoom-ready", hasPicture(img));
  };
  img.addEventListener("load", mark);
  img.addEventListener("error", mark);
  mark();

  frame.append(img, button);
  return frame;
}
