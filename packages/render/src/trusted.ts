// SPDX-License-Identifier: MIT
/**
 * The package's one Trusted Types policy, `micadocs-render`.
 *
 * A page that sends `require-trusted-types-for 'script'` has the browser
 * refuse any plain string handed to something that parses markup. In this
 * package only the two sanitizers do that: each hands the sanitizing library
 * a string, a document's raw HTML or the typesetter's output, and the library
 * parses it in a document of its own, where nothing runs and nothing loads,
 * in order to clean it. What comes back is a tree of nodes, which the closed
 * emitter or the closed rebuild then reads. Nothing in this package puts a
 * markup string in the page.
 *
 * So the policy has one job, and it is held to it three ways:
 *
 * - It passes a string only while `sanitizeToFragment` below is running:
 *   that is, only on the string's way into the sanitizing library's parser.
 *   A call at any other time throws.
 * - The policy object is known to this module and to the sanitizing library's
 *   two instances, which are private to their own modules. Nothing exports
 *   it, and no function here hands a caller back a trusted value: the answer
 *   is always a fragment of sanitized nodes.
 * - It has no rule for script or for a script's address, so it can never
 *   pass either.
 *
 * It is made once, the first time a sanitizer runs, and only where the
 * browser has Trusted Types. Both sanitizers share it, so the library never
 * makes a policy of its own and no name is used twice. Where the page's
 * `trusted-types` directive does not list the name, the browser refuses to
 * make it; the sanitizers then run as they would without this module, and
 * the page's other policies decide.
 */
import type { Config, DOMPurify as Purifier } from "dompurify";

/** The policy's name, for a page's `trusted-types` directive. */
export const TRUSTED_TYPES_POLICY_NAME = "micadocs-render";

type SanitizerPolicy = NonNullable<Config["TRUSTED_TYPES_POLICY"]>;

/** The part of the browser's policy factory this module calls. */
interface PolicyFactory {
  createPolicy(name: string, rules: { createHTML(input: string): string }): SanitizerPolicy;
}

/** Above zero only while a string is on its way into the sanitizing library. */
let sanitizing = 0;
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
          if (sanitizing === 0) throw new TypeError(`${TRUSTED_TYPES_POLICY_NAME} passes markup only into this package's own sanitizers`);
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
  sanitizing++;
  try {
    return instance.sanitize(dirty, { ...config, ...(own ? { TRUSTED_TYPES_POLICY: own } : {}), RETURN_DOM_FRAGMENT: true });
  } finally {
    sanitizing--;
  }
}
