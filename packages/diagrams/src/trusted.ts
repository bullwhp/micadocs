// SPDX-License-Identifier: MIT
/**
 * The package's one Trusted Types policy, `micadocs-diagrams`.
 *
 * A page that sends `require-trusted-types-for 'script'` has the browser
 * refuse any plain string handed to something that parses markup. This
 * package parses markup in two places, each in a document of its own,
 * where nothing runs and nothing loads:
 *
 * - the sanitizing library, which reads a renderer's raw SVG in order to
 *   clean it, and reads character references for the check of a diagram's
 *   source, which takes only text from the answer, to look at and never to
 *   show (`sanitize-svg.ts`);
 * - the dash fix, which reads the diagram library's SVG before the
 *   sanitizer does (`mermaid-fixes.ts`), and hands on a string that the
 *   sanitizer then reads like any other.
 *
 * Nothing in this package puts a markup string in the page: a drawing gets
 * there as nodes, built again one by one from the sanitized tree.
 *
 * So the policy has one job, and it is held to it three ways:
 *
 * - It passes a string only while one of the two functions below is
 *   running: that is, only on the string's way into a parser whose document
 *   is never the page. A call at any other time throws.
 * - The policy object is known to this module and to the sanitizing
 *   library's one instance, which is private to its own module. Nothing
 *   exports it, and no function here hands a caller back a trusted value:
 *   the answers are a fragment of sanitized nodes and a parsed document.
 * - It has no rule for script or for a script's address, so it can never
 *   pass either. The chart worker is not started through it.
 *
 * It is made once, the first time it is needed, and only where the browser
 * has Trusted Types. The sanitizing library is given it, so the library
 * never makes a policy of its own. Where the page's `trusted-types`
 * directive does not list the name, the browser refuses to make it; both
 * places then hand over a plain string, as they would without this module,
 * and the page's other policies decide.
 */
import type { Config, DOMPurify as Purifier } from "dompurify";

/** The policy's name, for a page's `trusted-types` directive. */
export const TRUSTED_TYPES_POLICY_NAME = "micadocs-diagrams";

type SanitizerPolicy = NonNullable<Config["TRUSTED_TYPES_POLICY"]>;

/** The part of the browser's policy factory this module calls. */
interface PolicyFactory {
  createPolicy(name: string, rules: { createHTML(input: string): string }): SanitizerPolicy;
}

/** Above zero only while a string is on its way into one of the two parsers. */
let parsing = 0;
/** The policy, null where there is none to be had, undefined until the first try. */
let made: SanitizerPolicy | null | undefined;

function policy(): SanitizerPolicy | null {
  if (made !== undefined) return made;
  made = null;
  const factory = typeof window === "undefined" ? undefined : (window as unknown as { trustedTypes?: PolicyFactory }).trustedTypes;
  if (factory && typeof factory.createPolicy === "function") {
    try {
      made = factory.createPolicy(TRUSTED_TYPES_POLICY_NAME, {
        createHTML(input) {
          if (parsing === 0) throw new TypeError(`${TRUSTED_TYPES_POLICY_NAME} passes markup only into this package's own sanitizer`);
          return input;
        },
      });
    } catch {
      // The page does not allow the name. Nothing here is trusted on its behalf.
      made = null;
    }
  }
  return made;
}

/** What a caller may configure. The policy and the kind of answer are this module's to set. */
export type SanitizerConfig = Omit<Config, "TRUSTED_TYPES_POLICY" | "RETURN_TRUSTED_TYPE" | "RETURN_DOM" | "RETURN_DOM_FRAGMENT" | "IN_PLACE">;

/**
 * `dirty` cleaned by `instance` under `config`, as a fragment of nodes, or
 * null when the library has nothing to give back. On a page with Trusted
 * Types the library parses `dirty` through this package's policy and makes
 * none of its own.
 */
export function sanitizeToFragment(instance: Purifier, dirty: string, config: SanitizerConfig): DocumentFragment | null {
  const own = policy();
  parsing++;
  try {
    return instance.sanitize(dirty, { ...config, ...(own ? { TRUSTED_TYPES_POLICY: own } : {}), RETURN_DOM_FRAGMENT: true });
  } finally {
    parsing--;
  }
}

/**
 * `markup` parsed as HTML into a document of its own. Scripts in such a
 * document do not run, and nothing in it loads or is shown. The document is
 * for reading: whatever markup is taken out of it must still pass the
 * sanitizer before it reaches the page.
 */
export function parseInertHtml(markup: string): Document {
  const own = policy();
  parsing++;
  try {
    // The trusted value goes straight into the parser and nowhere else.
    const input = own ? (own.createHTML(markup) as unknown as string) : markup;
    return new DOMParser().parseFromString(input, "text/html");
  } finally {
    parsing--;
  }
}
