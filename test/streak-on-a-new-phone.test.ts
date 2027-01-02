/** What a device shows of the days that were studied on another, which keeps the answers. */
import type Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setDataOwner } from "@/db/data-owner";
import { getUserDrizzle } from "@/db/drizzle";
import { makeMissingSummaries } from "@/db/missing-summaries";
import { deleteSelectedData, resetLocalUserData, UNSENT_QUEUED_KEY } from "@/db/sync-helpers";
import { hasUnsentChanges } from "@/db/unsent-changes";
import type { WrappedUserDb } from "@/db/user-db";
import { importBackup } from "@/lib/data-backup";
import { attemptBackup } from "./backup";
import { logPracticeEvent, logSessionSummary } from "@/lib/practice-logger";
import {
  getCurrentStreak,
  getDailyActivity,
  getDaySessionsWithEvents,
  getRecentSessions,
  getTodaySummary,
} from "@/lib/practice-stats";
import { connect, createSyncServer } from "./sync-server";
import { createTestDb } from "./test-db";

vi.mock("@/lib/sentry", () => ({ captureException: () => {} }));
vi.mock("@/components/GlobalErrorHandler", () => ({ notifyDbError: () => {} }));

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const RESET = 4;

type Phone = { db: ReturnType<typeof createTestDb>; sync: () => Promise<void>; isOld: boolean };
let server: Database.Database;
const zone = process.env.TZ;

