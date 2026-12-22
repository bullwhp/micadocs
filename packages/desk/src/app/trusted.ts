// SPDX-License-Identifier: MIT
/**
 * The browser's Trusted Types, as far as the app uses them. Under the
 * page's content security policy a string cannot be parsed as HTML or
 * started as a worker unless a named policy made it, and the policy lists
 * the names that may exist. The app has two of its own, each in the module
 * that needs it, and each passes one thing only, and the packages it draws
 * with have one each. There is no `default` policy: a string that reaches a
 * parser with no named policy behind it is refused. The diagram library,
 * which cannot be handed a policy, runs in the diagram frame and never in
 * the page.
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
