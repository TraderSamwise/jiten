/**
 * What shows of the course with and without its flag, on the real pages: a kanji, the settings
 * of a list's flashcards, the lists, and the statistics of all of them. What the learner made
 * stays stored without it.
 *
 * @vitest-environment jsdom
 */
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openDatabases, openPage, setCourse, visited, type UserDb } from "./real-pages";
import { createTestDb } from "./test-db";
import ListScreen from "@/app/(tabs)/lists/[id]";
import MarkedForReview from "@/app/(tabs)/lists/marked-for-review";
import StudyScreen from "@/app/(tabs)/lists/study";
import { DeleteDataModal } from "@/components/DeleteDataModal";
import { FlashcardSettingsModal } from "@/components/FlashcardSettingsModal";
import { KanjiDetail } from "@/components/KanjiDetail";
import { getUserDrizzle } from "@/db/drizzle";
import type { WordList } from "@/db/types";
import { attemptBackup, importBackup } from "@/lib/data-backup";
import { recordConfusion, type PracticeMode } from "@/lib/practice-logger";
import { seedDefaultListsIfNeeded } from "@/lib/seed-default-lists";
import { forgetBuiltInLists } from "@/stores/built-in-lists";
import {
  getCurrentStreak,
  getDailyActivity,
  getDaySessionsWithEvents,
  getRecentSessions,
  getTodaySummary,
  getTopConfusionPairs,
} from "@/lib/practice-stats";
import { getLogicalToday } from "@/lib/day-boundary";
import { listFlaggedIn } from "@/lib/smart-review";
import { useFlagsStore } from "@/stores/flags";
import { useListsStore } from "@/stores/lists";

