// SPDX-License-Identifier: MIT
/**
 * The browser's Trusted Types, as far as the app uses them. Under the
 * page's content security policy a string cannot be parsed as HTML or
 * started as a worker unless a named policy made it, and the policy lists
 * the names that may exist. The app has two of its own, each in the module
 * that needs it, and each passes one thing only; the packages it draws with
 * have one each; and `default` is the rule for the one library that cannot
 * be given a policy.
 */

/** The policy that passes the renderer's HTML, and nothing else, into the page (rendered-html.ts). */
export const HTML_POLICY = "micadocs-desk-render";
/** The policy that passes the chart worker's address, and no other, to `new Worker` (page.ts). */
export const WORKER_POLICY = "micadocs-desk-worker";

/** What a policy checks. Each function returns its input to pass it, or throws. */
export interface TrustedRules {
  createHTML?(input: string, type?: string, sink?: string): string;
  createScriptURL?(input: string): string;
}

/**
 * A policy's makers. They return the browser's trusted objects; they are
 * typed as the strings the page's own interfaces declare they take.
 */
export interface TrustedPolicy {
  createHTML(input: string): string;
  createScriptURL(input: string): string;
}

/**
 * Create the policy `name`. Null in a browser without Trusted Types, where a
 * plain string is taken, and null where the page's policy does not allow the
 * name: there the browser refuses the plain string, so what needed the
 * policy fails and nothing gets through unchecked.
 */
export function trustedPolicy(name: string, rules: TrustedRules): TrustedPolicy | null {
  const factory = (globalThis as { trustedTypes?: { createPolicy(name: string, rules: TrustedRules): TrustedPolicy } }).trustedTypes;
  try {
    return factory ? factory.createPolicy(name, rules) : null;
  } catch {
    return null;
  }
}

/**
 * Install the default policy: what the browser asks about a string that
 * reaches an HTML sink with no named policy behind it.
 *
 * It passes one thing: a string with no `<` in it, set as an element's
 * content. Without that character the parser can open no tag, whatever
 * element it is parsing inside, so such a string can only ever become text.
 * Every other string, and every other sink, is refused, and the code that
 * tried gets an error. So nothing reaches the page as HTML except through a
 * named policy.
 *
 * The diagram library is why this policy exists. It cannot be handed a
 * policy, and it writes each diagram's style sheet with `style.innerHTML`:
 * a string of CSS. The browser tests find nothing else that reaches this
 * policy and passes. What it refuses is the diagram library setting markup
 * from a string, for an icon or for math inside a diagram; that block then
 * shows the refusal in place of a drawing.
 */
export function installDefaultPolicy(): void {
  trustedPolicy("default", {
    createHTML(input, _type, sink) {
      if (sink === "Element innerHTML" && !input.includes("<")) return input;
      throw new TypeError("this page does not parse markup from a string");
    },
  });
}
