// SPDX-License-Identifier: MIT
/**
 * The live preview: Markdown syntax is styled and its markers (`**`, `#`,
 * `[](url)`, backticks) are hidden, and they come back whenever the
 * selection is on the piece of syntax they belong to. The line being edited
 * shows its raw characters, and every other line reads like the rendered
 * document.
 *
 * Nothing here changes the document, except the task checkbox, which flips
 * the one character between its brackets when clicked.
 *
 * Everything that depends on the application comes through the host: where
 * a link to another document leads, where an image loads from, the address
 * section links are built on, and how a link is opened.
 */
import { syntaxTree } from "@codemirror/language";
import { StateEffect, type EditorState, type Extension, type Range } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import type { SyntaxNode, SyntaxNodeRef } from "@lezer/common";
import type { LinkResolution } from "@micadocs/core";
import { ALERT_ICONS, ALERT_LABELS, LINK_TITLES, alertMarkerOf, bareDestination, isHostIdLink, safeFragment, wikiLinkLabel, type AlertType } from "@micadocs/render";
import { isMacContextClick, isMacPlatform } from "../helpers/clickGesture.js";
import { createCodeCopyButton } from "../helpers/codeBlockCopy.js";
import { resolveDocFragment, sectionAtPos, sectionUrl } from "../helpers/docSections.js";
import { imageAddress, imageDestination, inlineLinkRef, isRelativeImagePath, linkAnswer, wikiLinkRef } from "../helpers/hostLookups.js";
import { wrapImageForZoom } from "../helpers/imageZoom.js";
import { ownPreviewWidget, previewElementAt } from "../helpers/previewTarget.js";
import { safeNavigationUrl } from "../helpers/safeNavigation.js";
import type { EditorHost } from "../host.js";
import { iconsOf } from "../icons.js";
import { flashRange } from "./flash.js";
import { selectionTouches } from "./selection.js";
import { isWidgetTable, printedTablesFacet, tableStateField } from "./tableState.js";

const HIDE = Decoration.replace({});
const REVEALED_MARK = Decoration.mark({ class: "cm-live-mark" });

const HEADING_LEVELS: Record<string, number> = {
  ATXHeading1: 1,
  ATXHeading2: 2,
  ATXHeading3: 3,
  ATXHeading4: 4,
  ATXHeading5: 5,
  ATXHeading6: 6,
};

const SVG_NS = "http://www.w3.org/2000/svg";

/** A small icon from path data. The data only ever becomes a path's `d` attribute. */
function iconSvg(path: string, size: number): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("aria-hidden", "true");
  const shape = document.createElementNS(SVG_NS, "path");
  shape.setAttribute("fill", "currentColor");
  shape.setAttribute("d", path);
  svg.appendChild(shape);
  return svg;
}

/** The address section links are built on, or null when the host gives none. */
function documentUrlOf(host: Pick<EditorHost, "documentUrl">): string | null {
  const url = host.documentUrl?.();
  return typeof url === "string" && url !== "" ? url : null;
}

/** What one pass over the document needs to know besides the state. */
interface Pass {
  host: EditorHost;
  state: EditorState;
  out: Range<Decoration>[];
  /** Whether headings and code blocks get a "copy link" button. */
  linkable: boolean;
}

function addHeading(pass: Pass, ref: SyntaxNodeRef, level: number): void {
  const { state, out } = pass;
  const node = ref.node;
  const line = state.doc.lineAt(node.from);
  out.push(Decoration.line({ class: `cm-live-h${level}` }).range(line.from));
  // "Copy link to this section". The stylesheet shows it while the pointer is over the heading's line.
  if (pass.linkable) {
    out.push(Decoration.widget({ widget: new SectionLinkWidget(pass.host, "heading"), side: 1 }).range(line.to));
  }

  const mark = node.getChild("HeaderMark");
  if (!mark) {
    return;
  }
  if (selectionTouches(state, node.from, node.to)) {
    out.push(REVEALED_MARK.range(mark.from, mark.to));
    return;
  }
  let hideTo = mark.to;
  if (state.doc.sliceString(mark.to, mark.to + 1) === " ") {
    hideTo += 1;
  }
  out.push(HIDE.range(mark.from, hideTo));
}

function addMarkedSpan(pass: Pass, ref: SyntaxNodeRef, markName: string, spanClass: string): void {
  const { state, out } = pass;
  const node = ref.node;
  const marks = node.getChildren(markName);
  if (marks.length < 2) {
    return;
  }
  const active = selectionTouches(state, node.from, node.to);
  out.push(Decoration.mark({ class: spanClass }).range(node.from, node.to));
  for (const mark of marks) {
    out.push((active ? REVEALED_MARK : HIDE).range(mark.from, mark.to));
  }
}

