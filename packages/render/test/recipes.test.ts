// SPDX-License-Identifier: MIT
/**
 * A recipe block read for display: the format library's parse with the
 * instructions kept, the reasons in words, the schedule in words, and where
 * a block closed the wrong way was meant to end.
 */
import { recipes, type Recipe, type RecipeErrorReason } from "@micadocs/core";
import { describe, expect, it } from "vitest";
import {
  OUTCOME_WORDS,
  RECIPE_FENCE_INFO,
  RECIPE_REASON_WORDS,
  RECIPE_RUNS_ON_WORDS,
  RECIPE_TEMPLATE,
  asItStands,
  cadenceWords,
  clockWords,
  parseRecipeBlock,
  readDocRecipe,
  recipeOpeningOffset,
  recipeProblemWords,
  recipeTemplate,
  relativeWords,
  renderMarkdownToHtml,
  runOnLine,
  scheduleWords,
  whenWords,
  zoneWords,
} from "../src/index.js";

const block = (body: string): string => `\`\`\`mica-recipe\n${body}\n\`\`\`\n`;
const read = (body: string) => readDocRecipe(block(body)).recipe!;

describe("reading a recipe block for display", () => {
  it("uses the format library's fence name", () => {
    expect(RECIPE_FENCE_INFO).toBe("mica-recipe");
    expect(RECIPE_FENCE_INFO).toBe(recipes.RECIPE_INFO);
  });

  it("parses every form of schedule the format takes", () => {
    expect(read("every: day\nby: 7:00\n---\nGo.")).toMatchObject({ ok: true, recipe: { every: { kind: "day" }, times: ["07:00"], timezone: null }, instructions: "Go." });
    expect(read("every: weekday\nby: 18:30\n---\nGo.")).toMatchObject({ ok: true, recipe: { every: { kind: "weekday" } } });
    expect(read("every: fri, mon\nby: 08:45\ntimezone: Europe/London\n---\nGo.")).toMatchObject({
      ok: true,
      recipe: { every: { kind: "days", days: ["mon", "fri"] }, timezone: "Europe/London" },
    });
    expect(read("every: month-day 28\nby: 09:00\n---\nGo.")).toMatchObject({ ok: true, recipe: { every: { kind: "month-day", day: 28 } } });
    expect(read("every: mon\nby: 08:00, 12:30\nscope: folder\nchanges: suggest\nnotify: me, Ana@Example.com\n---\nGo.")).toMatchObject({
      ok: true,
      recipe: { times: ["08:00", "12:30"], scope: "folder", changes: "suggest", notify: ["me", "ana@example.com"] },
    });
  });

  it("names the reason a block cannot run, and keeps its instructions to show", () => {
    const reason = (body: string): RecipeErrorReason | null => {
      const parsed = read(body);
      return parsed.ok ? null : parsed.reason;
    };
    expect(reason("every: day\nby: 07:00\nowner: eve\n---\nGo.")).toBe("unknown_key");
    expect(reason("every: day\nevery: mon\nby: 07:00\n---\nGo.")).toBe("duplicate_key");
    expect(reason("by: 07:00\n---\nGo.")).toBe("missing_every");
    expect(reason("every: day\n---\nGo.")).toBe("missing_by");
    expect(reason("every: hourly\nby: 07:00\n---\nGo.")).toBe("bad_every");
    expect(reason("every: month-day 29\nby: 07:00\n---\nGo.")).toBe("bad_every");
    expect(reason("every: day\nby: 7am\n---\nGo.")).toBe("bad_by");
    expect(reason("every: day\nby: 07:00\ntimezone: Mars/Base\n---\nGo.")).toBe("bad_timezone");
    expect(reason("every: day\nby: 07:00\nscope: everything\n---\nGo.")).toBe("bad_scope");
    expect(reason("every: day\nby: 07:00\n---\n")).toBe("empty_instructions");
    expect(reason(`every: day\nby: 07:00\n---\n${"x".repeat(4001)}`)).toBe("instructions_too_long");
    expect(reason("every: day\nby: 07:00\nGo.")).toBe("missing_separator");
    expect(read("every: hourly\nby: 07:00\n---\n  Do <b>this</b>.\n\nAnd that.  ")).toMatchObject({ ok: false, reason: "bad_every", line: 2, instructions: "Do <b>this</b>.\n\nAnd that." });
    expect(read("every: day\nby: 07:00\nGo.")).toMatchObject({ ok: false, instructions: "" });
  });

  it("has words for every reason the format can give", () => {
    const reasons: RecipeErrorReason[] = [
      "missing_separator",
      "bad_line",
      "unknown_key",
      "duplicate_key",
      "missing_every",
      "bad_every",
      "missing_by",
      "bad_by",
      "times_too_close",
      "too_many_times",
      "bad_timezone",
      "bad_scope",
      "bad_changes",
      "bad_notify",
      "instructions_too_long",
      "empty_instructions",
    ];
    expect(Object.keys(RECIPE_REASON_WORDS).sort()).toEqual([...reasons].sort());
    for (const reason of reasons) {
      expect(RECIPE_REASON_WORDS[reason].length).toBeGreaterThan(10);
    }
    expect(RECIPE_REASON_WORDS.instructions_too_long).toContain("4,000");
  });

  it("the first top-level fence is the recipe; one quoted inside a longer fence is not", () => {
    const doc =
      "````md\n```mica-recipe\nevery: day\n```\n````\n\n```mica-recipe\nevery: mon\nby: 08:45\n---\nA\n```\n\n```mica-recipe\nevery: day\nby: 07:00\n---\nB\n```\n";
    const found = readDocRecipe(doc);
    expect(found.blocks).toBe(2);
    expect(found.recipe).toMatchObject({ ok: true, instructions: "A" });
    expect(readDocRecipe("# No recipe here\n")).toEqual({ recipe: null, block: null, blocks: 0 });
  });

  it("reads as it stands: a pending insertion is dropped, a pending deletion kept, markers gone", () => {
    const text =
      "Keep<!--mica:s+:abcdef1234--> added<!--/mica:s:abcdef1234--> and <!--mica:s-:bcdefg2345-->gone<!--/mica:s:bcdefg2345--> <!--mica:c:cdefgh3456-->noted<!--/mica:c:cdefgh3456-->";
    expect(asItStands(text)).toBe("Keep and gone noted");
    expect(asItStands("nothing marked")).toBe("nothing marked");
    const suggested = block("every: mon\nby: 08:45\n---\nUpdate the table.<!--mica:s+:abcdef1234--> And delete the rest.<!--/mica:s:abcdef1234-->");
    expect(readDocRecipe(suggested).recipe).toMatchObject({ ok: true, instructions: "Update the table." });
  });

  it("the template is a recipe the format accepts", () => {
    expect(readDocRecipe(RECIPE_TEMPLATE).recipe).toMatchObject({ ok: true, recipe: { changes: "edit", scope: "doc", notify: [] } });
    const chosen = readDocRecipe(recipeTemplate({ suggest: true, folder: true, notify: ["me", "ana@example.com"] })).recipe;
    expect(chosen).toMatchObject({ ok: true, recipe: { changes: "suggest", scope: "folder", notify: ["me", "ana@example.com"] } });
  });

  it("says a block runs on instead of naming the symptom", () => {
    const runOn = read(`every: tue\nby: 09:00\n---\nCheck my mail.\n---\n\n# Tracker\n${"| a row of the document's own table |\n".repeat(140)}`);
    expect(runOn.ok).toBe(false);
    if (!runOn.ok) {
      expect(runOn.reason).toBe("instructions_too_long");
      expect(recipeProblemWords(runOn)).toBe(RECIPE_RUNS_ON_WORDS);
    }
    const long = read(`every: tue\nby: 09:00\n---\n${"x".repeat(4001)}`);
    if (!long.ok) expect(recipeProblemWords(long)).toBe("The instructions are longer than 4,000 characters.");
    expect(parseRecipeBlock(recipes.findRecipe(block("every: tue\nby: 09:00\n---\nGo."))!)).toMatchObject({ ok: true });
  });

  it("names the real reason when a block refused for something else holds a --- line", () => {
    // A second --- is legal inside instructions. These blocks are refused for their schedule, and closing them sooner would not help.
    const cases: Array<[string, keyof typeof RECIPE_REASON_WORDS]> = [
      ["every: someday\nby: 09:00\n---\nPart one.\n---\nPart two.", "bad_every"],
      ["every: tue\n---\nPart one.\n---\nPart two.", "missing_by"],
      ["every: tue\nby: 09:00\nowner: ana\n---\nPart one.\n---\nPart two.", "unknown_key"],
      ["every: tue\nby: 25:00\n---\nPart one.\n---  \nPart two.", "bad_by"],
    ];
    for (const [body, reason] of cases) {
      const refused = read(body);
      expect(refused).toMatchObject({ ok: false, reason });
      if (!refused.ok) {
        expect(refused.instructions).toContain("---");
        expect(recipeProblemWords(refused)).toBe(RECIPE_REASON_WORDS[reason]);
      }
    }
  });
});

