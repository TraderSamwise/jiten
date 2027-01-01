/**
 * The streak and the calendar of a learner whose clock changes: by travel, by another reset hour,
 * and by a clock that was wrong. Each answer is stored by the app's own code.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getUserDrizzle } from "@/db/drizzle";
import { createMigratedDb, createTestDb } from "@/test/test-db";
import { dayNumber, getDayShift, shiftDay } from "./day-boundary";
import { logPracticeEvent, recordConfusion } from "./practice-logger";
import {
  buildDayConfusionClusters,
  getCurrentStreak,
  getDailyActivity,
  getDaySessionsWithEvents,
  getTodaySummary,
} from "./practice-stats";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const DEFAULT_RESET = 3;

const raw = createMigratedDb();
const db = createTestDb(raw);
const drizzle = getUserDrizzle(db);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  for (const table of ["practice_events", "practice_sessions", "confusion_events"])
    raw.exec(`DELETE FROM ${table}`);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});
afterAll(() => db.close());

const setZone = (zone: string) => vi.stubEnv("TZ", zone);
/** Local time in the zone from here on. */
function setClock(zone: string, local: string) {
  setZone(zone);
  vi.setSystemTime(new Date(local));
}
const wait = (ms: number) => vi.setSystemTime(Date.now() + ms);

const answer = (resetHour = DEFAULT_RESET) =>
  logPracticeEvent(drizzle, {
    entryId: 1,
    practiceMode: "flashcard",
    resetHour,
    correct: true,
    responseMs: 1000,
  });
/** As a build from before the column left them. */
const forgetClocks = () => raw.exec("UPDATE practice_events SET day_shift = NULL");

/** As the statistics screen asks. */
const streak = async (resetHour = DEFAULT_RESET) =>
  (await getCurrentStreak(db, undefined, resetHour)).current;
const calendar = async (resetHour = DEFAULT_RESET) =>
  (await getDailyActivity(db, undefined, 90, resetHour)).map(({ day }) => day);

/** Up to 20 minutes sooner or later than usual, the same each run. */
const spread = (i: number) => (((((i + 1) * 48271) % 2147483647) % 41) - 20) * 60_000;

async function studyDaily(zone: string, first: string, days: number, time: string, reset?: number) {
  for (let i = 0; i < days; i++) {
    setClock(zone, `${shiftDay(first, i)}T${time}:00`);
    wait(spread(i));
    await answer(reset);
  }
}

describe("after 100 days of study", () => {
  const LA = "America/Los_Angeles";
  const routes = [
    ["Asia/Tokyo", LA],
    ["Europe/Berlin", LA],
    [LA, "Asia/Tokyo"],
    ["Europe/Berlin", "Asia/Tokyo"],
    ["America/New_York", "Europe/Berlin"],
  ];
  const trips = routes.flatMap(([home, away]) =>
    ["07:00", "12:00", "19:00", "22:00"].map((time) => [home, away, time] as const),
  );
  it.each(trips)("the streak stays from %s to %s at %s", async (home, away, time) => {
    // In summer, and over the nights in which the clocks go back.
    for (const first of ["2026-04-12", "2026-09-20"]) {
      raw.exec("DELETE FROM practice_events");
      await studyDaily(home, first, 100, time);
      wait(60_000);
      expect(await streak()).toBe(100);
      wait(14 * HOUR);
      setZone(away);
      expect(await streak()).toBe(100);
      wait(3 * DAY);
      expect(await streak()).toBe(0);
    }
  });

  it.each([
    ["23:50", 0],
    ["00:10", 0],
    ["01:00", 1],
    ["02:00", 2],
    ["04:00", 4],
  ])("it stays for who studies at %s and moves the reset hour to %i", async (time, resetHour) => {
    await studyDaily("Europe/Berlin", "2026-09-20", 100, time);
    wait(10 * HOUR);
    const days = await calendar();
    expect(await streak(resetHour)).toBe(100);
    expect(await calendar(resetHour)).toEqual(days);
  });

  it("an answer by a clock 4 days ahead counts once its day is there", async () => {
    await studyDaily("Europe/Berlin", "2026-09-20", 100, "20:00");
    wait(4 * DAY);
    await answer();
    wait(-4 * DAY + HOUR);
    expect(await getCurrentStreak(db, undefined, 3)).toEqual({ current: 100, longest: 100 });
    for (let studied = 101; studied <= 105; studied++) {
      wait(DAY);
      await answer();
      expect(await streak()).toBe(studied);
    }
  });
});

