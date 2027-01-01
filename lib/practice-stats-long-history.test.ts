/** The statistics go by an index, whatever the number of answers, and say the same as before. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb, withStatements } from "@/test/test-db";
import { getUserDrizzle } from "@/db/drizzle";
import type { WrappedUserDb } from "@/db/user-db";
import { dayNumber, getDayShift, getLogicalToday, shiftDay } from "./day-boundary";
import {
  accuracyOf,
  answersWith,
  getCurrentStreak,
  getDayReviewEvents,
  getDaySessionsWithEvents,
  getLeechCards,
  getRecentSessions,
  getTodaySummary,
} from "./practice-stats";
import { readOrderProgress } from "./study-place";

const DAY = 86_400_000;
const RESET = 4;

let seed: number;
const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
const among = <T>(values: T[]) => values[Math.floor(random() * values.length)];

let db: ReturnType<typeof createTestDb>;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime("2027-01-05T18:30:00Z");
  db = createTestDb();
});
afterEach(() => {
  vi.useRealTimers();
  db.close();
});

let count = 0;
interface Answer {
  at: string;
  shift?: number | null;
  entry?: number;
  correct?: boolean;
  assisted?: boolean;
  session?: string | null;
  list?: string;
}
const answer = ({ at, shift = null, entry = 1, correct = true, ...rest }: Answer) =>
  db.runAsync(
    `INSERT INTO practice_events (id, entry_id, list_id, practice_mode, correct, assisted,
       response_ms, reviewed_at, session_id, day_shift)
     VALUES (?, ?, ?, 'flashcard', ?, ?, 1000, ?, ?, ?)`,
    [
      `a${count++}`,
      entry,
      rest.list ?? "l",
      correct ? 1 : 0,
      rest.assisted ? 1 : 0,
      at,
      rest.session ?? null,
      shift,
    ],
  );

/** Clocks from one end of the world to the other, with any reset hour, and none. */
const SHIFTS = [null, 0, 14 * 60, 14 * 60 - 23 * 60, -12 * 60, -12 * 60 - 23 * 60, -480, 330];

describe.each([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])("with random answers (%i)", (run) => {
  beforeEach(() => (seed = run * 7919));

  it("the streak of all lists is that of a list with all the answers, which reads each", async () => {
    // Some clocks at a time, as on travels, and days without an answer.
    const shifts = [among(SHIFTS), among(SHIFTS), among(SHIFTS)];
    for (let day = 0; day < 60; day++) {
      if (random() < 0.15) continue;
      for (let i = 0; i < 4; i++) {
        const time = Date.now() + DAY - day * DAY - Math.floor(random() * 20 * 3_600_000);
        await answer({ at: new Date(time).toISOString(), shift: among(shifts) });
      }
    }
    for (const at of ["", "abc", "2026-13-45", "zzz"]) await answer({ at, shift: among(shifts) });
    for (const resetHour of [0, RESET, 23])
      expect(await getCurrentStreak(db, null, resetHour)).toEqual(
        await getCurrentStreak(db, "l", resetHour),
      );
  });

  it("a day has the answers that were given on it, by the clock of each", async () => {
    const all: { at: string; day: number; correct: boolean }[] = [];
    for (let i = 0; i < 300; i++) {
      const time = Date.now() + Math.floor((random() - 0.6) * 8 * DAY);
      const shift = among(SHIFTS);
      const at = new Date(time).toISOString();
      const day = dayNumber(time, shift ?? getDayShift(new Date(time), RESET));
      const correct = random() < 0.7;
      all.push({ at, day, correct });
      await answer({ at, shift, correct });
    }
    const today = getLogicalToday(RESET);
    for (const back of [-1, 0, 1, 2]) {
      const day = shiftDay(today, -back);
      const given = all.filter((each) => each.day === Date.parse(day) / DAY);
      const found = await getDayReviewEvents(db, day, null, RESET);
      expect(found.map((event) => event.reviewedAt)).toEqual(given.map(({ at }) => at).sort());
      if (back !== 0) continue;
      const correct = given.filter((each) => each.correct).length;
      const accuracy = accuracyOf({ answers: given.length, helped: 0, correct });
      const summary = { reviews: given.length, correct, accuracy };
      expect(await getTodaySummary(db, null, RESET)).toMatchObject(summary);
    }
  });

  it("the leeches are those that all answers of the list give", async () => {
    await db.runAsync(
      "INSERT INTO lists (id, name, created_at, updated_at) VALUES ('l', 'L', '', '')",
    );
    for (let entry = 1; entry <= 40; entry++) {
      await db.runAsync(
        "INSERT INTO list_entries (id, list_id, entry_id, added_at, updated_at) VALUES (?, 'l', ?, '', '')",
        [`e${entry}`, entry],
      );
      for (const card of [`c${entry}`, ...(entry % 9 ? [] : [`twin${entry}`])])
        await db.runAsync(
          `INSERT INTO srs_cards (id, entry_id, list_id, due, stability, difficulty, elapsed_days,
             scheduled_days, reps, lapses, state, created_at, updated_at, deleted_at)
           VALUES (?, ?, 'l', '', 0, 0, 0, 0, 0, 0, 2, '', '', ?)`,
          [card, entry, entry % 11 ? null : "2026-12-01"],
        );
      const failing = random();
      const hasEvents = random();
      for (let i = 0; i < 4 + random() * 14; i++) {
        const at = new Date(Date.now() - DAY * (1 + i) - entry * 60_000);
        const correct = random() > failing;
        await db.runAsync(
          `INSERT INTO review_logs (id, card_id, rating, state, due, stability, difficulty,
             elapsed_days, scheduled_days, reviewed_at) VALUES (?, ?, ?, 2, '', 0, 0, 0, 0, ?)`,
          [`r${entry}-${i}`, `c${entry}`, correct ? 3 : 1, at.toISOString()],
        );
        const event = { at: new Date(at.getTime() + 400).toISOString(), entry, correct };
        if (random() < hasEvents) await answer({ ...event, assisted: random() < 0.2 });
      }
    }
    for (const [attempts, accuracy] of [
      [8, 0.6],
      [10, 0.5],
      [5, 0.9],
      [4, 0.3],
    ]) {
      const answers = answersWith({ list_id: "l" });
      const expected = await db.getAllAsync<{ entryId: number }>(
        `SELECT entry_id AS entryId, COUNT(*) AS totalAttempts, SUM(correct) AS correctCount
         FROM (${answers.sql}) WHERE NOT helped GROUP BY entry_id, kanji_literal
         HAVING totalAttempts >= ? AND CAST(correctCount AS REAL) / totalAttempts < ?
         ORDER BY entry_id`,
        [...answers.args, attempts, accuracy],
      );
      const found = await getLeechCards(db, "l", attempts, accuracy);
      const inOrder = found
        .map(({ entryId, totalAttempts, correctCount }) => ({
          entryId,
          totalAttempts,
          correctCount,
        }))
        .sort((a, b) => a.entryId - b.entryId);
      expect(inOrder).toEqual(expected);
    }
  });
});

