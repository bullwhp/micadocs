// SPDX-License-Identifier: MIT
/**
 * A document's recipe block, read for display.
 *
 * The block's grammar and its fences are `@micadocs/core`'s
 * (`recipes.findRecipeBlocks`, `recipes.parseRecipe`). This module adds what
 * a card needs to say about a block before anyone approves it: the
 * instructions as text even when the block is refused, why a block cannot
 * run in words a person can act on, and where a block that was closed the
 * wrong way was meant to end.
 *
 * None of it is authority. Whether a recipe runs is decided by whoever runs
 * it, against the approved text.
 */
import { markers, recipes, type Recipe, type RecipeBlock, type RecipeErrorReason } from "@micadocs/core";

/** The info string of a recipe fence. */
export const RECIPE_FENCE_INFO = recipes.RECIPE_INFO;

const SEPARATOR = "---";

/** A recipe block parsed for display. The instructions are kept either way, so a card can always show them. */
export type ParsedRecipe =
  | { ok: true; recipe: Recipe; instructions: string }
  | { ok: false; reason: RecipeErrorReason; /** 1-based line within the block, when known. */ line?: number; instructions: string };

/** What each reason means, in words a person can act on. */
export const RECIPE_REASON_WORDS: Readonly<Record<RecipeErrorReason, string>> = {
  missing_separator: "Put a --- line between the schedule and the instructions.",
  bad_line: "Above the --- line, every line must be a key, a colon and a value.",
  unknown_key: "Above the --- line, only every, by, timezone, scope, changes and notify are allowed.",
  duplicate_key: "A schedule line appears twice above the --- line.",
  missing_every: 'Add an "every:" line (day, weekday, mon to sun, or month-day 1 to 28).',
  bad_every: '"every" must be day, weekday, one or more of mon to sun, or month-day 1 to 28.',
  missing_by: 'Add a "by:" line with the time it should be ready (24-hour, like 08:45), a list (08:00, 12:30), or hourly.',
  bad_by: '"by" must be a 24-hour time like 08:45, a list like 08:00, 12:30, or hourly (hourly 07:00-19:00 for whole hours).',
  times_too_close: 'The times in "by" must be at least an hour apart.',
  too_many_times: `"by" can list at most ${recipes.MAX_TIMES} times.`,
  bad_timezone: '"timezone" must be a time zone name like America/New_York.',
  bad_scope: '"scope" must be doc or folder.',
  bad_changes: '"changes" must be edit or suggest.',
  bad_notify: `"notify" must be me and/or email addresses, separated by commas (at most ${recipes.MAX_NOTIFY}).`,
  instructions_too_long: `The instructions are longer than ${recipes.MAX_INSTRUCTIONS.toLocaleString("en-US")} characters.`,
  empty_instructions: "Write the instructions under the --- line.",
};

/**
 * A block refused as too long, whose instructions hold a second `---` line,
 * was almost always meant to end there. A recipe closes with its fence, so
 * it runs on to the next closing fence, or the end of the document, and the
 * document's own text becomes its instructions. This is said instead of
 * that reason, which names the symptom (too long) and not the fix.
 */
export const RECIPE_RUNS_ON_WORDS =
  "This recipe doesn’t end where it seems to: a recipe ends with ``` on its own line, not ---, so the rest of the document is read as its instructions. Put ``` on its own line right after the instructions.";

/**
 * The words for why `recipe` cannot run: the run-on case above, or its
 * reason's own words. Only a block that is too long can be explained by
 * running on. Any other reason is about the lines above the separator, or
 * about instructions that are missing, and stays true wherever the block
 * ends, so it is said as it is even when the instructions hold a `---` line.
 */
export function recipeProblemWords(recipe: Extract<ParsedRecipe, { ok: false }>): string {
  const runsOn = recipe.reason === "instructions_too_long" && recipe.instructions.split("\n").some((line) => line.trimEnd() === SEPARATOR);
  return runsOn ? RECIPE_RUNS_ON_WORDS : RECIPE_REASON_WORDS[recipe.reason];
}

/** `text` with every pending suggestion rejected and every marker gone: the document as it stands. */
export function asItStands(text: string): string {
  if (!markers.hasMarkerShape(text)) return text;
  const tokens = [...new Set(markers.scan(text).segments.filter((segment) => segment.kind !== "c").map((segment) => segment.token))];
  let out = text;
  for (const token of tokens) {
    out = markers.reject(out, token) ?? out;
  }
  return markers.strip(out);
}

const normalizeEol = (text: string): string => text.replace(/\r\n?/g, "\n");

/** The text under a block's separator line, as a card shows it, or the empty string when there is no separator. */
function instructionsOf(block: RecipeBlock): string {
  const lines = normalizeEol(block.content).split("\n");
  const at = lines.findIndex((line) => line.trim() === SEPARATOR);
  return at < 0
    ? ""
    : lines
        .slice(at + 1)
        .join("\n")
        .trim();
}

