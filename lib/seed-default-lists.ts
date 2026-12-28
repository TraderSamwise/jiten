import type * as SQLite from "expo-sqlite";
import type { WrappedUserDb } from "@/db/user-db";
import { USER_DB_MIGRATIONS } from "@/db/user-migrations";
import { dropDoubledWords } from "@/lib/doubled-words";
import { STARTER_BOOK_CONTENT } from "@/lib/starter-book-content";
import { RTK_LESSON_COUNT } from "./rtk-course";

const FLAG_KEY = "default_lists_seeded_v3";
const VOCAB_FLAG_KEY = "default_vocab_lists_seeded_v2";
const BOOK_FLAG_KEY = "default_book_seeded";

/**
 * The `updated_at` of a starter book nobody has opened: older than any copy in
 * the cloud, which may have the reader's place in it.
 */
export const UNTOUCHED_DATE = "1970-01-01T00:00:00.000Z";

interface KanjiListDef {
  name: string;
  column: "jlpt_level" | "grade";
  value: number;
}

interface VocabListDef {
  name: string;
  jlptLevel: number;
}

const KANJI_LIST_DEFS: KanjiListDef[] = [
  { name: "JLPT N5 Kanji", column: "jlpt_level", value: 5 },
  { name: "JLPT N4 Kanji", column: "jlpt_level", value: 4 },
  { name: "JLPT N3 Kanji", column: "jlpt_level", value: 3 },
  { name: "JLPT N2 Kanji", column: "jlpt_level", value: 2 },
  { name: "JLPT N1 Kanji", column: "jlpt_level", value: 1 },
  { name: "Jouyou Grade 1", column: "grade", value: 1 },
  { name: "Jouyou Grade 2", column: "grade", value: 2 },
  { name: "Jouyou Grade 3", column: "grade", value: 3 },
  { name: "Jouyou Grade 4", column: "grade", value: 4 },
  { name: "Jouyou Grade 5", column: "grade", value: 5 },
  { name: "Jouyou Grade 6", column: "grade", value: 6 },
];

const VOCAB_LIST_DEFS: VocabListDef[] = [
  { name: "JLPT N5 Words", jlptLevel: 5 },
  { name: "JLPT N4 Words", jlptLevel: 4 },
  { name: "JLPT N3 Words", jlptLevel: 3 },
  { name: "JLPT N2 Words", jlptLevel: 2 },
  { name: "JLPT N1 Words", jlptLevel: 1 },
];

function generateId(): string {
  return Date.now().toString(36) + Math.random().toString(36).substring(2, 9);
}

/** Deterministic ID for default lists/books — stable across devices for sync. */
export function makeDefaultListId(name: string): string {
  return "default-" + name.toLowerCase().replace(/\s+/g, "-");
}

/**
 * Take the words out of these lists. The list itself stays, with its settings, its
 * cards and the user's place, unless its id is from before they were fixed. One the
 * user deleted is made anew, without the place, and dated so that a backup's wins.
 */
async function clearDefaultLists(userDb: WrappedUserDb, defs: { name: string }[]): Promise<void> {
  const lists = await userDb.getAllAsync<{ id: string; name: string }>(
    `SELECT id, name FROM lists WHERE name IN (${defs.map(() => "?").join(",")}) AND is_default = 1`,
    defs.map((def) => def.name),
  );
  for (const { id, name } of lists) {
    await userDb.runAsync("DELETE FROM list_entries WHERE list_id = ?", [id]);
    await userDb.runAsync(
      id === makeDefaultListId(name)
        ? `UPDATE lists SET deleted_at = NULL, study_position = 0, updated_at = created_at
           WHERE id = ? AND deleted_at IS NOT NULL`
        : "DELETE FROM lists WHERE id = ?",
      [id],
    );
  }
}

/**
 * Builds of early March 2026 deleted the built-in lists at every launch and kept
 * the flag that says they were made. A list the user deleted still has its row.
 */
async function haveLists(userDb: WrappedUserDb, defs: { name: string }[]): Promise<boolean> {
  const row = await userDb.getFirstAsync(
    `SELECT 1 FROM lists WHERE is_default = 1 AND name IN (${defs.map(() => "?").join(",")}) LIMIT 1`,
    defs.map((def) => def.name),
  );
  return row !== null;
}

let lastSeeding: Promise<unknown> = Promise.resolve();

/** One at a time: a second run begun in the middle of the first makes every entry again. */
export function seedDefaultListsIfNeeded(
  userDb: WrappedUserDb,
  dictDb: SQLite.SQLiteDatabase,
): Promise<boolean> {
  const seeding = lastSeeding.then(() => seedDefaultLists(userDb, dictDb));
  lastSeeding = seeding.catch(() => {});
  return seeding;
}

