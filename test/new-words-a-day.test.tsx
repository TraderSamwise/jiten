// @vitest-environment jsdom

/** The daily limit for new words in an FSRS list, on the real study screen. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  LIST,
  comeBack,
  has,
  lackWords,
  leaveStudy,
  openBench,
  openStudy,
  press,
  shown,
  useStudyClock,
  wait,
  type StudyBench,
} from "./study-screen";
import { countNewWordsToday } from "@/db/new-words";
import { lessonListId } from "@/lib/rtk-graduate";
import { RTK_REVIEW_LIST_ID } from "@/lib/rtk-review";
import type { WrappedUserDb } from "@/db/user-db";

const RESET_HOUR = 3;
const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;

beforeEach(() => {
  vi.stubEnv("TZ", "Europe/Berlin");
  useStudyClock("2026-05-14T09:00:00");
  vi.spyOn(window, "confirm").mockReturnValue(true); // to take back the later answers
});
afterEach(async () => {
  await leaveStudy();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const bench = (words: number, perDay: number | null = 3, options = {}) =>
  openBench({ mode: "srs", words, list: { new_per_session: perDay, ...options } });
const today = ({ db }: { db: WrappedUserDb }, listId = LIST) =>
  countNewWordsToday(db, listId, RESET_HOUR);
async function reopen() {
  await leaveStudy();
  await openStudy();
}
/** Answers all that is asked with Easy or Good, and says which words those were. */
async function studyAll(label: string | RegExp = "Easy") {
  const asked = [];
  for (let i = 0; i < 60 && shown() != null; i++) {
    asked.push(shown());
    // Only a card under review can be rated Easy with a button.
    await press(has("Easy") ? label : /^(Pass|Good)/);
  }
  return asked;
}
const words = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => from + i);
/** One step a day long, so that a pass is all a new word needs. */
const ONE_PASS = { learning_steps: '["1d"]' };

describe("the new words of an FSRS list", () => {
  it("are ten a day, unless the list says otherwise", async () => {
    const b = await bench(30, null, ONE_PASS);
    await openStudy();
    expect(await studyAll()).toEqual(words(1, 10));
    expect(has("All done!")).toBe(true);
    expect(await today(b)).toEqual({ unseen: 20, left: 0, perDay: 10 });
  });

  it("are counted by the study day, not by the visit", async () => {
    const b = await bench(10, 3, ONE_PASS);
    await openStudy();
    await press(/^Pass/);
    await press(/^Pass/);
    await reopen();
    expect(await studyAll()).toEqual([3]);
    await reopen();
    expect(await studyAll()).toEqual([]);
    await wait(17 * HOUR); // 2:00, still the same study day
    await reopen();
    expect(await studyAll()).toEqual([]);
    expect((await today(b)).left).toBe(0);
    await wait(HOUR + 60_000);
    expect((await today(b)).left).toBe(3);
    await press("Continue Studying");
    expect((await studyAll()).slice(0, 3)).toEqual(words(4, 6));
  });

  it("come after the cards that are due", async () => {
    const b = await bench(8, 2, ONE_PASS);
    await b.db.runAsync(
      `UPDATE srs_cards SET state = 2, stability = 5, difficulty = 5, reps = 3, scheduled_days = 5,
         elapsed_days = 3, last_review = '2026-05-08T10:00:00.000Z' WHERE entry_id > 5`,
    );
    await openStudy();
    for (let i = 0; i < 3; i++) await press("Easy");
    expect((await today(b)).left).toBe(2); // those were not new
    expect(await studyAll()).toEqual([1, 2]);
  });

  it("are given back when the answer is taken back", async () => {
    const b = await bench(5, 3, ONE_PASS);
    await openStudy();
    await press(/^Pass/);
    await press(/^Pass/);
    expect((await today(b)).left).toBe(1);
    await press("ChevronLeft");
    await press("ChevronLeft");
    await press(/^Fail/); // word 1 again, and word 2 has no answer any more
    expect((await today(b)).left).toBe(2);
    await reopen();
    expect(await studyAll()).toEqual([2, 3]);
  });

  it("are not held up by words the dictionary lacks", async () => {
    await bench(8, 2, ONE_PASS);
    lackWords(1, 2, 4);
    await openStudy();
    expect(await studyAll()).toEqual([3, 5]);
  });

  it("are taken from the limit by the settings at once", async () => {
    await bench(8, 1, ONE_PASS);
    await openStudy();
    await press("Settings");
    await press("Options");
    const { screen, fireEvent } = await import("@testing-library/react");
    fireEvent.change(screen.getByPlaceholderText("10"), { target: { value: "4" } });
    await press("Save");
    expect(await studyAll()).toEqual(words(1, 4));
  });

  it("have a limit from 1 to 500", async () => {
    const alerts = vi.spyOn(window, "alert").mockImplementation(() => {});
    const b = await bench(8, 5);
    await openStudy();
    await press("Settings");
    await press("Options");
    const { screen, fireEvent } = await import("@testing-library/react");
    for (const value of ["0", "501", "2.5", "x"]) {
      fireEvent.change(screen.getByPlaceholderText("10"), { target: { value } });
      await press("Save");
    }
    expect(alerts).toHaveBeenCalledTimes(4);
    expect(alerts.mock.calls[0][0]).toContain("New cards a day");
    expect(await b.db.getFirstAsync("SELECT new_per_session AS n FROM lists")).toEqual({ n: 5 });
  });
});

