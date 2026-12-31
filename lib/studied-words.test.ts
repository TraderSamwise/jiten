import type * as SQLite from "expo-sqlite";
import { beforeEach, describe, expect, it } from "vitest";
import { addMissingCards, countDueCards, dropSpareCards } from "@/db/missing-cards";
import { countNewWordsToday } from "@/db/new-words";
import { loadSimpleQueuePools } from "@/db/simple-queue";
import { getUserDrizzle } from "@/db/drizzle";
import { cardsIn, singleList } from "@/lib/list-scope";
import { countStudied } from "@/lib/study-place";
import { createTestDb } from "@/test/test-db";
import { makeDefaultListId } from "./seed-default-lists";
import { addStudiedWords } from "./studied-words";

const KANJI = makeDefaultListId("JLPT N5 Kanji");
const WORDS = makeDefaultListId("JLPT N5 Words");
const GRADE = makeDefaultListId("Jouyou Grade 1");
const AT = "2026-12-01T00:00:00.000Z";

let db: ReturnType<typeof createTestDb>;
let asked: number;
/** A dictionary with the words 1 to 99 and these kanji. */
const dictDb = {
  getAllAsync: async (sql: string, [list]: [string]) => {
    asked += 1;
    const wanted: (number | string)[] = JSON.parse(list);
    return /FROM entries/.test(sql)
      ? wanted.filter((id) => Number(id) < 100).map((id) => ({ id }))
      : wanted.filter((c) => "日人椅傘".includes(String(c))).map((literal) => ({ literal }));
  },
} as unknown as SQLite.SQLiteDatabase;

const add = () => addStudiedWords(db, dictDb);
type Word = number | string;
const partsOf = (word: Word) => (typeof word === "number" ? [word, null] : [0, word]);

async function makeList(id: string, words: Word[], isDefault = 1) {
  await db.runAsync(
    `INSERT INTO lists (id, name, is_default, configured, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)`,
    [id, id, isDefault, AT, AT],
  );
  for (const [i, word] of words.entries())
    await db.runAsync(
      "INSERT INTO list_entries (id, list_id, entry_id, kanji_literal, position, added_at) VALUES (?, ?, ?, ?, ?, ?)",
      [`${id}-${i}`, id, ...partsOf(word), i, AT],
    );
}

let cards = 0;
/** Studied in FSRS, unless told otherwise. */
async function addCard(listId: string, word: Word, changes: Record<string, unknown> = {}) {
  const [entryId, literal] = partsOf(word);
  const card = {
    id: `card-${cards++}`,
    list_id: listId,
    entry_id: entryId,
    kanji_literal: literal,
    due: AT,
    stability: 5,
    difficulty: 5,
    elapsed_days: 3,
    scheduled_days: 3,
    reps: 2,
    lapses: 0,
    state: 2,
    last_review: AT,
    front_mode: "kanji",
    back_mode: "english",
    created_at: AT,
    updated_at: AT,
    ...changes,
  };
  await db.runAsync(
    `INSERT INTO srs_cards (${Object.keys(card).join(", ")}) VALUES (${Object.keys(card).map(() => "?")})`,
    Object.values(card) as never[],
  );
}
const UNSTUDIED = { state: 0, reps: 0, last_review: null };
const SIMPLE = { ...UNSTUDIED, simple_stage: 1, simple_n: 5_000, simple_interval: 4 };

const wordsOf = async (listId: string): Promise<Word[]> =>
  (
    await db.getAllAsync<{ entry_id: number; kanji_literal: string | null }>(
      "SELECT entry_id, kanji_literal FROM list_entries WHERE list_id = ? AND deleted_at IS NULL ORDER BY position",
      [listId],
    )
  ).map((row) => row.kanji_literal ?? row.entry_id);

beforeEach(async () => {
  db = createTestDb();
  asked = 0;
  await makeList(KANJI, ["日", "人"]);
  await makeList(WORDS, [1, 2, 3]);
});