/**
 * Which events a document chip lets through to the editor's own handlers.
 *
 * A widget swallows every event that leaves its elements unless it says
 * otherwise, and then the handlers that open a chip on mousedown and show
 * the context menu on a right-click would never run for one. Only the two
 * event types those handlers listen for are let through.
 */
export function docChipIgnoresEventType(eventType: string): boolean {
  return eventType !== "mousedown" && eventType !== "contextmenu";
}

/**
 * A widget of the live preview. The element it draws is recorded as the
 * preview's own, so that a press inside it is told from a press inside a
 * widget some other code drew: see `previewElementAt`.
 */
abstract class PreviewWidget extends WidgetType {
  protected abstract draw(view: EditorView): HTMLElement;

  toDOM(view: EditorView): HTMLElement {
    return ownPreviewWidget(this.draw(view));
  }
}

/** Where each chip leads: the id and fragment its widget was made with. Only a chip drawn here is in it. */
const chipTargets = new WeakMap<Element, { docId: string; fragment: string | null }>();

/**
 * A link to another document of the folder, drawn as a chip in place of the
 * whole link: a small sheet, then the link's label.
 *
 * The chip's target, an id and a fragment if it has one, is kept for
 * `docLinkClickHandler` beside the element, not read back from it. Both come
 * from the host's answer, never from the document's text, and the label is
 * set as text. The `data-doc-id` and `data-doc-fragment` attributes say the
 * same for a style sheet or a test; no handler acts on them.
 */
class DocLinkChipWidget extends PreviewWidget {
  constructor(
    private readonly host: Pick<EditorHost, "icons">,
    private readonly label: string,
    private readonly docId: string,
    /** The section to open the target at, already checked, or null for its top. */
    private readonly fragment: string | null,
    /** The host found no such section in the target: the chip opens the document's top, and says so. */
    private readonly sectionUnknown: boolean,
  ) {
    super();
  }

  protected draw(): HTMLElement {
    const span = document.createElement("span");
    span.className = this.sectionUnknown ? "cm-live-link cm-doc-chip cm-section-unknown" : "cm-live-link cm-doc-chip";
    if (this.sectionUnknown) {
      span.title = LINK_TITLES.sectionUnknown;
    }
    span.dataset.docId = this.docId;
    if (this.fragment !== null) {
      span.dataset.docFragment = this.fragment;
    }

    const icon = document.createElement("span");
    icon.className = "cm-doc-chip-icon";
    icon.appendChild(iconSvg(iconsOf(this.host).document, 13));

    const label = document.createElement("span");
    label.className = "cm-doc-chip-label";
    label.textContent = this.label;

    span.append(icon, label);
    chipTargets.set(span, { docId: this.docId, fragment: this.fragment });
    return span;
  }

  override eq(other: DocLinkChipWidget): boolean {
    return (
      other.label === this.label &&
      other.docId === this.docId &&
      other.fragment === this.fragment &&
      other.sectionUnknown === this.sectionUnknown &&
      other.host === this.host
    );
  }

  override ignoreEvent(event: Event): boolean {
    return docChipIgnoresEventType(event.type);
  }
}

/** The chip for an answer that names a document, or null when the answer names none. */
function chipFor(host: EditorHost, answer: LinkResolution, label: string): DocLinkChipWidget | null {
  if ((answer.status !== "resolved" && answer.status !== "section_unknown") || typeof answer.docId !== "string" || answer.docId === "") {
    return null;
  }
  const unknown = answer.status === "section_unknown";
  return new DocLinkChipWidget(host, label, answer.docId, unknown ? null : safeFragment(answer.fragment), unknown);
}

/**
 * The mark a link carries when it cannot be followed: muted, with a fixed
 * title. Null for an answer that is not one of the unresolved kinds.
 */
function unresolvedMarkFor(answer: LinkResolution): Decoration | null {
  const status = answer.status;
  return status === "broken" || status === "ambiguous" || status === "outside" ? unresolvedMark(LINK_TITLES[status]) : null;
}

/** `title` is always one of the package's own fixed sentences, never text from the document. */
function unresolvedMark(title: string): Decoration {
  return Decoration.mark({ class: "cm-link-unresolved", attributes: { title } });
}

/**
 * A `[[Name]]` the host answered for, drawn over its outer brackets too: a
 * document chip, or the raw text marked as unresolved. Returns true when it
 * dealt with the node. False leaves the node to the ordinary rules of
 * `addLink`, which is what happens to a wiki link with no answer.
 */
function addWikiLink(pass: Pass, node: SyntaxNode): boolean {
  const { host, state, out } = pass;
  if (!host.links) {
    return false;
  }
  const link = wikiLinkRef(state, node);
  const answer = link ? linkAnswer(host, link) : undefined;
  if (!link || answer === undefined) {
    return false;
  }
  const chip = chipFor(host, answer, wikiLinkLabel(link.raw));
  const mark = chip ? null : unresolvedMarkFor(answer);
  if (!chip && !mark) {
    return false;
  }
  const from = node.from - 1;
  const to = node.to + 1;
  if (selectionTouches(state, from, to)) {
    return true;
  }
  out.push(chip ? Decoration.replace({ widget: chip }).range(from, to) : mark!.range(from, to));
  return true;
}