/** The clock stands still, so that "today" is one day for all of a test. */
const NOW = "2026-12-01T12:00:00.000Z";
let db: UserDb;
const setFlag = (isOn: boolean) =>
  act(() => {
    useFlagsStore.setState({ account: isOn ? ["rtk"] : [] });
    setCourse(isOn);
  });
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 30)));
const text = () => document.body.textContent!;
const COURSE_WORDS = /heisig|rtk|koohii|keyword|primitive|pussycat|flowers|kitty/i;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(NOW) });
  vi.spyOn(console, "warn").mockImplementation(() => {});
  db = await openDatabases();
});
afterEach(() => {
  cleanup();
  setFlag(false);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("shows a kanji without the course, with its meaning and the learner's own story", async () => {
  await db.runAsync(
    `INSERT INTO user_kanji_notes (literal, mnemonic, keyword, updated_at)
     VALUES ('猫', 'A {self} in the [flower bed](p7) by the [field](田)', 'kitty', ?)`,
    [NOW],
  );
  setFlag(false);
  const view = render(<KanjiDetail literal="猫" />);
  await settle();
  // The name of the learner's own link is part of their text, but leads nowhere now.
  expect(text()).toContain("A kitty in the flower bed by the field");
  expect(text().replace("A kitty in the flower bed", "")).not.toMatch(COURSE_WORDS);
  expect(screen.queryByText("flower bed")).toBeNull();
  expect(text()).toContain("cat");
  expect(screen.queryByLabelText(/keyword/i)).toBeNull();

  setFlag(true);
  view.rerender(<KanjiDetail literal="猫" />);
  await settle();
  for (const part of ["kitty", "Heisig 244", "RTK Lesson 10", "Study on Koohii", "flowers"])
    expect(text()).toContain(part);

  setFlag(false);
  view.rerender(<KanjiDetail literal="猫" />);
  expect(text().replace("A kitty in the flower bed", "")).not.toMatch(COURSE_WORDS);
  expect(await db.getAllAsync("SELECT keyword FROM user_kanji_notes")).toEqual([
    { keyword: "kitty" },
  ]);
});

it("keeps the course's flashcard settings of a list, unless others are chosen", async () => {
  await db.runAsync(
    `INSERT INTO lists (id, name, front_faces, back_faces, mnemonic_cloze, configured, created_at, updated_at)
     VALUES ('k', 'Kanji', '["keyword"]', '["kanji","mnemonic"]', 1, 1, ?, ?)`,
    [NOW, NOW],
  );
  await db.runAsync(
    `INSERT INTO list_entries (id, list_id, entry_id, kanji_literal, added_at, updated_at)
     VALUES ('ke', 'k', 0, '猫', ?, ?)`,
    [NOW, NOW],
  );
  await act(() => useListsStore.getState().load(db));
  setFlag(false);
  const stored = () =>
    db.getFirstAsync("SELECT front_faces, back_faces, mnemonic_cloze FROM lists WHERE id = 'k'");
  const before = await stored();
  const view = render(<FlashcardSettingsModal visible onClose={() => {}} listId="k" />);
  await settle();
  expect(screen.queryByText("Keyword")).toBeNull();
  expect(screen.queryByText("Cloze")).toBeNull();
  const save = async () => {
    fireEvent.click(screen.getByText("Save"));
    await settle();
  };
  fireEvent.click(screen.getByRole("switch", { name: "Play audio on reveal" }));
  await save();
  expect(await stored()).toEqual(before);
  view.unmount();

  render(<FlashcardSettingsModal visible onClose={() => {}} listId="k" />);
  await settle();
  fireEvent.click(screen.getAllByText("Reading")[0]);
  await save();
  expect(await stored()).toEqual({ ...before!, front_faces: '["english","kana"]' });
});

it("leaves the lessons out of the lists, and brings them back", async () => {
  for (const id of ["default-rtk-lesson-1", "default-jlpt-n5-kanji"]) {
    await db.runAsync(
      "INSERT INTO lists (id, name, is_default, created_at, updated_at) VALUES (?, ?, 1, ?, ?)",
      [id, id, NOW, NOW],
    );
    await db.runAsync(
      `INSERT INTO list_entries (id, list_id, entry_id, kanji_literal, added_at, updated_at)
       VALUES (?, ?, 0, '猫', ?, ?)`,
      [id, id, NOW, NOW],
    );
  }
  const shown = async () => {
    await useListsStore.getState().load(db);
    const ids = useListsStore.getState().lists.map(({ id }) => id);
    return ids.filter((id) => id.startsWith("default-")).sort();
  };
  setFlag(false);
  expect(await shown()).toEqual(["default-jlpt-n5-kanji"]);
  setFlag(true);
  expect(await shown()).toEqual(["default-jlpt-n5-kanji", "default-rtk-lesson-1"]);
});

it("counts the answers of the course among those of all lists only with it", async () => {
  const answers = [
    ["mine", "rtk_cloze", "s1"],
    [null, "typing_game", "s2"],
    // A drill of the course, and a review of one of its lessons.
    [null, "rtk_write", "s3"],
    ["default-rtk-lesson-1", "flashcard", "s4"],
    // Its Smart Review, and that of a list of the learner's own.
    ["_smart_default-rtk-lesson-1", "flashcard", "s5"],
    ["_smart_mine", "flashcard", "s6"],
  ];
  for (const [list, mode, session] of answers) {
    await db.runAsync(
      `INSERT INTO practice_events (id, entry_id, list_id, practice_mode, correct, session_id, reviewed_at)
       VALUES (?, 0, ?, ?, 1, ?, ?)`,
      [session, list, mode, session, NOW],
    );
    await db.runAsync(
      `INSERT INTO practice_sessions (id, session_id, list_id, practice_mode, started_at, duration_ms, total_items, correct_count)
       VALUES (?, ?, ?, ?, ?, 1000, 1, 1)`,
      [session, session, list, mode, NOW],
    );
  }
  const today = getLogicalToday(0);
  const counted = async () => ({
    today: (await getTodaySummary(db)).reviews,
    sessions: (await getTodaySummary(db)).sessions,
    activity: (await getDailyActivity(db)).map(({ reviews }) => reviews),
    recent: (await getRecentSessions(db)).map(({ sessionId }) => sessionId).sort(),
    day: (await getDaySessionsWithEvents(db, today)).map(({ sessionId }) => sessionId).sort(),
    streak: (await getCurrentStreak(db)).current,
  });
  setFlag(false);
  expect(await counted()).toEqual({
    today: 3,
    sessions: 3,
    activity: [3],
    recent: ["s1", "s2", "s6"],
    day: ["s1", "s2", "s6"],
    streak: 1,
  });
  // A day on which only the course was studied counts for the streak all the same.
  await db.runAsync("DELETE FROM practice_events WHERE id IN ('s1', 's2', 's6')");
  expect(await counted()).toMatchObject({ today: 0, streak: 1 });
  for (const [list, mode, session] of answers)
    await db.runAsync(
      `INSERT OR IGNORE INTO practice_events (id, entry_id, list_id, practice_mode, correct, session_id, reviewed_at)
       VALUES (?, 0, ?, ?, 1, ?, ?)`,
      [session, list, mode, session, NOW],
    );
  setFlag(true);
  expect(await counted()).toMatchObject({ today: 6, sessions: 6, activity: [6] });
});

it("deletes the progress in the course only when it is named, or with everything", async () => {
  const progress = async () => {
    await db.runAsync("DELETE FROM course_progress");
    await db.runAsync(
      `INSERT INTO course_progress (id, course, unit, node, crown, first_seen_at, updated_at)
       VALUES ('rtk:1:0', 'rtk', 1, 0, 1, ?, ?)`,
      [NOW, NOW],
    );
  };
  const isKept = async () =>
    !!(await db.getFirstAsync("SELECT 1 FROM course_progress WHERE deleted_at IS NULL"));
  vi.stubGlobal("confirm", () => true);
  setFlag(false);

  await progress();
  let view = render(<DeleteDataModal visible onClose={() => {}} />);
  expect(text()).not.toMatch(/course/i);
  fireEvent.click(screen.getAllByRole("switch")[1]);
  fireEvent.click(screen.getByRole("button", { name: "Delete" }));
  await settle();
  expect(await isKept()).toBe(true);
  view.unmount();

  view = render(<DeleteDataModal visible onClose={() => {}} />);
  fireEvent.click(screen.getByRole("switch", { name: "Select All" }));
  fireEvent.click(screen.getByRole("button", { name: "Delete" }));
  await settle();
  expect(await isKept()).toBe(false);
  view.unmount();

  setFlag(true);
  render(<DeleteDataModal visible onClose={() => {}} />);
  expect(text()).toContain("Course Progress");
});

it("leaves the course's mix-ups out of those of all lists", async () => {
  const drizzle = getUserDrizzle(db);
  const mixUp = (a: string, b: string, list?: string, mode?: PracticeMode) =>
    recordConfusion(
      drizzle,
      { entryId: 0, kanjiLiteral: a },
      { entryId: 0, kanjiLiteral: b },
      "visual_kanji",
      0,
      list,
      mode,
    );
  await mixUp("大", "犬", undefined, "rtk_recognise");
  await mixUp("土", "士", undefined, "rtk_recognise");
  await mixUp("土", "士", "mine", "flashcard");
  const pairs = async () =>
    (await getTopConfusionPairs(db)).map((pair) => `${pair.kanjiLiteralA}${pair.confusionCount}`);
  setFlag(false);
  expect(await pairs()).toEqual(["土1"]);
  // The larger count of two devices wins, and may be that of the drills.
  await db.runAsync("UPDATE confusion_pairs SET confusion_count = 1 WHERE kanji_literal_a = '土'");
  expect(await pairs()).toEqual(["土1"]);
  await db.runAsync("UPDATE confusion_pairs SET confusion_count = 2 WHERE kanji_literal_a = '土'");
  // One deleted on another device starts again, though what was counted here stays.
  for (let i = 0; i < 3; i++) await mixUp("人", "入", "mine", "flashcard");
  await db.runAsync("UPDATE confusion_pairs SET confusion_count = 1 WHERE kanji_literal_a = '人'");
  expect(await pairs()).toEqual(expect.arrayContaining(["人1", "土1"]));
  setFlag(true);
  expect((await pairs()).sort()).toEqual(["人1", "土2", "大1"].sort());
});

it.each([false, true])(
  "counts an answer to a kanji flagged in a lesson (flag %s)",
  async (isOn) => {
    await db.runAsync(
      `INSERT INTO review_marks (id, entry_id, kanji_literal, list_id, marked_at)
     VALUES ('m', 0, '猫', 'default-rtk-lesson-1', ?)`,
      [NOW],
    );
    setFlag(isOn);
    await openPage(<MarkedForReview />);
    fireEvent.click(screen.getAllByRole("button", { name: /^Study / })[0]);
    await settle();
    const marked = await db.getFirstAsync<WordList>(
      "SELECT id, description FROM lists WHERE id LIKE '_marked_%'",
    );
    const storedIn = listFlaggedIn(marked!, { entryId: 0, kanjiLiteral: "猫" }) ?? marked!.id;
    expect(storedIn).toBe(isOn ? "_smart_default-rtk-lesson-1" : marked!.id);
    await db.runAsync(
      `INSERT INTO practice_events
       (id, entry_id, kanji_literal, list_id, practice_mode, correct, reviewed_at)
     VALUES ('a', 0, '猫', ?, 'flashcard', 1, ?)`,
      [storedIn, NOW],
    );
    expect(await getTodaySummary(db)).toMatchObject({ reviews: 1 });
  },
);

it("keeps the cards of lessons in a backup of a device that has no lesson lists", async () => {
  setFlag(false);
  // As a sync writes them.
  await db.runAsync("PRAGMA foreign_keys = OFF");
  await db.runAsync(
    `INSERT INTO srs_cards (id, list_id, entry_id, kanji_literal, due, stability, difficulty,
       elapsed_days, scheduled_days, reps, lapses, state, created_at, updated_at)
     VALUES ('c', 'default-rtk-lesson-3', 0, '猫', ?, 3, 5, 1, 4, 2, 0, 2, ?, ?)`,
    [NOW, NOW, NOW],
  );
  await db.runAsync(
    `INSERT INTO review_logs (id, card_id, rating, state, due, stability, difficulty,
       elapsed_days, scheduled_days, reviewed_at)
     VALUES ('r', 'c', 3, 2, ?, 3, 5, 1, 4, ?)`,
    [NOW, NOW],
  );
  await db.runAsync("PRAGMA foreign_keys = ON");
  const { tables } = await attemptBackup(db);

  const file = JSON.stringify({ version: 1, tables });
  // One that was deleted here comes back for its card, as with any file that has the list.
  const other = createTestDb();
  await other.runAsync(
    `INSERT INTO lists (id, name, is_default, study_position, created_at, updated_at, deleted_at)
     VALUES ('default-rtk-lesson-3', 'RTK Lesson 3', 1, 2, ?, ?, ?)`,
    [NOW, NOW, NOW],
  );
  expect((await importBackup(other, file)).refusedRows).toBe(0);
  expect(await other.getAllAsync("SELECT id FROM srs_cards")).toEqual([{ id: "c" }]);
  other.close();

  const fresh = createTestDb();
  // As an earlier build noted with a dictionary that has no course.
  await fresh.runAsync("INSERT INTO app_flags (key, value) VALUES ('rtk_lessons_seeded', '1')");
  const result = await importBackup(fresh, file);
  expect(result.refusedRows).toBe(0);
  const lessons = () =>
    fresh.getAllAsync(
      `SELECT l.name, (SELECT COUNT(*) FROM list_entries WHERE list_id = l.id) AS words,
         (SELECT COUNT(*) FROM review_logs) AS answers
       FROM lists l JOIN srs_cards c ON c.list_id = l.id`,
    );
  expect(await lessons()).toEqual([{ name: "RTK Lesson 3", words: 0, answers: 1 }]);
  await useListsStore.getState().load(fresh);
  expect(useListsStore.getState().lists.map(({ id }) => id)).not.toContain("default-rtk-lesson-3");

  // Once the course is there, the lesson gets its words and keeps the card.
  const dictDb = { getAllAsync: async () => [] } as never;
  const frames = new Map([["猫", { index: 40, keyword: null, lesson: 3 }]]);
  await seedDefaultListsIfNeeded(fresh, dictDb, frames);
  expect(await lessons()).toEqual([{ name: "RTK Lesson 3", words: 1, answers: 1 }]);
  fresh.close();
});

describe("a link to a lesson", () => {
  const LESSON = "default-rtk-lesson-10";
  beforeEach(() => {
    forgetBuiltInLists({ areGone: true });
    useListsStore.setState({ lists: [], listsLoaded: false, scrollCache: {} });
  });
  const setFlagOnly = () => act(() => useFlagsStore.setState({ account: ["rtk"] }));

  it("opens the Lists page without the flag", async () => {
    setFlag(false);
    await openPage(<ListScreen />, { id: LESSON });
    expect(visited()).toContain("/lists");
    expect(text()).not.toMatch(/lesson|does not exist/i);
  });

  it("waits for the course, and has its kanji then", async () => {
    setFlagOnly();
    const view = await openPage(<ListScreen />, { id: LESSON });
    await settle();
    expect(text()).not.toContain("does not exist");
    setCourse(true);
    view.rerender(<ListScreen key="again" />);
    await act(() => new Promise((resolve) => setTimeout(resolve, 300)));
    expect(text()).toMatch(/Study \(1/);
  });
});

it("asks a keyword card by its meaning until the course is there, and without it", async () => {
  await db.runAsync(
    `INSERT INTO lists (id, name, flashcard_mode, front_faces, back_faces, configured, created_at, updated_at)
     VALUES ('k', 'Kanji', 'add_order', '["keyword"]', '["kanji"]', 1, ?, ?)`,
    [NOW, NOW],
  );
  await db.runAsync(
    `INSERT INTO list_entries (id, list_id, entry_id, kanji_literal, added_at, updated_at)
     VALUES ('ke', 'k', 0, '猫', ?, ?)`,
    [NOW, NOW],
  );
  await act(() => useListsStore.getState().load(db));
  const front = async () => {
    const view = await openPage(<StudyScreen />, { listId: "k" });
    await act(() => new Promise((resolve) => setTimeout(resolve, 300)));
    const shown = text();
    view.unmount();
    return shown;
  };
  setFlag(false);
  expect(await front()).toMatch(/^0\s\/\s1\sstudiedcat/);
  act(() => useFlagsStore.setState({ account: ["rtk"] }));
  expect(await front()).toMatch(/^0\s\/\s1\sstudiedcat/);
  setCourse(true);
  expect(await front()).toMatch(/^0\s\/\s1\sstudiedpussycat/);
});

it("offers the order of the course only with it, and remembers it", async () => {
  await db.runAsync(
    "INSERT INTO lists (id, name, created_at, updated_at) VALUES ('k', 'Kanji', ?, ?)",
    [NOW, NOW],
  );
  for (const [i, literal] of ["犬", "猫"].entries())
    await db.runAsync(
      `INSERT INTO list_entries (id, list_id, entry_id, kanji_literal, position, added_at, updated_at)
       VALUES (?, 'k', 0, ?, ?, ?, ?)`,
      [literal, literal, i, NOW, NOW],
    );
  await act(() => useListsStore.getState().load(db));
  await AsyncStorage.setItem("listSortModes", JSON.stringify({ k: "heisig" }));
  const page = async () => {
    useListsStore.setState({ scrollCache: {} });
    const view = await openPage(<ListScreen />, { id: "k" });
    await act(() => new Promise((resolve) => setTimeout(resolve, 200)));
    const order = [...text()].filter((char) => "犬猫".includes(char)).join("");
    fireEvent.click(screen.getByRole("button", { name: "List menu" }));
    await settle();
    const isOffered = text().includes("Heisig (RTK)");
    view.unmount();
    return [order, isOffered];
  };
  setFlag(false);
  expect(await page()).toEqual(["犬猫", false]);
  setFlag(true);
  expect(await page()).toEqual(["猫犬", true]);
});
