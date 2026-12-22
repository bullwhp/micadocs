// SPDX-License-Identifier: MIT
/**
 * `\pagebreak` on a line of its own starts a new page wherever the document
 * is printed or exported. In the editor it is drawn as a labelled dashed
 * divider, and the token is shown again while the cursor touches it.
 *
 * Only a top-level paragraph that is exactly the token counts, as read from
 * the syntax tree. A line in a code block, a list or a quote does not, and
 * neither does the token in running text. The label is the package's own
 * words, set as text.
 */
import { syntaxTree } from "@codemirror/language";
import { EditorSelection, StateField } from "@codemirror/state";
import type { EditorState, Extension, Range, TransactionSpec } from "@codemirror/state";
import { Decoration, EditorView, WidgetType } from "@codemirror/view";
import type { DecorationSet } from "@codemirror/view";
import { PAGE_BREAK_TOKEN } from "@micadocs/render";
import { selectionTouchesBlock } from "./selection.js";

class PageBreakWidget extends WidgetType {
  toDOM(): HTMLElement {
    const el = document.createElement("div");
    el.className = "cm-live-pagebreak";
    el.setAttribute("aria-label", "Page break");
    // The rule is an element inside, so that the widget's own box can carry
    // its spacing as padding. The editor measures that box and would not
    // see a margin.
    const rule = document.createElement("div");
    rule.className = "cm-live-pagebreak-rule";
    const label = document.createElement("span");
    label.textContent = "Page break";
    rule.appendChild(label);
    el.appendChild(rule);
    return el;
  }

  override eq(): boolean {
    return true;
  }

  /** A click reaches the editor and lands on the block's edge, which shows the token. */
  override ignoreEvent(): boolean {
    return false;
  }
}

const PAGE_BREAK_WIDGET = new PageBreakWidget();

/** The page break dividers over the whole document. Pure, so it can be tested against a bare state. */
export function computePageBreakDecorations(state: EditorState): DecorationSet {
  const out: Range<Decoration>[] = [];
  for (let node = syntaxTree(state).topNode.firstChild; node; node = node.nextSibling) {
    if (node.name !== "Paragraph" || state.doc.sliceString(node.from, node.to).trim() !== PAGE_BREAK_TOKEN) {
      continue;
    }
    if (!selectionTouchesBlock(state, node.from, node.to)) {
      out.push(Decoration.replace({ widget: PAGE_BREAK_WIDGET, block: true }).range(node.from, node.to));
    }
  }
  return Decoration.set(out, true);
}

/**
 * The dividers as a state field. A decoration that replaces whole blocks
 * may only come from a state field: the editor refuses one from a view
 * plugin. The set is built again when the document, the selection or the
 * parse changes. The parser works in the background, and a token below
 * what it has reached must appear once it gets there.
 */
export const pageBreakField: Extension = StateField.define<DecorationSet>({
  create: computePageBreakDecorations,
  update(decorations, tr) {
    const reparsed = syntaxTree(tr.state) !== syntaxTree(tr.startState);
    return tr.docChanged || tr.selection || reparsed ? computePageBreakDecorations(tr.state) : decorations;
  },
  provide: (field) => EditorView.decorations.from(field),
});

/**
 * Insert a page break: `\pagebreak` on a line of its own, with a blank line
 * on each side wherever the cursor's line is not already empty, since a
 * paragraph that holds anything else is text and not a break. The cursor
 * ends on the line after it.
 */
export function computePageBreakInsert(state: EditorState): TransactionSpec {
  return state.changeByRange((range) => {
    const line = state.doc.lineAt(range.from);
    const before = state.doc.sliceString(line.from, range.from);
    const lead = before.trim() ? "\n\n" : line.number > 1 && state.doc.line(line.number - 1).text.trim() ? "\n" : "";
    const insert = `${lead}${PAGE_BREAK_TOKEN}\n\n`;
    return {
      changes: [{ from: range.from, to: range.to, insert }],
      range: EditorSelection.cursor(range.from + insert.length),
    };
  });
}

/** Insert a page break at the cursor of `view`. A read-only editor is left as it is. */
export function insertPageBreak(view: EditorView): void {
  if (view.state.readOnly) {
    return;
  }
  view.dispatch({ ...computePageBreakInsert(view.state), scrollIntoView: true, userEvent: "input" });
  view.focus();
}