describe("a schedule in words", () => {
  const schedule = (every: Recipe["every"], times: string[], timezone: string | null = "America/New_York") => ({ every, times, timezone });

  it("says the cadence, the time and the zone", () => {
    expect(scheduleWords(schedule({ kind: "days", days: ["mon"] }, ["08:45"]))).toBe("Every Monday, ready by 8:45 am ET");
    expect(cadenceWords({ kind: "days", days: ["mon", "wed", "fri"] })).toBe("Every Monday, Wednesday and Friday");
    expect(cadenceWords({ kind: "month-day", day: 1 })).toBe("On the 1st of every month");
    expect(cadenceWords({ kind: "month-day", day: 22 })).toBe("On the 22nd of every month");
    expect(cadenceWords({ kind: "month-day", day: 11 })).toBe("On the 11th of every month");
    expect(cadenceWords({ kind: "day" })).toBe("Every day");
    expect(clockWords("00:05")).toBe("12:05 am");
    expect(clockWords("12:00")).toBe("12:00 pm");
  });

  it("says UTC for a recipe that names no zone", () => {
    expect(scheduleWords(schedule({ kind: "weekday" }, ["17:00"], null))).toBe("Every weekday, ready by 5:00 pm UTC");
    expect(zoneWords(null)).toBe("UTC");
    expect(zoneWords("Not/A_Zone")).toBe("Not/A_Zone");
  });

  it("says several times in a day, and a run of whole hours as hourly", () => {
    const weekday = { kind: "weekday" } as const;
    expect(scheduleWords(schedule(weekday, ["08:00", "12:30", "17:00"]))).toBe("Every weekday, ready by 8:00 am, 12:30 pm and 5:00 pm ET");
    expect(scheduleWords(schedule(weekday, ["07:00", "08:00", "09:00", "10:00"]))).toBe("Every weekday, hourly from 7:00 am to 10:00 am ET");
    expect(scheduleWords(schedule(weekday, ["07:00", "08:00"]))).toBe("Every weekday, ready by 7:00 am and 8:00 am ET");
    expect(scheduleWords(schedule(weekday, ["07:00", "08:00", "10:00"]))).toBe("Every weekday, ready by 7:00 am, 8:00 am and 10:00 am ET");
  });

  it("says a time relative to now, and a date and time", () => {
    const now = new Date("2026-11-22T12:00:00Z");
    expect(relativeWords("2026-11-22T14:00:00Z", now)).toBe("in 2 hours");
    expect(relativeWords("2026-11-19T12:00:00Z", now)).toBe("3 days ago");
    expect(relativeWords("2026-11-22T12:00:20Z", now)).toBe("just now");
    expect(relativeWords("not a date", now)).toBe("");
    expect(whenWords("2026-11-23T13:45:00Z", "America/New_York")).toBe("Mon, Nov 23, 8:45 am");
    expect(whenWords("nope")).toBe("");
    expect(Object.keys(OUTCOME_WORDS).sort()).toEqual(["done", "failed", "nothing_to_change", "skipped"]);
  });
});