describe("more new words than the day's", () => {
  it("are added by the button at the end, again and again, for that day", async () => {
    const b = await bench(12, 3, ONE_PASS);
    await openStudy();
    await studyAll();
    await press("Study 3 more new cards");
    expect((await today(b)).left).toBe(3);
    expect(await studyAll()).toEqual(words(4, 6));
    await press("Study 3 more new cards");
    await press(/^Pass/);
    await reopen(); // what was added is still there
    expect(await studyAll()).toEqual(words(8, 9));
    await wait(DAY);
    expect((await today(b)).left).toBe(3);
  });

  it("are as many as there are", async () => {
    await bench(4, 3, ONE_PASS);
    await openStudy();
    await studyAll();
    await press("Study 1 more new card");
    expect(await studyAll()).toEqual([4]);
    expect(has(/more new card/)).toBe(false);
  });

  it("are those of the new day if the button is tapped on it", async () => {
    await bench(20, 3, ONE_PASS);
    await openStudy();
    await studyAll();
    await wait(18 * HOUR + 60_000);
    await press("Study 3 more new cards");
    expect(await studyAll()).toEqual(words(4, 6));
  });

  it("start from what was begun on another device too", async () => {
    const b = await bench(12, 3, ONE_PASS);
    await begunElsewhere(b, words(1, 5));
    await openStudy();
    expect(has("Nothing to study!")).toBe(true);
    expect(has(/no new cards remain/)).toBe(false);
    await press("Study 3 more new cards");
    expect(await studyAll()).toEqual(words(6, 8));
  });

  it("are not offered while a card is awaited", async () => {
    await bench(12, 1);
    await openStudy();
    await press(/^Pass/);
    expect(has("Learning in progress")).toBe(true);
    expect(has(/more new card/)).toBe(false);
  });
});

/** As a sync brings cards: without a review, as those stay on their device. */
async function begunElsewhere({ db }: StudyBench, entries: number[], card = {}) {
  const row = {
    ...{ state: 2, stability: 3, difficulty: 5, reps: 2, lapses: 0, elapsed_days: 0 },
    ...{ last_review: new Date().toISOString(), due: "2026-05-20T10:00:00.000Z", ...card },
  };
  const set = Object.keys(row).map((column) => `${column} = ?`);
  for (const entry of entries)
    await db.runAsync(`UPDATE srs_cards SET ${set.join(", ")} WHERE entry_id = ?`, [
      ...Object.values(row),
      entry,
    ]);
}

