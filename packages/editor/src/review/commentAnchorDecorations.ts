// SPDX-License-Identifier: MIT
/**
 * Comment anchors and suggestion segments in the live preview: finding
 * them, hiding their markers, drawing their text, keeping marker pairs
 * whole, and telling the host when a person points at a thread.
 *
 * A marker is an HTML comment in the document, with its guard when it has
 * one (`markers` in `@micadocs/core` says what counts). Each paired marker
 * is replaced by an empty widget, so the text reads as if the marker were
 * not there. When the selection touches a marker it is shown as written,
 * dimmed like any other hidden syntax, so a person can see it and remove
 * it. Three things keep ordinary editing from breaking a pair:
 *
 * - every paired marker is an atomic range: the cursor steps over it, and
 *   Backspace or Delete at its edge takes the whole marker, never one of
 *   its characters;
 * - `markerPairFilter` widens a local deletion that removes or cuts one
 *   marker of a pair so that its partner goes too. The text between them
 *   stays. Deleting one marker deletes its pair;
 * - a marker that has lost its partner anyway, as an edit from elsewhere
 *   can leave it, is drawn as written, so it can be found and removed.
 *
 * Suggest mode runs its own filter ahead of the pair filter and never
 * deletes a marker, so the pair rule only acts on direct edits.
 *
 * `anchorScanField` is the one place the other parts of the review layer
 * read segment positions from. It is scanned again from the whole document
 * on a change that could have added or moved a marker, and left alone for a
 * keystroke that leaves a document without one.
 */
import { Annotation, EditorState, Facet, StateEffect, StateField } from "@codemirror/state";
import type { Extension, Range, RangeSet, Transaction } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, WidgetType } from "@codemirror/view";
import type { DecorationSet, ViewUpdate } from "@codemirror/view";
import { markers, type MarkerFamily, type MarkerScan, type MarkerSegment } from "@micadocs/core";
import { selectionTouches } from "../extensions/selection.js";

/** How much of the comments is shown: nothing, a tag beside each commented line, or everything. */
export type AnchorVisibility = "hidden" | "minimized" | "expanded";

/** The visibility the page chose. With `hidden`, no comment anchor is drawn; suggestions still are. */
export const commentsVisibilityFacet = Facet.define<AnchorVisibility, AnchorVisibility>({
  combine: (values) => values[values.length - 1] ?? "minimized",
});

/**
 * A counter that moves when the answers about whose thread is whose may
 * have changed. The answers themselves come from the options'
 * `isOwnToken`; this facet only tells the decorations and the margin tags
 * to draw again.
 */
export const commentOwnershipFacet = Facet.define<number, number>({
  combine: (values) => values[values.length - 1] ?? 0,
});

/**
 * Marks a transaction that suggest mode and the pair filter must leave
 * alone: accepting or rejecting a suggestion, removing a thread's markers,
 * and any other change to markers the review layer makes itself.
 */
export const suggestBypass = Annotation.define<boolean>();

/** Marks the transaction that writes a new comment's markers. Both filters leave it alone too. */
export const commentAnchorAnnotation = Annotation.define<boolean>();

/** The token of the thread the host is showing, drawn stronger, or null. */
export const setActiveAnchor = StateEffect.define<string | null>();

/** A short flash on every segment of one token, as after a jump to it. Null takes it away. */
export const setAnchorFlash = StateEffect.define<string | null>();

/**
 * The longest a marker can be with its guard, and so how far from a change
 * a marker the change completed can reach: the guard entity, `<!--/mica:`,
 * a kind of two characters, `:`, a token of 32 and `-->`.
 */
export const MARKER_REACH = 7 + 10 + 2 + 1 + 32 + 3;

/**
 * Whether a transaction could have left a marker in a document that had
 * none: whether the text around any of its changes, as it now stands, is
 * spelled like one. Only then is such a document scanned again.
 *
 * The text that was inserted is not enough to go by. One typed character
 * completes a marker whose other characters were already there, and so
 * does a deletion that joins two pieces of one.
 */