describe("the block in a render", () => {
  const doc = "```mica-recipe\nevery: mon\nby: 08:45\n---\n<b>Update</b> it.\n```\n";

  it("is a plain, escaped code block unless the render asks for the mark", () => {
    const html = renderMarkdownToHtml(doc, { diagrams: true, math: true });
    expect(html).not.toContain("data-recipe");
    expect(html).toContain("<pre><code>");
    expect(html).toContain("&lt;b&gt;Update&lt;/b&gt; it.");
  });

  it("is marked with a fixed literal only", () => {
    expect(renderMarkdownToHtml(doc, { recipes: true })).toContain('<pre data-recipe="1"><code>');
    expect(renderMarkdownToHtml(doc, { recipes: "plain" })).toContain('<pre data-recipe="plain"><code>');
    expect(renderMarkdownToHtml("```mica-recipes\nx\n```\n", { recipes: true })).not.toContain("data-recipe");
  });
});

describe("runOnLine: the stray --- a refused block was meant to end at", () => {
  // Long enough to be refused, over 4,000 characters, once the block runs on.
  const filler = (n: number): string[] => Array.from({ length: n }, (_, i) => `| ${i} | a row of the document's own table, read as instructions |`);
  const at = (text: string, line: number): number =>
    text
      .split("\n")
      .slice(0, line - 1)
      .join("\n").length + (line > 1 ? 1 : 0);

  it("finds the first --- after the separator, with its offsets and the opener's fence", () => {
    const text = ["# Doc", "", "```mica-recipe", "every: mon", "by: 08:45", "---", "Check the tracker.", "---", "", ...filler(120), "```", "After."].join("\n");
    const found = runOnLine(text);
    expect(found).toEqual({ line: 8, from: at(text, 8), to: at(text, 8) + 3, fence: "```" });
    expect(text.slice(found?.from, found?.to)).toBe("---");
  });

  it("skips |---| rows, and takes a --- with trailing spaces", () => {
    const text = ["```mica-recipe", "every: mon", "by: 08:45", "---", "Go.", "| a | b |", "|---|---|", "| --- |", "---  ", ...filler(120), "```"].join("\n");
    expect(runOnLine(text)?.line).toBe(9);
  });

  it("skips a --- inside a fence quoted within the recipe", () => {
    const text = ["````mica-recipe", "every: mon", "by: 08:45", "---", "Use this template:", "```text", "---", "```", "Then:", "---", ...filler(120), "````"].join("\n");
    expect(runOnLine(text)).toMatchObject({ line: 10, fence: "````" });
  });

  it("never looks outside the fence", () => {
    // Refused for its `every`, with no --- inside after the separator. The document's own --- lines come before and after it.
    const text = ["---", "title: x", "---", "```mica-recipe", "every: someday", "by: 08:45", "---", "Go.", "```", "---"].join("\n");
    expect(runOnLine(text)).toBeNull();
  });

  it("is null for a block that parses, even with a second ---, and for no recipe at all", () => {
    expect(runOnLine(["```mica-recipe", "every: mon", "by: 08:45", "---", "Go.", "```"].join("\n"))).toBeNull();
    expect(runOnLine(["```mica-recipe", "every: mon", "by: 08:45", "---", "Part one.", "---", "Part two.", "```"].join("\n"))).toBeNull();
    expect(runOnLine("# Just a doc\n\n---\n")).toBeNull();
  });

  it("points at the right line in a document with tables and another fence, whatever its line endings", () => {
    const text = [
      "# Status Tracker",
      "",
      "```mica-recipe",
      "every: mon",
      "by: 09:00",
      "timezone: America/New_York",
      "---",
      "Refresh the table below from my mail.",
      "---",
      "",
      "## Vendors",
      "",
      "| Vendor | Status |",
      "|---|---|",
      ...filler(60),
      "",
      "## Prompt",
      "",
      "```text",
      "A second fenced block.",
      ...filler(40),
      "```",
      "",
      "## Notes",
      "Done.",
    ].join("\r\n");
    const found = runOnLine(text);
    expect(found?.line).toBe(9);
    expect(text.slice(found?.from, found?.to)).toBe("---");
    expect(text.slice(0, found?.from).split("\r\n")).toHaveLength(9);
    expect(found?.fence).toBe("```");
  });

  it("recipeOpeningOffset is the first recipe fence's opening line, an unclosed one too", () => {
    const text = "# Doc\n\n```mica-recipe\nevery: mon\n";
    expect(recipeOpeningOffset(text)).toBe(text.indexOf("```mica-recipe"));
    expect(recipeOpeningOffset("# Doc")).toBeNull();
  });
});
