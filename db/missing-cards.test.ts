import { beforeEach, describe, expect, it } from "vitest";
import { createTestDb } from "@/test/test-db";
import { listSet } from "@/lib/list-scope";
import { UNTOUCHED_DATE } from "@/lib/seed-default-lists";
import { addMissingCards, countNewWords, mergeCards } from "./missing-cards";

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

it("merges the cards of each list in a session of several", async () => {
  for (const [id, listId, reps, touched] of [
    ["a", "words", 0, UNTOUCHED_DATE],
    ["b", "words", 2, "2026"],
    ["c", "words", 5, "2026"],
    ["d", LESSON, 1, "2026"],
  ]) {
    await db.runAsync(
      `INSERT INTO srs_cards (id, entry_id, list_id, due, stability, difficulty, elapsed_days,
         scheduled_days, reps, lapses, state, created_at, updated_at)
       VALUES (?, 7, ?, '', 0, 0, 0, 0, ?, 0, 0, '', ?)`,
      [id, listId, reps, touched],
    );
  }
  await mergeCards(db, listSet(["words", LESSON]));
  expect(await db.getAllAsync("SELECT id, deleted_at IS NULL AS live FROM srs_cards")).toEqual([
    { id: "b", live: 0 },
    { id: "c", live: 1 },
    { id: "d", live: 1 },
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