/** One block parsed for display: the format's own parse, with the instructions kept when it is refused. */
export function parseRecipeBlock(block: RecipeBlock): ParsedRecipe {
  const parsed = recipes.parseRecipe(block);
  if (parsed.ok) return { ok: true, recipe: parsed.recipe, instructions: parsed.recipe.instructions };
  const refused: Extract<ParsedRecipe, { ok: false }> = { ok: false, reason: parsed.reason, instructions: instructionsOf(block) };
  if (parsed.line !== undefined) refused.line = parsed.line;
  return refused;
}

/**
 * The document's recipe as it stands, read for display: its first block
 * parsed, that block's text as it stands, and how many recipe blocks the
 * document holds. Only the first is the recipe. Any other is plain code.
 */
export function readDocRecipe(text: string): { recipe: ParsedRecipe | null; block: RecipeBlock | null; blocks: number } {
  const blocks = recipes.findRecipeBlocks(asItStands(text));
  const first = blocks[0] ?? null;
  return { recipe: first ? parseRecipeBlock(first) : null, block: first, blocks: blocks.length };
}

/** Where the first recipe block opens in `text`: the start of its opening line, or null with no recipe block. */
export function recipeOpeningOffset(text: string): number | null {
  return recipes.findRecipe(text)?.start ?? null;
}

/** Where a refused recipe block runs on: the line to write again as its closing fence. */
export interface RunOnLine {
  /** 1-based line number in the text. */
  line: number;
  /** The line's start and end offsets in the text, its line ending not included. */
  from: number;
  to: number;
  /** The block's opening fence run: what closes it there. */
  fence: string;
}

const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})(.*)$/;

/** Whether `line` closes a fence opened with `length` of `char`. */
function closesFence(line: string, fence: { char: string; length: number }): boolean {
  const stripped = line.trim();
  const indent = line.length - line.replace(/^ +/, "").length;
  return indent <= 3 && stripped.length >= fence.length && [...stripped].every((char) => char === fence.char);
}

/**
 * The stray `---` line a refused first recipe block was almost certainly
 * meant to end at: the first line inside its fence, after the header's
 * separator, that is exactly `---` (trailing spaces allowed) and is outside
 * any fence quoted within the block.
 *
 * Null when there is no recipe, when the block parses (a second `---` is
 * legal inside instructions), or when no such line exists. `text` is read as
 * it is, markers included, so the offsets are offsets into `text`.
 */
export function runOnLine(text: string): RunOnLine | null {
  const block = recipes.findRecipe(text);
  if (!block || recipes.parseRecipe(block).ok) return null;
  const opening = /^[^\r\n]*/.exec(block.text)?.[0] ?? "";
  const run = FENCE_OPEN_RE.exec(opening)?.[1];
  if (!run) return null;
  const ending = /^(?:\r\n|\r|\n)/.exec(block.text.slice(opening.length))?.[0] ?? "";
  const contentStart = block.start + opening.length + ending.length;
  // The opening fence is line 1 of the block, so its first content line is the next one.
  let lineNumber = text.slice(0, block.start).split(/\r\n|\r|\n/).length + 1;
  let offset = contentStart;
  let separated = false;
  let quoted: { char: string; length: number } | null = null;
  for (const part of block.content.split(/(\r\n|\r|\n)/)) {
    if (part === "\r\n" || part === "\r" || part === "\n") {
      offset += part.length;
      lineNumber++;
      continue;
    }
    const line = part;
    if (quoted) {
      if (closesFence(line, quoted)) quoted = null;
    } else if (line.trimEnd() === SEPARATOR) {
      if (separated) return { line: lineNumber, from: offset, to: offset + line.length, fence: run };
      separated = true;
    } else {
      const open = separated ? FENCE_OPEN_RE.exec(line) : null;
      const openRun = open?.[1] ?? "";
      if (open && !(openRun.startsWith("`") && (open[2] ?? "").includes("`"))) {
        quoted = { char: openRun.charAt(0), length: openRun.length };
      }
    }
    offset += line.length;
  }
  return null;
}

/**
 * A new recipe block for an editor to insert: a valid schedule and one line
 * to replace. `folder` adds `scope: folder`, `suggest` adds
 * `changes: suggest`, and `notify` adds a `notify:` line of entries the
 * caller has already checked (`recipes.parseNotify`).
 */
export function recipeTemplate(options: { folder?: boolean; suggest?: boolean; notify?: readonly string[] } = {}): string {
  return [
    "```mica-recipe",
    "every: mon",
    "by: 08:45",
    ...(options.folder ? ["scope: folder"] : []),
    ...(options.suggest ? ["changes: suggest"] : []),
    ...(options.notify?.length ? [`notify: ${options.notify.join(", ")}`] : []),
    "---",
    "Replace this line: what to update, where to look, and what to leave alone.",
    "```",
    "",
  ].join("\n");
}

/** The plain template: a valid schedule and one line to replace. */
export const RECIPE_TEMPLATE = recipeTemplate();