describe("a trip", () => {
  it("counts the days there, and those at home when back", async () => {
    await studyDaily("Europe/Berlin", "2026-05-01", 60, "12:00");
    await studyDaily("America/Los_Angeles", "2026-06-30", 10, "12:00");
    expect(await streak()).toBe(70);
    await studyDaily("Europe/Berlin", "2026-07-10", 10, "12:00");
    expect(await streak()).toBe(80);
    expect(await calendar()).toHaveLength(80);
  });

  it("does not break the streak where a flight east leaves out a date", async () => {
    setClock("America/Los_Angeles", "2026-07-13T20:00:00");
    await answer();
    wait(DAY);
    await answer();
    setClock("Asia/Tokyo", "2026-07-16T09:00:00"); // 28 hours later
    expect(await streak()).toBe(2);
    await answer();
    expect(await streak()).toBe(3);
    expect(await calendar()).toEqual(["2026-07-13", "2026-07-14", "2026-07-16"]);
  });

  it("ends the streak if a day is missed by either clock", async () => {
    setClock("America/Los_Angeles", "2026-07-14T04:00:00");
    await answer();
    setClock("Asia/Tokyo", "2026-07-16T22:00:00"); // 50 hours later
    expect(await streak()).toBe(0);
    await answer();
    expect(await getCurrentStreak(db, undefined, 3)).toEqual({ current: 1, longest: 1 });
  });

  it.each([
    ["Asia/Tokyo", "America/Los_Angeles"],
    ["Europe/Berlin", "America/Los_Angeles"],
    ["America/Los_Angeles", "Asia/Tokyo"],
    ["Asia/Tokyo", "Europe/Berlin"],
    ["America/New_York", "Pacific/Auckland"],
  ])(
    "goes on from %s to %s for who studies on every date, at whatever hours",
    async (home, away) => {
      const hours = ["03", "06", "09", "12", "15", "18", "21", "23"];
      for (const before of hours)
        for (const after of hours) {
          raw.exec("DELETE FROM practice_events");
          for (const date of ["2026-07-18", "2026-07-19", "2026-07-20"]) {
            setClock(home, `${date}T${before}:30:00`);
            await answer();
          }
          const last = Date.now();
          setClock(away, `2026-07-21T${after}:10:00`);
          if (Date.now() < last) continue; // no flight is that fast
          expect(await streak(), `from ${before} to ${after}, before the answer`).toBe(3);
          await answer();
          expect(await streak(), `from ${before} to ${after}`).toBe(4);
        }
    },
  );

  it("goes on after one more answer on a date gone back to", async () => {
    await studyDaily("Pacific/Auckland", "2026-04-06", 100, "08:00"); // up to 14 July
    setClock("Pacific/Honolulu", "2026-07-13T22:00:00");
    await answer();
    setClock("Pacific/Honolulu", "2026-07-15T19:00:00");
    expect(await streak()).toBe(100);
    await answer();
    expect(await streak()).toBe(101);
  });

  it("goes on so with a later reset hour too", async () => {
    await studyDaily("Europe/Berlin", "2026-04-06", 100, "00:30", 0);
    setClock("Europe/Berlin", "2026-07-14T01:00:00"); // the 13th with a day from 3
    await answer(3);
    setClock("Europe/Berlin", "2026-07-15T12:00:00");
    await answer(3);
    expect(await streak()).toBe(101);
  });

  it("counts a date once that a flight west repeats", async () => {
    setClock("Asia/Tokyo", "2026-07-14T09:00:00");
    await answer();
    setClock("America/Los_Angeles", "2026-07-13T21:00:00");
    // The date of the answer is still to come here, and the answer is not.
    expect(await streak()).toBe(1);
    setClock("America/Los_Angeles", "2026-07-14T20:00:00");
    await answer();
    expect(await streak()).toBe(1);
    expect((await getTodaySummary(db, undefined, 3)).reviews).toBe(2);
  });
});

describe("the statistics of a day in another zone", () => {
  it("agree on what was done in it", async () => {
    // Half past two at night, which is still the 13th.
    setClock("Asia/Tokyo", "2026-07-14T02:30:00");
    const startedAt = new Date(Date.now() - HOUR).toISOString();
    await logPracticeEvent(drizzle, {
      entryId: 1,
      practiceMode: "flashcard",
      resetHour: 3,
      correct: false,
      sessionId: "s",
    });
    await recordConfusion(drizzle, { entryId: 1 }, { entryId: 2 }, "reading", 3);
    raw.exec(`INSERT INTO practice_sessions (id, session_id, practice_mode, started_at, duration_ms,
      total_items, correct_count) VALUES ('s', 's', 'flashcard', '${startedAt}', 1000, 1, 0)`);

    for (const [zone, resetHour] of [
      ["Asia/Tokyo", 3],
      ["Asia/Tokyo", 0],
      ["Pacific/Auckland", 3],
      ["America/Los_Angeles", 6],
    ] as const) {
      setZone(zone);
      expect(await calendar(resetHour)).toEqual(["2026-07-13"]);
      const [session, ...others] = await getDaySessionsWithEvents(
        db,
        "2026-07-13",
        undefined,
        resetHour,
      );
      expect(others).toEqual([]);
      expect(session).toMatchObject({ startedAt, totalItems: 1 });
      expect(await buildDayConfusionClusters(db, "2026-07-13", undefined, resetHour)).toHaveLength(
        1,
      );
      for (const day of ["2026-07-12", "2026-07-14"]) {
        expect(await getDaySessionsWithEvents(db, day, undefined, resetHour)).toEqual([]);
        expect(await buildDayConfusionClusters(db, day, undefined, resetHour)).toEqual([]);
      }
    }
  });
});

