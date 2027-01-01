// @vitest-environment jsdom

/** A study day follows the learner's clock, in the database, the statistics and the charts. */
import React from "react";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTestDb } from "@/test/test-db";

vi.mock("react-native", () => ({
  View: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  ActivityIndicator: () => null,
  Pressable: ({ children, onPress }: { children?: React.ReactNode; onPress?: () => void }) => (
    <button onClick={onPress}>{children}</button>
  ),
}));
vi.mock("nativewind", () => ({ useColorScheme: () => ({ colorScheme: "light" }) }));
vi.mock("react-native-svg", () => ({
  default: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  Rect: ({ fill, onPress }: { fill?: string; onPress?: () => void }) => (
    <i data-fill={fill} onClick={onPress} />
  ),
}));
vi.mock("@/components/ui/text", () => ({
  Text: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
}));
vi.mock("@/components/ConfusionClusters", () => ({ ConfusionClusters: () => null }));
vi.mock("@/lib/icons", () => ({
  ChevronLeft: () => <b>back</b>,
  ChevronRight: () => <b>on</b>,
  X: () => null,
  Check: () => null,
}));

import { Heatmap } from "@/components/charts/Heatmap";
import { WeeklyBarChart } from "@/components/charts/WeeklyBarChart";
import { DayReviewDetail } from "@/components/DayReviewDetail";
import { getDayLabel, getLogicalToday, sqlDayExpr } from "./day-boundary";
import { getCurrentStreak, getTodaySummary } from "./practice-stats";
import { countMarkedInWindow } from "./smart-review";

const ZONES = ["Asia/Tokyo", "America/Los_Angeles", "Pacific/Auckland", "UTC"];
const RESET_HOUR = 3;

/** Local time in `zone` from here on. */
function at(zone: string, local: string) {
  vi.stubEnv("TZ", zone);
  vi.useFakeTimers({ now: new Date(local), toFake: ["Date"] });
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

async function answersAt(...local: string[]) {
  const db = createTestDb();
  for (const time of local) {
    await db.runAsync(
      `INSERT INTO practice_events (id, entry_id, practice_mode, correct, reviewed_at)
       VALUES (?, 1, 'flashcard', 1, ?)`,
      [time, new Date(time).toISOString()],
    );
  }
  return db;
}

describe.each(ZONES)("in %s", (zone) => {
  it("counts a streak for studying every day, at whatever hour", async () => {
    at(zone, "2026-05-14T13:30:00");
    const db = await answersAt(
      "2026-05-11T22:00:00",
      "2026-05-12T07:00:00",
      "2026-05-13T13:00:00",
      "2026-05-14T09:00:00",
    );
    expect(await getCurrentStreak(db, null, RESET_HOUR)).toEqual({ current: 4, longest: 4 });
  });

  it("starts a new day at the reset hour", async () => {
    const db = await (at(zone, "2026-05-14T02:59:00"),
    answersAt("2026-05-13T23:00:00", "2026-05-14T02:00:00"));
    expect(getLogicalToday(RESET_HOUR)).toBe("2026-05-13");
    expect(await getTodaySummary(db, null, RESET_HOUR)).toMatchObject({ reviews: 2 });
    vi.setSystemTime(new Date("2026-05-14T03:00:00"));
    expect(getLogicalToday(RESET_HOUR)).toBe("2026-05-14");
    expect(await getTodaySummary(db, null, RESET_HOUR)).toMatchObject({ reviews: 0 });
  });

  it("gives a time the same day in SQL as in the app, all year round", async () => {
    at(zone, "2026-05-14T12:00:00");
    const db = createTestDb();
    for (let hour = 0; hour < 365 * 24; hour += 5) {
      const time = new Date(Date.UTC(2026, 0, 1, hour, 30));
      for (const resetHour of [0, RESET_HOUR]) {
        const row = await db.getFirstAsync<{ day: string }>(
          `SELECT ${sqlDayExpr("t", resetHour)} AS day FROM (SELECT ? AS t)`,
          [time.toISOString()],
        );
        expect(row!.day).toBe(getDayLabel(time, resetHour));
      }
    }
  });

  it("takes in the flags of a week from its first study day", async () => {
    at(zone, "2026-05-14T13:00:00");
    const db = createTestDb();
    for (const [i, time] of ["2026-05-08T02:00:00", "2026-05-08T04:00:00"].entries()) {
      await db.runAsync(
        "INSERT INTO review_marks (id, entry_id, list_id, marked_at) VALUES (?, ?, 'l', ?)",
        [String(i), i, new Date(time).toISOString()],
      );
    }
    expect(await countMarkedInWindow(db, "l", 7, RESET_HOUR)).toBe(1);
  });

  it("draws today at the end of the charts", () => {
    at(zone, "2026-05-14T09:00:00");
    const today = getLogicalToday(RESET_HOUR);
    const pressed = vi.fn();
    const { container } = render(
      <Heatmap today={today} data={[{ day: "2026-05-14", count: 1 }]} onDayPress={pressed} />,
    );
    const last = container.querySelector("i:last-of-type")!;
    expect(last.getAttribute("data-fill")).toBe("#39d353");
    fireEvent.click(last);
    expect(pressed).toHaveBeenCalledWith("2026-05-14");
    cleanup();

    const week = render(
      <WeeklyBarChart
        today={today}
        data={[{ day: "2026-05-14", reviews: 2, correct: 1, helped: 0 }]}
      />,
    );
    expect(week.container.querySelectorAll("i").length).toBeGreaterThan(0);
    expect(week.container.textContent).toContain("FriSatSunMonTueWedThu");
  });

  it("moves through the days one at a time", () => {
    at(zone, "2026-05-14T09:00:00");
    const moved = vi.fn();
    const view = render(
      <DayReviewDetail
        today={getLogicalToday(RESET_HOUR)}
        day="2026-05-12"
        sessions={[]}
        entries={new Map()}
        loading={false}
        onNavigateDay={moved}
        onClose={() => {}}
        onPressEntry={() => {}}
        onPressKanji={() => {}}
        confusionClusters={[]}
      />,
    );
    fireEvent.click(view.getByText("back"));
    fireEvent.click(view.getByText("on"));
    expect(moved.mock.calls).toEqual([["2026-05-11"], ["2026-05-13"]]);
  });
});