function addLink(pass: Pass, ref: SyntaxNodeRef): void {
  const { host, state, out } = pass;
  const node = ref.node;
  const marks = node.getChildren("LinkMark");
  const urlNode = node.getChild("URL");
  if (marks.length < 2) {
    return;
  }
  if (!urlNode && addWikiLink(pass, node)) {
    return;
  }
  if (selectionTouches(state, node.from, node.to)) {
    return;
  }
  const openMark = marks[0];
  const closeBracket = marks[1];
  // A link with no label (`[](url)`) has nothing to show in place of its source, so it stays as written.
  if (!openMark || !closeBracket || closeBracket.from <= openMark.to) {
    return;
  }
  // The destination without the angle brackets it may be written in, as the renderer reads it.
  const href = urlNode ? bareDestination(state.doc.sliceString(urlNode.from, urlNode.to)) : "";
  /** Show the label under `mark` and hide the brackets and the destination. */
  const markLabel = (mark: Decoration): void => {
    out.push(mark.range(openMark.to, closeBracket.from));
    out.push(HIDE.range(openMark.from, openMark.to));
    out.push(HIDE.range(closeBracket.from, node.to));
  };

  if (href && isHostIdLink(href)) {
    // A link by an application's own document id. Only the application
    // that wrote it can follow it, so here it is text with a fixed title.
    markLabel(unresolvedMark(LINK_TITLES.needsHost));
    return;
  }

  // A relative path the host answered for: a chip that opens by the
  // answer's id alone, or the label marked as unresolved. A web address or
  // a section of this document is plainly neither, and is not looked at.
  const link = href && host.links && !/^https?:/i.test(href) && !href.startsWith("#") ? inlineLinkRef(state, node) : null;
  const answer = link && link.kind === "path" ? linkAnswer(host, link) : undefined;
  if (answer !== undefined) {
    const chip = chipFor(host, answer, state.doc.sliceString(openMark.to, closeBracket.from));
    if (chip) {
      out.push(Decoration.replace({ widget: chip }).range(node.from, node.to));
      return;
    }
    const mark = unresolvedMarkFor(answer);
    if (mark) {
      markLabel(mark);
      return;
    }
  }

  markLabel(
    Decoration.mark({
      class: "cm-live-link",
      attributes: href ? { "data-href": href, title: href } : {},
    }),
  );
}

/**
 * Ask for line heights to be read again once `img` has its real size, or
 * has failed to load, so that moving up and down never steps by the height
 * the line had while the image was empty.
 *
 * A request to measure is not enough by itself. The editor reads line
 * heights again only after it redraws content or when the content element's
 * height changes, and in a document shorter than the editor that element is
 * already stretched to the full height, so an image that loads changes
 * neither. The editor has a flag it sets for itself when web fonts finish
 * loading, and there is no public way to say the same thing. The flag is
 * looked for before it is set, so a version of the editor without it falls
 * back to the plain request.
 */
export function remeasureWhenLoaded(view: EditorView, img: HTMLImageElement): void {
  const remeasure = (): void => {
    const viewState = (view as unknown as { viewState?: { mustMeasureContent?: unknown } }).viewState;
    if (viewState && "mustMeasureContent" in viewState) {
      viewState.mustMeasureContent = true;
    }
    view.requestMeasure();
  };
  img.addEventListener("load", remeasure);
  img.addEventListener("error", remeasure);
}

/**
 * An image, shown from the address the host answered with. The address has
 * passed the check of what may reach an image's `src` before it gets here.
 */
class ImageWidget extends PreviewWidget {
  constructor(
    private readonly host: Pick<EditorHost, "icons" | "zoomImage">,
    private readonly alt: string,
    private readonly src: string,
  ) {
    super();
  }

  protected draw(view: EditorView): HTMLElement {
    const img = document.createElement("img");
    img.className = "cm-live-image";
    img.alt = this.alt;
    // The page's address is not sent to wherever the image is served from.
    img.referrerPolicy = "no-referrer";
    remeasureWhenLoaded(view, img);
    img.src = this.src;
    const host = this.host;
    // The host's zoom is looked up at click time, so a host may add or replace it later.
    return host.zoomImage ? wrapImageForZoom(host, img, "cm-image-zoom", (image) => host.zoomImage?.(image)) : img;
  }

  override eq(other: ImageWidget): boolean {
    return other.alt === this.alt && other.src === this.src && other.host === this.host && !!other.host.zoomImage === !!this.host.zoomImage;
  }
}

/** The alt text of an image the host has no address for, in place of the image. */
class ImageAltWidget extends PreviewWidget {
  constructor(private readonly alt: string) {
    super();
  }

