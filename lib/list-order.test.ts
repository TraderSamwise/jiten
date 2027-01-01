/**
 * The dictionary can bring the words of a built-in list in another order (JTN-307). The place in a
 * list is a number of words, so where the words are there already they keep their order.
 */
import Database from "better-sqlite3";
import type * as SQLite from "expo-sqlite";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getUserDrizzle } from "@/db/drizzle";
import { addMissingCards } from "@/db/missing-cards";
import { unseenSql } from "@/db/simple-queue";
import { deleteSelectedData, resetLocalUserData } from "@/db/sync-helpers";
import { createTestDb } from "@/test/test-db";
import { importBackup } from "./data-backup";
import { attemptBackup } from "@/test/backup";
import { makeDefaultListId, seedDefaultListsIfNeeded } from "./seed-default-lists";
import { addStudiedWords } from "./studied-words";
import { answerInPlace, countStudied, nextSequentialCards } from "./study-place";

vi.mock("@/components/GlobalErrorHandler", () => ({ notifyDbError: () => {} }));
vi.mock("@/lib/sentry", () => ({ captureException: () => {} }));

type Device = ReturnType<typeof createTestDb>;
type Mode = "add_order" | "srs" | "simple_srs";

const N5 = makeDefaultListId("JLPT N5 Words");
const WORDS = Array.from({ length: 190 }, (_, i) => i + 1);
const REVERSED = WORDS.toReversed();
const STUDIED = WORDS.slice(0, 100);
const MADE = "2026-01-01T00:00:00.000Z";

/** One whose N5 words come in this order, by the app's own query. From version 31 on by rank. */
function dictionary(
  order: number[],
  isRanked = false,
  levels = new Map<number, number>(),
): SQLite.SQLiteDatabase {
  const db = new Database(":memory:");
  db.exec(`CREATE TABLE entries (id INTEGER PRIMARY KEY, priority INTEGER, jlpt_level INTEGER);
    CREATE TABLE kanji_characters (literal TEXT, frequency_rank INTEGER, jlpt_level INTEGER, grade INTEGER);
    INSERT INTO kanji_characters VALUES ('日', 1, 5, 1)`);
  const add = db.prepare("INSERT INTO entries VALUES (?, ?, ?)");
  order.forEach((id, i) => add.run(id, isRanked ? i : -i, levels.get(id) ?? 5));
  if (isRanked) {
    db.exec("ALTER TABLE entries ADD COLUMN list_rank INTEGER");
    const rank = db.prepare("UPDATE entries SET list_rank = ? WHERE id = ?");
    order.forEach((id, i) => rank.run(i + 1, id));
  }
  return {
    getAllAsync: async (sql: string, params: unknown[] = []) => db.prepare(sql).all(...params),
    getFirstAsync: async (sql: string, params: unknown[] = []) =>
      db.prepare(sql).get(...params) ?? null,
  } as unknown as SQLite.SQLiteDatabase;
}
const before = dictionary(WORDS);
const after = dictionary(REVERSED);

/** As a page does that needs the lists. */
async function visitLists(device: Device, dict: SQLite.SQLiteDatabase) {
  await seedDefaultListsIfNeeded(device, dict);
  await addStudiedWords(device, dict);
}

const wordsOf = async (device: Device, listId = N5) =>
  (
    await device.getAllAsync<{ entry_id: number }>(
      `SELECT entry_id FROM list_entries WHERE list_id = ? AND deleted_at IS NULL
       ORDER BY position, added_at, id`,
      [listId],
    )
  ).map((row) => row.entry_id);

const ask = async (device: Device, limit: number) =>
  nextSequentialCards(getUserDrizzle(device), N5, limit, async (rows) => rows);

