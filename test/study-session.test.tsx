// @vitest-environment jsdom

/** Taps on the real study screen, against what they leave in the database. */
import { screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  LIST,
  comeBack,
  endSync,
  entriesRead,
  flip,
  has,
  holdDictionary,
  lackWords,
  onMarkDirty,
  onNoteClock,
  key,
  leaveStudy,
  look,
  openBench,
  openStudy,
  openStudyOfNoList,
  press,
  pressFlag,
  settle,
  shown,
  slowTaps,
  spellLikeWord1,
  storedList,
  tap,
  useStudyClock,
  wait,
  type StudyBench,
  wordsOpened,
} from "./study-screen";
import { dropSpareCards } from "@/db/missing-cards";
import { allowMoreNewWords } from "@/db/new-words";
import type { WrappedUserDb } from "@/db/user-db";
import { singleList } from "@/lib/list-scope";

import { getUserDrizzle } from "@/db/drizzle";
import { addEntryToList, removeEntryFromList } from "@/lib/quick-bookmark";
import * as confirmations from "@/lib/confirm";
import { getLogicalToday } from "@/lib/day-boundary";
import { dateToSrsEpochDays } from "@/stores/simple-srs";
import { lessonListId } from "@/lib/rtk-graduate";
import { RTK_REVIEW_LIST_ID } from "@/lib/rtk-review";
import {
  getCurrentStreak,
  getDaySessionsWithEvents,
  getEntryPracticeStats,
  getLeechCards,
  getTodaySummary,
} from "@/lib/practice-stats";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const alerts = vi.fn();

