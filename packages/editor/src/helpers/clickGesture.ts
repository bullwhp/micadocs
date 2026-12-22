// SPDX-License-Identifier: MIT
/**
 * Modifier clicks mean different things on different platforms. On a Mac,
 * Cmd-click asks for a new tab and Ctrl-click is the secondary click, the
 * same gesture as a right-click. Everywhere else, Ctrl-click asks for the new
 * tab. These two functions answer which case an event is.
 */

/**
 * Whether `platform` names a Mac, iPhone, iPad or iPod.
 *
 * @param platform - `navigator.platform` by default; a test passes its own.
 */
export function isMacPlatform(platform: string = typeof navigator === "undefined" ? "" : navigator.platform): boolean {
  return /Mac|iPhone|iPad|iPod/.test(platform);
}

/**
 * Whether a primary-button event is a Mac Ctrl-click, which is a request for
 * the context menu and not a click.
 *
 * A Mac sends that gesture twice: as a `contextmenu` event, and as an
 * ordinary `button: 0` mousedown and click with `ctrlKey` set. A click
 * handler that reads `ctrlKey` as "new tab, leave the link alone" would let
 * the link's default action run under the context menu, and on a Mac that is
 * a navigation in the same window. A handler for a link-like element checks
 * this first and, when it is true, calls `preventDefault()` and does nothing
 * more, leaving the gesture to the `contextmenu` handler.
 *
 * @param event - Only `button` and `ctrlKey` are read.
 * @param isMac - The answer of `isMacPlatform`, passed in so callers and tests choose it.
 */
export function isMacContextClick(event: { button: number; ctrlKey: boolean }, isMac: boolean): boolean {
  return isMac && event.button === 0 && event.ctrlKey;
}