  protected draw(): HTMLElement {
    const span = document.createElement("span");
    span.className = "cm-live-image-alt";
    span.textContent = this.alt;
    return span;
  }

  override eq(other: ImageAltWidget): boolean {
    return other.alt === this.alt;
  }

  /** A click reaches the editor, which puts the cursor there and so shows the source. */
  override ignoreEvent(): boolean {
    return false;
  }
}

/**
 * `![alt](src)`. Only an image at a path relative to the document is ever
 * drawn, and only when the host has a lookup for images: it is shown from
 * the host's address, or as its alt text when the host has none. Any other
 * image, and every image without such a host, is left as the text it is, so
 * the editor never loads anything from an address an author wrote.
 */
function addImage(pass: Pass, ref: SyntaxNodeRef): void {
  const { host, state, out } = pass;
  if (!host.images) {
    return;
  }
  const node = ref.node;
  if (selectionTouches(state, node.from, node.to)) {
    return;
  }
  const urlNode = node.getChild("URL");
  if (!urlNode) {
    return;
  }
  const src = imageDestination(state.doc.sliceString(urlNode.from, urlNode.to));
  if (!isRelativeImagePath(src)) {
    return;
  }
  const marks = node.getChildren("LinkMark");
  const alt = marks.length >= 2 ? state.doc.sliceString(marks[0]!.to, marks[1]!.from) : "";
  const address = imageAddress(host, src);
  if (address !== null) {
    out.push(Decoration.replace({ widget: new ImageWidget(host, alt, address) }).range(node.from, node.to));
  } else if (alt.trim() !== "") {
    out.push(Decoration.replace({ widget: new ImageAltWidget(alt) }).range(node.from, node.to));
  }
}

/**
 * A bare address: `https://…`, `www.…`, an email address the parser links,
 * or the address inside `<https://…>`. Unlike `[text](url)` it has no
 * separate label to keep and target to hide, because the visible text is
 * both. So the whole node is marked and nothing is hidden. The angle
 * brackets of the second form are outside the node and stay as they are.
 */
function addBareUrl(pass: Pass, ref: SyntaxNodeRef): void {
  const href = pass.state.doc.sliceString(ref.from, ref.to);
  pass.out.push(
    Decoration.mark({
      class: "cm-live-link",
      attributes: { "data-href": href, title: href },
    }).range(ref.from, ref.to),
  );
}

const FOOTNOTE_REF_MARK = Decoration.mark({ class: "cm-live-footnote-ref" });
const FOOTNOTE_LABEL_MARK = Decoration.mark({ class: "cm-live-footnote-label" });

/**
 * The icon and title drawn in place of a callout's `[!TYPE]` line. Both are
 * picked by the type, which is one of a closed set. Nothing from the
 * document reaches the element.
 */
class CalloutHeaderWidget extends PreviewWidget {
  constructor(private readonly type: AlertType) {
    super();
  }

  protected draw(): HTMLElement {
    const span = document.createElement("span");
    span.className = "cm-live-callout-header";
    const icon = document.createElement("span");
    icon.className = "cm-live-callout-icon";
    icon.appendChild(iconSvg(ALERT_ICONS[this.type], 16));
    const label = document.createElement("span");
    label.textContent = ALERT_LABELS[this.type];
    span.append(icon, label);
    return span;
  }

  override eq(other: CalloutHeaderWidget): boolean {
    return other.type === this.type;
  }
}

function collectDescendants(node: SyntaxNode, type: string): SyntaxNode[] {
  const results: SyntaxNode[] = [];
  node.cursor().iterate((nodeRef) => {
    if (nodeRef.type.name === type) {
      results.push(nodeRef.node);
    }
  });
  return results;
}

/**
 * A block quote, and a callout: a quote whose first line is exactly
 * `[!NOTE]`, `[!TIP]`, `[!IMPORTANT]`, `[!WARNING]` or `[!CAUTION]`. A
 * callout's lines take the class `cm-live-callout-<type>`, and its marker
 * line is replaced by the type's icon and title until the cursor is on that
 * line. Anything else, such as an unknown type or a title after the marker,
 * is a plain quote, as it is wherever the document is rendered.
 */