describe("a word begun today", () => {
  const YESTERDAY = "2026-05-13T10:00:00.000Z";
  const log = ({ db }: StudyBench, state: number, at: string) =>
    db.runAsync(
      `INSERT INTO review_logs (id, card_id, rating, state, due, stability, difficulty,
         elapsed_days, scheduled_days, reviewed_at) VALUES (?, 'card1', 3, ?, '', 0, 0, 0, 0, ?)`,
      [`${state}-${at}`, state, at],
    );

  it.each([
    ["in its first step", { state: 1, reps: 1 }, 2],
    ["learned", {}, 2],
    ["learned, and failed in simple SRS before", { lapses: 2, simple_stage: 1 }, 2],
    ["learned, and last failed in simple SRS", { lapses: 1, simple_stage: 0 }, 2],
    ["reviewed, begun some day before", { reps: 5, elapsed_days: 6 }, 3],
    ["forgotten", { state: 3, reps: 5, lapses: 1, elapsed_days: 6 }, 3],
    ["forgotten and learned again", { reps: 6, lapses: 1 }, 3],
    ["begun yesterday", { last_review: YESTERDAY }, 3],
    ["begun yesterday, and in its step overnight", { reps: 2, elapsed_days: 1 }, 3],
  ])("is known by its card, on another device (%s)", async (_, card, left) => {
    const b = await bench(8);
    await begunElsewhere(b, [1], card);
    expect((await today(b)).left).toBe(left);
  });

  it("is not one that was begun here on another day", async () => {
    const b = await bench(8);
    await begunElsewhere(b, [1], { reps: 3 }); // its second answer of today
    await log(b, 0, YESTERDAY);
    expect((await today(b)).left).toBe(3);
  });

  it("is one that was begun again after its progress was reset", async () => {
    const b = await bench(8);
    await log(b, 0, YESTERDAY);
    await openStudy();
    await press(/^Pass/);
    expect((await today(b)).left).toBe(2);
  });

  it("counts still when it was removed from the list, and once if it has two cards", async () => {
    const b = await bench(8);
    await begunElsewhere(b, [1, 2]);
    await b.db.runAsync("UPDATE srs_cards SET entry_id = 2 WHERE entry_id = 1");
    expect((await today(b)).left).toBe(2);
    await b.db.runAsync("UPDATE srs_cards SET deleted_at = updated_at WHERE entry_id = 2");
    expect((await today(b)).left).toBe(2);
  });

  it("on another screen is no longer asked here, and leaves one new word less", async () => {
    const b = await bench(8, 3, ONE_PASS);
    await openStudy();
    await begunElsewhere(b, [1]);
    await comeBack();
    expect(await studyAll()).toEqual([2, 3]);
  });
});

describe("no limit", () => {
  it("is set to the review of the whole kanji course, but to one of its lessons", async () => {
    const kanji = ["日", "月", "火", "水"];
    const b = await openBench({ mode: "srs", words: 4, kanji, listId: RTK_REVIEW_LIST_ID });
    await b.db.runAsync(
      `INSERT INTO lists (id, name, flashcard_mode, new_per_session, created_at, updated_at)
       VALUES (?, 'Lesson', 'srs', 1, '', '')`,
      [lessonListId(1)],
    );
    for (const table of ["list_entries", "srs_cards"])
      await b.db.runAsync(`UPDATE ${table} SET list_id = ?`, [lessonListId(1)]);
    await b.db.runAsync("UPDATE lists SET new_per_session = 1");
    await openStudy();
    for (let i = 0; i < 4; i++) {
      await wait(300);
      await press(/^Pass/);
    }
    expect(await b.db.getAllAsync("SELECT id FROM review_logs")).toHaveLength(4);
    expect(await today(b, lessonListId(1))).toEqual({ unseen: 0, left: 0, perDay: 1 });
  });

  it("is set to flagged words that are studied with FSRS", async () => {
    await openBench({
      ...{ mode: "srs", words: 6, listId: "_marked_all" },
      list: { new_per_session: 2, ...ONE_PASS },
    });
    await openStudy();
    expect(await studyAll()).toEqual(words(1, 6));
  });
});