beforeEach(() => {
  useStudyClock("2026-03-10T10:00:00Z");
  alerts.mockClear();
  vi.spyOn(window, "alert").mockImplementation(alerts);
  vi.spyOn(window, "confirm").mockReturnValue(true);
});
afterEach(async () => {
  await leaveStudy();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const logs = async ({ db }: StudyBench) =>
  (
    await db.getAllAsync<{ card_id: string; rating: number }>(
      "SELECT card_id, rating FROM review_logs ORDER BY reviewed_at, rowid",
    )
  ).map((row) => `${row.card_id}:${row.rating}`);

/** Every answer the statistics count, as word:correct. */
const events = async ({ db }: StudyBench) =>
  (
    await db.getAllAsync<{ entry_id: number; correct: number }>(
      "SELECT entry_id, correct FROM practice_events ORDER BY rowid",
    )
  ).map((row) => `${row.entry_id}:${row.correct}`);

const sessions = ({ db }: StudyBench) =>
  db.getAllAsync<{ total_items: number; correct_count: number; duration_ms: number }>(
    "SELECT total_items, correct_count, duration_ms FROM practice_sessions ORDER BY rowid",
  );

const position = async ({ db }: StudyBench) =>
  (await db.getFirstAsync<{ study_position: number }>("SELECT study_position FROM lists"))!
    .study_position;

async function back(steps: number) {
  for (let i = 0; i < steps; i++) await press("ChevronLeft");
}

async function changeSettings(...labels: string[]) {
  await press("Settings");
  await press("Options");
  for (const label of labels) await press(label);
  await press("Save");
}

async function clearStatistics() {
  await press("Settings");
  await press("Statistics");
  await press("Reset Progress");
}

describe("two quick taps on a rating", () => {
  it("store one FSRS answer", async () => {
    const bench = await openBench({ mode: "srs", words: 3 });
    await openStudy();
    await look();
    tap(/^Pass/);
    tap(/^Pass/);
    await settle();
    expect(await logs(bench)).toEqual(["card1:3"]);
    expect(await events(bench)).toEqual(["1:1"]);
    expect(shown()).toBe(2);
  });

  it("store the first of two different ones", async () => {
    const bench = await openBench({ mode: "simple_srs", words: 3 });
    await openStudy();
    await look();
    tap(/^Fail/);
    tap(/^Pass/);
    await settle();
    expect(await bench.card(1)).toMatchObject({ reps: 1, lapses: 1, simpleRun: 0 });
    expect(await events(bench)).toEqual(["1:0"]);
  });

  it("do not move a sequential list on by two", async () => {
    const bench = await openBench({ mode: "add_order", words: 3 });
    await openStudy();
    await look();
    tap(/^Pass/);
    tap(/^Pass/);
    await settle();
    expect(shown()).toBe(2);
    expect(await position(bench)).toBe(1);
  });
});

it("opens a word in the tab that the session is in, Learn or Lists", async () => {
  await openBench({ mode: "add_order", words: 3 });
  await openStudy();
  await press("Info");
  expect(wordsOpened()).toHaveLength(1);
});

// An answer dated by a slow clock looks as if it had been sent, once the clock is right again.
describe("the clock is looked at once an answer is stored", () => {
  /** How many answers the cards hold each time. */
  const watch = (bench: StudyBench) => {
    const stored: Promise<number>[] = [];
    onNoteClock(() =>
      stored.push(bench.cards().then((cards) => cards.reduce((sum, { reps }) => sum + reps, 0))),
    );
    return () => Promise.all(stored);
  };

  it.each(["srs", "simple_srs"] as const)(
    "each time, also one changed later (%s)",
    async (mode) => {
      const bench = await openBench({ mode, words: 5 });
      await openStudy();
      const stored = watch(bench);
      for (let i = 0; i < 3; i++) await press(/^Pass/);
      expect(await stored()).toEqual([1, 2, 3]);
      await back(2);
      await press(/^Fail/);
      // Both later ones are undone, and one is answered anew.
      expect(await stored()).toEqual([1, 2, 3, 2]);
    },
  );

  it("each time in a list studied in order", async () => {
    const bench = await openBench({ mode: "add_order", words: 5 });
    await openStudy();
    const places: Promise<number>[] = [];
    onNoteClock(() => places.push(position(bench)));
    await press(/^Pass/);
    await press(/^Pass/);
    expect(await Promise.all(places)).toEqual([1, 2]);
  });

  it("though only the undoing worked", async () => {
    const bench = await openBench({ mode: "simple_srs", words: 5 });
    await openStudy();
    const stored = watch(bench);
    await press(/^Pass/);
    await press(/^Pass/);
    await back(1);
    bench.refuse((sql) => sql.includes("reps = reps + 1"));
    await press(/^Fail/);
    expect(alerts).toHaveBeenCalledTimes(1);
    expect(await stored()).toEqual([1, 2, 1]);
  });
});

describe("a tap or a key that lands when the next card is just up", () => {
  it.each(["srs", "simple_srs", "add_order"] as const)("does not rate it (%s)", async (mode) => {
    const bench = await openBench({ mode, words: 3 });
    await openStudy();
    await press(/^Pass/);
    await wait(200);
    tap(/^Pass/);
    await settle();
    expect(await events(bench)).toEqual(["1:1"]);
    expect(shown()).toBe(2);
    await wait(100);
    tap(/^Pass/);
    await settle();
    expect(await events(bench)).toEqual(["1:1", "2:1"]);
  });

  it.each(["2", " ", "Enter"])("does not rate it while a key is held down (%j)", async (held) => {
    const bench = await openBench({ mode: "srs", words: 9 });
    await openStudy();
    await look();
    for (let i = 0; i < 30; i++) {
      key(held, i > 0);
      await wait(100);
    }
    // Space and Enter turn the card over first, and rate it when pressed again.
    if (held !== "2") {
      expect(await events(bench)).toEqual([]);
      key(held);
      await settle();
      for (let i = 0; i < 10; i++) {
        key(held, true);
        await wait(100);
      }
    }
    expect(await events(bench)).toEqual(["1:1"]);
  });
});

describe("an answer the database refuses", () => {
  it("is told, and can be given again", async () => {
    const bench = await openBench({ mode: "simple_srs", words: 3 });
    await openStudy();
    bench.refuse((sql) => sql.startsWith("UPDATE srs_cards"));
    await press(/^Pass/);
    expect(alerts).toHaveBeenCalledOnce();
    expect(shown()).toBe(1);
    bench.refuse(null);
    await press(/^Pass/);
    expect(shown()).toBe(2);
    expect(await bench.card(1)).toMatchObject({ reps: 1, simpleRun: 1 });
    expect(await events(bench)).toEqual(["1:1"]);
  });

  it("is not stored twice because the automatic flag failed", async () => {
    const bench = await openBench({ mode: "srs", words: 1 });
    await bench.db.runAsync("UPDATE srs_cards SET state = 2, stability = 5, difficulty = 5");
    await openStudy();
    bench.refuse((sql) => sql.includes("review_marks"));
    await press(/^Hard/);
    await press(/^Hard|^All done/);
    expect(await logs(bench)).toEqual(["card1:2"]);
  });
});

describe("a learning card that comes back on its timer", () => {
  it("waits behind the card in view", async () => {
    const bench = await openBench({ mode: "srs", words: 6 });
    await openStudy();
    await press(/^Fail/); // word 1, back in a minute
    await press(/^Pass/);
    await press(/^Pass/);
    expect(shown()).toBe(4);
    await wait(MINUTE);
    expect(shown()).toBe(4);
    await press(/^Pass/);
    expect(shown()).toBe(1);
    await press(/^Pass/);
    expect(await logs(bench)).toEqual(["card1:1", "card2:3", "card3:3", "card4:3", "card1:3"]);
  });

  it("is what Review Now shows", async () => {
    const bench = await openBench({ mode: "srs", words: 3 });
    await openStudy();
    for (let i = 0; i < 3; i++) await press(/^Pass/);
    await press("Review Now");
    expect(shown()).toBe(1);
    await press(/^Pass/);
    expect(await logs(bench)).toEqual(["card1:3", "card2:3", "card3:3", "card1:3"]);
    expect((await bench.card(1)).state).toBe(2);
  });

  it("ends the wait if its word was removed meanwhile", async () => {
    const bench = await openBench({ mode: "srs", words: 1 });
    await openStudy();
    await press(/^Fail/);
    await bench.db.runAsync("UPDATE srs_cards SET deleted_at = updated_at");
    await wait(MINUTE);
    expect(has("Learning in progress")).toBe(false);
  });
});

describe("a learning card whose step ends later in the study day", () => {
  beforeEach(() => {
    vi.stubEnv("TZ", "Europe/Berlin");
    useStudyClock("2026-05-14T09:00:00");
  });
  const waiting = () => has("Learning in progress");
  /** Word 1 is in its second step, which ends in so many minutes. */
  const inLearning = ({ db }: StudyBench, minutes: number, id = "card1") =>
    db.runAsync(
      `UPDATE srs_cards SET state = 1, learning_steps = 1, stability = 2, difficulty = 5, reps = 1,
         last_review = ?, due = ? WHERE id = ?`,
      [new Date().toISOString(), new Date(Date.now() + minutes * MINUTE).toISOString(), id],
    );
  const reopen = async () => {
    await leaveStudy();
    await openStudy();
  };

  describe("with others that wait", () => {
    /** Words 1 to 5 in a step that ends in so many minutes, and word 6 under review tomorrow. */
    async function openWaiting(...minutes: number[]) {
      const bench = await openBench({ mode: "srs", words: minutes.length + 1 });
      for (const [i, each] of minutes.entries()) await inLearning(bench, each, `card${i + 1}`);
      await bench.db.runAsync(
        `UPDATE srs_cards SET state = 2, stability = 5, difficulty = 5, reps = 3, scheduled_days = 5,
           last_review = ?, due = ? WHERE id = ?`,
        [
          new Date(Date.now() - 4 * 24 * 60 * MINUTE).toISOString(),
          new Date(Date.now() + 24 * 60 * MINUTE).toISOString(),
          `card${minutes.length + 1}`,
        ],
      );
      await openStudy();
      return bench;
    }
    const passAll = async () => {
      const asked = [];
      while (shown() != null) {
        asked.push(shown());
        await press(/^Pass/);
      }
      return asked;
    };

    it("comes with those due within 20 minutes of the first, in their order", async () => {
      const bench = await openWaiting(24, 5, 180, 25, 26);
      const review = await bench.card(6);
      expect(has("5 cards waiting")).toBe(true);
      await press("Review Now");
      expect(await passAll()).toEqual([2, 1, 4]);
      // Nothing comes without another press.
      expect([waiting(), has("2 cards waiting")]).toEqual([true, true]);
      await press("Review Now");
      expect(await passAll()).toEqual([5]);
      await press("Review Now");
      expect(await passAll()).toEqual([3]);
      // The one under review is not brought forward.
      expect(has("All done!")).toBe(true);
      expect(await bench.card(6)).toEqual(review);
    });

    it("is not joined by one with a long step if Review Now is tapped twice", async () => {
      const bench = await openWaiting(5, 180);
      const release = bench.hold((sql) => sql.includes("FROM srs_cards"));
      await press("Review Now");
      await press("Review Now");
      release();
      await wait(0);
      expect(await passAll()).toEqual([1]);
      expect(has("1 card waiting")).toBe(true);
    });

    it("is not lost with them if they cannot be read", async () => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      const bench = await openWaiting(1, 5, 180);
      const release = bench.hold((sql) => sql.includes("FROM srs_cards"));
      await press("Review Now");
      release(new Error("disk I/O error"));
      await settle();
      expect(alerts).toHaveBeenCalledOnce();
      expect([waiting(), has("3 cards waiting")]).toEqual([true, true]);
      await press("Review Now");
      expect(await passAll()).toEqual([1, 2]);
      expect(has("1 card waiting")).toBe(true);
    });

    it("is not joined by one whose step ends after the study day", async () => {
      await openWaiting(18 * 60 - 5, 18 * 60 + 5);
      await press("Review Now");
      expect(await passAll()).toEqual([1]);
      expect(has("All done!")).toBe(true);
    });
  });

  it("is read again soon if it cannot be read as its step ends", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const bench = await openBench({ mode: "srs", words: 1 });
    await inLearning(bench, 5);
    await openStudy();
    const release = bench.hold((sql) => sql.includes("FROM srs_cards"));
    await wait(5 * MINUTE);
    release(new Error("disk I/O error"));
    await settle();
    expect([waiting(), has("1 card waiting")]).toEqual([true, true]);
    await wait(MINUTE);
    expect(shown()).toBe(1);
  });

  describe("while the queue is loaded", () => {
    /** Three words wait, and the full dictionary brings the fourth. */
    async function openLacking() {
      const bench = await openBench({ mode: "srs", words: 4 });
      lackWords(4);
      await openStudy();
      for (let i = 0; i < 3; i++) await press(/^Fail/);
      lackWords();
      return bench;
    }
    const expectTheShownIsRated = async (bench: StudyBench) => {
      const word = shown();
      const before = await logs(bench);
      await wait(1000); // a tap right after the card came is dropped
      await press(/^Pass/);
      expect((await logs(bench)).slice(before.length)).toEqual([`card${word}:3`]);
    };

    it("does not put another card before the learner than is rated", async () => {
      const bench = await openLacking();
      const release = bench.hold((sql) => sql.includes("state = 2 AND due"));
      await holdDictionary(true);
      await wait(61_000);
      release();
      await settle();
      expect(shown()).not.toBeNull();
      await expectTheShownIsRated(bench);
    });

    it("does not do so after a press either", async () => {
      const bench = await openLacking();
      const release = bench.hold((sql) => sql.includes("FROM srs_cards"));
      await press("Review Now");
      await holdDictionary(true);
      release();
      await settle();
      expect(shown()).not.toBeNull();
      await expectTheShownIsRated(bench);
    });
  });

  it("leaves the card in view if the queue cannot be loaded", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const bench = await openBench({ mode: "srs", words: 4 });
    await openStudy();
    await press(/^Pass/);
    await press(/^Pass/);
    const release = bench.hold((sql) => sql.includes("simple_stage = 1 AND simple_n <="));
    await changeSettings("Simple SRS");
    release(new Error("disk I/O error"));
    await settle();
    expect(alerts.mock.calls.flat().join()).toContain("could not be loaded: disk I/O error");
    expect(shown()).toBe(3);
  });

  it("is waited for once the list is left and opened again", async () => {
    const bench = await openBench({ mode: "srs", words: 1 });
    await openStudy();
    await press(/^Pass/);
    await wait(2 * MINUTE);
    await reopen();
    expect([waiting(), has("8m 0s"), has("1 card waiting")]).toEqual([true, true, true]);
    await wait(8 * MINUTE);
    expect(shown()).toBe(1);
    await press(/^Pass/);
    expect(has("All done!")).toBe(true);
    expect(await logs(bench)).toEqual(["card1:3", "card1:3"]);
  });

  it("comes back behind the card in view, and counts as due", async () => {
    const bench = await openBench({ mode: "srs", words: 3 });
    await inLearning(bench, 8);
    await openStudy();
    expect(has(/^0 \/ 1/)).toBe(true);
    expect(shown()).toBe(2);
    await wait(8 * MINUTE);
    expect(shown()).toBe(2);
    await press(/^Pass/);
    expect(shown()).toBe(1);
    await press(/^Pass/);
    expect(has(/^1 \/ 1/)).toBe(true);
  });

  it("is what Review Now shows", async () => {
    const bench = await openBench({ mode: "srs", words: 1 });
    await inLearning(bench, 8);
    await openStudy();
    await press("Review Now");
    expect(shown()).toBe(1);
  });

  it("stays in the session when the settings load the cards anew", async () => {
    const bench = await openBench({ mode: "simple_srs", words: 2 });
    await inLearning(bench, 8);
    await openStudy();
    await changeSettings("FSRS");
    expect(shown()).toBe(2);
    await press(/^Pass/);
    expect([waiting(), has("2 cards waiting")]).toEqual([true, true]);
    await wait(8 * MINUTE);
    expect(shown()).toBe(1);
  });

  it("is waited for after Continue Studying", async () => {
    const bench = await openBench({ mode: "srs", words: 1, list: { learning_steps: '["1d"]' } });
    await openStudy();
    await press(/^Pass/);
    expect(has("Continue Studying")).toBe(false);
    await inLearning(bench, 8); // as a sync brings it
    await comeBack();
    await press("Continue Studying");
    expect(waiting()).toBe(true);
    await wait(8 * MINUTE);
    expect(shown()).toBe(1);
  });

  it("is waited for in the review of the whole kanji course", async () => {
    const bench = await openBench({
      mode: "srs",
      words: 1,
      kanji: ["水"],
      listId: RTK_REVIEW_LIST_ID,
    });
    await bench.db.runAsync(
      `INSERT INTO lists (id, name, created_at, updated_at) VALUES (?, 'Lesson', '', '')`,
      [lessonListId(1)],
    );
    for (const table of ["list_entries", "srs_cards"])
      await bench.db.runAsync(`UPDATE ${table} SET list_id = ?`, [lessonListId(1)]);
    await inLearning(bench, 8);
    await openStudy();
    expect(waiting()).toBe(true);
    await wait(8 * MINUTE);
    expect(waiting()).toBe(false);
    await wait(300);
    await press(/^Pass/);
    expect(await logs(bench)).toEqual(["card1:3"]);
  });

  it("is not waited for if the dictionary lacks it", async () => {
    const bench = await openBench({ mode: "srs", words: 1 });
    await inLearning(bench, 8);
    lackWords(1);
    await openStudy();
    expect(has(/^1 card could not be shown/)).toBe(true);
  });

  it("can be answered again by going back", async () => {
    const bench = await openBench({ mode: "srs", words: 4 });
    await inLearning(bench, 8);
    await openStudy();
    await press(/^Pass/); // word 2
    await wait(8 * MINUTE); // word 1 is back, behind word 3
    await press(/^Pass/);
    await press(/^Pass/);
    expect(await logs(bench)).toEqual(["card2:3", "card3:3", "card1:3"]);
    await back(1);
    await press(/^Fail/);
    expect(await logs(bench)).toEqual(["card2:3", "card3:3", "card1:1"]);
    await press(/^Pass/);
    expect(has("4 cards waiting")).toBe(true);
    await wait(MINUTE);
    expect(shown()).toBe(1);
  });

  it.each([
    ["1d", 24 * 60],
    ["999999d", 999999 * 24 * 60],
    ["18h", 18 * 60], // ends as the next study day begins
  ])("lets the session end if the step ends after it (%s)", async (step, minutes) => {
    const bench = await openBench({
      mode: "srs",
      words: 2,
      list: { learning_steps: JSON.stringify([step]) },
    });
    await openStudy();
    await press(/^Fail/);
    await press(/^Fail/);
    expect(has("You studied 2 cards: 2 answers, 0 right.")).toBe(true);
    expect(Date.parse((await bench.card(1)).due)).toBeGreaterThan(Date.now() + minutes * 59_000);
    await wait(MINUTE);
    expect(shown()).toBeNull();
    await reopen();
    expect([waiting(), shown()]).toEqual([false, null]);
  });

  it("waits to the end of the study day, not beyond", async () => {
    const bench = await openBench({ mode: "srs", words: 2 });
    await inLearning(bench, 18 * 60 - 1);
    await inLearning(bench, 18 * 60, "card2");
    await openStudy();
    expect(has("1 card waiting")).toBe(true);
  });

  describe("that runs over the reset hour", () => {
    beforeEach(() => useStudyClock("2026-05-14T02:59:30"));

    it("comes back while the session goes on", async () => {
      await openBench({ mode: "srs", words: 4 });
      await openStudy();
      await press(/^Fail/); // word 1, back at 3:00:30
      await press(/^Pass/);
      expect(shown()).toBe(3);
      await wait(MINUTE);
      await press(/^Pass/);
      expect(shown()).toBe(1);
    });

    it("is waited for if the new day began before the others were done", async () => {
      await openBench({ mode: "srs", words: 2 });
      await openStudy();
      await press(/^Pass/); // word 1, back at 3:09:30
      await wait(MINUTE);
      await press(/^Pass/);
      expect([waiting(), has("2 cards waiting"), has(/^(9m 0s|8m \d+s)$/)]).toEqual([
        true,
        true,
        true,
      ]);
    });

    it("comes back though the queue was loaded before it", async () => {
      const bench = await openBench({ mode: "srs", words: 3 });
      await inLearning(bench, 5);
      await openStudy();
      expect([has(/due$/), has("0 / 2 new")]).toEqual([false, true]); // it is not of today
      expect(shown()).toBe(2);
      await wait(5 * MINUTE);
      await press(/^Pass/);
      expect(shown()).toBe(1);
    });

    it("is waited for as well if the last answer sets no timer", async () => {
      const bench = await openBench({ mode: "srs", words: 2 });
      await inLearning(bench, 5);
      await bench.db.runAsync(
        `UPDATE srs_cards SET state = 2, stability = 5, difficulty = 5, reps = 3,
           scheduled_days = 5, last_review = '2026-05-08T10:00:00.000Z' WHERE id = 'card2'`,
      );
      await openStudy();
      await wait(MINUTE);
      await press("Good");
      expect([waiting(), has("1 card waiting")]).toEqual([true, true]);
    });

    it("lets a session end that has nothing else", async () => {
      const bench = await openBench({ mode: "srs", words: 1 });
      await inLearning(bench, 5);
      await openStudy();
      expect(has("Nothing to study!")).toBe(true);
    });

    it("does not hold the session, nor come up once it has ended", async () => {
      await openBench({ mode: "srs", words: 2 });
      await openStudy();
      await press(/^Pass/);
      await press(/^Pass/);
      expect(has("All done!")).toBe(true);
      await wait(20 * MINUTE);
      expect(has("All done!")).toBe(true);
      await press("Continue Studying");
      expect(shown()).toBe(1);
    });
  });

  it("sets no timer if the screen was left while its cards were read", async () => {
    const bench = await openBench({ mode: "srs", words: 1 });
    await inLearning(bench, 8);
    const letThrough = bench.hold((sql) => sql.includes("AND state = 0"));
    await openStudy();
    const { cleanup } = await import("@testing-library/react");
    cleanup();
    const before = vi.getTimerCount();
    letThrough();
    await settle();
    expect(vi.getTimerCount()).toBe(before);
  });

  describe("with the list open on another screen too", () => {
    const answeredThere = ({ db }: StudyBench, state: number, minutes: number) =>
      db.runAsync("UPDATE srs_cards SET state = ?, reps = reps + 1, due = ? WHERE id = 'card1'", [
        state,
        new Date(Date.now() + minutes * MINUTE).toISOString(),
      ]);

    it("does not come back if it was learned there", async () => {
      const bench = await openBench({ mode: "srs", words: 1 });
      await inLearning(bench, 8);
      await openStudy();
      await answeredThere(bench, 2, 4 * 24 * 60);
      await wait(8 * MINUTE);
      expect([waiting(), shown()]).toEqual([false, null]);
    });

    it("does not come up at once if its new time is further off than a timer can hold", async () => {
      const bench = await openBench({ mode: "srs", words: 1 });
      await inLearning(bench, 8);
      await openStudy();
      await answeredThere(bench, 1, 30 * 24 * 60);
      await wait(9 * MINUTE);
      expect([waiting(), shown()]).toEqual([false, null]);
    });

    it("comes back when its new step ends if it was answered there", async () => {
      const bench = await openBench({ mode: "srs", words: 1 });
      await inLearning(bench, 8);
      await openStudy();
      await answeredThere(bench, 1, 10);
      await wait(8 * MINUTE);
      expect([waiting(), has("2m 0s")]).toEqual([true, true]);
      await wait(2 * MINUTE);
      expect(shown()).toBe(1);
    });

    it("is gone here if it had come back on both and was learned there", async () => {
      const bench = await openBench({ mode: "srs", words: 2 });
      await inLearning(bench, 1);
      await openStudy();
      await wait(MINUTE);
      await answeredThere(bench, 2, 4 * 24 * 60);
      await comeBack();
      expect(shown()).toBe(2);
      await press(/^Pass/);
      expect([waiting(), shown()]).toEqual([true, null]);
      expect(await logs(bench)).toEqual(["card2:3"]);
    });

    it.each([
      ["srs", "state = 2, due = '2026-05-22T07:00:00.000Z', stability = 8"],
      ["simple_srs", "simple_stage = 1, simple_n = 9500, simple_interval = 9.5"],
    ] as const)("is gone here if its answer was changed there (%s)", async (mode, change) => {
      const bench = await openBench({ mode, words: 2 });
      await bench.db.runAsync(
        `UPDATE srs_cards SET state = 1, reps = 1, stability = 1, difficulty = 5, due = ?,
           simple_stage = 0, simple_n = 0, simple_interval = 0.3333 WHERE id = 'card1'`,
        [new Date(Date.now() - MINUTE).toISOString()],
      );
      await openStudy();
      expect(shown()).toBe(1);
      await bench.db.runAsync(`UPDATE srs_cards SET ${change} WHERE id = 'card1'`);
      await comeBack();
      expect(shown()).toBe(2);
    });

    it("leaves the session as it is if nothing was answered there", async () => {
      await openBench({ mode: "srs", words: 3 });
      await openStudy();
      await press(/^Pass/);
      await flip();
      await comeBack();
      await back(1);
      expect(shown()).toBe(1);
    });
  });
});

