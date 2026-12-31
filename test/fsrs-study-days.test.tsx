// @vitest-environment jsdom

/** The study screen gives FSRS the learner's study days, and says on the buttons what it stores. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "@testing-library/react";
import { getDefaultStore } from "jotai";
import { ensureRtkReviewList, RTK_REVIEW_LIST_ID } from "@/lib/rtk-review";
import { lessonListId } from "@/lib/rtk-graduate";
import { useListsStore } from "@/stores/lists";
import { dayResetHourAtom } from "@/stores/settings";
import {
  LIST,
  flip,
  has,
  leaveStudy,
  openBench,
  openStudy,
  press,
  settle,
  useStudyClock,
  wait,
  type StudyBench,
} from "./study-screen";

const setResetHour = async (hour: number) => {
  getDefaultStore().set(dayResetHourAtom, hour);
  await settle();
};

beforeEach(() => vi.stubEnv("TZ", "Asia/Tokyo"));
afterEach(async () => {
  await setResetHour(3);
  await leaveStudy();
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

/** Last answered at a local time, and due a day later. */
const answeredAt = ({ db }: StudyBench, last: string) =>
  db.runAsync(
    `UPDATE srs_cards SET state = 2, stability = 1, difficulty = 5, reps = 5, scheduled_days = 1,
       last_review = ?, due = ?`,
    [new Date(last).toISOString(), new Date(new Date(last).getTime() + 86_400_000).toISOString()],
  );

describe("a card of the day before", () => {
  it.each(["a list", "the course"])("is one day old in the review of %s", async (review) => {
    useStudyClock("2026-05-12T08:30");
    const isCourse = review === "the course";
    const bench = await openBench({
      mode: "srs",
      words: 1,
      ...(isCourse ? { listId: RTK_REVIEW_LIST_ID, kanji: ["一"] } : {}),
    });
    if (isCourse) {
      await ensureRtkReviewList(bench.db);
      const lesson = lessonListId(1);
      await bench.db.runAsync(
        "INSERT INTO lists (id, name, is_default, created_at, updated_at) VALUES (?, '', 1, '', '')",
        [lesson],
      );
      for (const table of ["list_entries", "srs_cards"])
        await bench.db.runAsync(`UPDATE ${table} SET list_id = ?`, [lesson]);
    }
    await answeredAt(bench, "2026-05-11T10:00");
    await openStudy();
    await flip();
    expect(has("4d")).toBe(true);
    await press("Good");
    const [card] = await bench.cards();
    expect(card).toMatchObject({ elapsedDays: 1, scheduledDays: 4 });
    expect(Date.parse(card.due) - Date.parse(card.lastReview!)).toBe(4 * 86_400_000);
  });

  it("is so by the hour that is set for the new day", async () => {
    useStudyClock("2026-05-12T04:00");
    const bench = await openBench({ mode: "srs", words: 1 });
    await answeredAt(bench, "2026-05-11T10:00");
    await openStudy();
    await flip();
    expect(has("4d")).toBe(true);
    await setResetHour(5);
    expect(has("4d")).toBe(false);
    expect(has("2d")).toBe(true);
    await press("Good");
    expect((await bench.cards())[0]).toMatchObject({ elapsedDays: 0, scheduledDays: 2 });
  });
});

it("says on the buttons what an answer now does to a card that comes back", async () => {
  useStudyClock("2026-05-12T08:30");
  const bench = await openBench({ mode: "srs", words: 1 });
  await openStudy();
  await press("Pass");
  await wait(601_000);
  expect(has("2d")).toBe(true);
  await press("Fail");
  await wait(61_000);
  expect([has("1d"), has("2d")]).toEqual([true, false]);
  await press("Pass");
  expect((await bench.cards())[0]).toMatchObject({ state: 2, scheduledDays: 1 });
});

it("says the steps that were just set", async () => {
  useStudyClock("2026-05-12T08:30");
  const bench = await openBench({ mode: "srs", words: 1 });
  await answeredAt(bench, "2026-05-11T10:00");
  await openStudy();
  await flip();
  expect(has("10m")).toBe(true);
  act(() => useListsStore.getState().updateList(LIST, { relearningSteps: ["3h"] }));
  expect([has("3h"), has("10m")]).toEqual([true, false]);
  await press("Again");
  const [card] = await bench.cards();
  expect(Date.parse(card.due) - Date.parse(card.lastReview!)).toBe(3 * 3_600_000);
});

it("stores with an answer the clock and the reset hour it was given by", async () => {
  useStudyClock("2026-05-12T08:30");
  await setResetHour(5);
  const bench = await openBench({ mode: "srs", words: 1 });
  await openStudy();
  await flip();
  await press("Pass");
  // Tokyo is nine hours ahead of Greenwich.
  expect(await bench.db.getAllAsync("SELECT day_shift FROM practice_events")).toEqual([
    { day_shift: 4 * 60 },
  ]);
});
