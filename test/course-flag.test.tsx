/**
 * What shows of the course with and without its flag, on the real pages: a kanji, the settings
 * of a list's flashcards, the lists, and the statistics of all of them. What the learner made
 * stays stored without it.
 *
 * @vitest-environment jsdom
 */
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { openDatabases, setCourse, type UserDb } from "./real-pages";
import { DeleteDataModal } from "@/components/DeleteDataModal";
import { FlashcardSettingsModal } from "@/components/FlashcardSettingsModal";
import { KanjiDetail } from "@/components/KanjiDetail";
import {
  getCurrentStreak,
  getDailyActivity,
  getDaySessionsWithEvents,
  getRecentSessions,
  getTodaySummary,
} from "@/lib/practice-stats";
import { getLogicalToday } from "@/lib/day-boundary";
import { useFlagsStore } from "@/stores/flags";
import { useListsStore } from "@/stores/lists";

const NOW = new Date().toISOString();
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
  vi.spyOn(console, "warn").mockImplementation(() => {});
  db = await openDatabases();
});
afterEach(() => {
  cleanup();
  setFlag(false);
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
    today: 2,
    sessions: 2,
    activity: [2],
    recent: ["s1", "s2"],
    day: ["s1", "s2"],
    streak: 1,
  });
  setFlag(true);
  expect(await counted()).toMatchObject({ today: 4, sessions: 4, activity: [4] });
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
  let view = render(<DeleteDataModal visible onClose={() => {}} isSignedIn={false} />);
  expect(text()).not.toMatch(/course/i);
  fireEvent.click(screen.getAllByRole("switch")[1]);
  fireEvent.click(screen.getByRole("button", { name: "Delete" }));
  await settle();
  expect(await isKept()).toBe(true);
  view.unmount();

  view = render(<DeleteDataModal visible onClose={() => {}} isSignedIn={false} />);
  fireEvent.click(screen.getByRole("button", { name: "Delete" }));
  await settle();
  expect(await isKept()).toBe(false);
  view.unmount();

  setFlag(true);
  render(<DeleteDataModal visible onClose={() => {}} isSignedIn={false} />);
  expect(text()).toContain("Course Progress");
});