describe("going back", () => {
  it("and turning a rated card over does not rate it again", async () => {
    const bench = await openBench({ mode: "srs", words: 3 });
    await openStudy();
    await press(/^Pass/);
    await back(1);
    await flip();
    await press(/^Fail/);
    expect(await logs(bench)).toEqual(["card1:1"]);
    expect(shown()).toBe(2);
  });

  it.each([
    ["Again", 1],
    ["Hard", 2],
    ["Good", 3],
    ["Easy", 4],
  ])("to a card under review stores the new rating (%s)", async (label, rating) => {
    const bench = await openBench({ mode: "srs", words: 3 });
    await bench.db.runAsync(
      `UPDATE srs_cards SET state = 2, stability = 5, difficulty = 5, reps = 3,
         scheduled_days = 5, last_review = '2026-03-05T10:00:00.000Z'`,
    );
    await openStudy();
    await press(label === "Good" ? "Hard" : "Good");
    await back(1);
    await press(label);
    expect(await logs(bench)).toEqual([`card1:${rating}`]);
    expect((await bench.card(1)).reps).toBe(4);
    expect(shown()).toBe(2);
  });

  it.each(["srs", "simple_srs", "add_order"] as const)(
    "asks before later answers are taken back, and changes nothing if not (%s)",
    async (mode) => {
      const bench = await openBench({ mode, words: 6 });
      await openStudy();
      for (let i = 0; i < 4; i++) await press(/^Pass/);
      const before = [await events(bench), await bench.cards()];
      const asked = vi.mocked(window.confirm).mockClear().mockReturnValue(false);

      await back(3);
      expect(asked).not.toHaveBeenCalled();
      await press(/^Fail/);
      expect(asked).toHaveBeenCalledOnce();
      expect(asked.mock.calls[0][0]).toContain("The 2 answers after this one are taken back");
      expect([await events(bench), await bench.cards()]).toEqual(before);
      expect(shown()).toBe(2);

      asked.mockReturnValue(true);
      await press(/^Fail/);
      expect(await events(bench)).toEqual(["1:1", "2:0"]);
      asked.mockClear();
      await press("ChevronLeft"); // the last answer, as the one after it is to be given again
      await press(/^Pass/);
      expect(asked).not.toHaveBeenCalled();
      expect(await events(bench)).toEqual(["1:1", "2:1"]);

      await press(/^Pass/);
      await back(2);
      await press(/^Pass/);
      expect(asked.mock.calls[0][0]).toContain("The answer after this one is taken back");
    },
  );

  it("rates no other card if the session was loaded anew behind the question", async () => {
    const bench = await openBench({ mode: "srs", words: 6 });
    await openStudy();
    for (let i = 0; i < 3; i++) await press(/^Pass/);
    await back(3);
    const letThrough = bench.hold((sql) => /FROM srs_cards WHERE id IN/.test(sql));
    await bench.db.runAsync("UPDATE srs_cards SET reps = 9 WHERE id = 'card5'");
    await comeBack(); // finds that an answer was given elsewhere, and reads which
    let answer = (_: boolean) => {};
    vi.spyOn(confirmations, "confirm").mockReturnValue(new Promise((done) => (answer = done)));
    await press(/^Fail/);
    letThrough();
    await settle();
    const before = await events(bench);
    answer(true);
    await settle();
    expect(await events(bench)).toEqual(before);
    expect(alerts).not.toHaveBeenCalled();
  });

  it("takes the timers of the undone answers away", async () => {
    const bench = await openBench({ mode: "srs", words: 4 });
    await openStudy();
    await press(/^Pass/);
    await press(/^Pass/);
    await press(/^Pass/);
    await back(3);
    await press(/^Fail/); // word 1 again; 2 and 3 are unanswered once more
    await wait(11 * MINUTE);
    const asked: (number | null)[] = [];
    for (let i = 0; i < 4; i++) {
      asked.push(shown());
      await press(/^Pass/);
    }
    expect(asked).toEqual([2, 1, 3, 4]);
    expect(await logs(bench)).toEqual(["card1:1", "card2:3", "card1:3", "card3:3", "card4:3"]);
  });

  it("leaves what another screen did to a card in its step, that was answered here again", async () => {
    const bench = await openBench({ mode: "srs", words: 4 });
    await openStudy();
    await press(/^Fail/);
    await bench.db.runAsync(
      "UPDATE srs_cards SET reps = 2, lapses = 7, stability = 3.3, due = ? WHERE id = 'card1'",
      [new Date(Date.now() + 2 * MINUTE).toISOString()],
    );
    await wait(3 * MINUTE);
    let answers = 1;
    for (let again = false; !again; answers++) {
      again = shown() === 1;
      await press(/^Pass/);
    }
    const before = await bench.card(1);
    expect(before).toMatchObject({ reps: 3, lapses: 7 });
    await back(answers);
    expect(shown()).toBe(1);
    await press(/^Fail/);
    expect(alerts).toHaveBeenCalledOnce();
    expect(await bench.card(1)).toEqual(before);
  });

  it("voids a second showing that the undone answer led to", async () => {
    const bench = await openBench({ mode: "srs", words: 2 });
    await openStudy();
    await press(/^Fail/);
    await wait(MINUTE); // word 1 is back, behind word 2
    await back(1);
    await press("ChevronRight");
    await back(1);
    await press(/^Pass/);
    await press(/^Pass/);
    expect(has("Learning in progress")).toBe(true);
    expect(await logs(bench)).toEqual(["card1:3", "card2:3"]);
  });

  it.each(["srs", "simple_srs", "add_order"] as const)(
    "leaves one answer per word in the statistics (%s)",
    async (mode) => {
      const bench = await openBench({ mode, words: 4 });
      await openStudy();
      await press(/^Fail/);
      await press(/^Pass/);
      await back(2);
      await press(/^Pass/);
      await press(/^Pass/);
      expect(await events(bench)).toEqual(["1:1", "2:1"]);
    },
  );
});

