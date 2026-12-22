// SPDX-License-Identifier: MIT
// @vitest-environment jsdom
/**
 * Links and images drawn from a host's answers. A resolved link's address is
 * the host's, checked; an unresolved link is a span, never an anchor; an
 * image loads only from an address the host gave; and no string an author
 * wrote ever reaches an `href` or a `src`.
 */
import { links, type LinkRef, type LinkResolution, type Tree } from "@micadocs/core";
import { describe, expect, it } from "vitest";
import {
  docLinkTarget,
  isSafeHostUrl,
  isSafeImageSrc,
  renderMarkdown,
  renderMarkdownToHtml,
  safeFragment,
  sectionLine,
  wikiLinkLabel,
  type LinkLookup,
} from "../src/index.js";

const hrefsOf = (html: string): string[] => [...html.matchAll(/href="([^"]*)"/g)].map((match) => match[1]!);
const srcsOf = (html: string): string[] => [...html.matchAll(/src="([^"]*)"/g)].map((match) => match[1]!);

/** Answers made ahead of time, keyed by the link as written. */
function answers(entries: Record<string, LinkResolution>): Map<string, LinkResolution> {
  return new Map(Object.entries(entries));
}

const resolved = (docId: string, fragment: string | null = null): LinkResolution => ({ status: "resolved", docId, fragment });
const docHref = (docId: string, fragment: string | null): string => `/open/${encodeURIComponent(docId)}${fragment ? `#${fragment}` : ""}`;

const NOT_FOUND = 'title="No document found for this link"';
const AMBIGUOUS = 'title="Several documents have this name"';
const UNCHECKED = 'title="This link could not be checked yet"';
const PENDING_ATTRS = 'href="#" class="link-pending" aria-disabled="true" aria-busy="true"';
const PENDING_TITLE = 'title="Finding this document…"';