function addBlockquote(pass: Pass, ref: SyntaxNodeRef): void {
  const { state, out } = pass;
  const node = ref.node;
  const { doc } = state;
  const startLine = doc.lineAt(node.from).number;
  const endLine = doc.lineAt(Math.max(node.from, node.to - 1)).number;
  const marker = alertMarkerOf(node, (from, to) => doc.sliceString(from, to));

  for (let n = startLine; n <= endLine; n++) {
    const classes = marker ? `cm-live-quote cm-live-callout cm-live-callout-${marker.type}` : "cm-live-quote";
    out.push(Decoration.line({ class: classes }).range(doc.line(n).from));
  }
  for (const mark of collectDescendants(node, "QuoteMark")) {
    const markLine = doc.lineAt(mark.from);
    if (selectionTouches(state, markLine.from, markLine.to)) {
      out.push(REVEALED_MARK.range(mark.from, mark.to));
    } else {
      let hideTo = mark.to;
      if (doc.sliceString(mark.to, mark.to + 1) === " ") {
        hideTo += 1;
      }
      out.push(HIDE.range(mark.from, hideTo));
    }
  }

  if (marker) {
    if (selectionTouches(state, marker.from, marker.to)) {
      out.push(REVEALED_MARK.range(marker.from, marker.to));
    } else {
      out.push(Decoration.replace({ widget: new CalloutHeaderWidget(marker.type) }).range(marker.from, marker.to));
    }
  }
}

function addListItem(pass: Pass, ref: SyntaxNodeRef): void {
  const { state, out } = pass;
  const node = ref.node;
  // The task marker is not a direct child of the list item. It sits one level down, under a `Task` node.
  const task = node.getChild("Task")?.getChild("TaskMarker");
  const bullet = node.getChild("ListMark");
  if (bullet) {
    const isBulletList = node.parent?.name === "BulletList";
    const line = state.doc.lineAt(bullet.from);
    const touched = selectionTouches(state, line.from, line.to);
    if (task && !touched) {
      // A task item shows its checkbox and nothing else: a bullet beside the box would say the same thing twice.
      out.push(HIDE.range(bullet.from, bullet.to));
    } else if (isBulletList && !touched) {
      out.push(Decoration.replace({ widget: new BulletWidget() }).range(bullet.from, bullet.to));
    } else {
      out.push(Decoration.mark({ class: "cm-live-list-mark" }).range(bullet.from, bullet.to));
    }
  }
  if (task) {
    const line = state.doc.lineAt(task.from);
    if (selectionTouches(state, line.from, line.to)) {
      out.push(Decoration.mark({ class: "cm-live-task-mark" }).range(task.from, task.to));
    } else {
      const checked = /x/i.test(state.doc.sliceString(task.from, task.to));
      out.push(Decoration.replace({ widget: new TaskCheckboxWidget(checked, task.from, task.to) }).range(task.from, task.to));
    }
  }
}

function addFencedCode(pass: Pass, ref: SyntaxNodeRef): void {
  const { state, out } = pass;
  const node = ref.node;
  const { doc } = state;
  const startLine = doc.lineAt(node.from).number;
  const endLine = doc.lineAt(Math.max(node.from, node.to - 1)).number;
  for (let n = startLine; n <= endLine; n++) {
    out.push(Decoration.line({ class: "cm-live-codeblock" }).range(doc.line(n).from));
  }
  for (const mark of node.getChildren("CodeMark")) {
    out.push(Decoration.mark({ class: "cm-live-codeblock-mark" }).range(mark.from, mark.to));
  }
  const info = node.getChild("CodeInfo");
  if (info) {
    out.push(Decoration.mark({ class: "cm-live-codeblock-lang" }).range(info.from, info.to));
  }
  // The copy button sits at the end of the opening fence's line, and the
  // stylesheet puts it in the block's top right corner. A block with no
  // code yet gets none, since there would be nothing to copy.
  if (fencedCodeText(state, node)) {
    out.push(Decoration.widget({ widget: new CodeCopyWidget(pass.host), side: 1 }).range(doc.line(startLine).to));
    // Its "copy link" button beside it, which the stylesheet places one slot to the left.
    if (pass.linkable) {
      out.push(Decoration.widget({ widget: new SectionLinkWidget(pass.host, "code"), side: 2 }).range(doc.line(startLine).to));
    }
  }
}

/** A fenced block's code, without its fences and info string. Empty when the block has no code yet. */
function fencedCodeText(state: EditorState, node: SyntaxNode): string {
  const text = node.getChild("CodeText");
  return text ? state.doc.sliceString(text.from, text.to) : "";
}

/**
 * The code of the fenced block that holds `pos`, or null when `pos` is not
 * in one. The copy button uses this at click time to read its own block.
 */
export function fencedCodeTextAt(state: EditorState, pos: number): string | null {
  let node: SyntaxNode | null = syntaxTree(state).resolveInner(pos, -1);
  while (node && node.name !== "FencedCode") {
    node = node.parent;
  }
  return node ? fencedCodeText(state, node) : null;
}

/**
 * A code block's "copy all" button.
 *
 * The widget holds neither the code nor the block's position, and any two
 * of them for one host are equal. The decorations are built again on every
 * keystroke, selection change and scroll; a widget that carried the text or
 * a position would compare unequal each time and be drawn again, and a
 * confirmation showing on the button would vanish as soon as anyone typed.
 * So at click time the button asks the view where it sits and reads the
 * block from the syntax tree.
 */
