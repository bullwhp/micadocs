// SPDX-License-Identifier: MIT
/**
 * The headless browser the end-to-end tests drive, through the
 * playwright-core package. Every page records what the tests check on every
 * run: requests to any origin but the page's own, content security policy
 * violations, and uncaught errors.
 */
import { chromium, type Browser, type Page } from "playwright-core";

export interface Watched {
  page: Page;
  /** URLs of requests to another origin. Blob addresses the page made itself are not requests to another origin. */
  foreign: string[];
  /** Directives the page broke. One the diagram frame's document broke starts with `frame: `. */
  violations: string[];
  /** Uncaught errors and errors on the console. One from the diagram frame's document starts with `frame: `. */
  errors: string[];
}

/**
 * The one thing the diagram frame's document reports on a page that works:
 * before it draws, the frame's script reads its own policy by asking for a
 * picture that touches no network, and the browser refuses it. A frame
 * makes the check once, and the browser reports the refusal once for each
 * policy the document is under: once in the browser build, whose frame
 * carries its policy in the document, and twice in the local build, whose
 * server sends the policy as a header as well.
 */
export const FRAME_CHECK = {
  violation: "frame: img-src data",
  error: /^frame: Loading the image 'data:image\/[^']*' violates the following Content Security Policy directive: "default-src 'none'"/,
};

/** What the page itself reported: everything but what the diagram frame's document did. */
export function ofThePage(w: Watched): { violations: string[]; errors: string[] } {
  return { violations: w.violations.filter((v) => !v.startsWith("frame: ")), errors: w.errors.filter((e) => !e.startsWith("frame: ")) };
}

/** What a page reported besides the diagram frame's check of its own policy, and how many times that check was reported. */
export function besidesFrameCheck(w: Watched): { violations: string[]; errors: string[]; checks: number } {
  return {
    violations: w.violations.filter((v) => v !== FRAME_CHECK.violation),
    errors: w.errors.filter((e) => !FRAME_CHECK.error.test(e)),
    checks: w.violations.filter((v) => v === FRAME_CHECK.violation).length,
  };
}

let shared: Browser | null = null;

export async function browser(): Promise<Browser> {
  shared ??= await chromium.launch({ headless: true });
  return shared;
}

export async function closeBrowser(): Promise<void> {
  await shared?.close();
  shared = null;
}

export async function watchedPage(origin: string): Promise<Watched> {
  const context = await (await browser()).newContext({ bypassCSP: false });
  const page = await context.newPage();
  const watched: Watched = { page, foreign: [], violations: [], errors: [] };
  page.on("request", (req) => {
    const url = req.url();
    if (url.startsWith("blob:") || url.startsWith("data:")) {
      if (url.startsWith("data:")) watched.foreign.push("data: address");
      return;
    }
    if (new URL(url).origin !== origin) watched.foreign.push(url);
  });
  page.on("pageerror", (err) => watched.errors.push(err.message));
  // What a frame inside the page asked for: its document and its scripts. An error the console places in one of them is the frame's.
  const framed = new Set<string>();
  page.on("request", (req) => {
    if (req.frame() !== page.mainFrame()) framed.add(req.url());
  });
  page.on("console", (msg) => {
    if (msg.type() === "error") watched.errors.push(`${framed.has(msg.location().url) ? "frame: " : ""}${msg.text()}`);
  });
  await page.exposeFunction("__deskViolation", (directive: string) => watched.violations.push(directive));
  await page.addInitScript(() => {
    document.addEventListener("securitypolicyviolation", (e) => {
      (window as unknown as { __deskViolation(d: string): void }).__deskViolation(`${window === window.top ? "" : "frame: "}${e.effectiveDirective} ${e.blockedURI}`);
    });
  });
  return watched;
}

/** What a page did with `window.open` since `recordOpens` was called. */
export type Opened = [url: string, target: string, features: string];

/**
 * Replace the page's `window.open` with one that records its arguments and
 * opens nothing, so a test can follow a web link without leaving the app's
 * origin.
 */
export async function recordOpens(page: Page): Promise<() => Promise<Opened[]>> {
  await page.evaluate(() => {
    const opened: unknown[][] = [];
    (window as unknown as { __opened: unknown[][] }).__opened = opened;
    window.open = (...args: unknown[]) => {
      opened.push(args.map(String));
      return null;
    };
  });
  return () => page.evaluate(() => (window as unknown as { __opened: Opened[] }).__opened);
}

/**
 * The empty state's link to hosted Mica: one plain link and one sentence,
 * opened in a new tab with no opener and no referrer, with nothing added to
 * the address and no request made by the app.
 */
export async function expectMicaLink(w: Watched): Promise<void> {
  const link = w.page.getByRole("link", { name: "Open this folder in Mica" });
  await link.waitFor();
  const attributes = await link.evaluate((a) => Object.fromEntries(a.getAttributeNames().map((n) => [n, a.getAttribute(n)])));
  if (JSON.stringify(attributes) !== JSON.stringify({ href: "https://micadocs.com", target: "_blank", rel: "noopener noreferrer", referrerpolicy: "no-referrer" })) {
    throw new Error(`unexpected attributes on the link: ${JSON.stringify(attributes)}`);
  }
  const text = await w.page.locator(".mica-link").innerText();
  if (text !== "Open this folder in Mica. Hosted Mica opens the same files and adds what needs a server, such as sharing and live co-editing.") throw new Error(`unexpected text beside the link: ${text}`);
  const count = await w.page.locator('a[href*="micadocs.com"]').count();
  if (count !== 1) throw new Error(`expected one link to hosted Mica, found ${count}`);
  const opened = await recordOpens(w.page);
  await link.click();
  const calls = await opened();
  if (JSON.stringify(calls) !== JSON.stringify([["https://micadocs.com/", "_blank", "noopener,noreferrer"]])) throw new Error(`unexpected window.open calls: ${JSON.stringify(calls)}`);
  if (w.foreign.length > 0) throw new Error(`the app asked another origin: ${w.foreign.join(", ")}`);
}