async function seedDefaultLists(
  userDb: WrappedUserDb,
  dictDb: SQLite.SQLiteDatabase,
): Promise<boolean> {
  // A phone may still have to run a step that unmarks lists of the user's own, which would
  // be deleted here as built in. Until it has, at a later launch, the lists stay as they are.
  const version = await userDb.getFirstAsync<{ user_version: number }>("PRAGMA user_version");
  if ((version?.user_version ?? 0) < USER_DB_MIGRATIONS.length) return false;

  let seeded = false;

  // Before a list is made anew, which leaves the place in it as it was counted.
  await dropDoubledWords(userDb);

  // Seed kanji lists
  const kanjiFlag = await userDb.getFirstAsync<{ value: string }>(
    "SELECT value FROM app_flags WHERE key = ?",
    [FLAG_KEY],
  );
  if (!kanjiFlag || !(await haveLists(userDb, KANJI_LIST_DEFS))) {
    // Cut short with the flag set, the lists made so far would pass for all of them.
    await userDb.runAsync("DELETE FROM app_flags WHERE key = ?", [FLAG_KEY]);
    // JLPT levels changed in v18
    await clearDefaultLists(userDb, KANJI_LIST_DEFS);
    await seedKanjiLists(userDb, dictDb);
    await userDb.runAsync("INSERT OR REPLACE INTO app_flags (key, value) VALUES (?, ?)", [
      FLAG_KEY,
      "1",
    ]);
    // With no such kanji in the dictionary there is nothing to remake.
    seeded = !kanjiFlag || (await haveLists(userDb, KANJI_LIST_DEFS));
  }

  // Seed vocab lists (separate flag so existing users also get them)
  const vocabFlag = await userDb.getFirstAsync<{ value: string }>(
    "SELECT value FROM app_flags WHERE key = ?",
    [VOCAB_FLAG_KEY],
  );
  if (!vocabFlag || !(await haveLists(userDb, VOCAB_LIST_DEFS))) {
    await userDb.runAsync("DELETE FROM app_flags WHERE key = ?", [VOCAB_FLAG_KEY]);
    // JLPT levels changed in v19
    await clearDefaultLists(userDb, VOCAB_LIST_DEFS);
    await seedVocabLists(userDb, dictDb);
    await userDb.runAsync("INSERT OR REPLACE INTO app_flags (key, value) VALUES (?, ?)", [
      VOCAB_FLAG_KEY,
      "1",
    ]);
    seeded ||= !vocabFlag || (await haveLists(userDb, VOCAB_LIST_DEFS));
  }

  // Seed RTK lesson lists (separate flag)
  const rtkSeeded = await seedRtkLessonsIfNeeded(userDb, dictDb);
  if (rtkSeeded) seeded = true;

  return seeded;
}

async function seedKanjiLists(userDb: WrappedUserDb, dictDb: SQLite.SQLiteDatabase): Promise<void> {
  const now = new Date().toISOString();

  for (const def of KANJI_LIST_DEFS) {
    const literals = await dictDb.getAllAsync<{ literal: string }>(
      `SELECT literal FROM kanji_characters WHERE ${def.column} = ? ORDER BY frequency_rank IS NULL, frequency_rank`,
      [def.value],
    );

    if (literals.length === 0) continue;

    const listId = makeDefaultListId(def.name);

    await userDb.runAsync(
      "INSERT OR IGNORE INTO lists (id, name, description, is_default, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)",
      [listId, def.name, null, now, now],
    );

    const BATCH_SIZE = 200;
    for (let i = 0; i < literals.length; i += BATCH_SIZE) {
      const batch = literals.slice(i, i + BATCH_SIZE);
      const placeholders = batch.map(() => "(?, ?, 0, ?, ?, ?)").join(", ");
      const params: (string | number)[] = [];
      batch.forEach((row, j) => {
        params.push(generateId(), listId, now, row.literal, i + j);
      });
      await userDb.runAsync(
        `INSERT OR IGNORE INTO list_entries (id, list_id, entry_id, added_at, kanji_literal, position) VALUES ${placeholders}`,
        params,
      );
    }
  }
}