describe.each(["srs", "simple_srs"] as const)(
  "going back once a card was answered on another screen (%s)",
  (mode) => {
    /** As another screen leaves it, or a sync that brings an answer from another device. */
    const answeredThere = ({ db }: StudyBench, id: number) =>
      db.runAsync(
        `UPDATE srs_cards SET reps = reps + 1, state = 2, stability = 20, due = '2026-04-10T07:00:00.000Z',
           simple_stage = 1, simple_n = 9500, simple_interval = 9.5 WHERE id = ?`,
        [`card${id}`],
      );
    const said = () => alerts.mock.calls.map(([message]) => message);

    it("leaves that answer, and says why", async () => {
      const bench = await openBench({ mode, words: 3 });
      await openStudy();
      await press(/^Pass/);
      await answeredThere(bench, 1);
      const before = [await bench.cards(), await logs(bench), await events(bench)];
      await back(1);
      await press(/^Fail/);
      expect(said()).toEqual([
        expect.stringMatching(/This card has changed on another screen or device/),
      ]);
      expect([await bench.cards(), await logs(bench), await events(bench)]).toEqual(before);
      // And the session goes on from there.
      expect(shown()).toBe(1);
      await press("ChevronRight");
      await press(/^Pass/);
      expect(await events(bench)).toEqual(["1:1", "2:1"]);
      expect(alerts).toHaveBeenCalledOnce();
    });

    it("also if it was a later card, whose answer would go too", async () => {
      const bench = await openBench({ mode, words: 3 });
      await openStudy();
      await press(/^Pass/);
      await press(/^Pass/);
      await answeredThere(bench, 2);
      const before = [await bench.cards(), await logs(bench), await events(bench)];
      await back(2);
      await press(/^Fail/);
      expect(said()).toEqual([expect.stringMatching(/A card after this one has changed/)]);
      expect([await bench.cards(), await logs(bench), await events(bench)]).toEqual(before);
    });

    it("is possible for a card after it, and once that answer was taken back there", async () => {
      const bench = await openBench({ mode, words: 3 });
      await openStudy();
      await press(/^Pass/);
      const mine = await bench.card(1);
      await press(/^Pass/);
      await answeredThere(bench, 1);
      await back(1);
      await press(/^Fail/);
      expect(await events(bench)).toEqual(["1:1", "2:0"]);

      await bench.db.runAsync(
        `UPDATE srs_cards SET reps = ?, state = ?, stability = ?, due = ?, simple_stage = ?,
           simple_n = ?, simple_interval = ? WHERE id = 'card1'`,
        [
          mine.reps,
          mine.state,
          mine.stability,
          mine.due,
          mine.simpleStage,
          mine.simpleN,
          mine.simpleInterval,
        ],
      );
      await back(2);
      await press(/^Fail/);
      expect(await events(bench)).toEqual(["1:0"]);
      expect(alerts).not.toHaveBeenCalled();
    });

    it("leaves it also if the card was answered here once more after that", async () => {
      const bench = await openBench({ mode, words: 3 });
      spellLikeWord1(2);
      await bench.db.runAsync("UPDATE srs_cards SET reps = 5, lapses = 4 WHERE id = 'card1'");
      await bench.db.runAsync("UPDATE srs_cards SET created_at = '2020' WHERE id = 'card2'");
      await openStudy();
      await press(mode === "srs" ? /^Pass/ : /^Fail/);
      await answeredThere(bench, 2);
      await press(/^Fail/); // word 1, which has word 2 offered
      await press("Add to review"); // and so failed, on top of the answer given elsewhere
      const before = await bench.cards();
      expect(before[1]).toMatchObject({ reps: 3 });
      await back(2);
      await press(/^Pass/);
      expect(said()).toEqual([expect.stringMatching(/This card has changed/)]);
      expect(await bench.cards()).toEqual(before);
      // Back to before the word was added, that answer stands.
      await press("ChevronRight");
      await press(/^Pass/);
      expect(alerts).toHaveBeenCalledOnce();
      expect((await bench.cards())[1]).toMatchObject({ reps: 2, stability: 20, simpleN: 9500 });
    });

    it("is possible past both answers to a word that was asked twice", async () => {
      const bench = await openBench({ mode, words: 3 });
      await openStudy();
      await press(/^Fail/);
      await wait(MINUTE); // in FSRS it comes back by the clock
      let answers = 1;
      for (let again = false; !again; answers++) {
        again = shown() === 1;
        await press(again ? /^Fail/ : /^Pass/);
      }
      expect(await bench.card(1)).toMatchObject({ reps: 2 });
      await back(answers);
      expect(shown()).toBe(1);
      await press(/^Pass/);
      expect(alerts).not.toHaveBeenCalled();
      expect(await bench.card(1)).toMatchObject({ reps: 1, lapses: 0 });
      expect(await events(bench)).toEqual(["1:1"]);
    });

    it("is tried again after a write was refused in the middle of it", async () => {
      const bench = await openBench({ mode, words: 3 });
      await openStudy();
      await press(/^Pass/);
      await back(1);
      bench.refuse((sql) => /delete from .?practice_events/i.test(sql));
      await press(/^Fail/);
      expect(said()).toEqual([expect.stringMatching(/could not be saved/)]);
      bench.refuse(null);
      await press(/^Fail/);
      expect(alerts).toHaveBeenCalledOnce();
      expect(await events(bench)).toEqual(["1:0"]);
      expect(await bench.card(1)).toMatchObject({ reps: 1, lapses: mode === "srs" ? 0 : 1 });
    });

    it("is possible again and again without one", async () => {
      const bench = await openBench({ mode, words: 3 });
      await openStudy();
      await press(/^Pass/);
      for (const rating of [/^Fail/, /^Pass/, /^Fail/]) {
        await back(1);
        await press(rating);
      }
      expect(await events(bench)).toEqual(["1:0"]);
      expect(await bench.card(1)).toMatchObject({ reps: 1 });
      expect(alerts).not.toHaveBeenCalled();
    });
  },
);

describe("an answer taken back", () => {
  const marks = ({ db }: StudyBench) => db.getAllAsync("SELECT entry_id FROM review_marks");
  const underReview = async () => {
    const bench = await openBench({ mode: "srs", words: 3 });
    await bench.db.runAsync(
      `UPDATE srs_cards SET state = 2, stability = 5, difficulty = 5, reps = 3,
         scheduled_days = 5, last_review = '2026-03-05T10:00:00.000Z'`,
    );
    return bench;
  };

  it("takes the flag along that Hard had set", async () => {
    const bench = await underReview();
    await openStudy();
    await press("Hard");
    expect(await marks(bench)).toEqual([{ entry_id: 1 }]);
    await back(1);
    await press("Good");
    expect(await marks(bench)).toEqual([]);
  });

  it("leaves a flag that was there before", async () => {
    const bench = await underReview();
    await bench.db.runAsync(
      "INSERT INTO review_marks (id, entry_id, list_id, marked_at) VALUES ('own', 1, ?, ?)",
      [LIST, new Date().toISOString()],
    );
    await openStudy();
    await press("Hard");
    await back(1);
    await press("Good");
    expect(await marks(bench)).toEqual([{ entry_id: 1 }]);
  });

  it.each(["srs", "simple_srs"] as const)("takes its confusions along (%s)", async (mode) => {
    const bench = await openBench({ mode, words: 3 });
    spellLikeWord1(3);
    await bench.db.runAsync("UPDATE srs_cards SET reps = 5, lapses = 4 WHERE id = 'card1'");
    const confusions = async () => ({
      pairs: await bench.db.getAllAsync(
        "SELECT confusion_count FROM confusion_pairs WHERE deleted_at IS NULL",
      ),
      events: await bench.db.getAllAsync("SELECT entry_id_b FROM confusion_events"),
    });
    const once = { pairs: [{ confusion_count: 1 }], events: [{ entry_id_b: 3 }] };
    await openStudy();
    entriesRead();
    await press(/^Fail/);
    expect(entriesRead()).toBe(2); // each other word of the list once
    expect(await confusions()).toEqual(once);
    await back(1);
    await press(/^Fail/); // the same again, so it is still one
    expect(await confusions()).toEqual(once);
    await back(1);
    await press(/^Pass/);
    expect(await confusions()).toEqual({ pairs: [], events: [] });
  });
});

it.each(["srs", "simple_srs"] as const)(
  "does not ask a word that was removed here and reviewed elsewhere since (%s)",
  async (mode) => {
    const bench = await openBench({ mode, words: 3 });
    await removeEntryFromList(getUserDrizzle(bench.db), 1, LIST);
    // As a sync brings it.
    await bench.db.runAsync(
      `UPDATE srs_cards SET deleted_at = NULL, state = 2, reps = 1, due = '2026-01-01',
         simple_stage = 1, simple_n = 1, simple_interval = 1 WHERE id = 'card1'`,
    );
    await openStudy();
    expect(shown()).toBe(2);
    for (let i = 0; i < 2; i++) await press(/^Pass/);
    expect(await events(bench)).toEqual(["2:1", "3:1"]);
  },
);

describe("a card that another screen has dropped", () => {
  /** A sync brings the card another device made for word 1, and the list is opened again. */
  async function dropCard1({ db }: StudyBench, state = 0) {
    await db.runAsync(
      `INSERT INTO srs_cards (id, entry_id, list_id, due, stability, difficulty, elapsed_days,
         scheduled_days, reps, lapses, state, simple_stage, simple_n, simple_interval, created_at, updated_at)
       SELECT 'other', 1, list_id, due, ?, ?, 0, 0, ?, 0, ?, ?, 0, 1, created_at, ?
       FROM srs_cards WHERE id = 'card1'`,
      [state, state, state, state, state ? 1 : null, new Date().toISOString()],
    );
    await dropSpareCards(db, singleList(LIST));
  }
  const ofWord1 = ({ db }: StudyBench) =>
    db.getAllAsync("SELECT id, reps FROM srs_cards WHERE entry_id = 1 AND deleted_at IS NULL");

  it.each(["srs", "simple_srs"] as const)("gives its answer to the one left (%s)", async (mode) => {
    const bench = await openBench({ mode, words: 2 });
    await openStudy();
    await dropCard1(bench);
    await press(/^Pass/);
    expect(await ofWord1(bench)).toEqual([{ id: "other", reps: 1 }]);
    await back(1);
    await press(/^Fail/);
    expect(await ofWord1(bench)).toEqual([{ id: "other", reps: 1 }]);
    expect((await bench.db.getAllAsync("SELECT * FROM practice_events")).length).toBe(1);
  });

  it("goes on from what was studied on that one", async () => {
    const bench = await openBench({ mode: "srs", words: 2 });
    await openStudy();
    await dropCard1(bench, 2);
    await press(/^Pass/);
    expect(await ofWord1(bench)).toEqual([{ id: "other", reps: 3 }]);
  });
});

describe("a rating changed at a bad moment", () => {
  it("does not bring the card back for the answer it replaces", async () => {
    const bench = await openBench({ mode: "srs", words: 4 });
    await openStudy();
    await press(/^Fail/); // word 1, back in a minute
    await wait(MINUTE - 301);
    await back(1);
    await look();
    tap(/^Pass/);
    await wait(1); // the minute is over while the failure is being undone
    const asked: (number | null)[] = [];
    for (let i = 0; i < 3; i++) {
      asked.push(shown());
      await press(/^Pass/);
    }
    expect(asked).toEqual([2, 3, 4]);
    expect(has("Learning in progress")).toBe(true);
    expect(await logs(bench)).toEqual(["card1:3", "card2:3", "card3:3", "card4:3"]);
  });

  it("is stored once when tapped again before the next card is drawn", async () => {
    const bench = await openBench({ mode: "srs", words: 3 });
    await openStudy();
    await press(/^Fail/);
    await back(1);
    await slowTaps(/^Pass/, /^Pass/);
    expect(await logs(bench)).toEqual(["card1:3"]);
    expect((await bench.card(1)).reps).toBe(1);
    expect(shown()).toBe(2);
  });

  it("counts every answer once when the first try is refused half-way", async () => {
    const bench = await openBench({ mode: "srs", words: 3, list: { learning_steps: '["1m"]' } });
    await openStudy();
    await press(/^Pass/);
    await press(/^Pass/);
    await back(2);
    let updates = 0;
    bench.refuse((sql) => sql.includes("UPDATE srs_cards") && ++updates === 2);
    await press(/^Pass/);
    expect(alerts).toHaveBeenCalledTimes(1);
    bench.refuse(null);
    for (let i = 0; i < 3; i++) await press(/^Pass/);
    expect(await logs(bench)).toEqual(["card1:3", "card2:3", "card3:3"]);
    expect(await sessions(bench)).toMatchObject([{ total_items: 3, correct_count: 3 }]);
  });
});

describe.each(["srs", "simple_srs"] as const)("the number of due cards (%s)", (mode) => {
  const open = async (words: number) => {
    const bench = await openBench({ mode, words });
    await bench.db.runAsync(
      `UPDATE srs_cards SET state = 2, reps = 9, stability = 4, difficulty = 5, scheduled_days = 4,
         last_review = '2026-02-06T10:00:00.000Z', due = '2026-02-10T10:00:00.000Z'`,
    );
    if (mode === "simple_srs")
      await bench.db.runAsync(
        "UPDATE srs_cards SET simple_stage = 1, simple_interval = 4, simple_n = ?",
        [dateToSrsEpochDays(new Date("2026-02-10T10:00:00Z"))],
      );
    await openStudy();
  };

  it("is that of all, also those which wait behind the first ten", async () => {
    await open(12);
    expect(has(/^0 \/ 12/)).toBe(true);
  });

  it("is reached with the last of them", async () => {
    await open(3);
    for (let done = 0; done < 3; done++) {
      expect(has(new RegExp(`^${done} / 3`))).toBe(true);
      await press(mode === "srs" ? /^Good/ : /^Pass/);
    }
  });
});

