import { beforeEach, expect, it } from "vitest";
import { createTestDb } from "@/test/test-db";
import type { FlashcardMode } from "@/db/types";
import { createList } from "@/lib/create-list";
import { useListsStore } from "./lists";

const NOW = "2026-03-10T10:00:00.000Z";
let db: ReturnType<typeof createTestDb>;

beforeEach(() => {
  db = createTestDb();
});

/** Three words studied in both SRS modes, as after a change from one to the other. */
async function progressOf(
  mode: FlashcardMode,
  { configured = 1, state = 1, stage = 1, position = 0 } = {},
) {
  await db.runAsync(
    `INSERT INTO lists (id, name, flashcard_mode, configured, study_position, created_at, updated_at)
     VALUES ('l', 'List', ?, ?, ?, ?, ?)`,
    [mode, configured, position, NOW, NOW],
  );
  for (let word = 1; word <= 3; word++) {
    await db.runAsync(
      "INSERT INTO list_entries (id, list_id, entry_id, added_at, updated_at) VALUES (?, 'l', ?, ?, ?)",
      [`e${word}`, word, NOW, NOW],
    );
    await db.runAsync(
      `INSERT INTO srs_cards (id, entry_id, list_id, due, stability, difficulty, elapsed_days,
         scheduled_days, reps, lapses, state, simple_stage, created_at, updated_at)
       VALUES (?, ?, 'l', ?, 0, 0, 0, 0, 1, 0, ?, ?, ?, ?)`,
      [`c${word}`, word, NOW, state, stage, NOW, NOW],
    );
  }
  await useListsStore.getState().load(db);
  return useListsStore.getState().lists[0].studyProgress;
}

it("counts the cards of a list by its current study mode only", async () => {
  expect(await progressOf("simple_srs")).toEqual({ learned: 3, learning: 0, unlearned: 0 });
});

it("counts those of an FSRS list by FSRS", async () => {
  expect(await progressOf("srs")).toEqual({ learned: 0, learning: 3, unlearned: 0 });
});

it("counts a sequential list by its place, not by cards from another mode", async () => {
  expect(await progressOf("add_order", { position: 2 })).toEqual({
    learned: 2,
    learning: 0,
    unlearned: 1,
  });
});

it("counts a lesson with no mode chosen by the course's own reviews", async () => {
  expect(await progressOf("add_order", { configured: 0, state: 2 })).toEqual({
    learned: 3,
    learning: 0,
    unlearned: 0,
  });
});

it("puts a list that is made where the next load has it, on top of the older ones", async () => {
  const names = () => useListsStore.getState().lists.map(({ name }) => name);
  await useListsStore.getState().load(db);
  for (const [i, name] of ["First", "Second", "Third", "Fourth"].entries()) {
    await createList(db, name);
    // Some are there from the database, and some were made since.
    if (i === 1) await useListsStore.getState().load(db);
    // No two in the same millisecond, as `load()` could then have them either way round.
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  const atOnce = names();
  await useListsStore.getState().load(db);
  expect(atOnce).toEqual(["Fourth", "Third", "Second", "First"]);
  expect(names()).toEqual(atOnce);
});