class CodeCopyWidget extends PreviewWidget {
  constructor(private readonly host: Pick<EditorHost, "writeClipboard" | "icons">) {
    super();
  }

  protected draw(view: EditorView): HTMLElement {
    return createCodeCopyButton(this.host, "cm-code-copy", (button) => fencedCodeTextAt(view.state, view.posAtDOM(button)));
  }

  override eq(other: CodeCopyWidget): boolean {
    return other.host === this.host;
  }
}

/**
 * A "copy link" button for the heading or code block it sits in. The link
 * opens this document at that section. Like the copy button it holds no
 * position: it works out its section from where it sits when it is clicked,
 * so typing never redraws it in the middle of a confirmation. The link is
 * built only then, and goes only to the clipboard.
 */
class SectionLinkWidget extends PreviewWidget {
  constructor(
    private readonly host: Pick<EditorHost, "writeClipboard" | "icons" | "documentUrl">,
    private readonly kind: "heading" | "code",
  ) {
    super();
  }

  protected draw(view: EditorView): HTMLElement {
    const prefix = this.kind === "heading" ? "cm-heading-link" : "cm-code-copy";
    return createCodeCopyButton(
      this.host,
      prefix,
      (button) => sectionLinkAt(this.host, view.state, view.posAtDOM(button), this.kind),
      this.kind === "heading" ? "section-link" : "code-link",
    );
  }

  override eq(other: SectionLinkWidget): boolean {
    return other.kind === this.kind && other.host === this.host;
  }
}

/**
 * The link to the heading or code block at `pos`: the document's address
 * from the host, with the section's fragment. Null outside a section of
 * that kind, when the host gives no address, and for a heading with nothing
 * to slug, which has no fragment a link could name.
 */
export function sectionLinkAt(host: Pick<EditorHost, "documentUrl">, state: EditorState, pos: number, kind: "heading" | "code"): string | null {
  const documentUrl = documentUrlOf(host);
  if (documentUrl === null) {
    return null;
  }
  const section = sectionAtPos(state.doc.toString(), pos, kind);
  return section && section.fragment ? sectionUrl(documentUrl, section.fragment) : null;
}

class BulletWidget extends PreviewWidget {
  protected draw(): HTMLElement {
    const span = document.createElement("span");
    span.className = "cm-live-bullet";
    span.textContent = "•";
    return span;
  }

  override eq(): boolean {
    return true;
  }
}

class HorizontalRuleWidget extends PreviewWidget {
  protected draw(): HTMLElement {
    const div = document.createElement("div");
    div.className = "cm-live-hr";
    return div;
  }

  override eq(): boolean {
    return true;
  }
}

function addHorizontalRule(pass: Pass, ref: SyntaxNodeRef): void {
  if (selectionTouches(pass.state, ref.from, ref.to)) {
    return;
  }
  pass.out.push(Decoration.replace({ widget: new HorizontalRuleWidget() }).range(ref.from, ref.to));
}

/**
 * The checkbox of a task item (`- [ ]`, `- [x]`): a real checkbox, and a
 * click on it changes the one character between the brackets in the
 * document, unless the editor is read-only. It is shown only while its line
 * is not being edited, like every other piece of hidden syntax here. A
 * table's cell editor draws the same widget for a box at the start of a
 * cell.
 */
export class TaskCheckboxWidget extends PreviewWidget {
  constructor(
    private readonly checked: boolean,
    private readonly from: number,
    private readonly to: number,
  ) {
    super();
  }

  protected draw(view: EditorView): HTMLElement {
    const input = document.createElement("input");
    input.type = "checkbox";
    input.className = "cm-live-task-checkbox";
    input.checked = this.checked;
    input.addEventListener("click", (event) => {
      event.preventDefault();
      // Asked at click time: the editor may have become read-only since the box was drawn.
      if (view.state.readOnly) {
        return;
      }
      view.dispatch({ changes: { from: this.from + 1, to: this.to - 1, insert: this.checked ? " " : "x" } });
    });
    return input;
  }

  override eq(other: TaskCheckboxWidget): boolean {
    return other.checked === this.checked && other.from === this.from && other.to === this.to;
  }
}

/**
 * A table. One that is drawn as a table (by a block widget, from
 * `tableStateField`) gets nothing here, since the widget covers its lines.
 * Every other table is styled as the pipe text it is: with no table widget
 * installed, with the preference off, switched to raw text by hand, partly
 * selected, crossed by a marker pair, or nested in a list or a quote.
 */
function addTable(pass: Pass, ref: SyntaxNodeRef): void {
  if (isWidgetTable(pass.state, ref.node.from)) {
    return;
  }
  addRawTable(pass, ref);
}

/**
 * A table's source in a monospace font, so that its columns line up the way
 * they were typed, with the header row bold. The raw text stays in view, as
 * a fenced code block's does.
 */
