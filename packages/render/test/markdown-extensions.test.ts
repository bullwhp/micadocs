// SPDX-License-Identifier: MIT
// @vitest-environment jsdom
/**
 * Callouts, footnotes, table-cell checkboxes and collapsible sections, held
 * to the shared cases in `fixtures/markdown-extensions.json` and
 * `fixtures/export-html.json`, plus the hostile inputs that must stay inert.
 * `<details>` is read through the sanitizer, so this file runs under jsdom.
 */
import { describe, expect, it } from "vitest";
import {
  ALERT_TYPES,
  alertMarkerOf,
  alertTypeOfMarker,
  footnoteInventory,
  markdownParser,
  renderMarkdownToHtml,
  type RenderOptions,
} from "../src/index.js";
import { loadFixture } from "./helpers.js";

interface ExtensionCase {
  name: string;
  markdown: string;
  alerts: Array<string | null>;
  footnotes?: { order: string[]; undefined: string[]; unused: string[] };
}

interface DetailsCase {
  markdown: string;
  sections: Array<{ summary: string; open: boolean; body: string }>;
  absent: string[];
}

interface TableTaskCase {
  name: string;
  markdown: string;
  cells: Array<Array<boolean | null>>;
}

const extensions = loadFixture<{ cases: ExtensionCase[]; table_tasks: TableTaskCase[] }>("markdown-extensions.json");
const details = loadFixture<{ details: DetailsCase[] }>("export-html.json").details;

/** The alert type of every block quote, in document order, outer first. */
function alertsOf(markdown: string): Array<string | null> {
  const out: Array<string | null> = [];
  const cursor = markdownParser().parse(markdown).cursor();
  do {
    if (cursor.name === "Blockquote") {
      out.push(alertMarkerOf(cursor.node, (from, to) => markdown.slice(from, to))?.type ?? null);
    }
  } while (cursor.next());
  return out;
}

function html(markdown: string, options: RenderOptions = {}): HTMLElement {
  const root = document.createElement("div");
  root.innerHTML = renderMarkdownToHtml(markdown, options);
  return root;
}

/** Visible text: every text node's words joined by one space. */
function words(node: Node): string {
  const parts: string[] = [];
  const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
  for (let text = walker.nextNode(); text; text = walker.nextNode()) {
    parts.push(text.textContent ?? "");
  }
  return parts.join(" ").replace(/\s+/g, " ").trim();
}

describe("the shared cases", () => {
  it.each(extensions.cases)("$name", (testCase) => {
    expect(alertsOf(testCase.markdown)).toEqual(testCase.alerts);
    if (testCase.footnotes) {
      const inventory = footnoteInventory(testCase.markdown, markdownParser().parse(testCase.markdown).topNode);
      expect({ order: inventory.order, undefined: inventory.undefinedLabels, unused: inventory.unused }).toEqual(testCase.footnotes);
    }
  });

  it.each(extensions.table_tasks)("table-cell checkboxes: $name", (testCase) => {
    const rows = Array.from(html(testCase.markdown).querySelectorAll("tr"));
    expect(
      rows.map((row) =>
        Array.from(row.querySelectorAll("th, td")).map((cell) => {
          const box = cell.querySelector<HTMLInputElement>(':scope > input[type="checkbox"]');
          return box ? box.checked : null;
        }),
      ),
    ).toEqual(testCase.cells);
  });

  it("draws exactly the callouts the parser finds", () => {
    for (const testCase of extensions.cases) {
      const root = html(testCase.markdown);
      const drawn = Array.from(root.querySelectorAll("blockquote")).map((quote) => {
        const type = ALERT_TYPES.find((name) => quote.classList.contains(`md-alert-${name}`));
        return type ?? null;
      });
      expect(drawn).toEqual(testCase.alerts);
    }
  });
});

