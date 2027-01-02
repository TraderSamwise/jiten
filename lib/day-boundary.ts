/**
 * Day boundary utilities for configurable study-day reset hour.
 * If the current local time is before resetHour, the logical day is the previous calendar day.
 *
 * A day is a `YYYY-MM-DD` label. Do not make one with toISOString(), which gives
 * the day it is in Greenwich.
 */

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;

/**
 * The clock that study days go by at a time, as one number: the minutes that the time zone is
 * ahead of Greenwich, less the reset hour. A day begins when Greenwich plus these is at midnight.
 */
export function getDayShift(date: Date, resetHour: number): number {
  return -date.getTimezoneOffset() - resetHour * 60;
}

/** The logical day of a time (in ms) by such a clock, counted from 1970. */
export const dayNumber = (time: number, shift: number) =>
  Math.floor((time + shift * MINUTE_MS) / DAY_MS);

/** Returns `YYYY-MM-DD` for the logical day, by the device's clock. */
export function getDayLabel(date: Date, resetHour: number): string {
  const day = [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0"),
  ].join("-");
  return date.getHours() < resetHour ? shiftDay(day, -1) : day;
}

/** The day so many days after a day, or before it. */
export function shiftDay(day: string, delta: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
}

/** How many logical days begin after one time and up to another, whatever the clocks do between. */
export function countDays(from: Date, to: Date, resetHour: number): number {
  const [first, last] = [from, to].map((date) => Date.parse(getDayLabel(date, resetHour)));
  return (last - first) / DAY_MS;
}

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** The name of a day's weekday. */
export const getWeekday = (day: string) => WEEKDAYS[new Date(`${day}T00:00:00Z`).getUTCDay()];

/** When a logical day began, as an ISO timestamp. */
export function getDayStartISO(day: string, resetHour: number): string {
  return new Date(`${day}T${String(resetHour).padStart(2, "0")}:00:00`).toISOString();
}

/** Returns a SQL fragment that bins a timestamp column into logical days. */
export function sqlDayExpr(column: string, resetHour: number): string {
  return `DATE(${column}, 'localtime', '-${resetHour} hours')`;
}

/**
 * The same for the time of an answer, which keeps the day it had on the learner's clock then.
 * An answer from before `day_shift` was stored goes by the device's clock of now.
 */
export function sqlAnswerDay(column: "reviewed_at" | "confused_at", resetHour: number): string {
  return `COALESCE(DATE(${column}, day_shift || ' minutes'), ${sqlDayExpr(column, resetHour)})`;
}

/**
 * SQL for the times that can be of a logical day by any clock in the world, and any reset hour.
 * Beside the exact condition, which no index helps with: it makes each answer ever given a date.
 */
export function aroundDay(
  column: "reviewed_at" | "confused_at" | "started_at",
  day: string,
): { clause: string; args: string[] } {
  return {
    clause: `${column} >= ? AND ${column} < ?`,
    args: [shiftDay(day, -1), shiftDay(day, 3)],
  };
}

/** Shortcut for `getDayLabel(new Date(), resetHour)`. */
export function getLogicalToday(resetHour: number): string {
  return getDayLabel(new Date(), resetHour);
}
