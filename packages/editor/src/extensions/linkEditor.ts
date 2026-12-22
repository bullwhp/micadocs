// SPDX-License-Identifier: MIT
/**
 * The link editor, opened with Mod-k: a small tooltip over the link's text
 * that holds one field for an address.
 *
 * Opened on an existing `[text](url)` it edits that link's address, or
 * removes the link and keeps its text when the address is cleared. Opened
 * anywhere else it makes the selection a new link, or writes one at the
 * cursor.
 *
 * Return and leaving the field both keep what was typed. Escape closes the
 * editor and changes nothing.
 */
import { StateEffect, StateField } from "@codemirror/state";
import type { EditorState, Extension, TransactionSpec } from "@codemirror/state";
import { keymap, showTooltip } from "@codemirror/view";
import type { EditorView, Tooltip, TooltipView } from "@codemirror/view";
import { findLinkAt } from "./decorations.js";

/** What the link editor is working on: a new link over a range of text, or an existing link's parts. */
export type LinkEditorState =
  | { kind: "insert"; textFrom: number; textTo: number; initialUrl: "" }
  | {
      kind: "edit";
      linkFrom: number;
      linkTo: number;
      textFrom: number;
      textTo: number;
      urlFrom: number;
      urlTo: number;
      initialUrl: string;
    };

const setLinkEditor = StateEffect.define<LinkEditorState | null>();

/**
 * The change that applies `url` to `link`, or null when there is nothing to
 * change: an existing link's address left as it was, or a new link with no
 * address.
 */
export function buildLinkTransaction(state: EditorState, link: LinkEditorState, url: string): TransactionSpec | null {
  if (link.kind === "edit") {
    if (!url) {
      // The address was cleared: the link goes and its text stays.
      const text = state.doc.sliceString(link.textFrom, link.textTo);
      return { changes: { from: link.linkFrom, to: link.linkTo, insert: text } };
    }
    if (url === link.initialUrl) {
      return null;
    }
    return { changes: { from: link.urlFrom, to: link.urlTo, insert: url } };
  }
  if (!url) {
    return null;
  }
  // With nothing selected, the address is the link's text too.
  const text = state.doc.sliceString(link.textFrom, link.textTo) || url;
  const insert = `[${text}](${url})`;
  return {
    changes: { from: link.textFrom, to: link.textTo, insert },
    selection: { anchor: link.textFrom + insert.length },
  };
}

const linkEditorField = StateField.define<LinkEditorState | null>({
  create() {
    return null;
  },
  update(value, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setLinkEditor)) {
        return effect.value;
      }
    }
    // Any change to the document closes the editor: its positions are for the text as it was.
    return value && tr.docChanged ? null : value;
  },
  provide: (field) => showTooltip.from(field, (value) => (value ? tooltipFor(value) : null)),
});

function buildTooltipView(view: EditorView, link: LinkEditorState): TooltipView {
  const dom = document.createElement("div");
  dom.className = "cm-live-link-tooltip";
  const input = document.createElement("input");
  input.type = "text";
  input.spellcheck = false;
  input.placeholder = "Paste or type a link";
  input.setAttribute("aria-label", "Link address");
  input.value = link.initialUrl;
  dom.appendChild(input);

  // The editor ends once. Return keeps the address and closes the tooltip,
  // which takes the focus from the field, and that must not keep it again
  // against a document the first change has already altered.
  let settled = false;

  const commit = (): void => {
    if (settled) {
      return;
    }
    settled = true;
    // The editor may have moved on to another link, or closed, since this tooltip was built.
    if (view.state.field(linkEditorField, false) !== link) {
      return;
    }
    const spec = buildLinkTransaction(view.state, link, input.value.trim());
    view.dispatch({ ...(spec ?? {}), effects: setLinkEditor.of(null) });
    view.focus();
  };
  const cancel = (): void => {
    if (settled) {
      return;
    }
    settled = true;
    view.dispatch({ effects: setLinkEditor.of(null) });
    view.focus();
  };

  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      commit();
    } else if (event.key === "Escape") {
      event.preventDefault();
      cancel();
    }
  });
  input.addEventListener("blur", commit);

  return {
    dom,
    mount() {
      input.focus();
      input.select();
    },
    destroy() {
      // A change to the document can take the tooltip away without Return
      // or Escape. Removing the field from the page fires its blur, which
      // must not write anything then.
      settled = true;
    },
  };
}

function tooltipFor(link: LinkEditorState): Tooltip {
  return {
    pos: link.textFrom,
    end: link.textTo,
    above: true,
    create: (view) => buildTooltipView(view, link),
  };
}

/**
 * What Mod-k should work on in `state`: the link around the cursor, or the
 * selection as a new link. Null only for a link node without the marks and
 * address a whole `[text](url)` has, which is left alone.
 */
export function computeLinkEditorState(state: EditorState): LinkEditorState | null {
  const pos = state.selection.main.head;
  const linkNode = findLinkAt(state, pos);

  if (!linkNode) {
    const sel = state.selection.main;
    return { kind: "insert", textFrom: sel.from, textTo: sel.to, initialUrl: "" };
  }

  const marks = linkNode.getChildren("LinkMark");
  const urlNode = linkNode.getChild("URL");
  const openMark = marks[0];
  const closeMark = marks[1];
  if (!openMark || !closeMark || !urlNode) {
    return null;
  }
  return {
    kind: "edit",
    linkFrom: linkNode.from,
    linkTo: linkNode.to,
    textFrom: openMark.to,
    textTo: closeMark.from,
    urlFrom: urlNode.from,
    urlTo: urlNode.to,
    initialUrl: state.doc.sliceString(urlNode.from, urlNode.to),
  };
}

/** Open the link editor for the cursor's link or the selection. False when there is nothing it can work on, or the editor is read-only. */
export function openLinkEditor(view: EditorView): boolean {
  if (view.state.readOnly) {
    return false;
  }
  const payload = computeLinkEditorState(view.state);
  if (!payload) {
    return false;
  }
  view.dispatch({ effects: setLinkEditor.of(payload) });
  return true;
}

/** The link editor and its Mod-k binding. */
export const linkEditorExtension: Extension = [linkEditorField, keymap.of([{ key: "Mod-k", run: openLinkEditor, preventDefault: true }])];
