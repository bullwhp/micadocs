// SPDX-License-Identifier: MIT
/**
 * A stand-in for a page that enforces Trusted Types, for the test DOM, which
 * has none of it.
 *
 * `enforceTrustedTypes` gives the window a `trustedTypes` factory that
 * allows only the policy names it is told, and wraps every place the test
 * DOM parses a string as markup. A wrapped place takes a value a policy
 * made. A plain string is offered to the page's `default` policy, if there
 * is one, and otherwise refused with a `TypeError`, as a browser refuses
 * it. Everything that happened is kept, so a test can say exactly which
 * policies were made, what each passed, and which plain strings arrived
 * where.
 *
 * It follows the browser's rules as far as a test needs them, and is not a
 * browser: what a real page refuses is checked in the browser suites.
 */

/** What a policy checks. A function returns the string to pass, or throws. */
export interface PolicyRules {
  createHTML?(input: string, ...more: unknown[]): string | null | undefined;
  createScript?(input: string, ...more: unknown[]): string | null | undefined;
  createScriptURL?(input: string, ...more: unknown[]): string | null | undefined;
}

/** A plain string that reached a place that parses markup. */
export interface PlainString {
  /** The place, named as a browser names it: `Element innerHTML`, `DOMParser parseFromString`. */
  sink: string;
  /** Whether the string could open a tag at all. */
  markup: boolean;
  /** The start of the string. */
  sample: string;
  /** Whether the page's `default` policy passed it. False means the browser would have thrown. */
  passed: boolean;
}

export interface EnforcedPage {
  /** The names of the policies that were made, in order. */
  created: string[];
  /** The names the page refused to make a policy for. */
  refusedNames: string[];
  /** The rules each policy was made with, by name: how a test calls a policy from outside the module that owns it. */
  rules: Map<string, PolicyRules>;
  /** Every string a named policy passed, with the policy's name. */
  passed: { policy: string; input: string }[];
  /** Every plain string that reached a place that parses markup. */
  plain: PlainString[];
  /** Put the test DOM back as it was. */
  restore(): void;
}

export interface EnforceOptions {
  /** The names in the page's `trusted-types` directive. */
  allow: readonly string[];
  /** Whether the directive carries `'allow-duplicates'`. */
  allowDuplicates?: boolean;
}

const BRAND = Symbol("trusted value");

/** A value a policy made. It reads as its string. */
class TrustedValue {
  readonly [BRAND] = true;
  constructor(
    readonly kind: "TrustedHTML" | "TrustedScript" | "TrustedScriptURL",
    private readonly value: string,
  ) {}
  toString(): string {
    return this.value;
  }
}

function isTrusted(value: unknown, kind: TrustedValue["kind"]): value is TrustedValue {
  return typeof value === "object" && value !== null && BRAND in value && (value as TrustedValue).kind === kind;
}

/** The attributes a browser guards, as `getAttributeType` answers for them. */
function attributeType(tag: string, attribute: string): string | null {
  const name = attribute.toLowerCase();
  if (name.startsWith("on")) return "TrustedScript";
  const element = tag.toLowerCase();
  if (element === "iframe" && name === "srcdoc") return "TrustedHTML";
  if ((element === "script" || element === "embed") && name === "src") return "TrustedScriptURL";
  if (element === "object" && (name === "data" || name === "codebase")) return "TrustedScriptURL";
  return null;
}