describe("the streak in the night that clocks go forward", () => {
  const zone = process.env.TZ;
  afterEach(() => {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  });

  // The hour that is left out begins at the reset hour. Old answers have no clock of their own.
  it.each([
    ["Europe/Athens", 3, "2026-03-29"],
    ["Europe/Berlin", 2, "2026-03-29"],
    ["Europe/London", 1, "2026-03-29"],
    ["America/New_York", 2, "2026-03-08"],
    ["Asia/Beirut", 0, "2026-03-29"],
    ["Australia/Sydney", 2, "2026-10-04"],
  ])(
    "comes to an end in %s, and is the same as by every answer",
    async (timeZone, reset, night) => {
      process.env.TZ = timeZone;
      const from = Date.parse(`${night}T00:00:00Z`) - 2 * DAY;
      for (let hour = 0; hour < 96; hour += 0.5)
        await answer({ at: new Date(from + hour * 3_600_000).toISOString() });
      await answer({ at: "1" });
      vi.setSystemTime(from + 4 * DAY);
      for (const resetHour of [reset, 0, 3, 4])
        expect(await getCurrentStreak(db, null, resetHour)).toEqual(
          await getCurrentStreak(db, "l", resetHour),
        );
    },
  );
});

it("has all answers of a game that was paused for days", async () => {
  const at = (days: number, n: number) =>
    new Date(Date.now() - days * DAY - 3_600_000 + n * 6000).toISOString();
  for (let n = 0; n < 20; n++) await answer({ at: at(3, n), session: "game" });
  for (let n = 0; n < 4; n++) await answer({ at: at(0, n), session: "game", assisted: n === 0 });
  // Its summary leaves out the pause, so it seems to have begun after the first answers.
  await db.runAsync(
    `INSERT INTO practice_sessions (id, session_id, list_id, practice_mode, started_at,
       duration_ms, total_items, correct_count) VALUES ('g', 'game', 'l', 'typing_game', ?, 144000, 23, 23)`,
    [at(0, -20)],
  );
  const timeOn = async (back: number) => {
    const day = shiftDay(getLogicalToday(RESET), -back);
    return (await getDaySessionsWithEvents(db, day, null, RESET))[0].durationMs;
  };
  expect(await timeOn(3)).toBe(120_000);
  expect(await timeOn(0)).toBe(24_000);
  expect((await getRecentSessions(db, null, 5))[0]).toMatchObject({ totalItems: 23 });
});