describe("the end of a session", () => {
  const studied = (text: string) => has(`You studied ${text}.`);

  it.each([
    ["simple_srs", "2 cards: 7 answers, 6 right"],
    ["srs", "2 cards: 2 answers, 1 right"], // a step of a day ends with either answer
  ] as const)("says how many cards and answers there were (%s)", async (mode, text) => {
    await openBench({ mode, words: 2, list: { learning_steps: '["1d"]' } });
    await openStudy();
    await press(/^Fail/);
    for (let i = 0; i < 9 && !has("All done!"); i++)
      await press(has("Review Now") ? "Review Now" : /^Pass/);
    expect(studied(text)).toBe(true);
  });

  it("does not count an answer that was taken back", async () => {
    await openBench({ mode: "simple_srs", words: 1 });
    await openStudy();
    await press(/^Fail/);
    await back(1);
    for (let i = 0; i < 3; i++) await press(/^Pass/);
    expect(studied("1 card: 3 answers, 3 right")).toBe(true);
  });

  it("is said the same way while the last cards are waited for", async () => {
    await openBench({ mode: "srs", words: 1 });
    await openStudy();
    await press(/^Fail/);
    expect(has("Learning in progress")).toBe(true);
    expect(has("1 card: 1 answer, 0 right")).toBe(true);
  });

  it("offers nothing to go on with once all is asked", async () => {
    for (const mode of ["srs", "simple_srs"] as const) {
      await openBench({ mode, words: 2, list: { learning_steps: '["1d"]' } });
      await openStudy();
      for (let i = 0; i < 6 && shown() != null; i++) await press(/^Pass/);
      expect([has("All done!"), has("Continue Studying"), has(/more new card/)]).toEqual([
        true,
        false,
        false,
      ]);
      await leaveStudy();
      await openStudy();
      expect(has("No cards are due and no new cards remain.")).toBe(true);
      expect([has("Continue Studying"), has("Return to List")]).toEqual([false, true]);
      await leaveStudy();
    }
  });

  it("offers more new words in simple SRS, as opening the list again does", async () => {
    const open = async () => {
      const bench = await openBench({
        mode: "simple_srs",
        words: 25,
        list: { new_per_session: 10 },
      });
      await openStudy();
      for (let i = 0; i < 30; i++) await press(/^Pass/);
      expect([has("All done!"), has("Study 10 more new cards")]).toEqual([true, true]);
      return bench;
    };
    const study = async (bench: StudyBench) => {
      const asked = [];
      for (let i = 0; i < 30; i++) {
        asked.push(shown());
        await press(/^Pass/);
      }
      expect(has("Study 5 more new cards")).toBe(true); // the last ones
      const cards = (await bench.cards()).map(({ simpleStage, simpleN, simpleInterval }) => [
        simpleStage,
        Math.floor(simpleN ?? 0),
        simpleInterval,
      ]);
      return { asked, cards, sessions: (await sessions(bench)).map((row) => row.total_items) };
    };
    const first = await open();
    await press("Study 10 more new cards");
    const went = await study(first);
    await leaveStudy();
    const second = await open();
    await leaveStudy();
    await openStudy();
    expect(await study(second)).toEqual(went);
    expect(new Set(went.asked)).toEqual(new Set(Array.from({ length: 10 }, (_, i) => i + 11)));
  });

  describe.each(["srs", "simple_srs"] as const)("with the page left open (%s)", (mode) => {
    const list = { new_per_session: 3, learning_steps: '["1d"]' };
    const remove = (bench: StudyBench, from: number, at: string | null) =>
      Promise.all(
        ["list_entries", "srs_cards"].map((table) =>
          bench.db.runAsync(`UPDATE ${table} SET deleted_at = ? WHERE entry_id >= ?`, [at, from]),
        ),
      );
    const finish = async () => {
      for (let i = 0; i < 9 && shown() != null; i++) await press(/^Pass/);
      expect(has("All done!")).toBe(true);
    };

    it("offers the words that are added to the list meanwhile", async () => {
      const bench = await openBench({ mode, words: 5, list });
      await remove(bench, 4, new Date().toISOString());
      await openStudy();
      await finish();
      expect(has(/more new card/)).toBe(false);
      // Their cards are not there yet, as when the adding was cut off.
      await bench.db.runAsync("UPDATE list_entries SET deleted_at = NULL");
      await comeBack();
      await press("Study 2 more new cards");
      expect([4, 5]).toContain(shown());
    });

    it("says how many the button brings if some are still within the limit", async () => {
      const bench = await openBench({ mode, words: 4, list });
      await remove(bench, 2, new Date().toISOString());
      await openStudy();
      await finish();
      await remove(bench, 2, null);
      await comeBack();
      expect(has("Continue Studying")).toBe(true); // brings two
      await press("Study 3 more new cards");
      const asked = new Set<number | null>();
      for (let i = 0; i < 9 && shown() != null; i++) {
        asked.add(shown());
        await press(/^Pass/);
      }
      expect([...asked].sort()).toEqual([2, 3, 4]);
    });

    it("no longer offers the words that are gone meanwhile", async () => {
      const bench = await openBench({ mode, words: 5, list });
      await openStudy();
      await finish();
      expect(has("Study 2 more new cards")).toBe(true);
      await remove(bench, 4, new Date().toISOString());
      await endSync();
      expect([has(/more new card/), has("Return to List")]).toEqual([false, true]);
    });

    it("has its buttons at once, as soon as it is counted what is left", async () => {
      const bench = await openBench({ mode, words: 5, list });
      await openStudy();
      const count = bench.hold((sql) => sql.startsWith("SELECT COUNT(*)"));
      await finish();
      const buttons = () => [has("Return to List"), has("Study 2 more new cards")];
      expect([has(/^You studied/), ...buttons()]).toEqual([true, false, false]);
      count();
      await settle();
      expect(buttons()).toEqual([true, true]);
    });

    it("has a way out after two seconds if it takes long to count", async () => {
      const bench = await openBench({ mode, words: 5, list });
      await openStudy();
      const count = bench.hold((sql) => sql.startsWith("SELECT COUNT(*)"));
      await finish();
      await wait(1500);
      expect(has("Return to List")).toBe(false);
      await wait(600);
      const buttons = () => ["Return to List", "Continue Studying", /more new card/].map(has);
      expect(buttons()).toEqual([true, true, false]);
      count();
      await settle();
      expect(buttons()).toEqual([true, true, false]); // none comes in between any more
      await comeBack();
      expect(buttons()).toEqual([true, false, true]);
    });

    it("lets the learner look for more if it cannot be counted", async () => {
      const errors = vi.spyOn(console, "error").mockImplementation(() => {});
      const bench = await openBench({ mode, words: 3, list });
      await openStudy();
      await finish();
      expect(has("Continue Studying")).toBe(false);
      const fail = bench.hold((sql) => sql.startsWith("SELECT COUNT(*)"));
      await comeBack();
      fail(new Error("disk I/O error"));
      await settle();
      expect(has("Continue Studying")).toBe(true);
      expect(has(/^You studied .* What is left could not be counted\.$/)).toBe(true);
      expect(errors).toHaveBeenCalled();
      await press("Continue Studying");
      expect(has("No cards are due and no new cards remain.")).toBe(true);
    });

    it("says that there is more as the next day begins", async () => {
      const bench = await openBench({ mode, words: 2, list });
      await bench.db.runAsync(
        `UPDATE srs_cards SET state = 2, due = ?, simple_stage = 1, simple_interval = 1,
           simple_n = ${dateToSrsEpochDays(new Date(Date.now() + DAY))}`,
        [new Date(Date.now() + DAY).toISOString()],
      );
      await openStudy();
      expect([has("Nothing to study!"), has("Continue Studying")]).toEqual([true, false]);
      await wait(DAY);
      expect([has("Nothing to study!"), has("More to study!")]).toEqual([false, true]);
      await press("Continue Studying");
      expect(shown()).not.toBeNull();
    });
  });

  it("offers no fewer new cards than the day still has, as after a reset of the progress", async () => {
    const list = { new_per_session: 3, learning_steps: '["1d"]' };
    const bench = await openBench({ mode: "srs", words: 9, list });
    await allowMoreNewWords(bench.db as unknown as WrappedUserDb, LIST, 0, 6); // none was begun yet
    for (const table of ["list_entries", "srs_cards"])
      await bench.db.runAsync(`UPDATE ${table} SET deleted_at = 'x' WHERE entry_id > 1`);
    await openStudy();
    await press(/^Pass/);
    await bench.db.runAsync("UPDATE list_entries SET deleted_at = NULL");
    await comeBack();
    await press("Study 5 more new cards");
    expect(document.body.textContent!.replaceAll("\u00a0", " ")).toContain("0 / 5 new");
  });

  it("goes on with failed cards that are too many for one session", async () => {
    const bench = await openBench({ mode: "simple_srs", words: 7, list: { new_per_session: 1 } });
    await bench.db.runAsync("UPDATE srs_cards SET simple_stage = 0, simple_n = 0, simple_run = 2");
    await openStudy();
    for (let i = 0; i < 3; i++) await press(/^Pass/);
    expect([has("All done!"), has("Continue Studying")]).toEqual([true, true]);
    await press("Continue Studying");
    expect(shown()).not.toBeNull();
  });

  it.each(["srs", "simple_srs", "add_order"] as const)(
    "says that a list has no words yet, and offers nothing to go on with (%s)",
    async (mode) => {
      await openBench({ mode, words: 0 });
      await openStudy();
      expect(has("This list has no words yet.")).toBe(true);
      expect([has("Continue Studying"), has("Start Over"), has("Return to List")]).toEqual([
        false,
        false,
        true,
      ]);
    },
  );

  it("counts no word as one that remains if the dictionary lacks it", async () => {
    await openBench({ mode: "simple_srs", words: 3 });
    lackWords(1, 2, 3);
    await openStudy();
    expect(has("No cards are due and no new cards remain.")).toBe(true);
    expect(has(/^3 cards could not be shown/)).toBe(true);
  });
});

describe("the session's summary", () => {
  it("is one, though the last answer ends while a card is on its way back", async () => {
    const bench = await openBench({ mode: "srs", words: 2, list: { learning_steps: '["1m"]' } });
    await openStudy();
    await press(/^Fail/);
    const letThrough = bench.hold((sql) => /^SELECT[^]*FROM srs_cards WHERE id = /.test(sql));
    await wait(MINUTE);
    await press(/^Pass/);
    letThrough();
    await settle();
    expect(shown()).toBe(1);
    await press(/^Pass/);
    expect(await sessions(bench)).toMatchObject([{ total_items: 3, correct_count: 2 }]);
  });

  it("counts the wrong answers", async () => {
    const bench = await openBench({ mode: "simple_srs", words: 1 });
    await openStudy();
    await press(/^Fail/);
    for (let i = 0; i < 3; i++) await press(/^Pass/);
    expect(has("All done!")).toBe(true);
    expect(await sessions(bench)).toMatchObject([{ total_items: 4, correct_count: 3 }]);
  });

  it("does not count an answer taken back", async () => {
    const bench = await openBench({ mode: "simple_srs", words: 1 });
    await openStudy();
    await press(/^Pass/);
    await back(1);
    for (let i = 0; i < 3; i++) await press(/^Pass/);
    expect(await sessions(bench)).toMatchObject([{ total_items: 3, correct_count: 3 }]);
  });

  it("covers all of a long sequential session", async () => {
    const bench = await openBench({ mode: "add_order", words: 12 });
    await openStudy();
    for (let i = 0; i < 12; i++) {
      await wait(1000);
      await press(/^Pass/);
    }
    expect(await events(bench)).toHaveLength(12);
    const ids = await bench.db.getAllAsync("SELECT DISTINCT session_id FROM practice_events");
    expect(ids).toHaveLength(1);
  });
});