function mayHaveMadeMarker(tr: Transaction): boolean {
  let found = false;
  tr.changes.iterChangedRanges((_fromA, _toA, fromB, toB) => {
    found ||= markers.hasMarkerShape(tr.newDoc.sliceString(Math.max(0, fromB - MARKER_REACH), Math.min(tr.newDoc.length, toB + MARKER_REACH)));
  });
  return found;
}

const EMPTY_SCAN: MarkerScan = { segments: [], orphans: [], tokens: [] };

function scanDoc(state: EditorState): MarkerScan {
  const scan = markers.scan(state.doc.toString());
  return scan.segments.length === 0 && scan.orphans.length === 0 ? EMPTY_SCAN : scan;
}

/**
 * Every paired segment and orphan marker in the document, kept current
 * across edits. Offsets are editor positions: a marker never holds a line
 * break, and the editor counts each line break as one position.
 */
export const anchorScanField = StateField.define<MarkerScan>({
  create: scanDoc,
  update(value, tr) {
    if (!tr.docChanged) {
      return value;
    }
    if (value === EMPTY_SCAN && !mayHaveMadeMarker(tr)) {
      return value;
    }
    return scanDoc(tr.state);
  },
});

export const activeAnchorField = StateField.define<string | null>({
  create: () => null,
  update(value, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setActiveAnchor)) {
        return effect.value;
      }
    }
    return value;
  },
});

export const anchorFlashField = StateField.define<string | null>({
  create: () => null,
  update(value, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setAnchorFlash)) {
        return effect.value;
      }
    }
    return value;
  },
});

/** The paired segments of `state`: the field's, or a scan made on the spot when the field is not installed. */
export function anchorSegmentsIn(state: EditorState): readonly MarkerSegment[] {
  return (state.field(anchorScanField, false) ?? markers.scan(state.doc.toString())).segments;
}

/** The first segment that carries `token`, or null. */
export function firstSegmentFor(state: EditorState, token: string): MarkerSegment | null {
  return anchorSegmentsIn(state).find((segment) => segment.token === token) ?? null;
}

/**
 * The innermost segment whose inner text holds `pos`, both ends included,
 * so a cursor just inside either marker counts. `family` limits the answer
 * to comment anchors (`c`) or to suggestions of either kind (`s`).
 */
export function segmentAt(segments: readonly MarkerSegment[], pos: number, family?: MarkerFamily): MarkerSegment | null {
  let best: MarkerSegment | null = null;
  for (const segment of segments) {
    if (family && (segment.kind === "c" ? "c" : "s") !== family) {
      continue;
    }
    if (segment.innerStart <= pos && pos <= segment.innerEnd && (!best || segment.innerStart >= best.innerStart)) {
      best = segment;
    }
  }
  return best;
}

// ── Decorations ──────────────────────────────────────────────────────────────

/** A hidden marker: an empty span, left out of the accessibility tree, so the text around it reads on. */
class MarkerWidget extends WidgetType {
  constructor(private readonly key: string) {
    super();
  }

  toDOM(): HTMLElement {
    const span = document.createElement("span");
    span.className = "cm-anchor-marker";
    span.setAttribute("aria-hidden", "true");
    return span;
  }

  override eq(other: MarkerWidget): boolean {
    return other.key === this.key;
  }

  override ignoreEvent(): boolean {
    return false;
  }
}

/** A comment with nothing between its markers: a thin tick, so there is something to see and to click. */
class PointAnchorWidget extends WidgetType {
  constructor(
    private readonly token: string,
    private readonly active: boolean,
  ) {
    super();
  }

  toDOM(): HTMLElement {
    const span = document.createElement("span");
    span.className = "cm-comment-point" + (this.active ? " cm-comment-anchor-active" : "");
    // A segment's token has matched the format's token pattern, so the value is never free text.
    span.dataset.anchorToken = this.token;
    span.setAttribute("role", "button");
    span.setAttribute("aria-label", "Comment");
    return span;
  }

  override eq(other: PointAnchorWidget): boolean {
    return other.token === this.token && other.active === this.active;
  }

  override ignoreEvent(): boolean {
    return false;
  }
}