describe("callouts", () => {
  it("matches only the five types, in any case, with nothing after the marker", () => {
    expect(alertTypeOfMarker("[!NOTE]")).toBe("note");
    expect(alertTypeOfMarker("[!caution]  ")).toBe("caution");
    expect(alertTypeOfMarker("[!NOTE] Title")).toBeNull();
    expect(alertTypeOfMarker("[!INFO]")).toBeNull();
    expect(alertTypeOfMarker("[!constructor]")).toBeNull();
    expect(alertTypeOfMarker("[!__proto__]")).toBeNull();
  });

  it.each(ALERT_TYPES)("draws a %s callout with its own label and icon, the marker line gone", (type) => {
    const root = html(`> [!${type.toUpperCase()}]\n> Body with a [link](https://example.com).`);
    const quote = root.querySelector("blockquote")!;
    expect(quote.className).toBe(`md-alert md-alert-${type}`);
    expect(quote.querySelector(".md-alert-title")!.textContent).toBe(type[0]!.toUpperCase() + type.slice(1));
    expect(quote.querySelector(".md-alert-title svg path")!.getAttribute("d")).toMatch(/^M[\d.,MLHVCSQTAZmlhvcsqtaz\s-]+$/);
    expect(quote.textContent).not.toContain("[!");
    expect(quote.querySelector("a")!.getAttribute("href")).toBe("https://example.com");
  });

  it("draws nested content as usual: lists, code, a nested quote", () => {
    const root = html("> [!TIP]\n> - one\n> - two\n>\n> ```\n> code\n> ```\n>\n> > inner\n");
    const quote = root.querySelector("blockquote.md-alert-tip")!;
    expect(quote.querySelectorAll("li")).toHaveLength(2);
    expect(quote.querySelector("pre code")!.textContent).toContain("code");
    expect(quote.querySelector("blockquote")!.textContent).toContain("inner");
  });

  it("keeps an unknown type, or a title, as a plain quote with its text exactly as written", () => {
    const root = html("> [!NOTE] My title\n> body\n\n> [!INFO]\n> x\n");
    const quotes = root.querySelectorAll("blockquote");
    expect(quotes[0]!.className).toBe("");
    expect(quotes[0]!.textContent).toContain("[!NOTE] My title");
    expect(quotes[1]!.textContent).toContain("[!INFO]");
  });

  it("keeps comment markers inside a callout as inert placeholders", () => {
    const source = "> [!NOTE]\n> Check <!--mica:c:abcdefghij-->this<!--/mica:c:abcdefghij--> figure.\n";
    const placeholder = renderMarkdownToHtml(source, { markers: "placeholder" });
    expect(placeholder).toContain("md-alert-note");
    expect(placeholder).not.toContain("<!--");
    const stripped = html(source);
    expect(stripped.textContent).toContain("Check this figure.");
  });
});

describe("footnotes", () => {
  it("numbers by first reference, writes a link back per reference, and lists them at the end", () => {
    const root = html("A[^b] then[^a] and again[^b].\n\n[^a]: Alpha.\n[^b]: Beta.\n");
    const refs = Array.from(root.querySelectorAll("sup.md-fn-ref a"));
    expect(refs.map((ref) => ref.textContent)).toEqual(["1", "2", "1"]);
    expect(refs.map((ref) => ref.getAttribute("data-fn-ref"))).toEqual(["1", "1", "2"]);
    const items = Array.from(root.querySelectorAll(".md-footnotes li"));
    expect(items.map((item) => item.getAttribute("data-fn-def"))).toEqual(["1", "2"]);
    expect(items[0]!.textContent).toContain("Beta.");
    expect(items[0]!.querySelectorAll("a.md-fn-back")).toHaveLength(2);
    expect(items[1]!.textContent).toContain("Alpha.");
  });

  it("leaves an undefined reference as its text and shows no definition nothing refers to", () => {
    const root = html("x[^missing]\n\n[^unused]: hidden\n");
    expect(root.textContent).toContain("[^missing]");
    expect(root.querySelector(".md-footnotes")).toBeNull();
    expect(root.textContent).not.toContain("hidden");
  });

  it("treats [text[^1]](url) as no link: the footnote drawn, the address bare", () => {
    const root = html("See [the report[^1]](https://example.com/r).\n\n[^1]: Q3.\n");
    expect(root.querySelector("sup.md-fn-ref")!.textContent).toBe("1");
    expect(root.querySelector("p")!.textContent).toBe("See [the report1](https://example.com/r).");
    const anchors = Array.from(root.querySelector("p")!.querySelectorAll("a")).filter((a) => !a.closest("sup"));
    expect(anchors.map((a) => [a.getAttribute("href"), a.textContent])).toEqual([["https://example.com/r", "https://example.com/r"]]);
    // An undefined reference is no link, so the outer one stands.
    const kept = html("See [the report[^x]](https://example.com/r).\n");
    expect(kept.querySelector("a")!.textContent).toBe("the report[^x]");
  });

  it("escapes a reference with no definition, whatever its label holds", () => {
    const output = renderMarkdownToHtml('x[^<img/src=x/onerror=alert(1)>] y[^<script>alert(2)</script>] z[^"onmouseover="alert(3)]');
    expect(output).toBe(
      "<p>x[^&lt;img/src=x/onerror=alert(1)&gt;] y[^&lt;script&gt;alert(2)&lt;/script&gt;] z[^&quot;onmouseover=&quot;alert(3)]</p>",
    );
    expect(html('x[^<img/src=x/onerror=alert(1)>]').querySelector("img")).toBeNull();
  });

  it("never writes an id or a label into the page", () => {
    const root = html("## Install\n\nSee[^install] and[^Install].\n\n[^install]: one\n[^Install]: two\n");
    expect(root.querySelector("[id]")).toBeNull();
    for (const element of Array.from(root.querySelectorAll("*"))) {
      for (const attribute of Array.from(element.attributes)) {
        expect(attribute.value.toLowerCase()).not.toContain("install");
      }
    }
  });

  it("writes no source lines on the list at the end", () => {
    const root = html("A[^a].\n\n[^a]: - [ ] a task\n", { lineAttribute: true });
    const list = root.querySelector(".md-footnotes")!;
    expect(list.querySelector("[data-md-line], [data-md-task], [data-md-row], [data-md-cell]")).toBeNull();
    expect(root.querySelector("p[data-md-line]")).not.toBeNull();
  });
});

