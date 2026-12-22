// SPDX-License-Identifier: MIT
/**
 * A recipe's schedule, times and outcomes in words, for the recipe card and
 * for any other place a host lists recipes. Pure: `now` is passed in.
 */
import type { Recipe, RunOutcome } from "@micadocs/core";

/** The part of a recipe that says when it runs. */
export type ScheduleWords = Pick<Recipe, "every" | "times" | "timezone">;

const DAY_NAMES: Record<string, string> = {
  mon: "Monday",
  tue: "Tuesday",
  wed: "Wednesday",
  thu: "Thursday",
  fri: "Friday",
  sat: "Saturday",
  sun: "Sunday",
};

function list(items: string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

function ordinal(day: number): string {
  const tens = day % 100;
  if (tens >= 11 && tens <= 13) return `${day}th`;
  return `${day}${["th", "st", "nd", "rd"][day % 10] ?? "th"}`;
}

/** "Every Monday", "Every weekday", "Every Monday and Thursday", "On the 1st of every month". */
export function cadenceWords(every: Recipe["every"]): string {
  switch (every.kind) {
    case "day":
      return "Every day";
    case "weekday":
      return "Every weekday";
    case "month-day":
      return `On the ${ordinal(every.day)} of every month`;
    case "days":
      return `Every ${list(every.days.map((day) => DAY_NAMES[day] ?? day))}`;
  }
}

/** "8:45 am" from "08:45". */
export function clockWords(time: string): string {
  const [hours = 0, minutes = 0] = time.split(":").map(Number);
  const suffix = hours < 12 ? "am" : "pm";
  const hour = hours % 12 === 0 ? 12 : hours % 12;
  return `${hour}:${String(minutes).padStart(2, "0")} ${suffix}`;
}

/**
 * A short name for a time zone, such as "ET" for America/New_York: the
 * zone's own name when the platform has no short one, and "UTC" for none,
 * since a recipe without a zone keeps its times in UTC.
 */
export function zoneWords(zone: string | null): string {
  if (!zone) return "UTC";
  try {
    const part = new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "shortGeneric" })
      .formatToParts(new Date())
      .find((item) => item.type === "timeZoneName");
    return part?.value ?? zone;
  } catch {
    return zone;
  }
}

/** Three or more whole hours, one after another: "hourly from 7:00 am to 7:00 pm". */
function hourlyRun(times: readonly string[]): string | null {
  if (times.length < 3 || !times.every((time) => time.endsWith(":00"))) return null;
  const hours = times.map((time) => Number(time.slice(0, 2)));
  if (hours.some((hour, index) => index > 0 && hour !== (hours[index - 1] ?? 0) + 1)) return null;
  return `hourly from ${clockWords(times[0] ?? "")} to ${clockWords(times[times.length - 1] ?? "")}`;
}

/**
 * "Every Monday, ready by 8:45 am ET". With several times: "Every weekday,
 * ready by 8:00 am, 12:30 pm and 5:00 pm ET", or "Every weekday, hourly from
 * 7:00 am to 7:00 pm ET".
 */
export function scheduleWords(schedule: ScheduleWords): string {
  const when = hourlyRun(schedule.times) ?? `ready by ${list(schedule.times.map(clockWords))}`;
  return `${cadenceWords(schedule.every)}, ${when} ${zoneWords(schedule.timezone)}`;
}

/** "in 3 days", "2 hours ago", "in 5 minutes", "just now". */
export function relativeWords(iso: string, now: Date = new Date()): string {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return "";
  const seconds = Math.round((then - now.getTime()) / 1000);
  const magnitude = Math.abs(seconds);
  if (magnitude < 60) return "just now";
  const format = new Intl.RelativeTimeFormat("en-US", { numeric: "auto" });
  const steps: Array<[Intl.RelativeTimeFormatUnit, number]> = [
    ["minute", 60],
    ["hour", 3600],
    ["day", 86400],
    ["week", 604800],
  ];
  let unit: Intl.RelativeTimeFormatUnit = "minute";
  let size = 60;
  for (const [candidate, length] of steps) {
    if (magnitude >= length) {
      unit = candidate;
      size = length;
    }
  }
  return format.format(Math.round(seconds / size), unit);
}

/** "Mon, Nov 23, 8:45 am", in the viewer's own zone unless `timeZone` names another. */
export function whenWords(iso: string, timeZone?: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date
    .toLocaleString("en-US", { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone })
    .replace(/\s?AM/, " am")
    .replace(/\s?PM/, " pm");
}

/** How a run ended, in words. */
export const OUTCOME_WORDS: Readonly<Record<RunOutcome, string>> = {
  done: "made its changes",
  nothing_to_change: "nothing to change",
  skipped: "skipped",
  failed: "failed",
};