function addRawTable(pass: Pass, ref: SyntaxNodeRef): void {
  const { state, out } = pass;
  const node = ref.node;
  const { doc } = state;
  const startLine = doc.lineAt(node.from).number;
  const endLine = doc.lineAt(Math.max(node.from, node.to - 1)).number;
  for (let n = startLine; n <= endLine; n++) {
    out.push(Decoration.line({ class: "cm-live-table" }).range(doc.line(n).from));
  }
  const header = node.getChild("TableHeader");
  if (header) {
    out.push(Decoration.mark({ class: "cm-live-table-header" }).range(header.from, header.to));
  }
  for (const delimiter of node.getChildren("TableDelimiter")) {
    out.push(Decoration.mark({ class: "cm-live-table-delimiter" }).range(delimiter.from, delimiter.to));
  }
}

/**
 * The live preview's decorations over `ranges` of the document. A plain
 * function of the host and the state, so it can be tested without a view.
 */
export function computeLiveDecorations(host: EditorHost, state: EditorState, ranges: readonly { from: number; to: number }[]): DecorationSet {
  const out: Range<Decoration>[] = [];
  const pass: Pass = { host, state, out, linkable: documentUrlOf(host) !== null };

  for (const { from, to } of ranges) {
    syntaxTree(state).iterate({
      from,
      to,
      enter(node: SyntaxNodeRef) {
        const level = HEADING_LEVELS[node.name];
        if (level) {
          addHeading(pass, node, level);
          return;
        }
        switch (node.name) {
          case "StrongEmphasis":
            addMarkedSpan(pass, node, "EmphasisMark", "cm-live-strong");
            break;
          case "Emphasis":
            addMarkedSpan(pass, node, "EmphasisMark", "cm-live-em");
            break;
          case "Strikethrough":
            addMarkedSpan(pass, node, "StrikethroughMark", "cm-live-strike");
            break;
          case "InlineCode":
            addMarkedSpan(pass, node, "CodeMark", "cm-live-code");
            break;
          case "Link":
            addLink(pass, node);
            break;
          case "Image":
            addImage(pass, node);
            break;
          case "URL": {
            // The destination of a link or an image is the half of the
            // syntax that gets hidden, and those two cases deal with it.
            // The address inside `<https://…>` is different: it is the
            // visible text as well, so it is treated like a bare address.
            const parentName = node.node.parent?.name;
            if (parentName !== "Link" && parentName !== "Image") {
              addBareUrl(pass, node);
            }
            break;
          }
          case "Blockquote":
            addBlockquote(pass, node);
            break;
          case "FootnoteReference":
            // `[^label]` stays as typed and is only styled, so that a reference reads as one.
            out.push(FOOTNOTE_REF_MARK.range(node.from, node.to));
            break;
          case "FootnoteDefinitionMark":
            out.push(FOOTNOTE_LABEL_MARK.range(node.from, node.to));
            break;
          case "ListItem":
            addListItem(pass, node);
            break;
          case "FencedCode":
            addFencedCode(pass, node);
            break;
          case "HorizontalRule":
            addHorizontalRule(pass, node);
            break;
          case "Table":
            addTable(pass, node);
            break;
          default:
            break;
        }
      },
    });
  }

  return Decoration.set(out, true);
}

/**
 * Tells the live preview to draw again from the host's current answers.
 * `refreshLivePreview` dispatches it.
 */
export const livePreviewRefresh = StateEffect.define<null>();

/**
 * Draw the preview again. A host calls this when what it answers changed:
 * the links between documents, where images load from, the document's
 * address.
 */
export function refreshLivePreview(view: EditorView): void {
  view.dispatch({ effects: livePreviewRefresh.of(null) });
}

/** The live preview for one host, as an editor extension. */
export function liveMarkdownPlugin(host: EditorHost): Extension {
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;

      constructor(view: EditorView) {
        this.decorations = computeLiveDecorations(host, view.state, view.visibleRanges);
      }

      update(update: ViewUpdate): void {
        // Besides the obvious causes, three things call for a new set.
        //
        // A change of the tables preference alone changes neither the
        // document, the viewport nor the selection, and without a check
        // for it the old decorations would stay until the next keystroke.
        //
        // The parser works in the background, ahead of the viewport. A jump
        // far down a long document right after it opens builds decorations
        // against a tree that has not reached that place yet, and finds no
        // headings or code blocks there. When the parser catches up nothing
        // else about the update changes, so the tree itself is compared.
        //
        // A table that switches between a drawn table and raw text changes
        // which tables are styled as raw text here.
        if (
          update.docChanged ||
          update.viewportChanged ||
          update.selectionSet ||
          update.transactions.some((tr) => tr.effects.some((effect) => effect.is(livePreviewRefresh))) ||
          syntaxTree(update.startState) !== syntaxTree(update.state) ||
          update.startState.facet(printedTablesFacet) !== update.state.facet(printedTablesFacet) ||
          update.startState.field(tableStateField, false) !== update.state.field(tableStateField, false)
        ) {
          this.decorations = computeLiveDecorations(host, update.view.state, update.view.visibleRanges);
        }
      }
    },
    {
      decorations: (plugin) => plugin.decorations,
    },
  );
}