const REVEALED_MARKER = Decoration.mark({ class: "cm-live-mark cm-anchor-marker-raw" });

// The range set of one scan's markers, so it is built once for a document state and not on every cursor move.
const atomicRangesByScan = new WeakMap<MarkerScan, RangeSet<Decoration>>();

/** Every paired marker as a range set: the ranges the cursor steps over. */
export function markerAtomicRanges(state: EditorState): RangeSet<Decoration> {
  const scan = state.field(anchorScanField, false);
  if (!scan) {
    return Decoration.none;
  }
  const cached = atomicRangesByScan.get(scan);
  if (cached) {
    return cached;
  }
  const ranges: Range<Decoration>[] = [];
  for (const segment of scan.segments) {
    ranges.push(REVEALED_MARKER.range(segment.start, segment.innerStart));
    ranges.push(REVEALED_MARKER.range(segment.innerEnd, segment.end));
  }
  const set = Decoration.set(ranges, true);
  atomicRangesByScan.set(scan, set);
  return set;
}

interface DecorationOptions {
  /** Whether `token`'s thread is the person's own. Here it only picks a lighter tint for an own suggestion. */
  isOwnToken(token: string): boolean;
}

function segmentClass(segment: MarkerSegment, active: boolean, flash: boolean, own: boolean): string {
  let classes = segment.kind === "c" ? "cm-comment-anchor" : segment.kind === "s+" ? "cm-suggest-ins" : "cm-suggest-del";
  if (segment.kind !== "c" && own) {
    classes += " cm-suggest-own";
  }
  if (active) {
    classes += " cm-comment-anchor-active";
  }
  if (flash) {
    classes += " cm-comment-anchor-flash";
  }
  return classes;
}

function buildDecorations(state: EditorState, options: DecorationOptions): DecorationSet {
  const scan = state.field(anchorScanField);
  if (scan.segments.length === 0 && scan.orphans.length === 0) {
    return Decoration.none;
  }
  const visibility = state.facet(commentsVisibilityFacet);
  const active = state.field(activeAnchorField, false) ?? null;
  const flash = state.field(anchorFlashField, false) ?? null;
  const ranges: Range<Decoration>[] = [];
  const marker = (from: number, to: number, key: string) => {
    if (selectionTouches(state, from, to)) {
      ranges.push(REVEALED_MARKER.range(from, to));
    } else {
      ranges.push(Decoration.replace({ widget: new MarkerWidget(key) }).range(from, to));
    }
  };
  for (const segment of scan.segments) {
    marker(segment.start, segment.innerStart, `${segment.kind}:${segment.token}:open`);
    marker(segment.innerEnd, segment.end, `${segment.kind}:${segment.token}:close`);
    if (segment.kind === "c" && visibility === "hidden") {
      continue;
    }
    const isActive = active === segment.token;
    if (segment.innerStart === segment.innerEnd) {
      if (segment.kind === "c") {
        ranges.push(Decoration.widget({ widget: new PointAnchorWidget(segment.token, isActive), side: 1 }).range(segment.innerStart));
      }
      continue;
    }
    ranges.push(
      Decoration.mark({
        class: segmentClass(segment, isActive, flash === segment.token, options.isOwnToken(segment.token)),
        // The token has matched the format's token pattern, so this attribute never holds document text.
        attributes: { "data-anchor-token": segment.token },
      }).range(segment.innerStart, segment.innerEnd),
    );
  }
  for (const orphan of scan.orphans) {
    ranges.push(REVEALED_MARKER.range(orphan.start, orphan.end));
  }
  return Decoration.set(ranges, true);
}

function facetChanged<T>(update: ViewUpdate, facet: Facet<unknown, T>): boolean {
  return update.startState.facet(facet) !== update.state.facet(facet);
}

function fieldChanged<T>(update: ViewUpdate, field: StateField<T>): boolean {
  return update.startState.field(field, false) !== update.state.field(field, false);
}

// ── The pair filter ──────────────────────────────────────────────────────────

interface Deletion {
  fromA: number;
  toA: number;
}

