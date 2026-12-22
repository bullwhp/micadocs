// SPDX-License-Identifier: MIT
/**
 * A chart's inline data shown as a plain table, in a small dialog. Every
 * cell and header is document text, so the dialog is built with
 * `createElement` and `textContent` only. There is no markup string anywhere
 * in it, and it is styled with fixed inline properties.
 */
import type { RenderedDiagram } from "./registry.js";

type ChartTable = NonNullable<RenderedDiagram["table"]>;

let open: { close: () => void } | null = null;

function styled<K extends keyof HTMLElementTagNameMap>(tag: K, style: Record<string, string>): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  for (const [property, value] of Object.entries(style)) element.style.setProperty(property, value);
  return element;
}

const BORDER = "1px solid var(--color-border, #e4e1ec)";

/**
 * Open the dialog; only one is open at a time. Escape, the close button or a
 * click outside closes it and gives focus back. So does `opener` (the button
 * that opened it) leaving the document: the surface that opened the dialog is
 * gone, and a full-screen overlay must not outlive it.
 */
export function openChartDataDialog(table: ChartTable, title: string, opener?: Element): void {
  open?.close();
  const returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;

  const backdrop = styled("div", {
    position: "fixed",
    inset: "0",
    "z-index": "2400",
    background: "rgba(0, 0, 0, 0.4)",
    display: "flex",
    "align-items": "center",
    "justify-content": "center",
    padding: "16px",
  });
  backdrop.className = "mica-chart-data";
  const panel = styled("div", {
    background: "var(--color-surface, #fff)",
    color: "var(--color-text, #211f26)",
    border: BORDER,
    "border-radius": "8px",
    "max-width": "min(960px, 100%)",
    "max-height": "min(80vh, 100%)",
    display: "flex",
    "flex-direction": "column",
    "box-shadow": "0 8px 32px rgba(0, 0, 0, 0.25)",
    "min-width": "280px",
  });
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-modal", "true");
  const heading = styled("div", { display: "flex", "align-items": "center", gap: "12px", padding: "12px 16px", "border-bottom": BORDER });
  const name = styled("div", { "font-weight": "600", flex: "1", overflow: "hidden", "text-overflow": "ellipsis", "white-space": "nowrap" });
  name.id = "mica-chart-data-title";
  name.textContent = `${title} — data`;
  panel.setAttribute("aria-labelledby", name.id);
  const count = styled("div", { color: "var(--color-text-muted, #6f6e77)", "font-size": "0.85em" });
  count.textContent = `${table.rows.length.toLocaleString()} ${table.rows.length === 1 ? "row" : "rows"}`;
  const close = styled("button", { border: "0", background: "transparent", color: "inherit", cursor: "pointer", "font-size": "1.2em", "line-height": "1" });
  close.type = "button";
  close.setAttribute("aria-label", "Close");
  close.textContent = "×";
  heading.append(name, count, close);

  const scroller = styled("div", { overflow: "auto", padding: "0 16px 16px" });
  const grid = styled("table", { "border-collapse": "collapse", "font-size": "0.9em", "margin-top": "8px", "font-variant-numeric": "tabular-nums" });
  const head = document.createElement("thead");
  const headRow = document.createElement("tr");
  for (const column of table.columns) {
    const th = styled("th", {
      "text-align": "left",
      padding: "4px 10px",
      "border-bottom": BORDER,
      position: "sticky",
      top: "0",
      background: "var(--color-surface, #fff)",
    });
    th.scope = "col";
    th.textContent = column;
    headRow.appendChild(th);
  }
  head.appendChild(headRow);
  const body = document.createElement("tbody");
  for (const row of table.rows) {
    const tr = document.createElement("tr");
    for (const value of row) {
      const td = styled("td", { padding: "3px 10px", "border-bottom": BORDER, "white-space": "nowrap" });
      td.textContent = value;
      tr.appendChild(td);
    }
    body.appendChild(tr);
  }
  grid.append(head, body);
  scroller.appendChild(grid);
  panel.append(heading, scroller);
  backdrop.appendChild(panel);

  const onKey = (event: KeyboardEvent) => {
    if (event.key === "Escape") {
      event.stopPropagation();
      dismiss();
    }
  };
  let openerWatch: MutationObserver | null = null;
  const dismiss = () => {
    openerWatch?.disconnect();
    backdrop.remove();
    document.removeEventListener("keydown", onKey, true);
    open = null;
    if (returnFocus?.isConnected) returnFocus.focus();
  };
  if (opener && typeof MutationObserver !== "undefined") {
    openerWatch = new MutationObserver(() => {
      if (!opener.isConnected) dismiss();
    });
    openerWatch.observe(document.body, { childList: true, subtree: true });
  }
  backdrop.addEventListener("mousedown", (event) => {
    if (event.target === backdrop) dismiss();
  });
  close.addEventListener("click", dismiss);
  document.addEventListener("keydown", onKey, true);
  document.body.appendChild(backdrop);
  open = { close: dismiss };
  close.focus();
}