/**
 * Whether a mousedown on a drawn link should open it and not just put the
 * cursor there. True for a plain click with the primary button: the pointer
 * shows a hand over a drawn link, and a click should do what that promises.
 * The exception is a Ctrl-click on a Mac, which asks for the context menu
 * and must not also open the link underneath it.
 */
export function shouldOpenLinkClick(event: { button: number; ctrlKey: boolean }, isMac: boolean): boolean {
  if (event.button !== 0) {
    return false;
  }
  return !isMacContextClick(event, isMac);
}

/**
 * A plain click on a drawn link opens its target and leaves the cursor
 * where it was. To edit the link, click beside it and move onto it with
 * the arrow keys, which shows its source.
 *
 * The address comes from the document, so the navigation policy decides:
 * the host is called only with an `http` or `https` address, in its
 * normalized form, and anything the policy refuses is an ordinary click.
 */
export function linkClickHandler(host: Pick<EditorHost, "openLink">): Extension {
  return EditorView.domEventHandlers({
    mousedown(event, view) {
      if (!shouldOpenLinkClick(event, isMacPlatform())) {
        return false;
      }
      // Only a link the live preview drew: an element inside a drawing or another widget can carry the same class.
      const href = previewElementAt(view, event.target, ".cm-live-link")?.dataset.href;
      // A link to a section of this document never navigates. It scrolls
      // this editor, so it is settled here, before the policy below, which
      // would refuse it as a relative address.
      if (href?.startsWith("#")) {
        return scrollToSectionLink(view, href, event);
      }
      const safe = safeNavigationUrl(href);
      if (safe === null) {
        return false;
      }
      event.preventDefault();
      host.openLink(safe);
      return true;
    },
  });
}

/**
 * A `[see](#install)` link clicked in the editor: scroll to that section
 * and flash it, leaving the cursor where it was, since the editor is a
 * writing surface and the cursor is the writer's. A fragment that names no
 * section here is left to an ordinary click, which puts the cursor in the
 * link, so its source can still be reached.
 */
export function scrollToSectionLink(view: EditorView, href: string, event: Pick<MouseEvent, "preventDefault">): boolean {
  const section = resolveDocFragment(view.state.doc.toString(), href);
  if (!section) {
    return false;
  }
  event.preventDefault();
  view.dispatch({ effects: EditorView.scrollIntoView(section.from, { y: "start" }) });
  flashRange(view, section.from, section.to);
  return true;
}

/**
 * What a mousedown on a document chip should do: `"navigate"` opens the
 * document in place; `"open"` opens it beside this one (Cmd-click on a Mac,
 * Ctrl-click elsewhere); null means the gesture is not the chip's, so that
 * a Ctrl-click on a Mac still reaches the context menu.
 */
export function docChipClickAction(event: { button: number; ctrlKey: boolean; metaKey: boolean }, isMac: boolean): "navigate" | "open" | null {
  if (event.button !== 0) {
    return null;
  }
  if (isMacContextClick(event, isMac)) {
    return null;
  }
  if ((isMac && event.metaKey) || (!isMac && event.ctrlKey)) {
    return "open";
  }
  return "navigate";
}

/**
 * Clicks on document chips. It goes before `linkClickHandler` in the list
 * of extensions, so that it has the first say on a chip's mousedown.
 *
 * The host is given the id and fragment the chip was drawn with, which came
 * from the host's own answer. They are looked up by the chip's element, so
 * only a chip the live preview drew has any: an element that merely carries
 * the chip's class and attributes, inside a drawing or another widget, is
 * an ordinary place to click. With no `openDocument` on the host a click is
 * an ordinary click.
 */
export function docLinkClickHandler(host: Pick<EditorHost, "openDocument">): Extension {
  return EditorView.domEventHandlers({
    mousedown(event, view) {
      const chip = previewElementAt(view, event.target, ".cm-doc-chip");
      const target = chip ? chipTargets.get(chip) : undefined;
      if (!target || !host.openDocument) {
        return false;
      }
      const action = docChipClickAction(event, isMacPlatform());
      if (action === null) {
        return false;
      }
      event.preventDefault();
      host.openDocument(target.docId, target.fragment, { newTab: action === "open" });
      return true;
    },
  });
}

/** The `Link` node that holds `pos`, or null. */
export function findLinkAt(state: EditorState, pos: number): SyntaxNode | null {
  let node: SyntaxNode | null = syntaxTree(state).resolveInner(pos, -1);
  while (node && node.name !== "Link") {
    node = node.parent;
  }
  return node;
}