function deletionsOf(tr: Transaction): Deletion[] {
  const out: Deletion[] = [];
  tr.changes.iterChanges((fromA, toA) => {
    if (toA > fromA) {
      out.push({ fromA, toA });
    }
  });
  return out;
}

function touched(deletions: readonly Deletion[], from: number, to: number): boolean {
  return deletions.some((deletion) => deletion.fromA < to && deletion.toA > from);
}

/**
 * The further deletions that keep marker pairs whole for one local
 * transaction, as ranges in the document the transaction makes. For every
 * segment with exactly one marker touched by the transaction's deletions,
 * that is the other marker and whatever is left of the touched one. Empty
 * when there is nothing to do.
 */
export function pairPreservingChanges(tr: Transaction): { from: number; to: number }[] {
  const scan = tr.startState.field(anchorScanField, false);
  if (!scan || scan.segments.length === 0) {
    return [];
  }
  const deletions = deletionsOf(tr);
  if (deletions.length === 0) {
    return [];
  }
  const extra: { from: number; to: number }[] = [];
  const remainderOf = (from: number, to: number) => {
    const mappedFrom = tr.changes.mapPos(from, 1);
    const mappedTo = tr.changes.mapPos(to, -1);
    if (mappedTo > mappedFrom) {
      extra.push({ from: mappedFrom, to: mappedTo });
    }
  };
  for (const segment of scan.segments) {
    const openTouched = touched(deletions, segment.start, segment.innerStart);
    const closeTouched = touched(deletions, segment.innerEnd, segment.end);
    if (openTouched === closeTouched) {
      continue;
    }
    remainderOf(segment.start, segment.innerStart);
    remainderOf(segment.innerEnd, segment.end);
  }
  return extra.sort((a, b) => a.from - b.from);
}

export interface PairFilterOptions {
  /** Whether a transaction came from somewhere other than this editor's own user. A host that syncs the text says so here; any other passes `() => false`. */
  isRemote(tr: Transaction): boolean;
}

/**
 * Deleting one marker deletes its pair, and the text between them stays.
 * This applies to the person's own edits only. A transaction the host calls
 * remote is applied as it is, undo and redo restore what was there, and the
 * review layer's own changes to markers carry an annotation that passes
 * them through.
 */
export function markerPairFilter(options: PairFilterOptions): Extension {
  return EditorState.transactionFilter.of((tr) => {
    if (
      !tr.docChanged ||
      options.isRemote(tr) ||
      tr.annotation(suggestBypass) ||
      tr.annotation(commentAnchorAnnotation) ||
      tr.isUserEvent("undo") ||
      tr.isUserEvent("redo")
    ) {
      return tr;
    }
    let extra: { from: number; to: number }[];
    try {
      extra = pairPreservingChanges(tr);
    } catch {
      // A throw here would leave the dispatch and lose the person's edit.
      return tr;
    }
    return extra.length ? [tr, { changes: extra, sequential: true }] : tr;
  });
}

// ── Scrolling and the flash ──────────────────────────────────────────────────

/** How long a flash stays. The stylesheet's animation runs for the same time. */
export const ANCHOR_FLASH_DURATION_MS = 1600;

// The timer that will clear each view's flash. A second flash replaces the first one's timer.
const pendingFlashClears = new WeakMap<EditorView, ReturnType<typeof setTimeout>>();

/** Drops a view's flash timer when the view is destroyed, so no timer waits to update an editor that is gone. */
const flashTimerCleanup = ViewPlugin.define((view) => ({
  destroy() {
    clearTimeout(pendingFlashClears.get(view));
    pendingFlashClears.delete(view);
  },
}));

/** Flash every segment of `token` for `ANCHOR_FLASH_DURATION_MS`. Nothing happens in an editor that does not draw anchors. */
export function flashAnchor(view: EditorView, token: string): void {
  if (view.state.field(anchorFlashField, false) === undefined) {
    return;
  }
  clearTimeout(pendingFlashClears.get(view));
  view.dispatch({ effects: setAnchorFlash.of(token) });
  pendingFlashClears.set(
    view,
    setTimeout(() => {
      pendingFlashClears.delete(view);
      view.dispatch({ effects: setAnchorFlash.of(null) });
    }, ANCHOR_FLASH_DURATION_MS),
  );
}