it("the review of a day opens with a session whose start is damaged", async () => {
  setClock("Europe/Berlin", "2026-07-14T12:00:00");
  await logPracticeEvent(drizzle, {
    entryId: 1,
    practiceMode: "flashcard",
    resetHour: 3,
    correct: true,
    sessionId: "damaged",
  });
  raw.exec(`INSERT INTO practice_sessions (id, session_id, practice_mode, started_at, duration_ms,
    total_items, correct_count) VALUES ('damaged', 'damaged', 'flashcard', '', 1000, 1, 1)`);
  const [session] = await getDaySessionsWithEvents(db, "2026-07-14", undefined, 3);
  expect(session).toMatchObject({ startedAt: new Date().toISOString(), totalItems: 1 });
});

describe("answers from before their clock was stored", () => {
  it("keep the streak on a trip once there is one answer from home", async () => {
    await studyDaily("Europe/Berlin", "2026-09-20", 99, "12:00");
    forgetClocks();
    expect(await streak()).toBe(99);
    await studyDaily("Europe/Berlin", shiftDay("2026-09-20", 99), 1, "12:00");
    expect(await streak()).toBe(100);
    wait(14 * HOUR);
    setZone("America/Los_Angeles");
    expect(await streak()).toBe(100);
  });

  it("do so in a list of their own too", async () => {
    await studyDaily("Europe/Berlin", "2026-09-20", 100, "12:00");
    forgetClocks();
    raw.exec("UPDATE practice_events SET list_id = 'a'");
    wait(HOUR);
    await answer(); // in no list
    wait(13 * HOUR);
    setZone("America/Los_Angeles");
    expect((await getCurrentStreak(db, "a", 3)).current).toBe(100);
  });

  it("go by the device's clock without one, and have the streak back at home", async () => {
    await studyDaily("Europe/Berlin", "2026-09-20", 100, "12:00");
    forgetClocks();
    wait(14 * HOUR);
    setZone("America/Los_Angeles");
    expect(await streak()).toBeLessThan(10);
    setZone("Europe/Berlin");
    expect(await streak()).toBe(100);
  });

  it("make one day with an answer of the same day that has a clock", async () => {
    setClock("Asia/Tokyo", "2026-07-14T09:00:00");
    await answer();
    forgetClocks();
    wait(HOUR);
    await answer();
    wait(HOUR);
    setZone("America/Los_Angeles");
    // Without a clock the first would be of the 13th here, and the second of the 14th.
    expect(await streak()).toBe(1);
  });

  it("are left out if their time is none", async () => {
    await studyDaily("Europe/Berlin", "2026-09-20", 2, "12:00");
    forgetClocks();
    raw.exec(`INSERT INTO practice_events (id, entry_id, practice_mode, correct, reviewed_at, day_shift)
      VALUES ('damaged', 1, 'flashcard', 1, '', -60)`);
    await studyDaily("Europe/Berlin", "2026-09-22", 1, "12:00");
    expect(await streak()).toBe(3);
  });
});

/**
 * Learners with a usual hour, who move between zones and now and then change the reset hour.
 * What is right is worked out here from every answer and the clock the learner really had.
 */
