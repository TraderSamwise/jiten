import { describe, test, expect, vi } from "vitest";
import {
  countDays,
  getDayLabel,
  getDayStartISO,
  getLogicalToday,
  shiftDay,
  sqlDayExpr,
} from "./day-boundary";

describe("getDayLabel", () => {
  test.each([
    ["after the reset hour", new Date(2026, 2, 7, 10, 30), 3, "2026-03-07"],
    ["before it", new Date(2026, 2, 7, 2, 30), 3, "2026-03-06"],
    ["at it exactly", new Date(2026, 2, 7, 3, 0), 3, "2026-03-07"],
    ["with a day that ends at midnight", new Date(2026, 2, 7, 23, 59), 0, "2026-03-07"],
    ["back over the start of a month", new Date(2026, 2, 1, 1, 0), 3, "2026-02-28"],
    ["back over the start of a year", new Date(2026, 0, 1, 2, 0), 3, "2025-12-31"],
  ])("%s", (_name, date, resetHour, expected) => {
    const time = date.getTime();
    expect(getDayLabel(date, resetHour)).toBe(expected);
    expect(date.getTime()).toBe(time);
  });
});

test("a damaged date is no day, and no error either", () => {
  expect(getDayLabel(new Date(""), 3)).toContain("NaN");
  expect(countDays(new Date(""), new Date(), 3)).toBeNaN();
});

test("shiftDay moves over the end of a month", () => {
  expect(shiftDay("2026-02-28", 1)).toBe("2026-03-01");
  expect(shiftDay("2026-03-01", -1)).toBe("2026-02-28");
});

test("getDayStartISO is the reset hour, by the device's clock", () => {
  expect(getDayStartISO("2026-03-07", 3)).toBe(new Date(2026, 2, 7, 3).toISOString());
});

test("sqlDayExpr goes by the device's clock too", () => {
  expect(sqlDayExpr("marked_at", 3)).toBe("DATE(marked_at, 'localtime', '-3 hours')");
});

test("getLogicalToday is the label of the current time", () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 2, 7, 2, 59) });
  expect(getLogicalToday(3)).toBe("2026-03-06");
  vi.setSystemTime(new Date(2026, 2, 7, 3));
  expect(getLogicalToday(3)).toBe("2026-03-07");
  vi.useRealTimers();
});