/**
 * Put the cursor at the start of `token`'s first segment, scroll it into
 * view, mark the thread active and flash it. False when the token is not
 * in the document, as when a link to a thread has outlived its markers.
 */
export function scrollToAnchor(view: EditorView, token: string): boolean {
  const segment = firstSegmentFor(view.state, token);
  if (!segment) {
    return false;
  }
  // A cursor and not a selection: a selection would touch the markers and show them as written.
  view.dispatch({
    selection: { anchor: segment.innerStart },
    effects: [EditorView.scrollIntoView(segment.innerStart, { y: "center" }), setActiveAnchor.of(token)],
  });
  flashAnchor(view, token);
  return true;
}

// ── The extension ────────────────────────────────────────────────────────────

export interface CommentAnchorOptions extends DecorationOptions, PairFilterOptions {
  /**
   * A thread was pointed at in the document: a click on a comment anchor,
   * whoever wrote it (`anchor`), or the cursor entering a suggestion that
   * is not the person's own (`suggestion`).
   */
  onActivate(token: string, from: "anchor" | "suggestion"): void;
}

/**
 * Everything an editor installs for comment anchors and suggestion
 * segments: what is drawn, and the marker pair filter. It belongs with the
 * Markdown-only extensions, because a marker is Markdown's HTML comment and
 * a plain text file has none.
 */
export function commentAnchorDecorationsExtension(options: CommentAnchorOptions): Extension {
  return [commentAnchorDisplayExtension(options), markerPairFilter(options)];
}

/**
 * The display half alone: the scan, hidden markers, atomic ranges, the
 * marks on anchored and suggested text, the cursor watcher and clicks, with
 * no transaction filter. An editor nested in another one, such as the
 * editor of one table cell, installs this when its edits are passed on to
 * the outer editor: the outer editor's filters act on them there, and a
 * second set of filters would apply the rules twice.
 */
export function commentAnchorDisplayExtension(options: Omit<CommentAnchorOptions, "isRemote">): Extension {
  const decorations = ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;

      constructor(view: EditorView) {
        this.decorations = buildDecorations(view.state, options);
      }

      update(update: ViewUpdate) {
        if (
          update.docChanged ||
          update.selectionSet ||
          fieldChanged(update, anchorScanField) ||
          fieldChanged(update, activeAnchorField) ||
          fieldChanged(update, anchorFlashField) ||
          facetChanged(update, commentsVisibilityFacet) ||
          facetChanged(update, commentOwnershipFacet)
        ) {
          this.decorations = buildDecorations(update.state, options);
        }
      }
    },
    { decorations: (plugin) => plugin.decorations },
  );

  // The suggestion each view's cursor was last reported inside, so holding
  // an arrow key through one does not report it at every step.
  const lastEntered = new WeakMap<EditorView, string | null>();
  const caretWatcher = EditorView.updateListener.of((update) => {
    if (!update.selectionSet) {
      return;
    }
    const main = update.state.selection.main;
    if (!main.empty) {
      return;
    }
    const token = segmentAt(update.state.field(anchorScanField).segments, main.head, "s")?.token ?? null;
    if (token === (lastEntered.get(update.view) ?? null)) {
      return;
    }
    lastEntered.set(update.view, token);
    if (token && !options.isOwnToken(token)) {
      options.onActivate(token, "suggestion");
    }
  });

  const clicks = EditorView.domEventHandlers({
    mousedown(event) {
      const target = event.target instanceof Element ? event.target : null;
      const anchor = target?.closest(".cm-comment-anchor, .cm-comment-point");
      const token = anchor?.getAttribute("data-anchor-token");
      if (token) {
        options.onActivate(token, "anchor");
      }
      return false;
    },
  });

  return [
    anchorScanField,
    activeAnchorField,
    anchorFlashField,
    flashTimerCleanup,
    EditorView.atomicRanges.of((view) => markerAtomicRanges(view.state)),
    decorations,
    caretWatcher,
    clicks,
  ];
}