it("knows a leech by the same word as the answers do", async () => {
  await db.runAsync(
    "INSERT INTO lists (id, name, created_at, updated_at) VALUES ('l', 'L', '', '')",
  );
  await db.runAsync(
    "INSERT INTO list_entries (id, list_id, entry_id, added_at, updated_at) VALUES ('e', 'l', 1, '', '')",
  );
  const at = (n: number) => new Date(Date.now() - n * 60_000).toISOString();
  for (let n = 0; n < 8; n++) await answer({ at: at(n), correct: n > 4 });
  for (let n = 10; n < 40; n++) await answer({ at: at(n) });
  // As if for a kanji with no name.
  await db.runAsync("UPDATE practice_events SET kanji_literal = '' WHERE reviewed_at < ?", [at(9)]);
  expect(await getLeechCards(db, "l", 8, 0.6)).toMatchObject([{ entryId: 1, totalAttempts: 8 }]);
});

it("counts the answers of a session once, also if it has two summaries", async () => {
  const at = (minutes: number) => new Date(Date.now() - 3_600_000 + minutes * 60_000).toISOString();
  for (const id of ["s", "spared:s"])
    await db.runAsync(
      `INSERT INTO practice_sessions (id, session_id, list_id, practice_mode, started_at,
         duration_ms, total_items, correct_count) VALUES (?, 's', 'l', 'flashcard', ?, 600000, 3, 1)`,
      [id, at(0)],
    );
  await answer({ at: at(1), session: "s", assisted: true });
  await answer({ at: at(2), session: "s" });
  await answer({ at: at(3), session: "s", correct: false });
  for (const session of await getRecentSessions(db, null, 5))
    expect(session).toMatchObject({ totalItems: 2, correctCount: 1 });
});

describe("no question goes through all answers ever given", () => {
  /** How SQLite finds the answers for each statement of `work`. */
  async function plansOf(
    work: (db: WrappedUserDb) => Promise<unknown>,
    of = /practice_events|confusion_events/,
  ) {
    const plans: string[] = [];
    const explain = async (sql: string, params: unknown[] = []) => {
      const steps = await db.getAllAsync<{ detail: string }>(`EXPLAIN QUERY PLAN ${sql}`, params);
      plans.push(...steps.map(({ detail }) => detail));
    };
    const watched = withStatements(db, (own) => ({
      getAllAsync: async (sql, params) => (
        await explain(sql, params),
        own.getAllAsync(sql, params)
      ),
      getFirstAsync: async (sql, params) => (
        await explain(sql, params),
        own.getFirstAsync(sql, params)
      ),
    }));
    await work(watched);
    return plans.filter((step) => of.test(step));
  }
  const today = () => getLogicalToday(RESET);

  it("nor a look for the double of a word through all words", async () => {
    await db.runAsync(
      "INSERT INTO lists (id, name, created_at, updated_at) VALUES ('l', 'L', '', '')",
    );
    for (const [id, deleted] of [
      ["gone", "2027-01-01"],
      ["other", null],
    ])
      await db.runAsync(
        `INSERT INTO list_entries (id, list_id, entry_id, added_at, position, updated_at, deleted_at)
         VALUES (?, 'l', 7, '', 0, '', ?)`,
        [id, deleted],
      );
    await db.runAsync("INSERT INTO app_flags (key, value) VALUES ('study_place:l', ?)", [
      JSON.stringify({ after: null, owed: ["gone"], count: 0, at: "" }),
    ]);
    const plans = await plansOf(
      (watched) => readOrderProgress(getUserDrizzle(watched), "l"),
      /other/,
    );
    expect(plans).toEqual([expect.stringMatching(/idx_list_entries_list_position \(list_id=\?\)/)]);
  });

  it.each<[string, (db: WrappedUserDb) => Promise<unknown>]>([
    ["today", (db) => getTodaySummary(db, null, RESET)],
    ["the streak", (db) => getCurrentStreak(db, null, RESET)],
    ["a day", (db) => getDaySessionsWithEvents(db, today(), null, RESET)],
    ["the last sessions", (db) => getRecentSessions(db, null, 15, RESET)],
  ])("for %s", async (_, work) => {
    const at = new Date(Date.now() - 60_000).toISOString();
    await answer({ at, session: "s", shift: -720 });
    await answer({ at, session: "old", shift: null });
    await db.runAsync(
      `INSERT INTO practice_sessions (id, session_id, practice_mode, started_at, duration_ms,
         total_items, correct_count) VALUES ('s', 's', 'flashcard', ?, 60000, 1, 1)`,
      [at],
    );
    const plans = await plansOf(work);
    expect(plans.length).toBeGreaterThan(0);
    for (const step of plans) expect(step).toMatch(/^SEARCH/);
  });
});
