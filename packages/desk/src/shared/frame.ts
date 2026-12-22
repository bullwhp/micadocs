// SPDX-License-Identifier: MIT
/**
 * The diagram frame: the document diagrams are laid out in, and its files.
 *
 * The frame's document carries this policy and not the page's. It loads
 * nothing by default, takes a script only from its own site, and a style
 * only when it is written in the document, so nothing a diagram names can
 * be fetched while the diagram library lays it out. The frame's own script
 * checks for a policy of this shape before it draws anything, which the
 * page's policy, with its images and its requests to its own origin, would
 * not pass.
 */
export const FRAME_POLICY = "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'";

/** The frame's document, as the build names it. */
export const FRAME_DOCUMENT = "diagram-frame.html";

/** True for the name of a file of the frame: its document, or its one script, whose name holds a hash of its bytes. */
export function isFrameFile(name: string): boolean {
  return name === FRAME_DOCUMENT || /^diagram-frame-[0-9a-f]{12}\.js$/.test(name);
}