describe("an answer to a kanji", () => {
  const stored = ({ db }: StudyBench) =>
    db.getAllAsync(
      `SELECT entry_id, kanji_literal, list_id, practice_mode, correct FROM practice_events
       ORDER BY rowid`,
    );
  const answer = (kanji_literal: string, correct: number) => ({
    ...{ entry_id: 0, kanji_literal, list_id: LIST, practice_mode: "flashcard", correct },
  });

  it.each(["srs", "simple_srs", "add_order"] as const)(
    "counts in the statistics, until it is taken back (%s)",
    async (mode) => {
      const bench = await openBench({ mode, words: 3, kanji: ["海", "山", "川"] });
      await openStudy();
      await press(/^Pass/);
      await press(/^Fail/);
      expect(await stored(bench)).toEqual([answer("海", 1), answer("山", 0)]);

      await back(2);
      await press(/^Fail/);
      expect(await stored(bench)).toEqual([answer("海", 0)]);
      expect(await getTodaySummary(bench.db, LIST)).toMatchObject({ reviews: 1, correct: 0 });
      expect(await getCurrentStreak(bench.db, LIST)).toEqual({ current: 1, longest: 1 });
      const [session] = await getDaySessionsWithEvents(bench.db, getLogicalToday(0), LIST);
      expect(session.entries).toMatchObject([{ kanjiLiteral: "海", attempts: 1 }]);
    },
  );
});

describe("an FSRS answer", () => {
  it("counts once, though it is stored twice", async () => {
    const bench = await openBench({ mode: "srs", words: 1 });
    await openStudy();
    await press(/^Fail/);
    expect(await logs(bench)).toHaveLength(1);
    expect(await events(bench)).toHaveLength(1);
    expect(await getEntryPracticeStats(bench.db, 1)).toMatchObject({ total: 1, correct: 0 });
    expect(await getLeechCards(bench.db, LIST, 2)).toEqual([]);
  });
});

describe("clearing the statistics", () => {
  it.each([
    ["srs", /goes back to new/],
    ["simple_srs", /goes back to new/],
    ["add_order", /starts again from its first card/],
  ] as const)("says what it resets and what stays, and keeps that (%s)", async (mode, resets) => {
    const bench = await openBench({ mode, words: 3 });
    await openStudy();
    await press(/^Pass/);
    const asked = vi.mocked(window.confirm);
    await clearStatistics();
    const text = asked.mock.lastCall![0]!;
    expect(text).toMatch(resets);
    expect(text).toMatch(/practice history stays/);
    expect(text).toMatch(/streak/);
    expect(await events(bench)).toEqual(["1:1"]);
    expect(await position(bench)).toBe(0);
    expect(await bench.card(1)).toMatchObject({ state: 0, simpleStage: null });
  });

  it("keeps an answer from before it was stored as an event too", async () => {
    const bench = await openBench({ mode: "srs", words: 3 });
    await openStudy();
    await press(/^Fail/);
    await bench.db.runAsync("DELETE FROM practice_events");
    await clearStatistics();
    expect(await bench.card(1)).toMatchObject({ state: 0, reps: 0 });
    expect(await getLeechCards(bench.db, LIST, 1)).toMatchObject([
      { entryId: 1, totalAttempts: 1, correctCount: 0 },
    ]);
  });
});

describe("a session left midway", () => {
  it.each(["srs", "simple_srs", "add_order"] as const)("has a summary (%s)", async (mode) => {
    const bench = await openBench({ mode, words: 5 });
    await openStudy();
    await wait(5000);
    await press(/^Fail/);
    await press(/^Pass/);
    await press(/^Pass/);
    expect(await sessions(bench)).toEqual([]);
    await leaveStudy();
    expect(await sessions(bench)).toEqual([
      { total_items: 3, correct_count: 2, duration_ms: 5600 },
    ]);
  });

  it("counts an answer still being stored", async () => {
    const bench = await openBench({ mode: "simple_srs", words: 3 });
    await openStudy();
    const letThrough = bench.hold((sql) => sql.startsWith("UPDATE srs_cards"));
    await look();
    tap(/^Pass/);
    await leaveStudy();
    expect(await sessions(bench)).toEqual([]);
    letThrough();
    await settle();
    expect(await sessions(bench)).toMatchObject([{ total_items: 1, correct_count: 1 }]);
  });

  it("has none without an answer", async () => {
    const bench = await openBench({ mode: "simple_srs", words: 3 });
    await openStudy();
    await flip();
    await leaveStudy();
    expect(await sessions(bench)).toEqual([]);
  });

  it("is stored when the screen is left if it could not be before", async () => {
    const bench = await openBench({ mode: "simple_srs", words: 1 });
    await openStudy();
    bench.refuse((sql) => sql.includes("practice_sessions"));
    for (let i = 0; i < 3; i++) await press(/^Pass/);
    bench.refuse(null);
    expect(await sessions(bench)).toEqual([]);
    await leaveStudy();
    expect(await sessions(bench)).toMatchObject([{ total_items: 3, correct_count: 3 }]);
  });

  it("has no second one when it was done", async () => {
    const bench = await openBench({
      mode: "simple_srs",
      words: 2,
      list: { new_per_session: 1 },
    });
    await openStudy();
    for (let i = 0; i < 3; i++) await press(/^Pass/);
    expect(await sessions(bench)).toHaveLength(1);
    await press("Study 1 more new card");
    await leaveStudy();
    expect(await sessions(bench)).toHaveLength(1);
  });
});

describe("time spent", () => {
  it("runs from a card's own turn, not from an earlier card's", async () => {
    const bench = await openBench({ mode: "simple_srs", words: 3 });
    await openStudy();
    await flip();
    await wait(2000);
    await press(/^Pass/);
    await wait(5000);
    await press(/^Pass/); // rated without turning it over
    const rows = await bench.db.getAllAsync("SELECT response_ms FROM practice_events");
    expect(rows).toEqual([{ response_ms: 2000 }, { response_ms: null }]);
  });
});

describe("a sequential list longer than a batch", () => {
  it("shows every word once and remembers where it was", async () => {
    const bench = await openBench({ mode: "add_order", words: 30 });
    await openStudy();
    const asked: (number | null)[] = [];
    for (let i = 0; i < 15; i++) {
      asked.push(shown());
      await press(/^Pass/);
    }
    expect(asked).toEqual(Array.from({ length: 15 }, (_, i) => i + 1));
    expect(await position(bench)).toBe(15);
    await leaveStudy();
    await openStudy();
    expect(shown()).toBe(16);
  });
});

describe("the counter of a sequential list", () => {
  const counter = () =>
    document.body.textContent!.replaceAll("\u00a0", " ").match(/\d+ \/ \d+( studied)?/)?.[0];

  it("counts the words of the list that were passed, as its own page does", async () => {
    await openBench({ mode: "add_order", words: 12 });
    await openStudy();
    const counted = [];
    for (const answer of [
      "Pass",
      "Fail",
      ...Array(7).fill("Pass"),
      "Fail",
      "Fail",
      "Pass",
      "Pass",
    ]) {
      counted.push(counter());
      await press(new RegExp(`^${answer}`));
    }
    expect(counted).toEqual([
      ...[0, 1, 1, 2, 3, 4, 5, 6, 7, 8, 8, 8, 9].map((done) => `${done} / 12 studied`),
    ]);
    expect(counter()).toBe("10 / 12 studied"); // and goes on so with the next batch
  });

  it("no longer counts the showing that an answer taken back led to", async () => {
    await openBench({ mode: "add_order", words: 3 });
    await openStudy();
    await press(/^Fail/);
    expect(counter()).toBe("0 / 3 studied");
    await back(1);
    await press(/^Pass/);
    expect(counter()).toBe("1 / 3 studied");
  });
});

