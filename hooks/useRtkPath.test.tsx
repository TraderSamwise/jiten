// @vitest-environment jsdom
import { useEffect } from "react";
import { renderHook, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { awardCrown } from "@/db/rtk-progress";
import { lessonListId } from "@/lib/rtk-graduate";
import { courseOf } from "@/test/course-file";
import { createTestDb } from "@/test/test-db";
import { useRtkPath } from "./useRtkPath";

const FRAMES = 7;
const h = vi.hoisted(() => ({ userDb: null as unknown, course: null as unknown }));
vi.mock("expo-router", () => ({
  useFocusEffect: (effect: () => void) => useEffect(effect, [effect]),
}));
vi.mock("@/db/user-provider", () => ({ useUserDb: () => h.userDb }));
vi.mock("@/db/provider", () => ({ useDatabase: () => ({ course: h.course }) }));
it("gives a crowned node the cards it lacks before the course is shown", async () => {
  const db = createTestDb();
  h.userDb = db;
  h.course = { frames: courseOf(Array.from({ length: FRAMES }, (_, i) => `k${i + 1}`)) };
  const list = lessonListId(1);
  await db.runAsync(
    "INSERT INTO lists (id, name, is_default, created_at, updated_at) VALUES (?, 'L', 1, '', '')",
    [list],
  );
  for (let i = 1; i <= FRAMES; i++) {
    await db.runAsync(
      "INSERT INTO list_entries (id, list_id, entry_id, kanji_literal, added_at) VALUES (?, ?, 0, ?, '')",
      [`e${i}`, list, `k${i}`],
    );
  }
  await awardCrown(db, { course: "rtk", unit: 1, node: 0 }, 3);
  const { result } = renderHook(() => useRtkPath());
  await waitFor(() => expect(result.current.summary?.earned).toBe(3));
  const cards = await db.getAllAsync<{ kanji_literal: string }>(
    "SELECT kanji_literal FROM srs_cards ORDER BY kanji_literal",
  );
  expect(cards.map((card) => card.kanji_literal)).toEqual(["k1", "k2", "k3", "k4", "k5"]);
});

it("is unavailable until the course is there", async () => {
  h.course = null;
  const { result, rerender } = renderHook(() => useRtkPath());
  expect(result.current).toEqual({ summary: null, unavailable: true });
  h.course = { frames: courseOf(["k1"]) };
  rerender();
  await waitFor(() => expect(result.current.summary?.rows).toHaveLength(1));
  expect(result.current.unavailable).toBe(false);
});
