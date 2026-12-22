// SPDX-License-Identifier: MIT
/**
 * Reading text for the names of what a style loads.
 *
 * The diagram library writes parts of a diagram into the page's styles, and
 * `mermaid.ts` refuses a diagram before it is drawn if any part of it names
 * something a style would load. This module is the reading: given a text,
 * could any stage between the source and the browser's style parser take it
 * for `url(` or one of the other names.
 *
 * It does not work out the one thing a text means. A stage that reads the
 * text differently from this module would then let a name through. It takes
 * every reading there is instead, each as wide as the widest reader, looks
 * at the text after each, and reads the results again until nothing new
 * comes of it:
 *
 * - character references, resolved by the browser's own HTML parser, which
 *   is what resolves them for the library: `&name;` and `&#123;` as markup
 *   has them, `#name;` and `#123;` as the diagram language has them, and
 *   the marks the library puts in their place while it works;
 * - CSS escapes;
 * - comments, which the library's style sheet step takes out.
 *
 * A text with more readings than a small bound is refused: nobody writes
 * that by accident.
 */
import { readCharacterReferences } from "./sanitize-svg.js";

/**
 * What makes a browser load an address from a style: `url()`, the image
 * functions that take an address as a string, and the two at-rules that
 * load. `image(` counts only before a string, which is the one form that
 * loads, so that a label reading "image(s)" is left alone.
 *
 * A style sheet reads a name without regard to case, and a letter of it may
 * be a CSS escape. Each letter is matched in every way it could be written,
 * and more widely than a browser reads it: as itself, after a backslash, or
 * as its hex code after a backslash, with any number of zeros before the
 * code and any white space after it. Between two letters may stand what a
 * stage on the way drops: a NUL, a backslash before a line break, or a
 * semicolon, which the library takes out of a style statement in two
 * places. So `\75rl(`, `\000075 rl(`, `u\rl(` and `u;rl(` all count as
 * `url(`, and so do spellings a browser would not read that way.
 */
const STYLE_LOADER_RE = (() => {
  const dropped = String.raw`(?:\\[\n\r\f]+|[\0;])*`;
  const letter = (character: string): string => {
    if (!/[a-z-]/.test(character)) return `\\${character}`;
    const codes = [...new Set([character, character.toUpperCase()])].map((form) => form.charCodeAt(0).toString(16));
    return String.raw`(?:${character}|\\${character}|\\0*(?:${codes.join("|")})[ \t\n\r\f]*)`;
  };
  const name = (text: string): string => [...text].map(letter).join(dropped);
  const names = ["url(", "image-set(", "cross-fade(", "src(", "@import", "@font-face"].map(name);
  names.push(String.raw`${name("image(")}\s*(?:(?:${name("ltr")}|${name("rtl")})\s*)?["']`);
  return new RegExp(names.join("|"), "i");
})();

/**
 * A comment in a style: the library's style sheet step takes out both forms
 * before the browser reads the sheet, which joins what stood on either side:
 * `u`, a comment and `rl(` become `url(`. One that does not end runs to the
 * end of the text.
 */
const STYLE_COMMENT_RE = /\/\*[^]*?(?:\*\/|$)|\/\/[^\n\r]*(?:\r\n|[\n\r]|$)/g;

/** A CSS escape: a backslash and up to six hex digits with one white space after them (a carriage return and a line feed are one), or a backslash and any other character. */
const CSS_ESCAPE_RE = /\\(?:([0-9a-f]{1,6})(?:\r\n|[ \t\n\r\f])?|([^\n]))/gi;

function characterOf(code: number): string {
  return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : String.fromCharCode(0xfffd);
}

const withoutEscapes = (text: string): string =>
  text.replace(CSS_ESCAPE_RE, (_all, hex?: string, other?: string) => (hex ? characterOf(Number.parseInt(hex, 16)) : (other ?? "")));

// ── Character references ─────────────────────────────────────────────────────