describe("random histories", () => {
  const ZONES = [
    "Asia/Tokyo",
    "America/Los_Angeles",
    "Europe/Berlin",
    "Pacific/Auckland",
    "America/New_York",
    "Asia/Kolkata",
    "Pacific/Honolulu",
    "UTC",
  ];
  const STEP = HOUR / 4;
  let seed = 169;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const pick = <T>(from: T[]) => from[Math.floor(random() * from.length)];

  interface Given {
    time: number;
    shift: number;
  }

  /** `skips` is how many days in one the learner does not study. */
  async function live(skips: number) {
    raw.exec("DELETE FROM practice_events");
    setZone(pick(ZONES));
    let resetHour = DEFAULT_RESET;
    vi.setSystemTime(Date.UTC(2026, 5, 1) + random() * 150 * DAY);
    const end = Date.now() + 40 * DAY;
    const usual = random() * 24;
    const answers: Given[] = [];
    const clocks = new Set<number>();
    let plan = { day: NaN, at: [] as number[] };
    while (Date.now() < end) {
      const time = Date.now();
      const shift = getDayShift(new Date(), resetHour);
      clocks.add(shift);
      const day = dayNumber(time, shift);
      if (plan.day !== day) {
        const begins = day * DAY - shift * 60_000;
        const times = random() < 0.2 ? [0, 9 * HOUR] : [0];
        const at = times.map(
          (later) => begins + ((usual * HOUR + later + random() * 2 * HOUR) % (23.7 * HOUR)),
        );
        // Whoever lands after the usual hour studies on arrival.
        plan = { day, at: random() < skips ? [] : at.map((planned) => Math.max(planned, time)) };
      }
      const rest = plan.at.filter((planned) => planned > time);
      if (rest.length < plan.at.length) {
        await answer(resetHour);
        answers.push({ time, shift });
      }
      plan.at = rest;
      if (random() < 0.002) setZone(pick(ZONES));
      if (random() < 0.0005) resetHour = Math.floor(random() * 7);
      wait(STEP);
    }
    clocks.add(getDayShift(new Date(), resetHour));
    return { answers, clocks: [...clocks], resetHour };
  }

  /** Whether a whole day of this clock lies between two times. */
  const missedBy = (shift: number, from: number, to: number) => {
    const nextBegins = (dayNumber(from, shift) + 1) * DAY - shift * 60_000;
    return nextBegins + DAY <= to;
  };
  /** The answers since the last gap for which `isMissed`. */
  function since(answers: Given[], now: Given, isMissed: (from: Given, to: Given) => boolean) {
    let first = answers.length;
    while (first > 0 && !isMissed(answers[first - 1], answers[first] ?? now)) first--;
    return answers.slice(first);
  }
  const daysBy = (answers: Given[], shiftOf: (given: Given) => number) =>
    new Set(answers.map((given) => dayNumber(given.time, shiftOf(given)))).size;

  it.each([
    ["study every day", 0],
    ["miss a day in ten", 0.1],
  ])("give those who %s the days that their clocks showed", async (_who, skips) => {
    for (let n = 0; n < 100; n++) {
      const { answers, resetHour } = await live(skips);
      const now = { time: Date.now(), shift: getDayShift(new Date(), resetHour) };
      const run = since(
        answers,
        now,
        (from, to) =>
          [from.shift, to.shift].every((shift) => missedBy(shift, from.time, to.time)) &&
          answers.every(
            ({ time, shift }) =>
              time > from.time || dayNumber(time, shift) + 1 < dayNumber(to.time, to.shift),
          ),
      );
      expect(await streak(resetHour), `history ${n}`).toBe(daysBy(run, ({ shift }) => shift));
      const dates = new Set(answers.map(({ time, shift }) => dayNumber(time, shift)));
      expect(await calendar(resetHour), `history ${n}`).toHaveLength(dates.size);
    }
  });

  it("never give old answers more days than one clock of the learner showed", async () => {
    let helped = 0;
    for (let n = 0; n < 100; n++) {
      const { answers, clocks, resetHour } = await live(n % 2 ? 0.1 : 0);
      const cut = Math.floor(random() * (answers.length + 1));
      const updatedAt = answers[cut]?.time ?? Date.now();
      raw
        .prepare("UPDATE practice_events SET day_shift = NULL WHERE reviewed_at < ?")
        .run(new Date(updatedAt).toISOString());
      const now = { time: Date.now(), shift: getDayShift(new Date(), resetHour) };
      const run = since(answers, now, (from, to) =>
        clocks.every((one) =>
          clocks.every((other) => dayNumber(from.time, one) + 1 < dayNumber(to.time, other)),
        ),
      );
      const clocked = run.filter(({ time }) => time >= updatedAt);
      const isOfClockedDay = ({ time }: Given) =>
        clocked.some(
          (other) => dayNumber(other.time, other.shift) === dayNumber(time, other.shift),
        );
      const old = run.filter((given) => given.time < updatedAt && !isOfClockedDay(given));
      const most =
        daysBy(clocked, ({ shift }) => shift) +
        Math.max(...clocks.map((shift) => daysBy(old, () => shift)));
      const got = await streak(resetHour);
      expect(got, `history ${n}`).toBeLessThanOrEqual(most);

      raw.exec("UPDATE practice_events SET day_shift = NULL");
      const byDevice = await streak(resetHour);
      if (got > byDevice) helped++;
    }
    expect(helped).toBeGreaterThan(20);
  });
});
