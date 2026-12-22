// SPDX-License-Identifier: MIT
/**
 * The minimized view of comments: a small tag in the margin at the height
 * of each commented line, which a person clicks to see the thread.
 *
 * The tags are a layer and not widgets. A widget sits in the text and
 * would push characters aside, while a layer is a set of absolutely
 * positioned elements drawn over the document in the scroller's own
 * coordinates, which makes "at the line's height, in the margin" two
 * numbers: the line block's top and the right edge of the text column.
 * The editor's layers ignore the pointer, and the stylesheet turns it back
 * on for the tags. A layer's elements are in the editor's scroller and not
 * in its content element, where the editor's own event handlers listen, so
 * the press on a tag is heard on the scroller.
 *
 * What each tag shows comes from `commentTagsFacet`. The layer draws again
 * when that changes, when the document or its layout changes, and when
 * comments are shown or hidden.
 *
 * A tag is built from nodes: its label and title are set as text, and its
 * token is one the scan found in the document, so nothing a document or a
 * host supplies is read as markup.
 */
import { Facet } from "@codemirror/state";
import type { Extension } from "@codemirror/state";
import { ViewPlugin, layer } from "@codemirror/view";
import type { EditorView, LayerMarker, ViewUpdate } from "@codemirror/view";
import { anchorScanField, commentsVisibilityFacet } from "./commentAnchorDecorations.js";
import type { CommentTagInfo } from "./host.js";

export type { CommentTagInfo } from "./host.js";

/** The tag to draw for each comment thread. A thread with no entry gets no tag. */
export const commentTagsFacet = Facet.define<readonly CommentTagInfo[], readonly CommentTagInfo[]>({
  combine: (values) => values[values.length - 1] ?? [],
});

/** How far each further tag on one line is set to the right, and how many a line shows before a "+N" tag. */
const STACK_STEP_PX = 8;
const MAX_STACKED = 3;
const TAG_SIZE_PX = 24;
const MARGIN_GAP_PX = 8;

/** One tag: where it goes and what it shows. */
export class TagMarker implements LayerMarker {
  constructor(
    readonly token: string,
    readonly top: number,
    readonly left: number,
    readonly label: string,
    readonly title: string,
    /** The tag's background. Empty for the "+N" tag, whose colours are the stylesheet's. */
    readonly color: string,
    /** Whether this is the "+N" tag that stands for the threads not shown. */
    readonly more = false,
  ) {}

  eq(other: TagMarker): boolean {
    return (
      other.token === this.token &&
      other.top === this.top &&
      other.left === this.left &&
      other.label === this.label &&
      other.title === this.title &&
      other.color === this.color &&
      other.more === this.more
    );
  }

  draw(): HTMLElement {
    const el = document.createElement("button");
    el.type = "button";
    this.adjust(el);
    return el;
  }

  update(dom: HTMLElement, prev: TagMarker): boolean {
    if (!this.eq(prev)) {
      this.adjust(dom);
    }
    return true;
  }

  private adjust(el: HTMLElement) {
    el.className = this.more ? "cm-comment-tag cm-comment-tag-more" : "cm-comment-tag";
    el.dataset.anchorToken = this.token;
    el.style.top = `${this.top}px`;
    el.style.left = `${this.left}px`;
    // The colour property alone, and by assignment: a value that is not a colour, an image address included, is dropped.
    el.style.backgroundColor = "";
    el.style.backgroundColor = this.color;
    el.textContent = this.label;
    el.title = this.title;
    el.setAttribute("aria-label", this.title);
  }
}

function facetChanged<T>(update: ViewUpdate, facet: Facet<unknown, T>): boolean {
  return update.startState.facet(facet) !== update.state.facet(facet);
}

/** The tags for `view`'s current state and layout. */
export function commentTagMarkers(view: EditorView): TagMarker[] {
  if (view.state.facet(commentsVisibilityFacet) !== "minimized") {
    return [];
  }
  const infos = new Map(view.state.facet(commentTagsFacet).map((info) => [info.token, info]));
  if (infos.size === 0) {
    return [];
  }
  const seen = new Set<string>();
  const anchors = view.state.field(anchorScanField).segments.filter((segment) => {
    if (segment.kind !== "c" || !infos.has(segment.token) || seen.has(segment.token)) {
      return false;
    }
    seen.add(segment.token);
    return true;
  });
  if (anchors.length === 0) {
    return [];
  }
  const scroller = view.scrollDOM.getBoundingClientRect();
  const baseLeft = scroller.left - view.scrollDOM.scrollLeft;
  const baseTop = scroller.top - view.scrollDOM.scrollTop;
  const content = view.contentDOM.getBoundingClientRect();
  const columnRight = content.right - baseLeft + MARGIN_GAP_PX;
  const edge = view.scrollDOM.clientWidth - TAG_SIZE_PX - MARGIN_GAP_PX;
  const left = Math.max(0, Math.min(columnRight, edge));

  const byTop = new Map<number, CommentTagInfo[]>();
  for (const segment of anchors) {
    const info = infos.get(segment.token);
    if (!info) {
      continue;
    }
    const block = view.lineBlockAt(Math.min(segment.start, view.state.doc.length));
    const top = Math.round(block.top + view.documentTop - baseTop);
    const list = byTop.get(top) ?? [];
    list.push(info);
    byTop.set(top, list);
  }
  const tags: TagMarker[] = [];
  for (const [top, list] of byTop) {
    const shown = list.length > MAX_STACKED ? list.slice(0, MAX_STACKED - 1) : list;
    shown.forEach((info, index) => {
      tags.push(new TagMarker(info.token, top, left + index * STACK_STEP_PX, info.label, info.title, info.color));
    });
    const rest = list.slice(shown.length);
    const first = rest[0];
    if (first) {
      const names = rest.map((info) => info.title).join(", ");
      tags.push(new TagMarker(first.token, top, left + (MAX_STACKED - 1) * STACK_STEP_PX, `+${rest.length}`, names, "", true));
    }
  }
  return tags;
}

/**
 * The layer of margin tags and its click handler. `onTagClick` is given
 * the token of the tag, and for a "+N" tag the token of the first thread
 * it stands for.
 */
export function commentTagsLayer(onTagClick: (token: string) => void): Extension {
  return [
    layer({
      above: true,
      class: "cm-comment-tags",
      update: (update) =>
        update.docChanged ||
        update.viewportChanged ||
        update.geometryChanged ||
        update.startState.field(anchorScanField, false) !== update.state.field(anchorScanField, false) ||
        facetChanged(update, commentTagsFacet) ||
        facetChanged(update, commentsVisibilityFacet),
      markers: (view) => commentTagMarkers(view),
    }),
    ViewPlugin.define((view) => {
      const onMouseDown = (event: MouseEvent) => {
        const target = event.target instanceof Element ? event.target.closest(".cm-comment-tag") : null;
        const token = target?.getAttribute("data-anchor-token");
        if (!token) {
          return;
        }
        // Keep the focus where it is: the tag is a button, and a press on a button would take it.
        event.preventDefault();
        onTagClick(token);
      };
      view.scrollDOM.addEventListener("mousedown", onMouseDown);
      return {
        destroy() {
          view.scrollDOM.removeEventListener("mousedown", onMouseDown);
        },
      };
    }),
  ];
}