async function study(device: Device, mode: Mode) {
  if (mode === "add_order") {
    for (const { id } of await ask(device, STUDIED.length))
      await answerInPlace(getUserDrizzle(device), N5, id, true);
    return;
  }
  const at = new Date().toISOString();
  await device.runAsync(
    "UPDATE lists SET flashcard_mode = ?, configured = 1, updated_at = ? WHERE id = ?",
    [mode, at, N5],
  );
  await addMissingCards(device, N5);
  const progress =
    mode === "srs"
      ? "state = 2, reps = 2, last_review = updated_at"
      : "simple_stage = 1, simple_n = 5, simple_interval = 4";
  await device.runAsync(
    `UPDATE srs_cards SET updated_at = ?, ${progress}
     WHERE list_id = ? AND entry_id IN (SELECT value FROM json_each(?))`,
    [at, N5, JSON.stringify(STUDIED)],
  );
}

/** The words a session brings next, of those never studied. */
async function nextNew(device: Device, mode: Mode): Promise<number[]> {
  if (mode === "add_order") return (await ask(device, 5)).map((row) => row.entry_id);
  await addMissingCards(device, N5);
  if (mode === "simple_srs") {
    const unseen = await device.getAllAsync<{ entryId: number }>(unseenSql("list_id = ?"), [N5, 5]);
    return unseen.map((card) => card.entryId);
  }
  const cards = await device.getAllAsync<{ entry_id: number }>(
    `SELECT entry_id FROM srs_cards WHERE list_id = ? AND state = 0 AND deleted_at IS NULL
     ORDER BY created_at ASC LIMIT 5`,
    [N5],
  );
  return cards.map((card) => card.entry_id);
}

/** What of the studied words lies behind the place, and what before it was never studied. */
async function lost(device: Device) {
  const passed = (await wordsOf(device)).slice(0, await countStudied(getUserDrizzle(device), N5));
  return {
    again: STUDIED.filter((id) => !passed.includes(id)).length,
    skipped: passed.filter((id) => !STUDIED.includes(id)).length,
  };
}

const cardsWithProgress = (device: Device) =>
  device.getAllAsync<Record<string, never>>(
    "SELECT * FROM srs_cards WHERE state != 0 OR simple_stage IS NOT NULL",
  );

async function bringCards(device: Device, cards: Record<string, never>[]) {
  for (const card of cards)
    await device.runAsync(
      `INSERT INTO srs_cards (${Object.keys(card).join(", ")}) VALUES (${Object.keys(card).map(() => "?")})`,
      Object.values(card),
    );
}

const backupOf = async (device: Device) =>
  JSON.stringify({ version: 1, tables: (await attemptBackup(device)).tables });

let device: Device;
beforeEach(async () => {
  device = createTestDb();
  await visitLists(device, before);
  // A list changed in the millisecond in which it was made passes for one that nobody has touched.
  await device.runAsync("UPDATE lists SET created_at = ?, updated_at = ?", [MADE, MADE]);
});

describe.each<Mode>(["add_order", "srs", "simple_srs"])("words studied in %s", (mode) => {
  const isAsLeft = async (now: Device) => {
    if (mode === "add_order") expect(await lost(now)).toEqual({ again: 0, skipped: 0 });
    expect(await wordsOf(now)).toEqual(WORDS);
    expect(await nextNew(now, mode)).toEqual([101, 102, 103, 104, 105]);
  };
  beforeEach(() => study(device, mode));

  it("stay where they are with a new dictionary", async () => {
    await visitLists(device, after);
    await isAsLeft(device);
  });

  it("stay where they are after a refresh from the cloud", async () => {
    const cards = await cardsWithProgress(device);
    await resetLocalUserData(device);
    await visitLists(device, after);
    await bringCards(device, cards);
    await addStudiedWords(device, after);
    await isAsLeft(device);
  });

  it.each([
    ["before", false],
    ["after", true],
  ])("stay in the order of a backup restored %s the lists are made", async (_, areMade) => {
    const file = await backupOf(device);
    const other = createTestDb();
    if (areMade) await visitLists(other, after);
    await importBackup(other, file);
    await visitLists(other, after);
    await isAsLeft(other);
  });
});

