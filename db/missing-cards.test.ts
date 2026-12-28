import { beforeEach, describe, expect, it } from "vitest";
import { createTestDb } from "@/test/test-db";
import { listSet } from "@/lib/list-scope";
import { UNTOUCHED_DATE } from "@/lib/seed-default-lists";
import { addMissingCards, countNewWords, dropSpareCards } from "./missing-cards";

const LESSON = "default-rtk-lesson-1";
let db: ReturnType<typeof createTestDb>;

beforeEach(async () => {
  db = createTestDb();
  for (const listId of ["words", LESSON]) {
    await db.runAsync(
      "INSERT INTO lists (id, name, created_at, updated_at) VALUES (?, ?, '', '')",
      [listId, listId],
    );
  }
});

async function add(listId: string, entryId: number, literal: string | null, position: number) {
  await db.runAsync(
    "INSERT INTO list_entries (id, list_id, entry_id, kanji_literal, added_at, position) VALUES (?, ?, ?, ?, '', ?)",
    [`${listId}-${position}`, listId, entryId, literal, position],
  );
}

const cards = async (listId: string) =>
  (
    await db.getAllAsync<{ entry_id: number; kanji_literal: string | null }>(
      "SELECT entry_id, kanji_literal FROM srs_cards WHERE list_id = ? AND deleted_at IS NULL ORDER BY created_at, rowid",
      [listId],
    )
  ).map((row) => row.kanji_literal ?? row.entry_id);

describe("a list without all of its cards", () => {
  beforeEach(async () => {
    await add("words", 7, null, 2);
    await add("words", 0, "一", 1);
    await add("words", 0, "二", 0);
    await add("words", 7, null, 3); // listed twice, as two devices can
  });

  it("gets one for each word, in the order of the list", async () => {
    expect(await countNewWords(db, "words")).toBe(3);
    await addMissingCards(db, "words");
    await addMissingCards(db, "words");
    expect(await cards("words")).toEqual(["二", "一", 7]);
    expect(await countNewWords(db, "words")).toBe(3);
  });

  it("keeps the ones it has, and none for a removed word", async () => {
    await addMissingCards(db, "words");
    await db.runAsync("UPDATE srs_cards SET state = 2 WHERE entry_id = 7");
    await db.runAsync("UPDATE srs_cards SET deleted_at = 'now' WHERE kanji_literal IS NOT NULL");
    await db.runAsync("UPDATE list_entries SET deleted_at = 'now' WHERE kanji_literal = '一'");
    expect(await countNewWords(db, "words")).toBe(1);
    await addMissingCards(db, "words");
    expect(await cards("words")).toEqual([7, "二"]);
  });
});

it("drops cards without progress from each list in a session of several", async () => {
  await add("words", 7, null, 0);
  await add(LESSON, 7, null, 0);
  for (const [id, listId, entryId, state, stage, updatedAt] of [
    ["a", "words", 7, 0, null, UNTOUCHED_DATE],
    ["b", "words", 7, 0, null, "2026-03-10T10:00:00.999Z"], // added, or cleared
    ["c", "words", 7, 1, null, "2026-03-10T10:00:00.000Z"],
    ["d", "words", 7, 0, 0, "2026-03-10T10:00:00.000Z"], // imported with its history
    ["e", LESSON, 7, 0, null, "2026-03-10T10:00:00.000Z"],
    ["e2", LESSON, 7, 0, null, "2026-03-10T11:00:00.000Z"], // the newest
    ["f", LESSON, 7, 0, null, UNTOUCHED_DATE],
    ["g", LESSON, 8, 0, null, UNTOUCHED_DATE], // its word was removed
  ]) {
    await db.runAsync(
      `INSERT INTO srs_cards (id, entry_id, list_id, due, stability, difficulty, elapsed_days,
         scheduled_days, reps, lapses, state, simple_stage, created_at, updated_at)
       VALUES (?, ?, ?, '', 0, 0, 0, 0, 0, 0, ?, ?, '', ?)`,
      [id, entryId, listId, state, stage, updatedAt],
    );
  }
  await dropSpareCards(db, listSet(["words", LESSON]));
  const rows = await db.getAllAsync<{ id: string; deleted_at: string | null; updated_at: string }>(
    "SELECT id, deleted_at, updated_at FROM srs_cards ORDER BY id",
  );
  expect(rows.map((row) => row.id)).toEqual(["b", "c", "d", "e", "e2"]);
  expect(rows.filter((row) => row.deleted_at)).toMatchObject([
    { id: "b", updated_at: "2026-03-10T10:00:01.000Z" },
    { id: "e", updated_at: "2026-03-10T10:00:00.001Z" },
  ]);
});

describe("a lesson of the kanji course", () => {
  it("is studied whole until the course has made its first card", async () => {
    await add(LESSON, 0, "一", 0);
    await add(LESSON, 0, "二", 1);
    await addMissingCards(db, LESSON);
    expect(await cards(LESSON)).toEqual(["一", "二"]);

    await db.runAsync("DELETE FROM srs_cards WHERE kanji_literal = '二'");
    await addMissingCards(db, LESSON);
    expect(await cards(LESSON)).toEqual(["一"]);
    expect(await countNewWords(db, LESSON)).toBe(1);
  });
});
