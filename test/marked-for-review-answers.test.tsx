// @vitest-environment jsdom

/** Flags in two lists, and for which one an answer to them counts. The screens are the real ones. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup } from "@testing-library/react";
import {
  has,
  LIST,
  leaveStudy,
  openBench,
  openScreen,
  flip,
  openStudy,
  press,
  pressFlag,
  settle,
  shown,
  spellLikeWord1,
  studyList,
  useStudyClock,
  wait,
  type StudyBench,
} from "./study-screen";
import MarkedForReview from "@/app/(tabs)/lists/marked-for-review";
import { deleteList } from "@/lib/delete-list";
import {
  getConfusionEventsForDay,
  getDaySessionsWithEvents,
  getLeechCards,
  getRecentSessions,
  getTodaySummary,
} from "@/lib/practice-stats";
import { rankSmartCandidates } from "@/lib/smart-review";
import { useListsStore } from "@/stores/lists";

const RESET_HOUR = 3;
const DAY = "2026-03-10";
const OTHER = "other";

beforeEach(() => useStudyClock(`${DAY}T10:00:00Z`));
afterEach(async () => {
  await leaveStudy();
  vi.useRealTimers();
});

describe.each(["srs", "simple_srs"] as const)("Marked for Review of a list (%s)", (mode) => {
  /** Two lists that both hold the words 1 to 3. */
  async function openLists(kanji?: string[]) {
    const bench = await openBench({ mode, words: 3, kanji });
    const now = new Date().toISOString();
    await bench.db.runAsync(
      `INSERT INTO lists (id, name, flashcard_mode, configured, created_at, updated_at)
       VALUES (?, 'Other', ?, 1, ?, ?)`,
      [OTHER, mode, now, now],
    );
    for (const table of ["list_entries", "srs_cards"]) {
      const columns = (await bench.db.getAllAsync<{ name: string }>(`PRAGMA table_info(${table})`))
        .map(({ name }) => name)
        .filter((name) => name !== "id" && name !== "list_id");
      await bench.db.runAsync(
        `INSERT INTO ${table} (id, list_id, ${columns}) SELECT 'other' || id, ?, ${columns} FROM ${table}`,
        [OTHER],
      );
    }
    return bench;
  }

  const flag = ({ db }: StudyBench, word: number, listId: string | null, minutesAgo: number) =>
    db.runAsync("INSERT INTO review_marks (id, entry_id, list_id, marked_at) VALUES (?, ?, ?, ?)", [
      `${word}-${listId}`,
      word,
      listId,
      new Date(Date.now() - minutesAgo * 60_000).toISOString(),
    ]);

  /** All flags of one list, or of every list, as "Study" on the page opens them. */
  async function chooseFlagged({ db }: StudyBench, listId?: string): Promise<string> {
    studyList(listId);
    await openScreen(MarkedForReview);
    // Then the last "Study", which `press` takes, is that of all flags.
    await press("Days");
    await press("Study");
    cleanup();
    await settle();
    const made = await db.getAllAsync<{ id: string }>(
      "SELECT id FROM lists WHERE name LIKE 'Marked — %'",
    );
    expect(made).toHaveLength(1);
    studyList(made[0].id);
    return made[0].id;
  }

  /** The first word right, the second wrong. */
  async function passAndFail() {
    await openStudy();
    expect(shown()).toBe(1);
    await press(/^Pass/);
    await press(/^Fail/);
    await leaveStudy();
  }

  const today = ({ db }: StudyBench, listId: string | null) =>
    getTodaySummary(db, listId, RESET_HOUR);
  const schedules = ({ db }: StudyBench) =>
    db.getAllAsync("SELECT * FROM srs_cards WHERE list_id IN (?, ?) ORDER BY id", [LIST, OTHER]);

  it("has the number of its cards in the header, and calls no word new", async () => {
    const bench = await openLists();
    await flag(bench, 1, LIST, 2);
    await flag(bench, 2, LIST, 1);
    await chooseFlagged(bench, LIST);
    await openStudy();
    expect(has(/^0 \/ 2$/)).toBe(true);
  });

  it("counts for the list the word was flagged in, and for no other that holds it", async () => {
    const bench = await openLists();
    await flag(bench, 1, LIST, 1);
    await flag(bench, 2, LIST, 2);
    await chooseFlagged(bench, LIST);
    await passAndFail();

    const summary = { reviews: 2, correct: 1, sessions: 1 };
    expect(await today(bench, LIST)).toMatchObject(summary);
    expect(await today(bench, null)).toMatchObject(summary);
    expect(await today(bench, OTHER)).toMatchObject({ reviews: 0, sessions: 0 });
    expect(await getRecentSessions(bench.db, LIST)).toMatchObject([{ totalItems: 2 }]);
    expect(await getDaySessionsWithEvents(bench.db, DAY, LIST, RESET_HOUR)).toMatchObject([
      { totalItems: 2, correctCount: 1, practiceMode: "flashcard" },
    ]);
    expect(await getLeechCards(bench.db, LIST, 1)).toMatchObject([{ entryId: 2 }]);
    expect(await getLeechCards(bench.db, OTHER, 1)).toEqual([]);
  });

  describe("a word flagged in both lists on one day", () => {
    /** Taps the flag of the word that a list asks first, which is word 1. */
    async function tapFlagIn(listId: string) {
      studyList(listId);
      await openStudy();
      expect(shown()).toBe(1);
      await flip();
      await pressFlag();
      cleanup();
      await wait(60_000);
    }
    const flags = async ({ db }: StudyBench) =>
      (
        await db.getAllAsync<{ list_id: string }>(
          "SELECT list_id FROM review_marks WHERE entry_id = 1 ORDER BY marked_at",
        )
      ).map((mark) => mark.list_id);
    async function flagInBoth() {
      const bench = await openLists();
      await tapFlagIn(LIST);
      await tapFlagIn(OTHER);
      return bench;
    }

    it("has a flag in each, and one taken off leaves the other", async () => {
      const bench = await flagInBoth();
      expect(await flags(bench)).toEqual([LIST, OTHER]);
      await tapFlagIn(OTHER);
      expect(await flags(bench)).toEqual([LIST]);
      await tapFlagIn(OTHER);
      await tapFlagIn(LIST);
      expect(await flags(bench)).toEqual([OTHER]);
    });

    it("is asked once by All Lists, as the list flagged last asks and counts it", async () => {
      const bench = await flagInBoth();
      await bench.db.runAsync("UPDATE lists SET front_faces = ? WHERE id = ?", [
        '["english"]',
        OTHER,
      ]);
      await useListsStore.getState().load(bench.db);
      const marked = await chooseFlagged(bench);
      expect(
        await bench.db.getAllAsync("SELECT entry_id FROM list_entries WHERE list_id = ?", [marked]),
      ).toEqual([{ entry_id: 1 }]);
      expect(
        await bench.db.getFirstAsync("SELECT front_faces FROM lists WHERE id = ?", [marked]),
      ).toEqual({ front_faces: '["english"]' });
      await openStudy();
      await press(/^Pass/);
      await leaveStudy();
      expect(await today(bench, OTHER)).toMatchObject({ reviews: 1, sessions: 1 });
      expect(await today(bench, LIST)).toMatchObject({ reviews: 0 });
      expect(await today(bench, null)).toMatchObject({ reviews: 1, sessions: 1 });
    });

    it("weighs once in the Smart Review of each", async () => {
      const { db } = await flagInBoth();
      for (const listId of [LIST, OTHER]) {
        const ranked = await rankSmartCandidates(db, listId, 7, RESET_HOUR);
        expect(ranked.map(({ entryId }) => entryId)).toEqual([1]);
        expect(ranked[0].score).toBeCloseTo(1, 2);
      }
    });
  });

  it("leaves the schedule alone, and has the next Smart Review ask a missed word first", async () => {
    const bench = await openLists();
    await flag(bench, 1, LIST, 1);
    await flag(bench, 2, LIST, 2);
    const ranking = async () =>
      (await rankSmartCandidates(bench.db, LIST, 7, RESET_HOUR)).map(({ entryId }) => entryId);
    const before = await schedules(bench);
    expect(await ranking()).toEqual([1, 2]);
    await chooseFlagged(bench, LIST);
    await passAndFail();
    expect(await ranking()).toEqual([2, 1]);
    expect(await schedules(bench)).toEqual(before);
    expect(await bench.db.getAllAsync("SELECT * FROM review_logs")).toEqual([]);
  });

  it("counts each word for its own list when they come from two, by its newest flag", async () => {
    const bench = await openLists();
    await flag(bench, 1, OTHER, 1);
    await flag(bench, 2, LIST, 2);
    await flag(bench, 1, LIST, 3);
    const marked = await chooseFlagged(bench);
    await passAndFail();

    expect(await today(bench, OTHER)).toMatchObject({ reviews: 1, correct: 1, sessions: 0 });
    expect(await today(bench, LIST)).toMatchObject({ reviews: 1, correct: 0, sessions: 0 });
    expect(await today(bench, null)).toMatchObject({ reviews: 2, correct: 1, sessions: 1 });
    expect(await getRecentSessions(bench.db)).toMatchObject([{ listId: marked, totalItems: 2 }]);
  });

  it("goes by the flags of the list alone if only those are studied", async () => {
    const bench = await openLists();
    await flag(bench, 1, OTHER, 1);
    await flag(bench, 1, LIST, 2);
    await flag(bench, 2, LIST, 3);
    await chooseFlagged(bench, LIST);
    await passAndFail();
    expect(await today(bench, LIST)).toMatchObject({ reviews: 2, sessions: 1 });
    expect(await today(bench, OTHER)).toMatchObject({ reviews: 0 });
  });

  it("still counts a word that is in no list any more", async () => {
    const bench = await openLists();
    await flag(bench, 1, LIST, 1);
    await flag(bench, 2, OTHER, 2);
    await bench.db.runAsync("UPDATE list_entries SET deleted_at = updated_at WHERE entry_id = 1");
    await deleteList(bench.db, OTHER);
    await chooseFlagged(bench);
    await passAndFail();
    expect(await today(bench, LIST)).toMatchObject({ reviews: 1, correct: 1 });
    expect(await today(bench, null)).toMatchObject({ reviews: 2, correct: 1, sessions: 1 });
  });

  it("counts kanji too, each for its own list, also if one is rated again", async () => {
    const bench = await openLists(["食", "飲"]);
    for (const [literal, listId, minutesAgo] of [
      ["食", LIST, 1],
      ["飲", OTHER, 2],
    ] as const) {
      await flag(bench, 0, listId, minutesAgo);
      await bench.db.runAsync("UPDATE review_marks SET kanji_literal = ? WHERE list_id = ?", [
        literal,
        listId,
      ]);
    }
    await chooseFlagged(bench);
    await openStudy();
    await press(/^Pass/);
    await press(/^Pass/);
    await press("ChevronLeft");
    await press(/^Fail/);
    await leaveStudy();
    const answers = await bench.db.getAllAsync(
      "SELECT kanji_literal, list_id, correct FROM practice_events",
    );
    expect(answers).toEqual([
      { kanji_literal: "食", list_id: "_smart_list", correct: 1 },
      { kanji_literal: "飲", list_id: "_smart_other", correct: 0 },
    ]);
  });

  it("counts a word flagged in a Smart Review for the list that was made from", async () => {
    const bench = await openLists();
    await flag(bench, 1, "_smart_list", 1);
    await flag(bench, 2, LIST, 2);
    await chooseFlagged(bench);
    await passAndFail();
    expect(await today(bench, LIST)).toMatchObject({ reviews: 2, correct: 1, sessions: 1 });
  });

  it.each([
    ["nobody knows where the word was flagged", null],
    ["it was in a temporary list", "_marked_1"],
  ])("counts only for all lists together if %s", async (_when, flaggedIn) => {
    const bench = await openLists();
    await flag(bench, 1, flaggedIn, 1);
    await flag(bench, 2, LIST, 2);
    const marked = await chooseFlagged(bench);
    await passAndFail();
    expect(await today(bench, LIST)).toMatchObject({ reviews: 1, correct: 0, sessions: 0 });
    expect(await today(bench, OTHER)).toMatchObject({ reviews: 0 });
    expect(await today(bench, null)).toMatchObject({ reviews: 2, sessions: 1 });
    expect(
      await bench.db.getAllAsync("SELECT list_id FROM practice_events WHERE entry_id = 1"),
    ).toEqual([{ list_id: marked }]);
  });

  it("counts an answer that was changed once, as it is now", async () => {
    const bench = await openLists();
    await flag(bench, 1, LIST, 1);
    await flag(bench, 2, LIST, 2);
    await chooseFlagged(bench, LIST);
    await openStudy();
    await press(/^Pass/);
    await press("ChevronLeft");
    expect(shown()).toBe(1);
    await press(/^Fail/);
    await leaveStudy();
    for (const listId of [LIST, null])
      expect(await today(bench, listId)).toMatchObject({ reviews: 1, correct: 0, sessions: 1 });
  });

  it.each(["srs", "add_order"])("counts once in a session switched to %s", async (switchedTo) => {
    const bench = await openLists();
    await flag(bench, 1, LIST, 1);
    await flag(bench, 2, LIST, 2);
    const marked = await chooseFlagged(bench, LIST);
    await bench.db.runAsync("UPDATE lists SET flashcard_mode = ? WHERE id = ?", [
      switchedTo,
      marked,
    ]);
    await passAndFail();
    for (const listId of [LIST, null])
      expect(await today(bench, listId)).toMatchObject({ reviews: 2, correct: 1, sessions: 1 });
    expect(await getLeechCards(bench.db, LIST, 1)).toMatchObject([
      { entryId: 2, totalAttempts: 1 },
    ]);
  });

  it("shows a mix-up on the day of the list", async () => {
    const bench = await openLists();
    await flag(bench, 1, LIST, 1);
    await flag(bench, 2, LIST, 2);
    const marked = await chooseFlagged(bench, LIST);
    await bench.db.runAsync(
      `INSERT INTO srs_cards (id, entry_id, list_id, due, stability, difficulty, elapsed_days,
         scheduled_days, reps, lapses, state, created_at, updated_at)
       SELECT 'often-missed', entry_id, ?, due, 0, 0, 0, 0, 5, 4, 0, '2020', updated_at
       FROM srs_cards WHERE id = 'card1'`,
      [marked],
    );
    spellLikeWord1(2);
    await openStudy();
    await press(/^Fail/);
    await leaveStudy();
    const mixUps = (listId: string | null) =>
      getConfusionEventsForDay(bench.db, DAY, listId, RESET_HOUR);
    expect(await mixUps(LIST)).toMatchObject([{ entryIdA: 1, entryIdB: 2 }]);
    expect(await mixUps(null)).toHaveLength(1);
    expect(await mixUps(OTHER)).toEqual([]);
  });
});