export function enforceTrustedTypes(options: EnforceOptions): EnforcedPage {
  const win = window as unknown as Record<string, unknown> & typeof globalThis;
  const page: EnforcedPage = { created: [], refusedNames: [], rules: new Map(), passed: [], plain: [], restore: () => {} };
  let defaultRules: PolicyRules | null = null;

  const make = (policy: string, kind: TrustedValue["kind"], rule: PolicyRules[keyof PolicyRules], input: unknown, more: unknown[]): TrustedValue => {
    if (!rule) throw new TypeError(`Policy ${policy}'s options did not specify a rule for ${kind}.`);
    const text = String(input);
    const out = rule(text, ...more);
    if (policy !== "default") page.passed.push({ policy, input: text });
    return new TrustedValue(kind, String(out ?? ""));
  };

  win.trustedTypes = {
    createPolicy(name: string, rules: PolicyRules) {
      const duplicate = page.created.includes(name);
      if (!options.allow.includes(name) || (duplicate && (name === "default" || !options.allowDuplicates))) {
        page.refusedNames.push(name);
        throw new TypeError(`Policy "${name}" disallowed.`);
      }
      page.created.push(name);
      page.rules.set(name, rules);
      if (name === "default") defaultRules = rules;
      return {
        name,
        createHTML: (input: unknown, ...more: unknown[]) => make(name, "TrustedHTML", rules.createHTML, input, more),
        createScript: (input: unknown, ...more: unknown[]) => make(name, "TrustedScript", rules.createScript, input, more),
        createScriptURL: (input: unknown, ...more: unknown[]) => make(name, "TrustedScriptURL", rules.createScriptURL, input, more),
      };
    },
    isHTML: (value: unknown) => isTrusted(value, "TrustedHTML"),
    isScript: (value: unknown) => isTrusted(value, "TrustedScript"),
    isScriptURL: (value: unknown) => isTrusted(value, "TrustedScriptURL"),
    getAttributeType: attributeType,
    get emptyHTML() {
      return new TrustedValue("TrustedHTML", "");
    },
    get defaultPolicy() {
      return defaultRules;
    },
  };

  /** The string a guarded place may parse, or a `TypeError` where a browser would refuse. */
  const admit = (value: unknown, sink: string): string => {
    if (isTrusted(value, "TrustedHTML")) return value.toString();
    const text = String(value);
    const record: PlainString = { sink, markup: text.includes("<"), sample: text.slice(0, 80), passed: false };
    page.plain.push(record);
    const answer = defaultRules?.createHTML ? defaultRules.createHTML(text, "TrustedHTML", sink) : null;
    if (answer === null || answer === undefined) throw new TypeError(`This document requires 'TrustedHTML' assignment. (${sink})`);
    record.passed = true;
    return String(answer);
  };

  const undo: (() => void)[] = [];
  /** Wrap a property's setter so that what is set passes `admit` first. */
  const guardSetter = (proto: object | undefined, property: string, sink: string): void => {
    const descriptor = proto && Object.getOwnPropertyDescriptor(proto, property);
    const set = descriptor?.set;
    if (!proto || !descriptor || !set) return;
    Object.defineProperty(proto, property, {
      ...descriptor,
      set(this: unknown, value: unknown) {
        set.call(this, admit(value, sink));
      },
    });
    undo.push(() => Object.defineProperty(proto, property, descriptor));
  };
  /** Wrap a method so that the argument at `index` passes `admit` first. */
  const guardMethod = (proto: object | undefined, method: string, index: number, sink: string): void => {
    const descriptor = proto && Object.getOwnPropertyDescriptor(proto, method);
    const original = descriptor?.value as ((...args: unknown[]) => unknown) | undefined;
    if (!proto || !descriptor || typeof original !== "function") return;
    Object.defineProperty(proto, method, {
      ...descriptor,
      value(this: unknown, ...args: unknown[]) {
        args[index] = admit(args[index], sink);
        return original.apply(this, args);
      },
    });
    undo.push(() => Object.defineProperty(proto, method, descriptor));
  };
  const proto = (name: string): object | undefined => (win[name] as { prototype?: object } | undefined)?.prototype;

  guardSetter(proto("Element"), "innerHTML", "Element innerHTML");
  guardSetter(proto("Element"), "outerHTML", "Element outerHTML");
  guardSetter(proto("ShadowRoot"), "innerHTML", "ShadowRoot innerHTML");
  guardSetter(proto("HTMLIFrameElement"), "srcdoc", "HTMLIFrameElement srcdoc");
  guardMethod(proto("Element"), "insertAdjacentHTML", 1, "Element insertAdjacentHTML");
  guardMethod(proto("DOMParser"), "parseFromString", 0, "DOMParser parseFromString");
  guardMethod(proto("Range"), "createContextualFragment", 0, "Range createContextualFragment");
  guardMethod(proto("Document"), "write", 0, "Document write");
  guardMethod(proto("Document"), "writeln", 0, "Document writeln");

  page.restore = () => {
    for (const step of undo.splice(0).reverse()) step();
    delete win.trustedTypes;
  };
  return page;
}