/** With `isOld` as a build leaves it that knows nothing of the days, such as OTA 49. */
async function addPhone(isOld = false): Promise<Phone> {
  vi.resetModules(); // the engine keeps what it knows of the server by device
  const { sync } = await import("@/db/sync-engine");
  const db = createTestDb();
  if (isOld) await db.runAsync("ALTER TABLE practice_sessions DROP COLUMN days");
  await setDataOwner(db, "me");
  await db.runAsync("INSERT INTO sync_meta (key, value) VALUES (?, '1')", [UNSENT_QUEUED_KEY]);
  return {
    db,
    isOld,
    sync: async () => {
      vi.setSystemTime(Date.now() + 1000);
      expect(await sync(db, connect(server), { userId: "me" })).toMatchObject({ ok: true });
      vi.setSystemTime(Date.now() + 1000);
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  process.env.TZ = "America/New_York";
  vi.setSystemTime("2027-03-01T17:00:00.000Z");
  vi.spyOn(console, "log").mockImplementation(() => {});
  server = createSyncServer();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  process.env.TZ = zone;
});

/** A right answer is "r", a wrong one "w", one after help "h", and a number waits for minutes. */
async function study(phone: Phone, steps: string, { isCut = false, mode = "flashcard" } = {}) {
  const id = `${Date.now()}`;
  const startedAt = new Date();
  for (const step of steps.split(" ")) {
    if (Number(step)) vi.setSystemTime(Date.now() + Number(step) * MINUTE);
    else {
      vi.setSystemTime(Date.now() + 3000);
      await logPracticeEvent(getUserDrizzle(phone.db), {
        ...{ entryId: 1, practiceMode: mode as "flashcard", resetHour: RESET, listId: "l" },
        ...{ correct: step !== "w", assisted: step === "h", responseMs: 2000, sessionId: id },
      });
    }
  }
  if (isCut) return id;
  const given = steps.split(" ").filter((step) => !Number(step) && step !== "h");
  const summary = {
    ...{ sessionId: id, listId: "l", practiceMode: mode as "flashcard" },
    ...{ startedAt: startedAt.toISOString(), durationMs: Date.now() - startedAt.getTime() },
    ...{ totalItems: given.length, correctCount: given.filter((step) => step === "r").length },
  };
  if (phone.isOld)
    await phone.db.runAsync(
      `INSERT INTO practice_sessions (id, session_id, list_id, practice_mode, started_at,
         duration_ms, total_items, correct_count) VALUES (?, ?, 'l', ?, ?, ?, ?, ?)`,
      [id, id, mode, summary.startedAt, summary.durationMs, given.length, summary.correctCount],
    );
  else await logSessionSummary(getUserDrizzle(phone.db), summary);
  return id;
}

const shown = async (db: WrappedUserDb, listId?: string) => ({
  streak: await getCurrentStreak(db, listId, RESET),
  calendar: await getDailyActivity(db, listId, 90, RESET),
  today: await getTodaySummary(db, listId, RESET),
});
const count = async ({ db }: Phone, from: string) =>
  (await db.getFirstAsync<{ n: number }>(`SELECT COUNT(*) AS n FROM ${from}`))!.n;

/** To the same hour of the next day by the clock on the wall. */
const nextDay = (hour = 12) => {
  const date = new Date();
  date.setDate(date.getDate() + 1);
  date.setHours(hour, 0, 0, 0);
  vi.setSystemTime(date);
};

it("is the same as on the device with the answers", async () => {
  const a = await addPhone();
  await study(a, "r w h r");
  nextDay();
  await study(a, "h h"); // all after help, so no accuracy
  nextDay(23);
  // Put aside overnight, and across the night the clocks go forward.
  await study(a, "r w 600 r h");
  nextDay(3);
  await study(a, "r 90 r"); // over the reset hour
  process.env.TZ = "Asia/Tokyo";
  nextDay();
  await study(a, "r 1 r");
  nextDay();
  await study(a, "r w", { mode: "typing_game" });
  await makeMissingSummaries(a.db);
  await a.sync();
  const b = await addPhone();
  await b.sync();
  expect(await count(b, "practice_events")).toBe(0);
  for (const list of [undefined, "l"])
    expect(await shown(b.db, list)).toEqual(await shown(a.db, list));
  const { streak, today } = await shown(b.db);
  expect(streak.current).toBeGreaterThanOrEqual(6);
  expect(today).toMatchObject({ reviews: 2, correct: 1, accuracy: 0.5, sessions: 1 });
  for (const { day } of await getDailyActivity(a.db, null, 90, RESET)) {
    const [here, there] = await Promise.all(
      [a, b].map(({ db }) => getDaySessionsWithEvents(db, day, null, RESET)),
    );
    expect(there.map(({ totalItems }) => totalItems)).toEqual(
      here.map(({ totalItems }) => totalItems),
    );
    for (const session of there) expect(session).toMatchObject({ isElsewhere: true, entries: [] });
  }
});

it("adds up over two weeks beside a phone with OTA 49, which loses nothing", async () => {
  const old = await addPhone(true);
  const recent = await addPhone();
  for (let day = 0; day < 14; day++) {
    // Each day on one of them only, so that the streak needs both.
    const phone = day % 2 ? recent : old;
    await study(phone, "r w r");
    await study(phone, "h 2 r");
    await old.sync();
    if (day % 3) await recent.sync();
    if (day < 13) nextDay();
  }
  await old.sync();
  await recent.sync();
  await old.sync();
  for (const phone of [old, recent]) {
    expect(await count(phone, "practice_events")).toBe(35);
    expect(await count(phone, "practice_sessions")).toBe(28);
  }
  const third = await addPhone();
  await third.sync();
  for (const { db } of [recent, third]) {
    const { streak, calendar } = await shown(db);
    expect(streak).toEqual({ current: 14, longest: 14 });
    expect(calendar).toHaveLength(14);
  }
  // The old build stored no answers after help, and what it has are 4 of a day's 5.
  const ofDay = async ({ db }: Phone) => (await shown(db)).calendar.map(({ reviews }) => reviews);
  expect(await ofDay(recent)).toEqual(Array.from({ length: 14 }, (_, i) => (i % 2 ? 5 : 4)));

  // The update adds the column, and takes the days that the cloud has of what is here already.
  await old.db.runAsync("ALTER TABLE practice_sessions ADD COLUMN days TEXT");
  const { sync } = await import("@/db/sync-engine");
  await old.db.runAsync("UPDATE sync_meta SET value = '117' WHERE key = 'remote_schema_version'");
  const cache = JSON.stringify(
    Object.fromEntries(
      Object.entries(
        JSON.parse(
          (await old.db.getFirstAsync<{ value: string }>(
            "SELECT value FROM sync_meta WHERE key = 'columns_cache'",
          ))!.value,
        ) as Record<string, string[]>,
      ).map(([table, columns]) => [table, columns.filter((column) => column !== "days")]),
    ),
  );
  await old.db.runAsync("UPDATE sync_meta SET value = ? WHERE key = 'columns_cache'", [cache]);
  expect(await sync(old.db, connect(server), { userId: "me" })).toMatchObject({ ok: true });
  expect(await ofDay(old)).toEqual(Array(14).fill(5));
  expect((await shown(old.db)).streak).toEqual({ current: 14, longest: 14 });
});

it("has a session too that the app did not live to see the end of", async () => {
  const [a, b] = [await addPhone(), await addPhone()];
  await study(a, "r r");
  await a.sync();
  nextDay();
  const cut = await study(a, "r w", { isCut: true });
  await study(a, "r", { isCut: true, mode: "rtk_write" });
  vi.setSystemTime(Date.now() + 10 * MINUTE);
  await a.sync(); // a sync since, by whose date they look as if they had been sent
  await b.sync();
  expect((await shown(b.db)).streak.current).toBe(1);

  nextDay(9);
  await makeMissingSummaries(a.db);
  expect(await hasUnsentChanges(a.db)).toBe(true);
  await a.sync();
  expect(await hasUnsentChanges(a.db)).toBe(false);
  await b.sync();
  for (const list of [undefined, "l"])
    expect(await shown(b.db, list)).toEqual(await shown(a.db, list));
  expect((await shown(b.db)).streak.current).toBe(2);
  const [, session] = await getRecentSessions(b.db, null, 5);
  expect(session).toMatchObject({ sessionId: cut, totalItems: 2, correctCount: 1, listId: "l" });

  // Once each, also if it is asked again, or if the backup has the answers without them.
  await makeMissingSummaries(a.db);
  await a.db.runAsync("DELETE FROM app_flags");
  await makeMissingSummaries(a.db);
  expect(await count(a, "practice_sessions")).toBe(3);
});

it("is made anew if the session went on, and the app was ended once more", async () => {
  const [a, b] = [await addPhone(), await addPhone()];
  const goOn = (id: string) =>
    logPracticeEvent(getUserDrizzle(a.db), {
      ...{ entryId: 2, practiceMode: "flashcard", resetHour: RESET, listId: "l" },
      ...{ correct: true, responseMs: 2000, sessionId: id },
    });
  const cut = await study(a, "r w", { isCut: true });
  nextDay(9);
  const left = await study(a, "r w");
  for (const id of [cut, left]) {
    await makeMissingSummaries(a.db);
    await a.sync();
    nextDay(9);
    await goOn(id);
  }
  nextDay(9);
  await makeMissingSummaries(a.db);
  await a.sync();
  await b.sync();
  for (const list of [undefined, "l"])
    expect(await shown(b.db, list)).toEqual(await shown(a.db, list));
  expect((await shown(b.db)).calendar.map(({ reviews }) => reviews)).toEqual([2, 2, 1, 1]);
  // With all answers of the session, and not only those since the summary before.
  const numbers = (await getRecentSessions(b.db, null, 5)).map((session) => [
    ...[session.sessionId, session.totalItems, session.correctCount],
  ]);
  expect(numbers.sort()).toEqual([
    [cut, 3, 2],
    [left, 3, 2],
  ]);
  const all = await count(a, "practice_sessions");
  await a.db.runAsync("DELETE FROM app_flags");
  await makeMissingSummaries(a.db);
  expect(await count(a, "practice_sessions")).toBe(all);
});

it("gives way to the session's own summary, if it went on after all", async () => {
  const [a, b] = [await addPhone(), await addPhone()];
  const id = await study(a, "r w", { isCut: true });
  await makeMissingSummaries(a.db);
  await a.sync();
  await logPracticeEvent(getUserDrizzle(a.db), {
    ...{ entryId: 2, practiceMode: "flashcard", resetHour: RESET, listId: "l" },
    ...{ correct: true, responseMs: 2000, sessionId: id },
  });
  await logSessionSummary(getUserDrizzle(a.db), {
    ...{ sessionId: id, listId: "l", practiceMode: "flashcard", totalItems: 3, correctCount: 2 },
    ...{ startedAt: new Date(Number(id)).toISOString(), durationMs: 60_000 },
  });
  await a.sync();
  await b.sync();
  for (const phone of [a, b]) {
    expect(await count(phone, "practice_sessions")).toBe(2);
    expect((await shown(phone.db)).today).toMatchObject({ reviews: 3, correct: 2, sessions: 1 });
    expect(await getRecentSessions(phone.db, null, 5)).toHaveLength(1);
  }
});

it("stays away with a history that was cleared, also as summaries are made later", async () => {
  const [a, b] = [await addPhone(), await addPhone()];
  await study(a, "r w");
  await study(b, "r", { isCut: true });
  await a.sync();
  nextDay();
  await study(b, "r", { isCut: true });
  vi.setSystemTime(Date.now() + MINUTE);
  await deleteSelectedData(a.db, connect(server), new Set(["practice"]));
  await a.sync();
  // `b` has not heard of it, and makes what it lacks before it does.
  await makeMissingSummaries(b.db);
  await b.sync();
  expect(server.prepare("SELECT * FROM practice_sessions").all()).toEqual([]);
  // Nor once more, when it looks through all of its answers, which it keeps.
  await b.db.runAsync("DELETE FROM app_flags");
  await makeMissingSummaries(b.db);
  await b.sync();
  expect(server.prepare("SELECT * FROM practice_sessions").all()).toEqual([]);
  await a.sync();
  const c = await addPhone();
  await c.sync();
  for (const { db } of [a, c]) {
    const { streak, calendar } = await shown(db);
    expect(streak).toEqual({ current: 0, longest: 0 });
    expect(calendar).toEqual([]);
  }
  expect((await shown(b.db)).streak.current).toBe(2);

  // What comes after it counts again.
  nextDay();
  await study(b, "r");
  await b.sync();
  await c.sync();
  expect((await shown(c.db)).streak).toEqual({ current: 1, longest: 1 });
});

it("is not counted twice when a backup brings the answers afterwards", async () => {
  const a = await addPhone();
  await study(a, "r w h");
  nextDay();
  await study(a, "r", { isCut: true });
  await makeMissingSummaries(a.db);
  const { tables } = await attemptBackup(a.db);
  await a.sync();
  const b = await addPhone();
  await b.sync();
  const before = await shown(b.db);
  expect(before).toEqual(await shown(a.db));
  await importBackup(b.db, JSON.stringify({ version: 1, tables }));
  await makeMissingSummaries(b.db);
  expect(await count(b, "practice_events")).toBe(4);
  expect(await shown(b.db)).toEqual(before);
  await b.sync();
  await a.sync();
  for (const phone of [a, b]) {
    expect(await shown(phone.db)).toEqual(before);
    expect(await count(phone, "practice_sessions")).toBe(2);
  }
});

it("has the sessions of after a start at which the clock was ahead", async () => {
  const a = await addPhone();
  await study(a, "r", { isCut: true });
  const real = Date.now();
  vi.setSystemTime(real + 30 * DAY);
  await study(a, "r", { isCut: true });
  await makeMissingSummaries(a.db);
  vi.setSystemTime(real);
  for (let day = 0; day < 40; day++) {
    nextDay();
    await study(a, "r", { isCut: true });
    await makeMissingSummaries(a.db);
  }
  expect(await count(a, "practice_sessions")).toBe(42);
});

it("shows a day of the calendar also if the session went on for days", async () => {
  const [a, b] = [await addPhone(), await addPhone()];
  const first = new Date().toISOString().slice(0, 10);
  await study(a, `r r 7200 r`, { isCut: true }); // five days later
  await makeMissingSummaries(a.db);
  await a.sync();
  await b.sync();
  const { calendar } = await shown(b.db);
  expect(calendar.map(({ reviews }) => reviews)).toEqual([2, 1]);
  const [session] = await getDaySessionsWithEvents(b.db, first, null, RESET);
  expect(session).toMatchObject({ totalItems: 2, isElsewhere: true });
});

it("leaves out what it cannot read, and shows the rest", async () => {
  const a = await addPhone();
  const now = Math.floor(Date.now() / 1000);
  const odd = [
    ...["[", "[]", "null", "{}", "5", '["abc"]', '[["a","b","c"]]', "[[0,1e99,1e99,1,1,0,0]]"],
    ...[`[[0,-5,${now},1,1,0,0]]`, `[["x",${now},${now},"y",null,{},[]]]`],
  ];
  const insert = (id: string, days: string | null) =>
    a.db.runAsync(
      `INSERT INTO practice_sessions (id, session_id, list_id, practice_mode, started_at,
         duration_ms, total_items, correct_count, days) VALUES (?, ?, 'l', 'flashcard', ?, 0, 1, 1, ?)`,
      [id, id, new Date().toISOString(), days],
    );
  for (const [i, days] of odd.entries()) await insert(`${i}`, days);
  await insert("good", JSON.stringify([[-540, now, now, 3, 2, 0, 1000]]));
  const { streak, today } = await shown(a.db);
  expect(streak).toEqual({ current: 1, longest: 1 });
  // Of the broken JSON the numbers beside it count, as for a summary without days.
  expect(today).toMatchObject({ reviews: 4, correct: 3 });
  expect(await getRecentSessions(a.db, null, 20)).toHaveLength(odd.length + 1);
  await study(a, "r", { isCut: true });
  await a.db.runAsync("UPDATE practice_events SET session_id = '5'");
  await makeMissingSummaries(a.db);
  expect(await count(a, "practice_sessions WHERE id LIKE 'made:%'")).toBe(1);
  expect((await shown(a.db)).today.reviews).toBe(5);
});

it("keeps the days of old answers, which have no clock, apart at the reset hour", async () => {
  const [a, b] = [await addPhone(), await addPhone()];
  nextDay(3);
  await study(a, "r r 90 r", { isCut: true });
  await a.db.runAsync("UPDATE practice_events SET day_shift = NULL");
  await makeMissingSummaries(a.db);
  await a.sync();
  await b.sync();
  expect(await shown(b.db)).toEqual(await shown(a.db));
  expect((await shown(b.db)).calendar.map(({ reviews }) => reviews)).toEqual([2, 1]);
});

it("makes none anew after a hard sync that did not get through", async () => {
  const a = await addPhone();
  for (const isCut of [false, true, false]) await study(a, "r", { isCut });
  await makeMissingSummaries(a.db);
  await a.sync();
  await resetLocalUserData(a.db);
  expect(await count(a, "practice_sessions")).toBe(0);
  await study(a, "r", { isCut: true });
  await makeMissingSummaries(a.db);
  await a.sync();
  expect(server.prepare("SELECT COUNT(*) FROM practice_sessions").pluck().get()).toBe(4);
  expect(await count(a, "practice_sessions")).toBe(4);
});