/**
 * The marks the library writes in place of a reference before its grammar
 * reads a diagram: `#name;` becomes the first mark, the name and the last
 * mark, and `#123;` the same with one more character after the first mark.
 * After drawing it turns them into `&name;` and `&#123;`, and the browser's
 * HTML parser resolves those. A text that already holds the marks is turned
 * the same way, so they are read here as the references they become.
 */
const MARK_START = String.fromCharCode(0xfb02, 0xb0);
const MARK_NUMBER = String.fromCharCode(0xb0);
const MARK_END = String.fromCharCode(0xb6, 0xdf);

/** Whether `text` holds one of the library's marks for a reference. */
export const hasReferenceMark = (text: string): boolean => text.includes(MARK_START) || text.includes(MARK_END);

/** `text` with the library's marks turned into references, in the library's own three steps. */
const withoutMarks = (text: string): string =>
  text
    .split(MARK_START + MARK_NUMBER)
    .join("&#")
    .split(MARK_START)
    .join("&")
    .split(MARK_END)
    .join(";");

/** A reference as markup has it. The last semicolon may be missing: the parser resolves a number without one, and some names. */
const REFERENCE_RE = /&(?:#[xX]?[0-9a-fA-F]+|[A-Za-z0-9]+);?/g;
/** A reference as the diagram language has it. The library takes any run of word characters for the name. */
const LANGUAGE_REFERENCE_RE = /#\w+;/g;
/** A hex number written the diagram language's way. The library does not resolve this one, and it is read here all the same. */
const LANGUAGE_HEX_RE = /#x[0-9a-f]+;/gi;

/** What the parser made of references asked about before, kept to save asking again. Nothing depends on an answer still being here. */
const remembered = new Map<string, string>();
const MAX_REMEMBERED = 2_000;

/**
 * What the browser's HTML parser makes of each of `references`, asked
 * through the sanitizer's own parse (`readCharacterReferences`). A name the
 * parser does not know is tried again in small letters, so that `&LPAR;`
 * counts as `&lpar;`. The answer holds every reference asked about. Throws
 * where the page gives the sanitizer no parser, which is also where nothing
 * can be drawn.
 */
function learn(references: Iterable<string>): Map<string, string> {
  const answers = new Map<string, string>();
  const asked: string[] = [];
  for (const reference of new Set(references)) {
    const known = remembered.get(reference);
    if (known === undefined) asked.push(reference);
    else answers.set(reference, known);
  }
  if (asked.length === 0) return answers;
  const tried = asked.flatMap((reference) => [reference, reference.toLowerCase()]);
  const read = readCharacterReferences(tried);
  if (!read) throw new Error("a character reference could not be read");
  // What is remembered is thrown away when it grows too large, only after this call's own answers are in hand.
  if (remembered.size + asked.length > MAX_REMEMBERED) remembered.clear();
  asked.forEach((reference, index) => {
    const exact = read[index * 2]!;
    const small = read[index * 2 + 1]!;
    const value = exact !== reference ? exact : small !== tried[index * 2 + 1] ? small : reference;
    answers.set(reference, value);
    if (remembered.size < MAX_REMEMBERED) remembered.set(reference, value);
  });
  return answers;
}

/**
 * `text` with each match of `pattern` replaced by what the parser makes of
 * the reference `written` turns it into. A match the parser leaves as it is
 * stays as it was written.
 */
function resolving(text: string, pattern: RegExp, written: (match: string) => string): string {
  const matches = text.match(pattern);
  if (!matches) return text;
  const answers = learn(matches.map(written));
  return text.replace(pattern, (match) => {
    const reference = written(match);
    const value = answers.get(reference);
    // Every match was asked about a moment ago. One with no answer has not been read, and is not to be taken for plain text.
    if (value === undefined) throw new Error("a character reference could not be read");
    return value === reference ? match : value;
  });
}

/** Every reading of a text, each over the whole of it. */
const READINGS: Array<(text: string) => string> = [
  // As markup: `&name;` and `&#123;`.
  (text) => resolving(text, REFERENCE_RE, (match) => match),
  // As the diagram language: `#123;` is `&#123;`, and `#name;` is `&name;`.
  (text) => resolving(text, LANGUAGE_REFERENCE_RE, (match) => (/^#\d+;$/.test(match) ? `&${match}` : `&${match.slice(1)}`)),
  (text) => resolving(text, LANGUAGE_HEX_RE, (match) => `&${match}`),
  // The library's marks, as the references it turns them into.
  (text) => (hasReferenceMark(text) ? withoutMarks(text) : text),
  withoutEscapes,
  (text) => text.replace(STYLE_COMMENT_RE, ""),
];

/** The most readings of one text that are looked at. A text with more is refused. */
const MAX_READINGS = 64;

/**
 * Whether any reading of `text` spells something for a style to load. The
 * text is looked at as it stands and after each reading, and each result is
 * read again in every way, until nothing new comes of it. Throws where a
 * reference cannot be read because the page gives the sanitizer no parser;
 * a caller counts that as naming an address.
 */
export function spellsLoader(text: string): boolean {
  const forms = [text];
  const seen = new Set(forms);
  for (let index = 0; index < forms.length; index++) {
    const form = forms[index]!;
    if (STYLE_LOADER_RE.test(form.toLowerCase())) return true;
    for (const read of READINGS) {
      const next = read(form);
      if (next === form || seen.has(next)) continue;
      if (forms.length >= MAX_READINGS) return true;
      seen.add(next);
      forms.push(next);
    }
  }
  return false;
}

// ── Style statements ─────────────────────────────────────────────────────────

/**
 * The start of a `classDef`, `style` or `linkStyle` statement: the word,
 * with white space after it. The word may stand anywhere on a line, because
 * some kinds of diagram take several statements on one. This also takes a
 * label that has the word `style` and a space in it for a statement: no
 * rule that left such a label alone could be shown to hold for the grammar
 * of every kind of diagram.
 */
const STYLE_KEYWORD_RE = /\b(?:classDef|style|linkStyle)(?=\s)/gi;
/**
 * What follows the word in the kinds of diagram that let a statement run
 * over a line break (state and block diagrams): the names it is for, with
 * white space of any kind before, between and after them. The styles then
 * run to the end of the line they start on.
 */
const STYLE_NAMES_RE = /\s+\w+(?:\s*,\s*\w+)*\s*/y;

const lineEnd = (text: string, from: number): number => {
  const at = text.indexOf("\n", from);
  return at < 0 ? text.length : at;
};

/**
 * The text of each style statement in `text`: from after the word to the
 * end of its line, and where nothing but names follows the word on its
 * line, to the end of the line the styles are on.
 */
function* styleStatements(text: string): Generator<string> {
  let done = 0;
  for (const keyword of text.matchAll(STYLE_KEYWORD_RE)) {
    const from = keyword.index + keyword[0].length;
    STYLE_NAMES_RE.lastIndex = from;
    const to = Math.max(lineEnd(text, from), STYLE_NAMES_RE.test(text) ? lineEnd(text, STYLE_NAMES_RE.lastIndex) : 0);
    // A statement that ends where an earlier one did is inside it, and was looked at with it.
    if (to <= done) continue;
    done = to;
    yield text.slice(from, to);
  }
}

/**
 * Whether a style statement of `text` holds a backslash. No colour, width
 * or dash pattern needs one, so such a statement is refused whatever it
 * spells.
 */
export function escapeInStyleStatement(text: string): boolean {
  for (const statement of styleStatements(text)) if (statement.includes("\\")) return true;
  return false;
}

/** A character reference as markup has it, with its semicolon. */
const MARKUP_REFERENCE_RE = /&#?\w+;/;

/**
 * Whether a style statement of `text` holds a character reference, where
 * `text` is what the library hands its grammar: a reference the library
 * will resolve is one of its marks there, and a colour before the
 * semicolon that ends a statement (`fill:#f96;`) is not, because the
 * library has taken that semicolon away. A style needs no reference, so a
 * statement with one is refused whatever it spells.
 */
export function referenceInStyleStatement(text: string): boolean {
  for (const statement of styleStatements(text)) if (hasReferenceMark(statement) || MARKUP_REFERENCE_RE.test(statement)) return true;
  return false;
}

// ── Settings and front matter ────────────────────────────────────────────────

/** A character reference in either form, with its semicolon. */
const REFERENCE_SHAPE_RE = /#\w+;|&#?\w+;/;

/**
 * What no setting or theme value needs: a backslash, the start of a comment,
 * a control character (a line break, a tab, a NUL), or a character
 * reference. A value with one is refused whatever it spells.
 */
const UNREADABLE_SETTING_RE = /\\|\/\*|[\0-\x1f\x7f]/;

/** Whether a setting's name or value holds what no setting needs, or spells something that loads. */
export function unreadableSetting(text: string): boolean {
  return UNREADABLE_SETTING_RE.test(text) || REFERENCE_SHAPE_RE.test(text) || hasReferenceMark(text) || namesStyleLoader(text);
}

/**
 * Whether the front matter of `source` holds a character reference. The
 * library takes front matter as YAML and resolves no reference in it, so
 * none is needed there. Front matter is taken widely: from a first line of
 * three dashes to the last such line.
 */
export function referenceInFrontMatter(source: string): boolean {
  const lines = source.split(/\r\n?|\n/);
  const first = lines.findIndex((line) => line.trim() !== "");
  if (first < 0 || lines[first]!.trim() !== "---") return false;
  let last = lines.length - 1;
  while (last > first && lines[last]!.trim() !== "---") last--;
  return last > first && REFERENCE_SHAPE_RE.test(lines.slice(first + 1, last).join("\n"));
}

// ── A whole text ─────────────────────────────────────────────────────────────

/** A character written as a number: `&#117;`, `&#x75;`, or the diagram language's own `#117;`. */
const NUMBERED_CHARACTER_RE = /&?#(?:x([0-9a-f]{1,6})|([0-9]{1,7}));/gi;
/** Seven characters written by name, with or without a mark before the name, in any case. */
const NAMED_CHARACTER_RE = /&?#?(lpar|commat|bsol|quot|apos|tab|newline);/gi;
const NAMED_CHARACTERS: Record<string, string> = { lpar: "(", commat: "@", bsol: "\\", quot: '"', apos: "'", tab: "\t", newline: "\n" };

/** Whether `text`, with nothing resolved, spells something that loads or holds a style statement with a backslash. */
function loadsAsWritten(text: string): boolean {
  const lower = text.toLowerCase();
  return STYLE_LOADER_RE.test(lower) || STYLE_LOADER_RE.test(lower.replace(STYLE_COMMENT_RE, "")) || escapeInStyleStatement(text);
}

/**
 * A second reading, by a fixed table and in a fixed order, that refuses
 * some texts the readings above do not: a name with no mark before it
 * (`lpar;`), and a text that is still changing after four rounds of
 * resolving numbered and named characters and then escapes.
 */
function loadsWithinRounds(text: string): boolean {
  let current = text;
  for (let round = 0; round < 4; round++) {
    if (loadsAsWritten(current)) return true;
    const characters = current
      .replace(NUMBERED_CHARACTER_RE, (_all, hex?: string, decimal?: string) => characterOf(hex ? Number.parseInt(hex, 16) : Number(decimal)))
      .replace(NAMED_CHARACTER_RE, (_all, named: string) => NAMED_CHARACTERS[named.toLowerCase()] ?? "");
    if (characters !== current && loadsAsWritten(characters)) return true;
    const next = withoutEscapes(characters);
    if (next === current) return false;
    current = next;
  }
  return true;
}

/**
 * Whether `text` names something for a style to load, by any reading, or
 * holds a style statement with a backslash. For a diagram's source, the
 * text its grammar is handed, and a setting.
 */
export function namesStyleLoader(text: string): boolean {
  return loadsWithinRounds(text) || spellsLoader(text);
}