describe("addStudiedWords", () => {
  it("adds what is studied in a list and missing from it, at the end", async () => {
    await addCard(KANJI, "椅");
    await addCard(KANJI, "傘", SIMPLE);
    await addCard(KANJI, "日");
    await addCard(WORDS, 7);
    await add();
    expect(await wordsOf(KANJI)).toEqual(["日", "人", ...["傘", "椅"].sort()]);
    expect(await wordsOf(WORDS)).toEqual([1, 2, 3, 7]);
    const places = "SELECT position FROM list_entries WHERE list_id = ? ORDER BY position";
    expect((await db.getAllAsync<any>(places, [KANJI])).map((r) => r.position)).toEqual([
      0, 1, 2, 3,
    ]);
  });

  it("adds nothing while a step of an update has yet to run, and does so after it", async () => {
    // Such a step gives words their positions, by when they were added.
    const { user_version } = (await db.getFirstAsync<any>("PRAGMA user_version"))!;
    await db.runAsync(`PRAGMA user_version = ${user_version - 1}`);
    await db.runAsync("UPDATE list_entries SET position = NULL WHERE list_id = ?", [WORDS]);
    await addCard(WORDS, 7);
    await add();
    expect((await wordsOf(WORDS)).sort()).toEqual([1, 2, 3]);
    await db.runAsync(`PRAGMA user_version = ${user_version}`);
    await db.runAsync("UPDATE list_entries SET position = entry_id - 1 WHERE list_id = ?", [WORDS]);
    await add();
    expect(await wordsOf(WORDS)).toEqual([1, 2, 3, 7]);
  });

  it("does not bring back a word that was removed", async () => {
    await db.runAsync("UPDATE list_entries SET deleted_at = ? WHERE entry_id = 2", [AT]);
    await addCard(WORDS, 2);
    await add();
    expect(await wordsOf(WORDS)).toEqual([1, 3]);
  });

  it("adds a word once, whether it runs again or twice at the same time", async () => {
    await addCard(KANJI, "椅");
    await addCard(KANJI, "椅", { front_mode: "english" });
    await Promise.all([add(), add()]);
    await add();
    expect(await wordsOf(KANJI)).toEqual(["日", "人", "椅"]);
  });

  it.each<[string, Word, Record<string, unknown>]>([
    ["a card that is deleted", "椅", { deleted_at: AT }],
    ["a card that a session gave the word, never answered", "椅", UNSTUDIED],
    ["a kanji that the dictionary lacks", "鬱", {}],
    ["a word that the dictionary lacks", 500, {}],
  ])("adds nothing for %s", async (_, word, changes) => {
    await addCard(typeof word === "number" ? WORDS : KANJI, word, changes);
    await add();
    expect([await wordsOf(KANJI), await wordsOf(WORDS)]).toEqual([
      ["日", "人"],
      [1, 2, 3],
    ]);
  });

  it("leaves every other list as it is", async () => {
    await makeList(GRADE, ["日"]);
    await makeList("own", [1], 0);
    for (const id of [GRADE, "own"]) await addCard(id, id === "own" ? 7 : "椅");
    await add();
    expect([await wordsOf(GRADE), await wordsOf("own")]).toEqual([["日"], [1]]);
  });

  it("adds nothing to a list that is deleted, or that has no words yet", async () => {
    // Else the list would pass for made, and never get its own words.
    await db.runAsync("DELETE FROM list_entries WHERE list_id = ?", [KANJI]);
    await db.runAsync("UPDATE lists SET deleted_at = ? WHERE id = ?", [AT, WORDS]);
    await addCard(KANJI, "椅");
    await addCard(WORDS, 7);
    await add();
    expect([await wordsOf(KANJI), await wordsOf(WORDS)]).toEqual([[], [1, 2, 3]]);
  });

  it("does not ask the dictionary when no word is missing", async () => {
    await addCard(KANJI, "日");
    await add();
    expect(asked).toBe(0);
  });
});

describe("what a session asks after words were added", () => {
  const setMode = (mode: string) =>
    db.runAsync("UPDATE lists SET flashcard_mode = ?, new_per_session = 2, study_position = 2", [
      mode,
    ]);
  const readRow = () => db.getFirstAsync("SELECT * FROM lists WHERE id = ?", [WORDS]);
  const simplePools = async () => {
    const { dueRows, newRows } = await loadSimpleQueuePools({
      query: (sql, args) => db.getAllAsync(sql, args),
      scope: cardsIn(singleList(WORDS)),
      dayResetHour: 4,
      newCap: 2,
      newAllowance: 2,
      excludeIds: new Set(),
    });
    return [dueRows, newRows].map((rows) => rows.map((row) => row.entryId));
  };

  it("in FSRS: as many due and new as before, and the list's row unchanged", async () => {
    await setMode("srs");
    await addCard(WORDS, 1);
    await addCard(WORDS, 7);
    const count = async () => [
      await countDueCards(db, WORDS, 4),
      await countNewWordsToday(db, WORDS, 4),
      await readRow(),
    ];
    const before = await count();
    await add();
    expect(await wordsOf(WORDS)).toContain(7);
    expect(await count()).toEqual(before);
    expect(before.slice(0, 2)).toEqual([2, { unseen: 2, left: 2, perDay: 2 }]);
  });

  it("in the simple mode: the same words due and new", async () => {
    await setMode("simple_srs");
    await addCard(WORDS, 1, SIMPLE);
    await addCard(WORDS, 2, UNSTUDIED);
    await addCard(WORDS, 7, SIMPLE);
    const before = [await simplePools(), await readRow()];
    await add();
    expect(await wordsOf(WORDS)).toContain(7);
    expect([await simplePools(), await readRow()]).toEqual(before);
    expect(before[0]).toEqual([[1, 7], [2]]);
  });

  it.each(["srs", "simple_srs"])("in %s: the word keeps its one card", async (mode) => {
    await setMode(mode);
    await addCard(WORDS, 7, mode === "srs" ? {} : SIMPLE);
    await add();
    // What a session does first.
    await dropSpareCards(db, singleList(WORDS));
    await addMissingCards(db, WORDS);
    const cardsOf = "SELECT state, simple_stage FROM srs_cards WHERE entry_id = 7";
    expect(await db.getAllAsync(cardsOf)).toEqual([
      mode === "srs" ? { state: 2, simple_stage: null } : { state: 0, simple_stage: 1 },
    ]);
  });

  it("in order: the place stays, and the word comes last", async () => {
    await setMode("add_order");
    await addCard(WORDS, 7);
    const before = await readRow();
    await add();
    expect(await readRow()).toEqual(before);
    expect(await countStudied(getUserDrizzle(db), WORDS)).toBe(2);
    expect((await wordsOf(WORDS)).slice(2)).toEqual([3, 7]);
  });
});