describe("a list made again", () => {
  it("gets the words it lacks at the end, and keeps those that have another level now", async () => {
    await study(device, "add_order");
    await resetLocalUserData(device);
    await visitLists(device, dictionary([300, ...REVERSED.slice(0, -10), 200]));
    expect(await wordsOf(device)).toEqual([...WORDS, 300, 200]);
    expect(await lost(device)).toEqual({ again: 0, skipped: 0 });
  });

  it("goes by the dictionary once it was deleted with all others", async () => {
    await study(device, "add_order");
    await deleteSelectedData(device, null, new Set(["lists"]));
    await visitLists(device, after);
    expect(await wordsOf(device)).toEqual(REVERSED);
    expect(await countStudied(getUserDrizzle(device), N5)).toBe(0);
  });

  it("has a word studied elsewhere once, at the end, with the place as it was", async () => {
    await study(device, "add_order");
    const other = createTestDb();
    await visitLists(other, dictionary([...WORDS, 500]));
    await other.runAsync("UPDATE lists SET flashcard_mode = 'srs' WHERE id = ?", [N5]);
    await addMissingCards(other, N5);
    await other.runAsync("UPDATE srs_cards SET state = 2 WHERE entry_id = 500");
    // The dictionary here has the word, at another level.
    const wide = dictionary(REVERSED);
    await resetLocalUserData(device);
    await bringCards(device, await cardsWithProgress(other));
    const known = {
      ...wide,
      getAllAsync: async (sql: string, params: unknown[] = []) =>
        /json_each/.test(sql) && /FROM entries/.test(sql)
          ? [{ id: 500 }]
          : wide.getAllAsync(sql, params as never),
    } as unknown as SQLite.SQLiteDatabase;
    await visitLists(device, known);
    await visitLists(device, known);
    expect(await wordsOf(device)).toEqual([...WORDS, 500]);
    expect(await lost(device)).toEqual({ again: 0, skipped: 0 });
  });
});