describe("collapsible sections", () => {
  it.each(details)("$markdown", (testCase) => {
    const output = renderMarkdownToHtml(testCase.markdown, { allowHtml: true });
    const root = document.createElement("div");
    root.innerHTML = output;
    const sections = Array.from(root.querySelectorAll("details")).map((section) => {
      const summary = section.querySelector(":scope > summary");
      const body = section.cloneNode(true) as HTMLElement;
      body.querySelector(":scope > summary")?.remove();
      return { summary: summary ? words(summary) : "", open: section.hasAttribute("open"), body: words(body) };
    });
    expect(sections).toEqual(testCase.sections);
    // `absent` appears nowhere in what is shown, and no handler or style reaches the markup either.
    for (const absent of testCase.absent) {
      expect(root.textContent).not.toContain(absent);
    }
    expect(output).not.toMatch(/\son[a-z]+=|style=|<script/i);
  });

  it("carries only the fixed class and a bare open attribute", () => {
    const root = html('<details open onclick="x()" style="color:red" class="evil" id="clobber">\n<summary title="t">S</summary>\n\nB\n\n</details>\n', {
      allowHtml: true,
    });
    const section = root.querySelector("details")!;
    expect(
      Array.from(section.attributes)
        .map((attribute) => attribute.name)
        .sort(),
    ).toEqual(["class", "open"]);
    expect(section.className).toBe("md-details");
    expect(section.querySelector("summary")!.attributes).toHaveLength(0);
  });

  it('labels an empty or script-only summary "Details"', () => {
    for (const summary of ["<summary></summary>", "<summary><script>x()</script></summary>", "<summary>   </summary>"]) {
      const root = html(`<details>\n${summary}\n\nB\n\n</details>\n`, { allowHtml: true });
      expect(root.querySelector("summary")!.textContent).toBe("Details");
    }
  });

  it("is off without allowHtml: the source stays escaped", () => {
    const output = renderMarkdownToHtml("<details>\n<summary>S</summary>\n\nB\n\n</details>\n");
    expect(output).toContain("&lt;details&gt;");
    expect(output).not.toContain("<details");
  });
});

describe("hostile inputs stay inert under every set of options", () => {
  const HOSTILE = [
    'x[^"><img src=x onerror=alert(1)>] y[^__proto__] z[^constructor]\n\n[^"><img src=x onerror=alert(1)>]: q\n[^__proto__]: p\n[^constructor]: c\n',
    '> [!<b onmouseover="alert(1)">NOTE</b>]\n> body\n',
    '<details onclick="alert(1)" style="background:url(https://evil.example/x)">\n<summary onmouseover="alert(2)">S<script>alert(3)</script></summary>\n\nB\n\n</details>\n',
  ];
  const OPTION_SETS: RenderOptions[] = [
    {},
    { allowHtml: true },
    { externalLinks: true, images: (src) => src },
    { lineAttribute: true, markers: "placeholder", fragmentLinks: true, allowHtml: true, diagrams: true, math: true, recipes: true },
  ];

  it.each(HOSTILE)("%s", (markdown) => {
    for (const options of OPTION_SETS) {
      const root = html(markdown, options);
      expect(root.querySelector('script, img, [onerror], [onclick], [onmouseover], [style*="url"], [id]')).toBeNull();
      expect(root.querySelector("#clobber")).toBeNull();
    }
  });

  it("numbers __proto__ and constructor like any other label", () => {
    const root = html("a[^__proto__] b[^constructor]\n\n[^__proto__]: p\n[^constructor]: c\n");
    expect(Array.from(root.querySelectorAll("sup.md-fn-ref")).map((sup) => sup.textContent)).toEqual(["1", "2"]);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});