describe("links the host resolved", () => {
  it("draws a resolved relative path with the host's address and the document's id", () => {
    const html = renderMarkdownToHtml("See [the y doc](../x/y.md).", { links: answers({ "../x/y.md": resolved("x/y.md") }), docHref });
    expect(html).toBe('<p>See <a href="/open/x%2Fy.md" class="doc-chip-reading" data-doc-id="x/y.md">the y doc</a>.</p>');
  });

  it("carries the inert # when the host gives no address, leaving the id for a click handler", () => {
    const html = renderMarkdownToHtml("[y](y.md)", { links: answers({ "y.md": resolved("y.md", "top") }) });
    expect(html).toBe('<p><a href="#" class="doc-chip-reading" data-doc-id="y.md" data-doc-fragment="top">y</a></p>');
  });

  it("draws a resolved wiki link with its alias, taking the outer brackets with it", () => {
    const html = renderMarkdownToHtml("a [[Plan#Next Steps|the plan]] b", {
      links: answers({ "[[Plan#Next Steps]]": resolved("plan.md", "next-steps") }),
      docHref,
    });
    expect(html).toBe('<p>a <a href="/open/plan.md#next-steps" class="doc-chip-reading" data-doc-id="plan.md" data-doc-fragment="next-steps">the plan</a> b</p>');
  });

  it("draws a wiki link inside emphasis, a table cell and a list item", () => {
    const md = "*see [[Plan]]*\n\n| a |\n|---|\n| [[Plan]] |\n\n- [[Plan]]\n";
    const html = renderMarkdownToHtml(md, { links: answers({ "[[Plan]]": resolved("plan.md") }) });
    expect(html.match(/class="doc-chip-reading"/g)).toHaveLength(3);
    expect(html).not.toContain("[[");
  });

  it("keeps a wiki link with no answer as written, brackets and all", () => {
    const lookup = answers({ "[[Plan]]": resolved("plan.md") });
    expect(renderMarkdownToHtml("[[Other]]", { links: lookup })).toBe(renderMarkdownToHtml("[[Other]]"));
    expect(renderMarkdownToHtml("[[Other]]")).toBe("<p>[[Other]]</p>");
  });

  it("draws a broken, ambiguous or outside link as a span with a fixed title, never an anchor", () => {
    const lookup = answers({ "gone.md": { status: "broken" }, "[[Report]]": { status: "ambiguous" }, "../../up.md": { status: "outside" } });
    const html = renderMarkdownToHtml("[old](gone.md) and [[Report|the report]] and [up](../../up.md)", { links: lookup, docHref });
    expect(html).toBe(
      `<p><span class="link-unresolved" ${NOT_FOUND}>old</span> and ` +
        `<span class="link-unresolved" ${AMBIGUOUS}>the report</span> and ` +
        '<span class="link-unresolved" title="This link points outside the folder">up</span></p>',
    );
  });

  it("escapes the text of a wiki link, resolved or not", () => {
    const lookup = answers({ "[[<b>x</b>]]": { status: "broken" }, '[[a"b]]': resolved("d1") });
    const html = renderMarkdownToHtml('[[<b>x</b>]] [[a"b]]', { links: lookup });
    expect(html).not.toContain("<b>");
    expect(html).toContain("&lt;b&gt;x&lt;/b&gt;");
    expect(html).toContain(">a&quot;b</a>");
  });

  it("lets no author string reach an href, whatever the answers hold", () => {
    const lookup = new Map<string, LinkResolution>([
      ["javascript:alert(1)", resolved("evil")],
      ["https://evil.example/", resolved("evil")],
      ['"><script>x</script>', resolved("evil")],
      ["../../x.md", resolved('d"><img src=x>')],
      ["__proto__", resolved("proto.md")],
      ["frag.md", resolved("frag.md", '"><script>')],
      ["enc.md", resolved("enc.md", "a b")],
    ]);
    const md = ["[a](javascript:alert(1))", "[b](https://evil.example/)", "[c](../../x.md)", "[d](__proto__)", "[e](frag.md)", "[f](enc.md)", "[[__proto__]]"].join("\n\n");
    const html = renderMarkdownToHtml(md, { links: lookup, docHref });
    // A scheme or an outside address is never looked up: unchanged from no answers.
    expect(html).toContain('<a href="#">a</a>');
    expect(html).toContain('<a href="https://evil.example/">b</a>');
    // An id is escaped wherever it is written, and the address is the host's own.
    expect(html).not.toContain("<img");
    expect(html).toContain('<a href="/open/d%22%3E%3Cimg%20src%3Dx%3E" class="doc-chip-reading" data-doc-id="d&quot;&gt;&lt;img src=x&gt;">c</a>');
    // `__proto__` is only a key.
    expect(html).toContain('href="/open/proto.md"');
    // A fragment that fails the check is dropped, never put after the id.
    expect(html).toContain('<a href="/open/frag.md" class="doc-chip-reading" data-doc-id="frag.md">e</a>');
    expect(html).toContain('<a href="/open/enc.md" class="doc-chip-reading" data-doc-id="enc.md">f</a>');
    for (const href of hrefsOf(html)) {
      expect(href).toMatch(/^(#|https:\/\/evil\.example\/|\/open\/[A-Za-z0-9_.%-]+)$/);
    }
  });

  it("checks the address the host built, and falls back to the inert # when it is not one to write", () => {
    const lookup = answers({ "a.md": resolved("a.md") });
    for (const bad of ["javascript:alert(1)", "JaVaScRiPt:alert(1)", "data:text/html,x", "//evil.example/a", "/\\evil.example", " /a", "/a b", '/a"onclick="x', "vbscript:x", "\tjavascript:x", "blob:https://x/1", ""]) {
      const html = renderMarkdownToHtml("[a](a.md)", { links: lookup, docHref: () => bad });
      expect(hrefsOf(html), bad).toEqual(["#"]);
      expect(html).not.toContain("onclick=");
    }
    for (const good of ["/d/a", "../a.html#top", "a.html?x=1", "https://docs.example/a", "#top"]) {
      expect(hrefsOf(renderMarkdownToHtml("[a](a.md)", { links: lookup, docHref: () => good })), good).toEqual([good]);
    }
    expect(hrefsOf(renderMarkdownToHtml("[a](a.md)", { links: lookup, docHref: () => null }))).toEqual(["#"]);
  });

  it("draws an answer that is neither a document nor a known status as its label alone", () => {
    const lookup = new Map<string, LinkResolution>([
      ["a.md", { status: "resolved" }],
      ["[[B]]", { status: "resolved", docId: "" }],
      ["c.md", { status: "gone" } as unknown as LinkResolution],
      ["d.md", { status: "needs_host" }],
    ]);
    expect(renderMarkdownToHtml("[a](a.md) [[B]] [c](c.md) [d](d.md)", { links: lookup, docHref })).toBe("<p>a B c d</p>");
  });

  it("changes nothing with no answers at all", () => {
    const md = "[one](01.md) [[Plan]]";
    expect(renderMarkdownToHtml(md, { links: new Map() })).toBe(renderMarkdownToHtml(md));
    expect(renderMarkdownToHtml(md)).toBe('<p><a href="#">one</a> [[Plan]]</p>');
  });

  it("uses the answers for one render only", () => {
    renderMarkdownToHtml("[one](01.md)", { links: answers({ "01.md": resolved("01.md") }) });
    expect(renderMarkdownToHtml("[one](01.md)")).toBe('<p><a href="#">one</a></p>');
  });

  it("never reads an image as a path link", () => {
    expect(renderMarkdownToHtml("![alt](pic.png)", { links: answers({ "pic.png": resolved("pic.png") }) })).toBe("<p>alt</p>");
  });

  it("a wiki link's address is the host's alone, whatever the key or label says", () => {
    const html = renderMarkdownToHtml('[[javascript:alert(1)|"><img src=x>]]', { links: answers({ "[[javascript:alert(1)]]": resolved("x.md") }), docHref });
    expect(hrefsOf(html)).toEqual(["/open/x.md"]);
    expect(html).not.toContain("<img");
  });

  it("draws a link to a section the target lacks as a link to the document, with no fragment and a fixed title", () => {
    const lookup = answers({
      "../Risk%20Register.md#not-a-heading": { status: "section_unknown", docId: "Risk Register.md", fragment: null },
      "[[Risk Register#Nope]]": { status: "section_unknown", docId: "Risk Register.md", fragment: "ignored" },
    });
    const html = renderMarkdownToHtml("[bad](../Risk%20Register.md#not-a-heading) [[Risk Register#Nope]]", { links: lookup, docHref });
    expect(html).toBe(
      '<p><a href="/open/Risk%20Register.md" class="doc-chip-reading section-unknown" title="Section not found" data-doc-id="Risk Register.md">bad</a> ' +
        '<a href="/open/Risk%20Register.md" class="doc-chip-reading section-unknown" title="Section not found" data-doc-id="Risk Register.md">Risk Register#Nope</a></p>',
    );
  });

  it("looks nothing up inside code spans and fences", () => {
    const lookup = answers({ "[[01]]": resolved("01.md"), "[[Dup]]": { status: "ambiguous" } });
    const html = renderMarkdownToHtml("`[[01]]`\n\n```\n[[Dup]]\n```\n", { links: lookup });
    expect(html).not.toContain("doc-chip-reading");
    expect(html).not.toContain("link-unresolved");
    expect(html).toContain("[[01]]");
    expect(html).toContain("[[Dup]]");
  });

  it("asks a function about path and wiki links only, with the link the format library found", () => {
    const asked: LinkRef[] = [];
    const lookup: LinkLookup = (link) => {
      asked.push(link);
      return undefined;
    };
    renderMarkdownToHtml("[a](a.md#s) [[B|bee]] [c](https://example.com) [d](#here) [e](mica://doc/x) [f](mailto:a@b.example) `[g](g.md)`", {
      links: lookup,
    });
    expect(asked.map((link) => [link.kind, link.key, link.target, link.fragment])).toEqual([
      ["path", "a.md#s", "a.md", "s"],
      ["wiki", "[[B]]", "B", null],
    ]);
  });
});

describe("a tree resolved by the format library", () => {
  const tree: Tree = {
    root: "",
    folders: [{ id: "notes", name: "notes", parent: "" }],
    docs: [
      { id: "index.md", name: "index.md", folder: "", content: "# Index\n" },
      { id: "notes/plan.md", name: "plan.md", folder: "notes", content: "# Plan\n\n## Next steps\n" },
      { id: "notes/dup.md", name: "dup.md", folder: "notes" },
      { id: "dup.md", name: "dup.md", folder: "" },
    ],
  };
  const lookup: LinkLookup = (link) => links.resolveLink(link, { tree, sourceFolder: "" });

  it("draws every status the library answers with", () => {
    const md = "[plan](notes/plan.md#next-steps) [[plan#Next steps]] [[dup]] [gone](gone.md) [up](../x.md) [nosec](notes/plan.md#nope)";
    const html = renderMarkdownToHtml(md, { links: lookup, docHref });
    expect(html).toBe(
      '<p><a href="/open/notes%2Fplan.md#next-steps" class="doc-chip-reading" data-doc-id="notes/plan.md" data-doc-fragment="next-steps">plan</a> ' +
        '<a href="/open/notes%2Fplan.md#next-steps" class="doc-chip-reading" data-doc-id="notes/plan.md" data-doc-fragment="next-steps">plan#Next steps</a> ' +
        `<span class="link-unresolved" ${AMBIGUOUS}>dup</span> ` +
        `<span class="link-unresolved" ${NOT_FOUND}>gone</span> ` +
        '<span class="link-unresolved" title="This link points outside the folder">up</span> ' +
        '<a href="/open/notes%2Fplan.md" class="doc-chip-reading section-unknown" title="Section not found" data-doc-id="notes/plan.md">nosec</a></p>',
    );
  });
});

// A host that finds its answers later tracks them: a wiki or path link with
// no answer is never a dead link. It is pending while the host asks, then a
// span with a fixed title. Its key reaches only an escaped data attribute.
describe("linksPending and linksIncomplete", () => {
  it("draws a path link with no answer as a pending anchor", () => {
    const html = renderMarkdownToHtml("See [tasks](TASK_INDEX.md#open).", { links: new Map(), linksPending: true });
    expect(html).toBe(`<p>See <a ${PENDING_ATTRS} data-link-key="TASK_INDEX.md#open" ${PENDING_TITLE}>tasks</a>.</p>`);
  });

  it("draws a wiki link with no answer as pending, taking the brackets and showing its alias", () => {
    const html = renderMarkdownToHtml("a [[Plan#Goals|the plan]] b", { linksPending: true });
    expect(html).toBe(`<p>a <a ${PENDING_ATTRS} data-link-key="[[Plan#Goals]]" ${PENDING_TITLE}>the plan</a> b</p>`);
  });

  it("draws what is already answered, and only the rest as pending", () => {
    const lookup = answers({ "01.md": resolved("01.md"), "gone.md": { status: "broken" } });
    const html = renderMarkdownToHtml("[one](01.md) [gone](gone.md) [two](02.md) [[Three]]", { links: lookup, linksPending: true });
    expect(html).toContain('<a href="#" class="doc-chip-reading" data-doc-id="01.md">one</a>');
    expect(html).toContain(`<span class="link-unresolved" ${NOT_FOUND}>gone</span>`);
    expect(html).toContain(`data-link-key="02.md" ${PENDING_TITLE}>two</a>`);
    expect(html).toContain(`data-link-key="[[Three]]" ${PENDING_TITLE}>Three</a>`);
    expect(html.match(/class="link-pending"/g)).toHaveLength(2);
  });

  it("once the answers are final, draws a missing link as not found", () => {
    const html = renderMarkdownToHtml("[up](../../outside.md) and [[Gone]]", { links: new Map(), linksPending: false });
    expect(html).toBe(`<p><span class="link-unresolved" ${NOT_FOUND}>up</span> and <span class="link-unresolved" ${NOT_FOUND}>Gone</span></p>`);
  });

  it("once the answers are final but incomplete, says the link could not be checked", () => {
    const html = renderMarkdownToHtml("[one](01.md) and [[Plan|the plan]]", { linksPending: false, linksIncomplete: true });
    expect(html).toBe(`<p><span class="link-unresolved" ${UNCHECKED}>one</span> and <span class="link-unresolved" ${UNCHECKED}>the plan</span></p>`);
  });

  it("says only a link the host was never asked about could not be checked", () => {
    const html = renderMarkdownToHtml("[up](../../outside.md) and [new](new.md)", { links: new Map(), linksPending: false, linksUnasked: new Set(["new.md"]) });
    expect(html).toBe(`<p><span class="link-unresolved" ${NOT_FOUND}>up</span> and <span class="link-unresolved" ${UNCHECKED}>new</span></p>`);
  });

  it("never leaves a bare inert anchor for a path or wiki link in any tracked state", () => {
    const md = "[a](a.md) [b](<My Doc.md>) [c](My%20Doc.md#x) [[D]] [[E|e]]";
    for (const options of [{ linksPending: true }, { linksPending: false }, { linksPending: false, linksIncomplete: true }]) {
      const html = renderMarkdownToHtml(md, { links: new Map(), ...options });
      expect(html).not.toMatch(/<a href="#">/);
      expect(html.replace(/<[^>]*>/g, "")).not.toContain("[[");
      for (const anchor of html.match(/<a [^>]*>/g) ?? []) {
        expect(anchor).toContain('class="link-pending"');
      }
    }
  });

  it("escapes a hostile key into data-link-key only; the href stays #", () => {
    const md = '[x](<a"onmouseover=alert(1)&b.md>) [[Plan"><img src=x onerror=alert(1)>]]';
    const html = renderMarkdownToHtml(md, { linksPending: true });
    expect(hrefsOf(html)).toEqual(["#", "#"]);
    expect(html).not.toContain("<img");
    expect(html).not.toMatch(/"onmouseover/);
    expect(html).toContain('data-link-key="&lt;a&quot;onmouseover=alert(1)&amp;b.md&gt;"');
    expect(html).toContain('data-link-key="[[Plan&quot;&gt;&lt;img src=x onerror=alert(1)&gt;]]"');
  });

  it("changes nothing when the host tracks no answers", () => {
    const md = "[one](01.md) [[Plan]]";
    expect(renderMarkdownToHtml(md, { links: new Map() })).toBe('<p><a href="#">one</a> [[Plan]]</p>');
    expect(renderMarkdownToHtml(md, { linksIncomplete: true })).toBe('<p><a href="#">one</a> [[Plan]]</p>');
  });

  it("applies to one render only", () => {
    renderMarkdownToHtml("[one](01.md)", { linksPending: true });
    expect(renderMarkdownToHtml("[one](01.md)")).toBe('<p><a href="#">one</a></p>');
  });

  it("leaves outside, same-document, id and other-scheme links alone", () => {
    const md = "[w](https://example.com/a.md) [s](#goals) [p](mica://doc/d_plan) [u](mailto:a@b.example)";
    const tracked = renderMarkdownToHtml(md, { links: new Map(), linksPending: true, fragmentLinks: true });
    expect(tracked).toBe(renderMarkdownToHtml(md, { fragmentLinks: true }));
    expect(tracked).not.toContain("link-pending");
  });

  it("looks nothing up inside code spans and fences", () => {
    const html = renderMarkdownToHtml("`[a](a.md)` `[[B]]`\n\n```\n[[C]]\n```\n", { linksPending: true });
    expect(html).not.toContain("link-pending");
    expect(html).not.toContain("link-unresolved");
  });
});

describe("images", () => {
  it("draws every image as its alt text unless the host gives it an address", () => {
    for (const src of ["https://example.com/a.png", "a.png", "data:image/png;base64,AAAA", "javascript:alert(1)", "blob:https://example.com/1"]) {
      const html = renderMarkdownToHtml(`![safe alt](${src})`);
      expect(html).toBe("<p>safe alt</p>");
    }
    expect(renderMarkdownToHtml("![alt](http://example.com/x.png)")).toBe("<p>alt</p>");
  });

  it("loads an image from the host's address, always with no referrer", () => {
    const html = renderMarkdownToHtml("![a chart](charts/q3.png)", { images: (src) => `/files/${src}` });
    expect(html).toBe('<p><img src="/files/charts/q3.png" alt="a chart" referrerpolicy="no-referrer" loading="lazy" class="markdown-image"></p>');
    const mapped = renderMarkdownToHtml("![a](<my pic.png>)", { images: new Map([["my pic.png", "blob:https://app.example/0a1b-2c3d"]]) });
    expect(srcsOf(mapped)).toEqual(["blob:https://app.example/0a1b-2c3d"]);
    expect(mapped).toContain('referrerpolicy="no-referrer"');
  });

  it("checks the host's address, and shows the alt text for one it will not write", () => {
    for (const bad of [
      "javascript:alert(1)",
      "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=",
      "data:text/html;base64,AAAA",
      "data:image/png,raw",
      "//evil.example/a.png",
      "/a b.png",
      '/a.png" onerror="alert(1)',
      "vbscript:x",
      "file:///etc/passwd",
      "blob:",
      "",
    ]) {
      const html = renderMarkdownToHtml("![safe alt](a.png)", { images: () => bad });
      expect(html, bad).toBe("<p>safe alt</p>");
    }
    for (const good of ["/files/a.png", "img/a.png", "https://cdn.example/a.png", "blob:null/0a1b", "data:image/png;base64,iVBORw0KGgo="]) {
      expect(srcsOf(renderMarkdownToHtml("![x](a.png)", { images: () => good })), good).toEqual([good.replace(/&/g, "&amp;")]);
    }
    expect(renderMarkdownToHtml("![x](a.png)", { images: () => null })).toBe("<p>x</p>");
    expect(renderMarkdownToHtml("![x](a.png)", { images: new Map() })).toBe("<p>x</p>");
  });

  it("escapes the alt text and the address", () => {
    const html = renderMarkdownToHtml("![<script>alert(1)</script>](a.png)", { images: () => "/f/a.png?x=1&y=2" });
    expect(html).not.toContain("<script>");
    expect(html).toContain('alt="&lt;script&gt;alert(1)&lt;/script&gt;"');
    expect(html).toContain('src="/f/a.png?x=1&amp;y=2"');
    expect(renderMarkdownToHtml("![](a.png)", { images: () => "/a.png" })).toContain('alt=""');
  });

  it("reports every image the document names, once each, whether or not it was drawn", () => {
    const result = renderMarkdown("![a](one.png) ![b](<two two.png>) ![c](one.png) `![d](code.png)`", { images: (src) => (src === "one.png" ? "/one.png" : null) });
    expect(result.images).toEqual(["one.png", "two two.png"]);
    expect(srcsOf(result.html)).toEqual(["/one.png", "/one.png"]);
    expect(renderMarkdown("![a](one.png)").images).toEqual(["one.png"]);
  });
});

describe("address checks", () => {
  it("isSafeHostUrl allows http, https and local references only", () => {
    for (const good of ["https://example.com/a?b=c#d", "http://example.com", "/d/abc", "../a/b.html", "a.html", "#frag", "?q=1", "/résumé.html", "/a:b"]) {
      expect(isSafeHostUrl(good), good).toBe(true);
    }
    for (const bad of ["javascript:alert(1)", "data:text/html,x", "mailto:a@b.example", "//host/x", "\\\\host\\x", "/a\\b", "/a b", "/a\nb", " https://example.com", "https://exa mple.com", 'https://example.com/"', "https://example.com/<x>", "x".repeat(5000), "", null, undefined, 7]) {
      expect(isSafeHostUrl(bad), String(bad)).toBe(false);
    }
  });

  it("isSafeImageSrc also allows blob addresses and base64 raster data, never SVG data", () => {
    expect(isSafeImageSrc("blob:https://app.example/1234")).toBe(true);
    expect(isSafeImageSrc("data:image/webp;base64,UklGRg==")).toBe(true);
    expect(isSafeImageSrc("data:image/svg+xml;base64,PHN2Zz4=")).toBe(false);
    expect(isSafeImageSrc("data:image/png;base64,AAAA\" onerror=\"x")).toBe(false);
    expect(isSafeImageSrc("javascript:alert(1)")).toBe(false);
  });

  it("safeFragment keeps only what a section fragment can hold", () => {
    expect(safeFragment("next-steps")).toBe("next-steps");
    expect(safeFragment("install/code-2")).toBe("install/code-2");
    expect(safeFragment("résumé")).toBe("résumé");
    for (const bad of ["", "a b", '"><script>', "a.b", "x".repeat(257), null, undefined]) {
      expect(safeFragment(bad)).toBeNull();
    }
  });

  it("wikiLinkLabel shows the alias, or the target as written", () => {
    expect(wikiLinkLabel("[[Plan]]")).toBe("Plan");
    expect(wikiLinkLabel("[[Plan#Goals|the plan]]")).toBe("the plan");
    expect(wikiLinkLabel("[[Plan#Goals| ]]")).toBe("Plan#Goals");
    expect(wikiLinkLabel("[[Plan\\|the plan]]")).toBe("the plan");
    expect(wikiLinkLabel("[[Plan\\| ]]")).toBe("Plan");
  });
});

describe("helpers for a view", () => {
  it("docLinkTarget reads the document a click landed on", () => {
    const root = document.createElement("div");
    root.innerHTML = renderMarkdownToHtml("[**the** plan](plan.md#goals) [web](https://example.com) [[Other]]", {
      links: new Map<string, LinkResolution>([
        ["plan.md#goals", resolved("notes/plan.md", "goals")],
        ["[[Other]]", resolved("other.md")],
      ]),
    });
    const [plan, web, other] = Array.from(root.querySelectorAll("a"));
    expect(docLinkTarget(plan!.querySelector("strong"))).toEqual({ docId: "notes/plan.md", fragment: "goals" });
    expect(docLinkTarget(other!)).toEqual({ docId: "other.md", fragment: null });
    expect(docLinkTarget(web!)).toBeNull();
    expect(docLinkTarget(null)).toBeNull();
    const bare = document.createElement("a");
    bare.className = "doc-chip-reading";
    expect(docLinkTarget(bare)).toBeNull();
  });

  it("docLinkTarget takes nothing but an HTML anchor for a link, whatever class and attributes an element carries", () => {
    const root = document.createElement("div");
    const span = document.createElement("span");
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    const group = document.createElementNS("http://www.w3.org/2000/svg", "g");
    const drawnAnchor = document.createElementNS("http://www.w3.org/2000/svg", "a");
    for (const el of [span, group, drawnAnchor]) {
      el.setAttribute("class", "doc-chip-reading");
      el.setAttribute("data-doc-id", "planted");
    }
    const inside = document.createElementNS("http://www.w3.org/2000/svg", "rect");
    group.append(inside);
    svg.append(group, drawnAnchor);
    root.append(span, svg);
    for (const el of [span, group, inside, drawnAnchor]) expect(docLinkTarget(el)).toBeNull();
  });

  it("sectionLine finds the source line of a section, by the format library's fragments", () => {
    const doc = "# Guide\n\n## Install\n\n```sh\nnpm i\n```\n\n## Install\n\n<!--mica:c:abcdefghij-->## Résumé<!--/mica:c:abcdefghij-->\n";
    expect(sectionLine(doc, "guide")).toBe(1);
    expect(sectionLine(doc, "#install")).toBe(3);
    expect(sectionLine(doc, "install/code-1")).toBe(5);
    expect(sectionLine(doc, "install-1")).toBe(9);
    expect(sectionLine(doc, "r%C3%A9sum%C3%A9")).toBe(11);
    expect(sectionLine(doc, "INSTALL")).toBe(3);
    expect(sectionLine(doc, "nope")).toBeNull();
    expect(sectionLine(doc, "#")).toBeNull();
    // The line it names is the one a render with lineAttribute writes.
    const html = renderMarkdownToHtml(doc, { lineAttribute: true, fragmentLinks: true });
    expect(html).toContain(`<h2 data-md-line="${sectionLine(doc, "install-1")}"`);
  });
});