describe("the place in a sequential list", () => {
  const open = (words: number, study_position = 0) =>
    openBench({ mode: "add_order", words, list: { study_position } });
  const remove = ({ db }: StudyBench, word: number) =>
    removeEntryFromList(getUserDrizzle(db), word, LIST);
  /** Leaves, comes back, and says which words are asked first. */
  const reopen = async (count = 1) => {
    await leaveStudy();
    await openStudy();
    const asked: (number | null)[] = [];
    for (let i = 0; i < count; i++) {
      asked.push(shown());
      if (i < count - 1) await press(/^Pass/);
    }
    return asked;
  };

  it("stays when a word before it is removed", async () => {
    const bench = await open(6);
    await openStudy();
    for (let i = 0; i < 3; i++) await press(/^Pass/);
    await leaveStudy();
    await remove(bench, 1);
    expect(await reopen(2)).toEqual([4, 5]);
    expect(await position(bench)).toBe(3);
    expect(storedList().studyPosition).toBe(3);
  });

  it("stays when a word is removed and then the list is changed", async () => {
    const bench = await open(6);
    await openStudy();
    for (let i = 0; i < 3; i++) await press(/^Pass/);
    await wait(1000);
    await remove(bench, 1);
    await wait(1000);
    await openStudy();
    await changeSettings("Simple SRS");
    await changeSettings("Sequential");
    expect(await position(bench)).toBe(2);
    expect(await reopen()).toEqual([4]);
  });

  it("leaves the list as it was when a word is removed", async () => {
    const bench = await open(6, 3);
    const before = await bench.db.getFirstAsync("SELECT * FROM lists");
    await wait(1000);
    await remove(bench, 1);
    expect(await bench.db.getFirstAsync("SELECT * FROM lists")).toEqual(before);
  });

  it("stays when the word it was at is removed", async () => {
    const bench = await open(6);
    await openStudy();
    for (let i = 0; i < 3; i++) await press(/^Pass/);
    await remove(bench, 3);
    await remove(bench, 4);
    expect(await reopen()).toEqual([5]);
  });

  it("is carried over from the count an earlier version stored", async () => {
    const bench = await open(6, 3);
    await openStudy();
    expect(shown()).toBe(4);
    await leaveStudy();
    await remove(bench, 1);
    expect(await reopen(2)).toEqual([4, 5]);
    expect(await position(bench)).toBe(3);
  });

  it("is carried over if words are removed before the list is studied again", async () => {
    const bench = await open(6, 3);
    await Promise.all([remove(bench, 1), remove(bench, 2), remove(bench, 5)]);
    expect(await reopen(2)).toEqual([4, 6]);
  });

  it("stays when a sync removes a word", async () => {
    const bench = await open(6);
    await openStudy();
    for (let i = 0; i < 3; i++) await press(/^Pass/);
    await bench.db.runAsync("UPDATE list_entries SET deleted_at = updated_at WHERE entry_id = 1");
    expect(await reopen(2)).toEqual([4, 5]);
    expect(await position(bench)).toBe(3);
  });

  it("is the one another device moved it to", async () => {
    const bench = await open(6);
    await openStudy();
    await press(/^Pass/);
    await bench.db.runAsync("UPDATE lists SET study_position = 4");
    expect(await reopen()).toEqual([5]);
  });

  it("stays when the answer is refused half-way", async () => {
    const bench = await open(3);
    await openStudy();
    bench.refuse((sql) => sql.startsWith("UPDATE lists"));
    await press(/^Pass/);
    expect(alerts).toHaveBeenCalledOnce();
    bench.refuse(null);
    expect(await reopen()).toEqual([1]);
  });

  it.each([1, 2, 3, 4, 5, 6])("stays when a removal is cut off at write %i", async (cut) => {
    const bench = await open(6, 3);
    let writes = 0;
    const cutOff = {
      ...bench.db,
      runAsync: async (sql: string, params?: any[]) => {
        if (++writes >= cut) throw new Error("Cut off");
        return bench.db.runAsync(sql, params);
      },
    };
    await removeEntryFromList(getUserDrizzle(cutOff), 1, LIST).catch(() => {});
    expect(await reopen()).toEqual([4]);
  });

  it("is not written to the list by an answer that leaves it where it was", async () => {
    const bench = await open(3);
    const before = await bench.db.getFirstAsync("SELECT * FROM lists");
    await openStudy();
    await press(/^Fail/);
    expect(await bench.db.getFirstAsync("SELECT * FROM lists")).toEqual(before);
  });

  it("is at the end once the list is finished, which the page says, also when opened again", async () => {
    const bench = await open(3);
    await openStudy();
    for (let i = 0; i < 3; i++) await press(/^Pass/);
    const finished = async () => [
      has("List finished!"),
      has("You have studied all of it: 3 words."),
      await position(bench),
    ];
    expect(await finished()).toEqual([true, true, 3]);
    expect(await sessions(bench)).toMatchObject([{ total_items: 3 }]);
    expect(await reopen()).toEqual([null]);
    expect(await finished()).toEqual([true, true, 3]);
  });

  it("goes back to the first word only if the learner starts over, and tells the sync", async () => {
    const bench = await openBench({ mode: "add_order", words: 2, list: { study_position: 2 } });
    const places: Promise<number>[] = [];
    onMarkDirty(() => places.push(position(bench)));
    await openStudy();
    expect(places).toEqual([]);
    await slowTaps("Start Over");
    expect(shown()).toBe(1);
    expect(await Promise.all(places)).toEqual([0]);
  });

  it("goes on with a word added elsewhere, before the page knew of it and after", async () => {
    const bench = await open(3, 3);
    await openStudy();
    await addEntryToList(getUserDrizzle(bench.db), 4, LIST);
    await press("Start Over");
    expect([shown(), await position(bench)]).toEqual([4, 3]);
    await press(/^Pass/);
    expect(has("List finished!")).toBe(true);
    await addEntryToList(getUserDrizzle(bench.db), 5, LIST);
    await comeBack();
    expect(shown()).toBe(5);
    await press(/^Pass/);
    const rows = await bench.db.getAllAsync<{ session_id: string }>(
      "SELECT session_id FROM practice_sessions",
    );
    const ids = rows.map((row) => row.session_id);
    expect([ids.length, new Set(ids).size]).toEqual([2, 2]);
  });

  it("keeps what the page says at the end as the learner comes back to it", async () => {
    await open(2);
    lackWords(2);
    await openStudy();
    await press(/^Pass/);
    const said = () => [has("All done!"), has("You studied 1 card: 1 answer, 1 right.")];
    expect(said()).toEqual([true, true]);
    await comeBack();
    expect(said()).toEqual([true, true]);
  });

  it("offers no start over of a list whose words are all removed", async () => {
    const bench = await open(1);
    await openStudy();
    await press(/^Pass/);
    await remove(bench, 1);
    await reopen();
    expect([has("This list has no words yet."), has("Start Over")]).toEqual([true, false]);
  });

  it("offers no start over where nothing was passed yet", async () => {
    await open(2);
    lackWords(1, 2);
    await openStudy();
    expect([
      has("2 cards could not be shown: the installed dictionary does not have their entries."),
      has("Start Over"),
    ]).toEqual([true, false]);
  });

  it("stays at the end if starting over is refused, and says so", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const bench = await open(2, 2);
    await openStudy();
    bench.refuse((sql) => sql.startsWith("UPDATE lists"));
    await press("Start Over");
    expect(alerts).toHaveBeenCalledOnce();
    expect([has("List finished!"), await position(bench)]).toEqual([true, 2]);
  });

  it("starts over when the statistics are cleared", async () => {
    await open(4);
    await openStudy();
    await press(/^Fail/);
    await press(/^Pass/);
    await press(/^Pass/);
    await clearStatistics();
    expect(await reopen(3)).toEqual([1, 2, 3]);
  });

  describe("with words the dictionary lacks", () => {
    it("moves past them", async () => {
      const bench = await open(30, 3);
      lackWords(...Array.from({ length: 15 }, (_, i) => i + 4));
      await openStudy();
      expect(shown()).toBe(19);
      expect(await position(bench)).toBe(3);
      await press(/^Pass/);
      expect(await position(bench)).toBe(19);
    });

    it("asks them first once the dictionary has them", async () => {
      await open(30, 3);
      lackWords(5, 6);
      await openStudy();
      await press(/^Pass/);
      expect(shown()).toBe(7);
      await press(/^Pass/);
      lackWords();
      expect(await reopen(3)).toEqual([5, 6, 8]);
    });

    it("is not called finished when only those are left, a failed one too", async () => {
      const bench = await open(4);
      await openStudy();
      await press(/^Fail/);
      await press(/^Pass/);
      await press(/^Pass/);
      await leaveStudy();
      lackWords(1, 4);
      await openStudy();
      expect([shown(), has("List finished!")]).toEqual([null, false]);
      expect(has(/^2 cards could not be shown/)).toBe(true);
      await press("Start Over");
      expect([shown(), await position(bench)]).toEqual([2, 0]);
    });

    it("stays where it is if there is no other", async () => {
      const bench = await open(4, 2);
      lackWords(1, 2, 3, 4);
      await openStudy();
      expect(has("Nothing to study!")).toBe(true);
      expect(await position(bench)).toBe(2);
    });
  });

  describe("of a session with failed words", () => {
    it("asks those again first", async () => {
      const bench = await open(6);
      await openStudy();
      await press(/^Fail/);
      await press(/^Pass/);
      await press(/^Pass/);
      expect(await reopen(2)).toEqual([1, 4]);
      expect(await position(bench)).toBe(3);
      expect(await reopen()).toEqual([4]);
    });

    it("asks them until they are passed", async () => {
      await open(6);
      await openStudy();
      await press(/^Pass/);
      await press(/^Fail/);
      await press(/^Fail/);
      await press(/^Pass/);
      expect(await reopen()).toEqual([2]);
      await press(/^Fail/);
      expect(await reopen(3)).toEqual([2, 3, 5]);
      expect(await reopen()).toEqual([5]);
    });

    it("asks them before the list is finished", async () => {
      await open(3);
      await openStudy();
      await press(/^Fail/);
      await press(/^Pass/);
      await press(/^Pass/);
      expect(await reopen(2)).toEqual([1, null]);
      expect(has("List finished!")).toBe(true);
    });

    it("does not ask one that was removed, or passed after going back", async () => {
      const bench = await open(6);
      await openStudy();
      await press(/^Fail/);
      await press(/^Fail/);
      await back(1);
      await press(/^Pass/);
      await press(/^Pass/);
      await remove(bench, 1);
      expect(await reopen()).toEqual([4]);
    });
  });

  it("keeps a word that was added again at the end, as a new one", async () => {
    const bench = await open(4);
    await openStudy();
    await press(/^Pass/);
    await press(/^Pass/);
    await leaveStudy();
    await remove(bench, 1);
    await addEntryToList(getUserDrizzle(bench.db), 1, LIST);
    expect(await reopen(3)).toEqual([3, 4, 1]);
  });
});

describe("a study setting changed during the session", () => {
  it("starts storing answers when a sequential list becomes an SRS one", async () => {
    const bench = await openBench({ mode: "add_order", words: 3 });
    await openStudy();
    await changeSettings("Simple SRS");
    await press(/^Pass/);
    expect(await bench.card(1)).toMatchObject({ reps: 1, simpleRun: 1 });
  });

  it("asks what the new mode has due", async () => {
    const bench = await openBench({ mode: "simple_srs", words: 3 });
    // Known in FSRS and not due there; never seen in simple SRS.
    await bench.db.runAsync(
      "UPDATE srs_cards SET state = 2, stability = 90, difficulty = 5, due = ? WHERE entry_id < 3",
      ["2026-06-01T00:00:00.000Z"],
    );
    await openStudy();
    await changeSettings("FSRS");
    expect(shown()).toBe(3);
    expect(storedList().flashcardMode).toBe("srs");
  });

  it("keeps the cards still being learned in the session", async () => {
    await openBench({ mode: "simple_srs", words: 3 });
    await openStudy();
    await press(/^Pass/);
    await press(/^Pass/);
    await press("Settings");
    await press("Options");
    const { screen, fireEvent } = await import("@testing-library/react");
    fireEvent.change(screen.getByPlaceholderText("10"), { target: { value: "5" } });
    await press("Save");
    const asked = new Set<number | null>();
    for (let i = 0; i < 20 && shown() != null; i++) {
      asked.add(shown());
      await press(/^Pass/);
    }
    expect([...asked].sort()).toEqual([1, 2, 3]);
  });
});

describe("clearing the statistics during the session", () => {
  it("offers the simple SRS cards again", async () => {
    await openBench({ mode: "simple_srs", words: 1 });
    await openStudy();
    await press(/^Pass/);
    await clearStatistics();
    expect(shown()).toBe(1);
  });

  it("starts an FSRS card from the first step, and only once", async () => {
    const bench = await openBench({ mode: "srs", words: 2 });
    await openStudy();
    await press(/^Pass/);
    await clearStatistics();
    expect(await bench.card(1)).toMatchObject({ state: 0, reps: 0, learningSteps: 0 });
    await wait(11 * MINUTE);
    const asked: (number | null)[] = [];
    while (shown() != null) {
      asked.push(shown());
      await press(/^Pass/);
    }
    expect(asked).toEqual([1, 2]);
  });
});

describe("a screen left open into the next day", () => {
  it("offers the cards that have come due", async () => {
    const bench = await openBench({ mode: "simple_srs", words: 1 });
    await openStudy();
    for (let i = 0; i < 3; i++) await press(/^Pass/);
    expect(has("All done!")).toBe(true);
    await wait(24 * 60 * MINUTE);
    await press("Continue Studying");
    expect(shown()).toBe(1);
    expect(await bench.db.getAllAsync("SELECT id FROM lists WHERE id = ?", [LIST])).toHaveLength(1);
  });

  it("says on the buttons what an answer does by then", async () => {
    vi.stubEnv("TZ", "Asia/Tokyo");
    vi.setSystemTime(new Date("2026-05-12T02:58:00"));
    const bench = await openBench({ mode: "srs", words: 1 });
    await bench.db.runAsync(
      `UPDATE srs_cards SET state = 2, stability = 1, difficulty = 5, reps = 5,
         last_review = ?, due = ?`,
      [new Date("2026-05-11T10:00").toISOString(), new Date("2026-05-11T12:00").toISOString()],
    );
    await openStudy();
    await flip();
    expect(has("2d")).toBe(true);
    await wait(2 * MINUTE);
    expect([has("2d"), has("4d")]).toEqual([false, true]);
    await press("Good");
    expect((await bench.card(1)).scheduledDays).toBe(4);
  });
});

describe("the numbers on a card", () => {
  const BEGUN =
    "UPDATE srs_cards SET reps = 1, stability = 3, difficulty = 5, due = '2026-01-01T00:00:00.000Z', ";
  it.each([
    ["srs", "state = 1, scheduled_days = 0", null],
    ["srs", "state = 3, scheduled_days = 0, lapses = 1", "1 lapse"],
    ["srs", "state = 2, scheduled_days = 4, lapses = 2", "4d \u00b7 2 lapses"],
    ["simple_srs", "simple_stage = 0, simple_n = 0, simple_interval = 0.333", null],
    ["simple_srs", "simple_stage = 1, simple_n = 0, simple_interval = 4", "4d"],
    ["simple_srs", "simple_stage = 0, simple_n = 0, simple_interval = 4", "4d"], // of an old file
    [
      "simple_srs",
      "simple_stage = 0, simple_n = 0, simple_interval = 4, simple_relearning = 1, lapses = 1",
      "4d \u00b7 1 lapse",
    ],
  ] as const)("have no interval before there is one (%s, %s)", async (mode, card, stats) => {
    const bench = await openBench({ mode, words: 1 });
    await bench.db.runAsync(BEGUN + card);
    await openStudy();
    expect(shown()).toBe(1);
    const texts = screen.queryAllByText(/^[\d.]+(h|d|mo|y)( |$)|^\d lapses?$/);
    const inCorner = texts.filter((text) => text.closest('[data-testid="card"]'));
    expect([...new Set(inCorner.map((text) => text.textContent))]).toEqual(stats ? [stats] : []);
  });

  it("have none after a mistake in the first steps of the simple mode", async () => {
    await openBench({ mode: "simple_srs", words: 1 });
    await openStudy();
    await press(/^Pass/);
    await press(/^Fail/);
    expect([has("1 lapse"), has(/^8h/)]).toEqual([true, false]);
  });
});