/** For each time the library is shown: a sync can bring a starter book at any time. */
export async function seedDefaultBookIfNeeded(userDb: WrappedUserDb): Promise<void> {
  // Built-in books come from the cloud without their text, and cannot be opened like that.
  // If it cannot be stored, which the database reports, the library still has to show.
  await userDb
    .runAsync(
      `UPDATE books SET raw_content = ?
       WHERE is_default = 1 AND raw_content IS NULL AND deleted_at IS NULL`,
      [STARTER_BOOK_CONTENT],
    )
    .catch(() => {});

  const flag = await userDb.getFirstAsync<{ value: string }>(
    "SELECT value FROM app_flags WHERE key = ?",
    [BOOK_FLAG_KEY],
  );
  if (flag) return;

  const now = new Date().toISOString();
  const id = makeDefaultListId("yume-juuya");

  // The row can be here first, from a backup or the cloud, and neither is sure
  // to carry its text.
  // One under an old id is the starter book too, also if the user deleted it.
  await userDb.runAsync(
    `INSERT INTO books (id, title, author, source, aozora_id, source_id, raw_content, is_default, created_at, updated_at)
     SELECT ?, ?, ?, 'aozora', ?, ?, ?, 1, ?, ?
     WHERE NOT EXISTS (SELECT 1 FROM books WHERE is_default = 1 AND id != ?)
     ON CONFLICT(id) DO UPDATE SET raw_content = COALESCE(raw_content, excluded.raw_content)`,
    [id, "夢十夜", "夏目漱石", 799, "799", STARTER_BOOK_CONTENT, now, UNTOUCHED_DATE, id],
  );

  await userDb.runAsync("INSERT OR REPLACE INTO app_flags (key, value) VALUES (?, ?)", [
    BOOK_FLAG_KEY,
    "1",
  ]);
}

const RTK_FLAG_KEY = "rtk_lessons_seeded";

export async function seedRtkLessonsIfNeeded(
  userDb: WrappedUserDb,
  dictDb: SQLite.SQLiteDatabase,
): Promise<boolean> {
  const flag = await userDb.getFirstAsync<{ value: string }>(
    "SELECT value FROM app_flags WHERE key = ?",
    [RTK_FLAG_KEY],
  );
  if (flag) return false;

  // Check if heisig_lesson column exists before seeding
  try {
    await dictDb.getFirstAsync("SELECT heisig_lesson FROM kanji_characters LIMIT 1");
  } catch {
    // Column doesn't exist in this dict version — skip silently
    return false;
  }

  const now = new Date().toISOString();

  for (let lesson = 1; lesson <= RTK_LESSON_COUNT; lesson++) {
    const literals = await dictDb.getAllAsync<{ literal: string }>(
      "SELECT literal FROM kanji_characters WHERE heisig_lesson = ? ORDER BY heisig_index",
      [lesson],
    );

    if (literals.length === 0) continue;

    const listName = `RTK Lesson ${lesson}`;
    const listId = makeDefaultListId(listName);

    await clearDefaultLists(userDb, [{ name: listName }]);
    await userDb.runAsync(
      "INSERT OR IGNORE INTO lists (id, name, description, is_default, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)",
      [listId, listName, null, now, now],
    );

    const BATCH_SIZE = 200;
    for (let i = 0; i < literals.length; i += BATCH_SIZE) {
      const batch = literals.slice(i, i + BATCH_SIZE);
      const placeholders = batch.map(() => "(?, ?, 0, ?, ?, ?)").join(", ");
      const params: (string | number)[] = [];
      batch.forEach((row, j) => {
        params.push(generateId(), listId, now, row.literal, i + j);
      });
      await userDb.runAsync(
        `INSERT OR IGNORE INTO list_entries (id, list_id, entry_id, added_at, kanji_literal, position) VALUES ${placeholders}`,
        params,
      );
    }
  }

  await userDb.runAsync("INSERT OR REPLACE INTO app_flags (key, value) VALUES (?, ?)", [
    RTK_FLAG_KEY,
    "1",
  ]);
  return true;
}

async function seedVocabLists(userDb: WrappedUserDb, dictDb: SQLite.SQLiteDatabase): Promise<void> {
  const now = new Date().toISOString();

  for (const def of VOCAB_LIST_DEFS) {
    let entries: { id: number }[];
    try {
      entries = await dictDb.getAllAsync<{ id: number }>(
        `SELECT id FROM entries WHERE jlpt_level = ? ORDER BY priority DESC`,
        [def.jlptLevel],
      );
    } catch {
      // jlpt_level column may not exist in older dict DBs — skip
      return;
    }

    if (entries.length === 0) continue;

    const listId = makeDefaultListId(def.name);

    await userDb.runAsync(
      "INSERT OR IGNORE INTO lists (id, name, description, is_default, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)",
      [listId, def.name, null, now, now],
    );

    const BATCH_SIZE = 200;
    for (let i = 0; i < entries.length; i += BATCH_SIZE) {
      const batch = entries.slice(i, i + BATCH_SIZE);
      const placeholders = batch.map(() => "(?, ?, ?, ?, ?)").join(", ");
      const params: (string | number)[] = [];
      batch.forEach((row, j) => {
        params.push(generateId(), listId, row.id, now, i + j);
      });
      await userDb.runAsync(
        `INSERT OR IGNORE INTO list_entries (id, list_id, entry_id, added_at, position) VALUES ${placeholders}`,
        params,
      );
    }
  }
}