describe("a restored backup", () => {
  it("leaves the order here if the list was studied here since", async () => {
    await study(device, "add_order");
    const file = await backupOf(device);
    const other = createTestDb();
    await visitLists(other, after);
    await new Promise((resolve) => setTimeout(resolve, 2));
    const [first] = await ask(other, 1);
    await answerInPlace(getUserDrizzle(other), N5, first.id, true);
    await importBackup(other, file);
    expect(await wordsOf(other)).toEqual(REVERSED);
    expect(await countStudied(getUserDrizzle(other), N5)).toBe(1);
  });

  it("puts the words that only the file has at the end if the place here is the newer one", async () => {
    await resetLocalUserData(device);
    await visitLists(device, before);
    await device.runAsync("UPDATE list_entries SET position = position + 10");
    await device.runAsync(
      `INSERT INTO list_entries (id, list_id, entry_id, position, added_at)
       SELECT 'more' || entry_id, list_id, entry_id + 500, entry_id, added_at
       FROM list_entries WHERE entry_id BETWEEN 1 AND 9`,
    );
    const file = await backupOf(device);
    const other = createTestDb();
    await visitLists(other, before);
    await study(other, "add_order");
    await importBackup(other, file);
    expect(await wordsOf(other)).toEqual([...WORDS, ...WORDS.slice(0, 9).map((id) => id + 500)]);
    expect(await lost(other)).toEqual({ again: 0, skipped: 0 });
  });

  it("goes by the order of the rows in a file that does not say where a word stands", async () => {
    await study(device, "add_order");
    const { version, tables } = JSON.parse(await backupOf(device));
    const list_entries = tables.list_entries.map(({ position: _, ...entry }: any) => entry);
    const file = JSON.stringify({ version, tables: { ...tables, list_entries } });
    for (const areMade of [false, true]) {
      const other = createTestDb();
      if (areMade) await visitLists(other, after);
      await importBackup(other, file);
      await visitLists(other, after);
      expect(await wordsOf(other)).toEqual(WORDS);
      expect(await lost(other)).toEqual({ again: 0, skipped: 0 });
    }
  });

  it.each<Mode>(["srs", "simple_srs"])(
    "brings new words in its order in %s, also if a session was opened here before",
    async (mode) => {
      await study(device, mode);
      const file = await backupOf(device);
      const other = createTestDb();
      await visitLists(other, after);
      await addMissingCards(other, N5);
      await importBackup(other, file);
      await visitLists(other, after);
      expect(await nextNew(other, mode)).toEqual([101, 102, 103, 104, 105]);
    },
  );

  it.each<Mode>(["srs", "simple_srs"])(
    "brings new words in the order here in %s if the place here is the newer one",
    async (mode) => {
      const other = createTestDb();
      await visitLists(other, after);
      await addMissingCards(other, N5);
      const file = await backupOf(other);
      await study(device, mode);
      await importBackup(device, file);
      expect(await nextNew(device, mode)).toEqual([101, 102, 103, 104, 105]);
    },
  );

  it("brings back every word of a list that was deleted here, also those that the file lacks", async () => {
    const file = await backupOf(device);
    const other = createTestDb();
    await visitLists(other, dictionary([...WORDS.slice(0, 50), 300, ...WORDS.slice(50)]));
    await study(other, "add_order");
    const [next] = await ask(other, 1);
    await deleteSelectedData(other, null, new Set(["lists"]));
    const { totalRows } = await importBackup(other, file);
    expect(totalRows).toBeGreaterThan(191);
    expect((await ask(other, 1))[0].id).toBe(next.id);
    expect(await wordsOf(other)).toHaveLength(191);
  });

  it("leaves the cards of a lesson that is studied as a list", async () => {
    const lesson = makeDefaultListId("RTK Lesson 1");
    const unseen = () =>
      device.getAllAsync("SELECT id FROM srs_cards WHERE list_id = ? AND state = 0", [lesson]);
    await device.runAsync(
      `INSERT INTO lists (id, name, is_default, created_at, updated_at)
       VALUES (?, 'RTK Lesson 1', 1, ?, ?)`,
      [lesson, MADE, MADE],
    );
    for (const [i, kanji] of ["一", "二", "三"].entries())
      await device.runAsync(
        `INSERT INTO list_entries (id, list_id, entry_id, kanji_literal, position, added_at)
         VALUES (?, ?, 0, ?, ?, ?)`,
        [kanji, lesson, kanji, i, MADE],
      );
    const later = new Date().toISOString();
    await device.runAsync("UPDATE lists SET study_position = 1, updated_at = ?", [later]);
    const file = await backupOf(device);
    await device.runAsync("UPDATE lists SET study_position = 0, updated_at = ?", [MADE]);
    await addMissingCards(device, lesson);
    await device.runAsync(
      "UPDATE srs_cards SET state = 2, updated_at = ? WHERE kanji_literal = '一'",
      [MADE],
    );
    const before = await unseen();
    expect(before).toHaveLength(2);
    await importBackup(device, file);
    expect(await unseen()).toEqual(before);
  });

  it("takes no longer for a long list than for a short one, word by word", async () => {
    const many = Array.from({ length: 20_000 }, (_, i) => i + 1);
    const full = createTestDb();
    await visitLists(full, dictionary(many));
    await full.runAsync(
      "UPDATE lists SET study_position = 5, updated_at = '2026-02-01' WHERE id = ?",
      [N5],
    );
    const other = createTestDb();
    await visitLists(other, dictionary(many.toReversed()));
    // Without an index on the words of the file it takes half a minute.
    await importBackup(other, await backupOf(full));
    expect((await wordsOf(other)).slice(0, 3)).toEqual([1, 2, 3]);
  }, 15_000);

  it("leaves the order here if nobody had begun the list in it", async () => {
    const file = await backupOf(device);
    const other = createTestDb();
    await visitLists(other, after);
    await importBackup(other, file);
    expect(await wordsOf(other)).toEqual(REVERSED);
  });

  it("puts the words that only this device has behind those of the file", async () => {
    await study(device, "add_order");
    const file = await backupOf(device);
    const other = createTestDb();
    await visitLists(other, dictionary([300, ...REVERSED, 200]));
    await importBackup(other, file);
    expect(await wordsOf(other)).toEqual([...WORDS, 300, 200]);
    expect(await lost(other)).toEqual({ again: 0, skipped: 0 });
  });
});