describe("a lookalike added to the review", () => {
  it.each([
    [2, ["card1:1", "card2:1", "card2:3", "card3:3"]], // the card in view
    [3, ["card1:1", "card3:1", "card2:3", "card3:3"]],
  ])("is rated from the failure that added it (word %i)", async (other, expected) => {
    const bench = await openBench({ mode: "srs", words: 3 });
    spellLikeWord1(other);
    await bench.db.runAsync("UPDATE srs_cards SET reps = 5, lapses = 4 WHERE id = 'card1'");
    await openStudy();
    await press(/^Fail/);
    await press("Add to review");
    await press(/^Pass/);
    await press(/^Pass/);
    expect(has("Learning in progress")).toBe(true);
    expect(await logs(bench)).toEqual(expected);
    expect((await bench.card(other)).reps).toBe(2);
  });

  const failWord1 = async (mode: "srs" | "simple_srs", other: number, words = 4) => {
    const bench = await openBench({ mode, words });
    spellLikeWord1(other);
    await bench.db.runAsync("UPDATE srs_cards SET reps = 5, lapses = 4 WHERE id = 'card1'");
    await openStudy();
    await press(/^Fail/);
    expect(has(/"Add to review" rates the other word as failed/)).toBe(true);
    return bench;
  };

  it.each([
    ["srs", 2],
    ["srs", 3],
    ["simple_srs", 2],
    ["simple_srs", 3],
  ] as const)("is as it was once that failure is undone (%s, word %i)", async (mode, other) => {
    const bench = await failWord1(mode, other);
    await press("Add to review");
    expect((await bench.card(other)).reps).toBe(1);
    await back(1);
    await press(/^Pass/);
    expect(await bench.card(other)).toMatchObject({
      reps: 0,
      lapses: 0,
      state: 0,
      simpleStage: null,
      simpleRun: 0,
    });
    expect((await logs(bench)).filter((log) => log.startsWith(`card${other}:`))).toEqual([]);
    for (let i = 0; i < 3; i++) await press(/^Pass/);
    expect((await bench.cards()).map((card) => card.reps)).toEqual([6, 1, 1, 1]);
  });

  it.each(["srs", "simple_srs"] as const)(
    "keeps that failure in place once it was answered on another screen (%s)",
    async (mode) => {
      const bench = await failWord1(mode, 3);
      await press("Add to review");
      await bench.db.runAsync("UPDATE srs_cards SET reps = reps + 1 WHERE id = 'card3'");
      const before = await bench.cards();
      await back(1);
      await press(/^Pass/);
      expect(alerts).toHaveBeenCalledOnce();
      expect(await bench.cards()).toEqual(before);
    },
  );

  it("comes back on its timer after all, once that failure is undone", async () => {
    const bench = await openBench({ mode: "srs", words: 3 });
    spellLikeWord1(2);
    await bench.db.runAsync("UPDATE srs_cards SET reps = 5, lapses = 4 WHERE id = 'card2'");
    await openStudy();
    await press(/^Fail/); // word 1, back in a minute
    await press(/^Fail/); // word 2, which offers word 1
    const letThrough = bench.hold((sql) => /^SELECT[^]*FROM srs_cards WHERE id = /.test(sql));
    await wait(MINUTE); // word 1 is on its way back
    tap("Add to review");
    letThrough();
    await settle();
    await back(1);
    await press(/^Pass/);
    expect(await logs(bench)).toEqual(["card1:1", "card2:3"]);
    await press(/^Pass/); // word 3
    await press(/^Pass/);
    expect(await logs(bench)).toEqual(["card1:1", "card2:3", "card3:3", "card1:3"]);
  });

  it("stays added when only a later answer is undone", async () => {
    const bench = await failWord1("srs", 3);
    await press("Add to review");
    await press(/^Pass/); // word 2
    await back(1);
    await press(/^Fail/);
    expect(await logs(bench)).toEqual(["card1:1", "card3:1", "card2:1"]);
  });

  it("is offered again when the database refuses it", async () => {
    const bench = await failWord1("srs", 3);
    bench.refuse((sql) => sql.includes("UPDATE srs_cards"));
    await press("Add to review");
    expect(alerts).toHaveBeenCalledTimes(1);
    bench.refuse(null);
    await press("Add to review");
    expect(await logs(bench)).toEqual(["card1:1", "card3:1"]);
  });
});

describe("words of the list that have no card", () => {
  it.each(["srs", "simple_srs"] as const)("are given one (%s)", async (mode) => {
    const bench = await openBench({ mode, words: 3 });
    // As when making them was cut off after the first.
    await bench.db.runAsync("DELETE FROM srs_cards WHERE id != 'card1'");
    await openStudy();
    const asked: (number | null)[] = [];
    for (let i = 0; i < 3; i++) {
      asked.push(shown());
      await press(/^Pass/);
    }
    expect(asked).toEqual([1, 2, 3]);
    await leaveStudy();
    await openStudy();
    expect(await bench.cards()).toHaveLength(3);
  });

  it("are left alone in a lesson of the kanji course, which makes its own", async () => {
    const listId = "default-rtk-lesson-1";
    const bench = await openBench({ mode: "simple_srs", words: 3, listId });
    await bench.db.runAsync("DELETE FROM srs_cards WHERE id != 'card1'");
    await openStudy();
    await press(/^Pass/);
    expect(await bench.cards()).toHaveLength(1);
  });
});

it("says so if the address names no list", async () => {
  await openStudyOfNoList();
  expect(has("That study session could not be opened.")).toBe(true);
});

describe("a session that runs over the reset hour", () => {
  beforeEach(() => vi.stubEnv("TZ", "Europe/Berlin"));
  afterEach(() => vi.unstubAllEnvs());
  const flagged = async ({ db }: StudyBench) =>
    (
      await db.getAllAsync<{ entry_id: number; marked_at: string }>(
        "SELECT entry_id, marked_at FROM review_marks ORDER BY marked_at",
      )
    ).map((mark) => `${mark.entry_id} ${mark.marked_at}`);
  const passAll = async () => {
    const asked = new Set<number | null>();
    for (let i = 0; i < 120 && shown() != null; i++) {
      asked.add(shown());
      await press(/^Pass/);
    }
    return [...asked];
  };
  const wordsUpTo = (count: number) => Array.from({ length: count }, (_, i) => i + 1);

  it("does not ask again what was finished after it", async () => {
    useStudyClock("2026-05-14T02:50:00");
    const bench = await openBench({ mode: "simple_srs", words: 40 });
    await openStudy();
    await press(/^Pass/); // word 1, still on the day before
    await wait(15 * MINUTE);
    expect(await passAll()).toHaveLength(10);
    const { simpleInterval } = await bench.card(2);
    await press("Continue Studying");
    // The new day has ten new words of its own, and nine of them are used.
    const more = await passAll();
    expect(more.filter((id) => id! > 1 && id! <= 10)).toEqual([]);
    expect(more.filter((id) => id! > 10)).toHaveLength(1);
    expect((await bench.card(2)).simpleInterval).toBe(simpleInterval);
  });

  it("asks nothing again if it began after it", async () => {
    useStudyClock("2026-05-14T12:00:00");
    await openBench({ mode: "simple_srs", words: 40 });
    await openStudy();
    expect(await passAll()).toEqual(wordsUpTo(10));
    expect(has("Continue Studying")).toBe(false);
  });

  it.each([
    ["ten minutes later", "2026-05-14T02:55:00", 10],
    ["the next morning", "2026-05-13T21:00:00", 11 * 60],
  ])("takes a flag off that was set before it, %s", async (_, local, minutes) => {
    useStudyClock(local);
    const bench = await openBench({ mode: "simple_srs", words: 3 });
    await openStudy();
    await flip();
    await pressFlag();
    expect(await flagged(bench)).toHaveLength(1);
    await wait(minutes * MINUTE);
    await pressFlag();
    expect(await flagged(bench)).toEqual([]);
    await pressFlag();
    expect(await flagged(bench)).toEqual([`1 ${new Date().toISOString()}`]);
  });

  it("leaves the flags of the days before", async () => {
    useStudyClock("2026-05-14T02:55:00");
    const bench = await openBench({ mode: "simple_srs", words: 3 });
    const earlier = "2026-05-12T10:00:00.000Z";
    await bench.db.runAsync(
      "INSERT INTO review_marks (id, entry_id, list_id, marked_at) VALUES ('own', 1, ?, ?)",
      [LIST, earlier],
    );
    await openStudy();
    await flip();
    await pressFlag();
    await wait(10 * MINUTE);
    await pressFlag();
    expect(await flagged(bench)).toEqual([`1 ${earlier}`]);
  });

  it("gives a word back the flag it had, when Hard is taken back", async () => {
    useStudyClock("2026-05-13T21:00:00");
    const bench = await openBench({ mode: "srs", words: 3 });
    await bench.db.runAsync(
      `UPDATE srs_cards SET state = 2, stability = 5, difficulty = 5, reps = 3,
         scheduled_days = 5, last_review = '2026-05-08T10:00:00.000Z'`,
    );
    await openStudy();
    await flip();
    await pressFlag();
    const evening = await flagged(bench);
    await wait(11 * 60 * MINUTE);
    await press("Hard");
    expect(await flagged(bench)).toHaveLength(2);
    await back(1);
    await press("Good");
    expect(await flagged(bench)).toEqual(evening);
    await back(1);
    await pressFlag();
    expect(await flagged(bench)).toEqual([]);
  });
});

describe("a simple SRS card finished today", () => {
  beforeEach(() => {
    vi.stubEnv("TZ", "Europe/Berlin");
    useStudyClock("2026-05-14T09:00:00");
  });
  const passed = async (times: number) => {
    for (let i = 0; i < times; i++) await press(/^Pass/);
  };
  async function reopen(minutes: number) {
    await leaveStudy();
    await wait(minutes * MINUTE);
    await openStudy();
  }

  it.each([
    ["learned", null, 0.6333],
    ["learned again", 1.2, 0.6],
    ["passed", 0.3333, 0.6333],
  ])("is not asked in it again, once it is %s", async (how, interval, next) => {
    const bench = await openBench({ mode: "simple_srs", words: 1 });
    if (interval)
      await bench.db.runAsync(
        "UPDATE srs_cards SET simple_stage = 1, simple_n = 1, simple_interval = ?",
        [interval],
      );
    await openStudy();
    if (how === "learned again") await press(/^Fail/);
    await passed(how === "passed" ? 1 : 3);
    expect(has("All done!")).toBe(true);
    const { simpleInterval } = await bench.card(1);
    expect(simpleInterval).toBeCloseTo(next, 3);

    await reopen(5);
    expect(has("Nothing to study!")).toBe(true);
    await reopen(17 * 60); // 2:10, still the same study day
    expect(has("Nothing to study!")).toBe(true);
    await reopen(60);
    expect(shown()).toBe(1);
    await passed(1);
    expect((await bench.card(1)).simpleInterval).toBeCloseTo(next * 1.9, 3);
  });

  it("is asked again if it is still being learned", async () => {
    await openBench({ mode: "simple_srs", words: 1 });
    await openStudy();
    await passed(2);
    await reopen(5);
    expect(shown()).toBe(1);
  });

  it("is asked again once another screen had it failed", async () => {
    const bench = await openBench({ mode: "simple_srs", words: 1 });
    await openStudy();
    await passed(3);
    await bench.db.runAsync("UPDATE srs_cards SET simple_stage = 0, simple_n = 0");
    await comeBack();
    await press("Continue Studying");
    expect(shown()).toBe(1);
  });
});

it("stores no time below zero when the clock is set back", async () => {
  const bench = await openBench({ mode: "simple_srs", words: 3 });
  await openStudy();
  await flip();
  vi.setSystemTime(Date.now() - 120 * MINUTE);
  await press(/^Pass/);
  await leaveStudy();
  expect(await bench.db.getAllAsync("SELECT response_ms FROM practice_events")).toEqual([
    { response_ms: null },
  ]);
  expect(await bench.db.getAllAsync("SELECT duration_ms FROM practice_sessions")).toEqual([
    { duration_ms: 0 },
  ]);
});
