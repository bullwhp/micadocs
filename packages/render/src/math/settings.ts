// SPDX-License-Identifier: MIT
/**
 * The typesetter's settings: fixed here, in one place, and never read from a
 * document. Each line is a control, however much removing it may look like
 * tidying:
 *
 * - `trust: false`: `\href`, `\url`, `\includegraphics`, `\htmlClass`,
 *   `\htmlId`, `\htmlStyle` and `\htmlData` are refused, so math cannot make
 *   a link, fetch an image or name a class, id, style or data attribute.
 * - `throwOnError: true`: a parse error throws, and the caller shows the
 *   source as text with the message, never the typesetter's own error markup.
 * - `maxExpand: 1000`: stops `\def` and `\edef` expansion bombs.
 * - `maxSize: 10` (em): `\rule`, `\kern` and sized boxes cannot cover the page.
 * - `output: "htmlAndMathml"`: HTML for the eye, MathML for a screen reader.
 *   Both go through the sanitizer.
 * - A fresh `macros` object for every expression (`katexOptions`): a `\gdef`
 *   is written into the object the typesetter was handed, so a shared one
 *   would let one expression, or one document, redefine `\frac` for the next.
 * - `\message`, `\errmessage` and `\show` print to the console. Each
 *   expression's macros replace them with nothing, so document text never
 *   reaches a log.
 * - `strict` records non-fatal warnings as a code, never text, instead of
 *   writing them to the console or throwing.
 * - A cap of 5,000 characters of source, checked before typesetting starts.
 */
import type { KatexOptions } from "katex";

/** Characters of LaTeX one expression may hold. Longer source is shown as text with a fixed message. */
export const MATH_SOURCE_CAP = 5000;

/** Every setting that is the same for every expression. Frozen: nothing may change it at run time. */
export const KATEX_FIXED_SETTINGS = Object.freeze({
  trust: false,
  throwOnError: true,
  maxExpand: 1000,
  maxSize: 10,
  output: "htmlAndMathml",
  globalGroup: false,
  fleqn: false,
  leqno: false,
  colorIsTextColor: false,
} as const);

/** Swallows one argument: what `\message{...}`, `\errmessage{...}` and `\show\x` expand to. */
function gobbleOne(context: { consumeArgs: (count: number) => unknown }): string {
  context.consumeArgs(1);
  return "";
}

/** A new macros object for one expression. Never cache or share the result. */
export function freshMacros(): Record<string, unknown> {
  return {
    "\\message": gobbleOne,
    "\\errmessage": gobbleOne,
    "\\show": gobbleOne,
  };
}

/** The options for one typesetting call. `warnings` collects the codes of non-fatal strict-mode warnings. */
export function katexOptions(displayMode: boolean, warnings: string[] = []): KatexOptions {
  return {
    ...KATEX_FIXED_SETTINGS,
    displayMode,
    macros: freshMacros() as KatexOptions["macros"],
    strict: (errorCode: string) => {
      warnings.push(errorCode);
      return "ignore";
    },
  };
}