describe("a dictionary that ranks its words", () => {
  const ranked = dictionary(REVERSED, true);
  const other = makeDefaultListId("JLPT N4 Words");

  it("gives a new list its order", async () => {
    const fresh = createTestDb();
    await visitLists(fresh, ranked);
    expect(await wordsOf(fresh)).toEqual(REVERSED);
  });

  it("brings a list that nobody has begun into its order, also after a refresh", async () => {
    await visitLists(device, ranked);
    expect(await wordsOf(device)).toEqual(REVERSED);
    await resetLocalUserData(device);
    await visitLists(device, dictionary([300, ...REVERSED], true));
    expect(await wordsOf(device)).toEqual([300, ...REVERSED]);
  });

  it("puts the words behind that have another level now, easier or harder", async () => {
    const levels = new Map([
      [5, 4],
      [190, 3],
    ]);
    await visitLists(device, dictionary(REVERSED, true, levels));
    expect(await wordsOf(device)).toEqual([...REVERSED.slice(1).filter((id) => id !== 5), 190, 5]);
  });

  it("has a session make the cards anew that nobody has answered", async () => {
    await addMissingCards(device, N5);
    await visitLists(device, ranked);
    expect(await nextNew(device, "srs")).toEqual(REVERSED.slice(0, 5));
  });

  it.each<[string, string]>([
    ["a place", "UPDATE lists SET study_position = 1"],
    ["other settings", "UPDATE lists SET configured = 1"],
    ["a place that was reset", "UPDATE lists SET updated_at = '2099-01-01T00:00:00.000Z'"],
    [
      "a card with progress",
      `INSERT INTO srs_cards (id, list_id, entry_id, due, state, stability, difficulty,
         elapsed_days, scheduled_days, reps, lapses, created_at, updated_at)
       SELECT 'card', id, 7, created_at, 2, 1, 5, 0, 1, 1, 0, created_at, created_at FROM lists WHERE id = '${N5}'`,
    ],
    [
      "a card learned in simple SRS",
      `INSERT INTO srs_cards (id, list_id, entry_id, due, state, stability, difficulty,
         elapsed_days, scheduled_days, reps, lapses, simple_stage, created_at, updated_at)
       SELECT 'card', id, 7, created_at, 0, 0, 0, 0, 0, 0, 0, 0, created_at, created_at FROM lists WHERE id = '${N5}'`,
    ],
    ["a word taken out", "UPDATE list_entries SET deleted_at = added_at WHERE entry_id = 7"],
    ["a word added", "UPDATE list_entries SET entry_id = 999 WHERE entry_id = 7"],
  ])("leaves one that has %s as it is", async (_, sql) => {
    await device.runAsync(sql);
    const words = await wordsOf(device);
    await visitLists(device, ranked);
    expect(await wordsOf(device)).toEqual(words);
  });

  it("does so for each list by itself, and once", async () => {
    await device.runAsync(
      "INSERT INTO lists (id, name, is_default, created_at, updated_at) VALUES (?, 'JLPT N4 Words', 1, 'a', 'a')",
      [other],
    );
    await device.runAsync(
      "INSERT INTO list_entries (id, list_id, entry_id, position, added_at) VALUES ('a', ?, 1, 0, 'a'), ('b', ?, 2, 1, 'a')",
      [other, other],
    );
    await study(device, "add_order");
    await visitLists(device, ranked);
    expect(await wordsOf(device)).toEqual(WORDS);
    expect(await wordsOf(device, other)).toEqual([2, 1]);
    await device.runAsync("UPDATE list_entries SET position = 1 - position WHERE list_id = ?", [
      other,
    ]);
    await visitLists(device, ranked);
    expect(await wordsOf(device, other)).toEqual([1, 2]);
  });
});
