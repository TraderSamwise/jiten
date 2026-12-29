/**
 * Day boundary utilities for configurable study-day reset hour.
 * If the current local time is before resetHour, the logical day is the previous calendar day.
 *
 * A day is a `YYYY-MM-DD` label. Do not make one with toISOString(), which gives
 * the day it is in Greenwich.
 */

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
  return (last - first) / 86_400_000;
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

/** Shortcut for `getDayLabel(new Date(), resetHour)`. */
export function getLogicalToday(resetHour: number): string {
  return getDayLabel(new Date(), resetHour);
}
