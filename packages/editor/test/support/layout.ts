// SPDX-License-Identifier: MIT
/**
 * The test DOM has no layout, and its text ranges lack the two methods an
 * editor view measures with. Importing this file gives ranges both, each
 * answering "no size", so a view that measures itself does not throw.
 */
const empty = { x: 0, y: 0, left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON: () => ({}) } as DOMRect;

if (typeof Range !== "undefined") {
  Range.prototype.getClientRects ??= function getClientRects(): DOMRectList {
    const rects: DOMRect[] = [];
    return Object.assign(rects, { item: (index: number) => rects[index] ?? null }) as unknown as DOMRectList;
  };
  Range.prototype.getBoundingClientRect ??= function getBoundingClientRect(): DOMRect {
    return empty;
  };
}
