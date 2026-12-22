// SPDX-License-Identifier: MIT
// @vitest-environment jsdom
/** Comment anchors and suggestions in a drawn table cell: the renderer's placeholders turned into elements. */
import { ANCHOR_PLACEHOLDER_DELIMITER, anchorPlaceholder, mintAnchorKey, prepareMathIn, renderMarkdown } from "@micadocs/render";
import { describe, expect, it } from "vitest";
import { restoreCellAnchors } from "../../src/tables/cellAnchors.js";
import { must } from "../support/at.js";

const TOKEN = "q7Lw2RtY9pXa";
const OTHER = "Zk41mNb8Qe";
const KEY = mintAnchorKey();

/** A cell drawn the way the table widget draws one. */
function cell(text: string): HTMLElement {
  const template = document.createElement("template");
  const rendered = renderMarkdown(`| ${text} |\n| --- |`, { markers: "placeholder", math: true });
  template.innerHTML = rendered.html;
  const el = document.createElement("td");
  el.replaceChildren(...Array.from(must(template.content.querySelector("th"), "a cell").childNodes));
  prepareMathIn(el, document, rendered.anchorKey);
  restoreCellAnchors(el, rendered.anchorKey);
  return el;
}

const comment = (inner: string, token = TOKEN) => `<!--mica:c:${token}-->${inner}<!--/mica:c:${token}-->`;
const inserted = (inner: string, token = TOKEN) => `<!--mica:s+:${token}-->${inner}<!--/mica:s:${token}-->`;
const deleted = (inner: string, token = TOKEN) => `<!--mica:s-:${token}-->${inner}<!--/mica:s:${token}-->`;

describe("restoreCellAnchors", () => {
  it("wraps a comment's text in a mark that carries the thread's token", () => {
    const el = cell(`Ready by ${comment("the second week")} of May`);
    const mark = must(el.querySelector("mark.comment-anchor-reading"), "a mark");
    expect(mark.textContent).toBe("the second week");
    expect(mark.getAttribute("data-anchor-token")).toBe(TOKEN);
    expect(el.textContent).toBe("Ready by the second week of May");
  });

  it("draws a suggested insertion as ins and a suggested deletion as del", () => {
    const el = cell(`${deleted("Tuesday")}${inserted("Thursday", OTHER)} works`);
    const del = must(el.querySelector("del.suggest-del-reading"), "a deletion");
    const ins = must(el.querySelector("ins.suggest-ins-reading"), "an insertion");
    expect(del.textContent).toBe("Tuesday");
    expect(del.getAttribute("data-anchor-token")).toBe(TOKEN);
    expect(ins.textContent).toBe("Thursday");
    expect(ins.getAttribute("data-anchor-token")).toBe(OTHER);
    expect(el.textContent).toBe("TuesdayThursday works");
  });

  it("wraps each run of text of a comment that crosses inline formatting", () => {
    const el = cell(comment("**bold** tail"));
    const marks = Array.from(el.querySelectorAll("mark.comment-anchor-reading"));
    expect(marks.map((mark) => mark.textContent)).toEqual(["bold", " tail"]);
    expect(el.querySelector("strong mark")).not.toBeNull();
    expect(el.textContent).toBe("bold tail");
  });

  it("draws a comment on a point as an empty span", () => {
    const el = cell(`Before${comment("")}after`);
    const point = must(el.querySelector("span.comment-point-reading"), "a point");
    expect(point.getAttribute("data-anchor-token")).toBe(TOKEN);
    expect(point.textContent).toBe("");
    expect(el.querySelector("mark")).toBeNull();
    expect(el.textContent).toBe("Beforeafter");
  });

  it("wraps a math expression whole, and never looks inside it", () => {
    const el = cell(comment("$x^2$"));
    const mark = must(el.querySelector("mark.comment-anchor-reading"), "a mark");
    expect(mark.firstElementChild?.classList.contains("md-math")).toBe(true);
    expect(el.querySelector(".md-math mark")).toBeNull();
  });

  it("nests a suggestion inside a comment", () => {
    const el = cell(comment(`kept ${inserted("added", OTHER)}`));
    const ins = must(el.querySelector("ins.suggest-ins-reading"), "an insertion");
    expect(ins.textContent).toBe("added");
    expect(Array.from(el.querySelectorAll("mark")).map((mark) => mark.textContent)).toEqual(["kept ", "added"]);
  });

  it("leaves no placeholder text behind, paired or not", () => {
    const el = document.createElement("td");
    el.textContent = `one ${anchorPlaceholder(KEY, "c", "open", TOKEN)}two ${anchorPlaceholder(KEY, "s+", "close", OTHER)}three`;
    restoreCellAnchors(el, KEY);
    expect(el.textContent).toBe("one two three");
    expect(el.textContent).not.toContain(ANCHOR_PLACEHOLDER_DELIMITER);
    expect(el.querySelector("mark, ins, del, span")).toBeNull();
  });

  it("does not pair an open of one kind with a close of another", () => {
    const el = document.createElement("td");
    el.textContent = `${anchorPlaceholder(KEY, "c", "open", TOKEN)}text${anchorPlaceholder(KEY, "s+", "close", TOKEN)}`;
    restoreCellAnchors(el, KEY);
    expect(el.querySelector("mark, ins")).toBeNull();
    expect(el.textContent).toBe("text");
  });

  it("leaves a placeholder written under another key, or with none, as the text it is", () => {
    const typed = `${anchorPlaceholder(mintAnchorKey(), "c", "open", TOKEN)}text${anchorPlaceholder(mintAnchorKey(), "c", "close", TOKEN)}`;
    const el = document.createElement("td");
    el.textContent = typed;
    restoreCellAnchors(el, KEY);
    expect(el.querySelector("mark, ins, del, span")).toBeNull();
    expect(el.textContent).toBe(typed);
    restoreCellAnchors(el, null);
    expect(el.textContent).toBe(typed);
  });

  it("leaves a cell with no placeholder exactly as it was", () => {
    const el = document.createElement("td");
    el.innerHTML = "plain <strong>text</strong>";
    const before = Array.from(el.childNodes);
    restoreCellAnchors(el, KEY);
    expect(Array.from(el.childNodes)).toEqual(before);
  });

  it("writes nothing from a marker but its token, which has matched the token pattern", () => {
    // Text shaped like a marker whose token holds markup is not a marker, so it never becomes a placeholder.
    const el = cell('<!--mica:c:"><img src=x onerror=alert(1)>-->Engineer<!--/mica:c:"><img src=x onerror=alert(1)>-->');
    expect(el.querySelector("img, mark")).toBeNull();
    for (const node of el.querySelectorAll("*")) {
      for (const attribute of Array.from(node.attributes)) {
        expect(attribute.name.startsWith("on")).toBe(false);
      }
    }
  });
});
