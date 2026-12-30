// @vitest-environment jsdom

/** What answers given in a Smart Review do for the list it was made from. The screen is the real one. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  LIST,
  leaveStudy,
  openBench,
  openStudy,
  press,
  shown,
  storedList,
  studyList,
  useStudyClock,
  type StudyBench,
} from "./study-screen";
import {
  getDaySessionsWithEvents,
  getLeechCards,
  getRecentSessions,
  getTodaySummary,
} from "@/lib/practice-stats";
import { getOrCreateSmartList, rankSmartCandidates } from "@/lib/smart-review";

const RESET_HOUR = 3;

beforeEach(() => useStudyClock("2026-03-10T10:00:00Z"));
afterEach(async () => {
  await leaveStudy();
  vi.useRealTimers();
});

describe.each(["srs", "simple_srs"] as const)("a Smart Review of a list (%s)", (mode) => {
  /** Words 1 and 2 are flagged, 1 a moment later, so that it is asked first. */
  async function openFlagged() {
    const bench = await openBench({ mode, words: 3 });
    for (const [id, ago] of [
      [1, 0],
      [2, 60_000],
    ])
      await bench.db.runAsync(
        "INSERT INTO review_marks (id, entry_id, list_id, marked_at) VALUES (?, ?, ?, ?)",
        [`mark${id}`, id, LIST, new Date(Date.now() - ago).toISOString()],
      );
    return bench;
  }
  const ranking = async ({ db }: StudyBench) =>
    (await rankSmartCandidates(db, LIST, 7, RESET_HOUR)).map(({ entryId }) => entryId);
  /** Its two words, the first answered right and the second wrong. */
  async function review({ db }: StudyBench) {
    studyList(await getOrCreateSmartList(db, storedList(), 7, RESET_HOUR));
    await openStudy();
    const asked = shown();
    await press(/^Pass/);
    await press(/^Fail/);
    await leaveStudy();
    return asked;
  }

  it("asks a word that was missed there first the next time", async () => {
    const bench = await openFlagged();
    expect(await ranking(bench)).toEqual([1, 2]);
    expect(await review(bench)).toBe(1);
    expect(await ranking(bench)).toEqual([2, 1]);
    expect(await review(bench)).toBe(2);
  });

  it("counts in the statistics of the list, and in no other", async () => {
    const bench = await openFlagged();
    await review(bench);
    const summary = { reviews: 2, correct: 1, sessions: 1 };
    expect(await getTodaySummary(bench.db, LIST, RESET_HOUR)).toMatchObject(summary);
    expect(await getTodaySummary(bench.db, null, RESET_HOUR)).toMatchObject(summary);
    expect(await getTodaySummary(bench.db, "other", RESET_HOUR)).toMatchObject({ reviews: 0 });
    expect(await getRecentSessions(bench.db, LIST)).toMatchObject([{ totalItems: 2 }]);
    expect(await getDaySessionsWithEvents(bench.db, "2026-03-10", LIST, RESET_HOUR)).toMatchObject([
      { totalItems: 2, correctCount: 1 },
    ]);
    expect(await getLeechCards(bench.db, LIST, 1)).toMatchObject([
      { entryId: 2, totalAttempts: 1, correctCount: 0 },
    ]);
  });

  it("leaves the schedule of the list alone, and begins no new word in it", async () => {
    const bench = await openFlagged();
    const ofList = () =>
      bench.db.getAllAsync("SELECT * FROM srs_cards WHERE list_id = ? ORDER BY id", [LIST]);
    const before = await ofList();
    await review(bench);
    expect(await ofList()).toEqual(before);
    expect(await bench.db.getAllAsync("SELECT * FROM review_logs")).toEqual([]);
  });
});
