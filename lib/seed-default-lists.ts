import type * as SQLite from "expo-sqlite";
import type { Frames } from "@/db/course";
import { takeListsOfCloud } from "@/db/built-in-lists";
import { hasColumn } from "@/db/dictionary-columns";
import { listLevelIn } from "@/db/kanji-search";
import { writeForSure } from "@/db/sync-local";
import type { WrappedUserDb } from "@/db/user-db";
import { isUpToDate } from "@/db/user-migrations";
import { dropDoubledWords } from "@/lib/doubled-words";
import { IS_SPARE_CARD } from "@/lib/list-order";
import { STARTER_BOOK_CONTENT } from "@/lib/starter-book-content";
import { inTurn, IS_BEGUN } from "@/lib/study-place";
import { RTK_LESSON_COUNT } from "./rtk-course";

const FLAG_KEY = "default_lists_seeded_v3";
const VOCAB_FLAG_KEY = "default_vocab_lists_seeded_v2";
const WORD_ORDER_FLAG_KEY = "vocab_lists_by_rank";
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

const BUILT_IN_NAMES = new Map(
  [
    ...KANJI_LIST_DEFS.map(({ name }) => name),
    ...VOCAB_LIST_DEFS.map(({ name }) => name),
    ...Array.from({ length: RTK_LESSON_COUNT }, (_, i) => `RTK Lesson ${i + 1}`),
  ].map((name) => [makeDefaultListId(name), name]),
);
/** The lists whose words go by their level in the dictionary. */
export const JLPT_LIST_IDS = [
  ...KANJI_LIST_DEFS.filter(({ column }) => column === "jlpt_level"),
  ...VOCAB_LIST_DEFS,
].map(({ name }) => makeDefaultListId(name));

/** The name of a built-in list, or undefined if that is no id of one. */
export const builtInListName = (id: string) => BUILT_IN_NAMES.get(id);

/** As a learner goes through them: the easiest level first, then the grades, then the lessons. */
const LEARNING_ORDER = [
  ...new Set([
    ...[5, 4, 3, 2, 1].flatMap((level) => [`JLPT N${level} Words`, `JLPT N${level} Kanji`]),
    ...BUILT_IN_NAMES.values(),
  ]),
];
export const inLearningOrder = <T extends { name: string }>(lists: T[]): T[] =>
  LEARNING_ORDER.flatMap((name) => lists.filter((list) => list.name === name)).concat(
    lists.filter((list) => !LEARNING_ORDER.includes(list.name)),
  );

/** Built-in lists of these names, and whether the id is the one `makeDefaultListId()` gives. */
const NAMED = "is_default = 1 AND name IN (SELECT value FROM json_each(?))";
const HAS_FIXED_ID = "id = 'default-' || replace(lower(name), ' ', '-')";

/**
 * Make room for these lists. One that is there stays, with its settings, its cards, the user's
 * place and its words, as the place is a number of them. One the user deleted is made anew,
 * without the place, and dated so that a backup's wins. One with an id from before they were
 * fixed goes. A lesson not begun here is filled anew: the course can have put some kanji in it
 * before the others, and its order never changes.
 */
async function clearDefaultLists(userDb: WrappedUserDb, names: string): Promise<void> {
  await userDb.runAsync(
    `DELETE FROM list_entries WHERE list_id IN (SELECT id FROM lists WHERE ${NAMED})
       AND (deleted_at IS NOT NULL OR list_id IN (
         SELECT id FROM lists WHERE deleted_at IS NOT NULL OR NOT ${HAS_FIXED_ID}
           OR (NOT ${IS_BEGUN} AND name LIKE 'RTK Lesson %')))`,
    [names],
  );
  await userDb.runAsync(
    `UPDATE lists SET deleted_at = NULL, study_position = 0, updated_at = created_at
     WHERE ${NAMED} AND ${HAS_FIXED_ID} AND deleted_at IS NOT NULL`,
    [names],
  );
  await userDb.runAsync(`DELETE FROM lists WHERE ${NAMED} AND NOT ${HAS_FIXED_ID}`, [names]);
}

interface ListContents {
  name: string;
  rows: { id?: number; literal?: string }[];
}

/**
 * Makes these lists, and adds at the end of those that are there what they lack. Whole or not at
 * all, or a list cut short would pass for complete. In few statements: each goes to and from a
 * worker on web, and the page is busy with the first downloads meanwhile.
 */
async function makeLists(
  userDb: WrappedUserDb,
  flagKey: string,
  cleared: string[],
  lists: ListContents[],
): Promise<void> {
  const now = new Date().toISOString();
  const made = lists.filter(({ rows }) => rows.length > 0);
  const heads = made.map(({ name }) => [makeDefaultListId(name), name]);
  const entries = made
    .flatMap(({ name, rows }) =>
      rows.map((row, i) => [makeDefaultListId(name), row.id ?? 0, row.literal ?? null, i]),
    )
    // Numbered, as a thousand are made in a millisecond, and one with a taken id is left out.
    .map((entry, n) => [generateId() + n.toString(36), ...entry]);
  const make = async (tx: WrappedUserDb) => {
    await clearDefaultLists(tx, JSON.stringify(cleared));
    await tx.runAsync(
      `INSERT OR IGNORE INTO lists (id, name, is_default, created_at, updated_at)
       SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]'), 1, ?, ? FROM json_each(?)`,
      [now, now, JSON.stringify(heads)],
    );
    await tx.runAsync(
      `WITH there AS (
         SELECT list_id, MAX(COALESCE(position, -1)) + 1 AS words FROM list_entries GROUP BY list_id),
       wanted AS (
         SELECT json_extract(value, '$[0]') AS id, json_extract(value, '$[1]') AS list_id,
           json_extract(value, '$[2]') AS entry_id, json_extract(value, '$[3]') AS kanji_literal,
           json_extract(value, '$[4]') AS place FROM json_each(?))
       INSERT OR IGNORE INTO list_entries (id, list_id, entry_id, kanji_literal, position, added_at)
       SELECT id, list_id, entry_id, kanji_literal, COALESCE(words, 0) + place, ?
       FROM wanted LEFT JOIN there USING (list_id)
       WHERE words IS NULL OR (list_id, entry_id, COALESCE(kanji_literal, '')) NOT IN (
         SELECT list_id, entry_id, COALESCE(kanji_literal, '') FROM list_entries)`,
      [JSON.stringify(entries), now],
    );
    await takeListsOfCloud(tx);
    await tx.runAsync("INSERT OR REPLACE INTO app_flags (key, value) VALUES (?, '1')", [flagKey]);
  };
  await inTurn(() => writeForSure(userDb, make));
}

/**
 * Builds of early March 2026 deleted the built-in lists at every launch and kept
 * the flag that says they were made. A list the user deleted still has its row. One that a
 * restore added only for its cards has no words, and does not count.
 */
async function haveLists(userDb: WrappedUserDb, defs: { name: string }[]): Promise<boolean> {
  const row = await userDb.getFirstAsync(
    `SELECT 1 FROM lists WHERE is_default = 1 AND name IN (${defs.map(() => "?").join(",")})
       AND (updated_at <> ? OR EXISTS (SELECT 1 FROM list_entries WHERE list_id = lists.id)) LIMIT 1`,
    [...defs.map((def) => def.name), UNTOUCHED_DATE],
  );
  return row !== null;
}

let lastSeeding: Promise<unknown> = Promise.resolve();

/** One at a time: a second run begun in the middle of the first makes every entry again. */
export function seedDefaultListsIfNeeded(
  userDb: WrappedUserDb,
  dictDb: SQLite.SQLiteDatabase,
  /** With the course, or its lessons are not made. */
  frames: Frames | null = null,
  onMaking?: () => void,
): Promise<boolean> {
  const seeding = lastSeeding.then(() => seedDefaultLists(userDb, dictDb, frames, onMaking));
  lastSeeding = seeding.catch(() => {});
  return seeding;
}

async function seedDefaultLists(
  userDb: WrappedUserDb,
  dictDb: SQLite.SQLiteDatabase,
  frames: Frames | null,
  onMaking?: () => void,
): Promise<boolean> {
  // It would delete a list of the user's own that is still marked as built in.
  if (!(await isUpToDate(userDb))) return false;

  let seeded = false;

  // Before a list is made anew, which leaves the place in it as it was counted.
  await dropDoubledWords(userDb);

  // Seed kanji lists
  const kanjiFlag = await userDb.getFirstAsync<{ value: string }>(
    "SELECT value FROM app_flags WHERE key = ?",
    [FLAG_KEY],
  );
  if (!kanjiFlag || !(await haveLists(userDb, KANJI_LIST_DEFS))) {
    onMaking?.();
    // Also those without kanji: JLPT levels changed in v18
    const names = KANJI_LIST_DEFS.map((def) => def.name);
    await makeLists(userDb, FLAG_KEY, names, await readKanjiLists(dictDb));
    // With no such kanji in the dictionary there is nothing to remake.
    seeded = !kanjiFlag || (await haveLists(userDb, KANJI_LIST_DEFS));
  }

  // Seed vocab lists (separate flag so existing users also get them)
  const vocabFlag = await userDb.getFirstAsync<{ value: string }>(
    "SELECT value FROM app_flags WHERE key = ?",
    [VOCAB_FLAG_KEY],
  );
  if (!vocabFlag || !(await haveLists(userDb, VOCAB_LIST_DEFS))) {
    onMaking?.();
    // Also those without words: JLPT levels changed in v19
    const names = VOCAB_LIST_DEFS.map((def) => def.name);
    await makeLists(userDb, VOCAB_FLAG_KEY, names, await readVocabLists(dictDb));
    seeded ||= !vocabFlag || (await haveLists(userDb, VOCAB_LIST_DEFS));
  }

  const orderFlag = await userDb.getFirstAsync<{ value: string }>(
    "SELECT value FROM app_flags WHERE key = ?",
    [WORD_ORDER_FLAG_KEY],
  );
  if (!orderFlag && (await hasRanks(dictDb))) await orderUntouchedLists(userDb, dictDb);

  // Seed RTK lesson lists (separate flag)
  if (frames && (await seedRtkLessonsIfNeeded(userDb, frames, onMaking))) seeded = true;

  return seeded;
}

async function readKanjiLists(dictDb: SQLite.SQLiteDatabase): Promise<ListContents[]> {
  const level = await listLevelIn(dictDb);
  return Promise.all(
    KANJI_LIST_DEFS.map(async ({ name, column, value }) => ({
      name,
      rows: await dictDb.getAllAsync<{ literal: string }>(
        `SELECT literal FROM kanji_characters WHERE ${column === "grade" ? column : level} = ?
         ORDER BY frequency_rank IS NULL, frequency_rank`,
        [value],
      ),
    })),
  );
}

/** Dictionaries before version 31 only know how short a word is. */
const hasRanks = (dictDb: SQLite.SQLiteDatabase) => hasColumn(dictDb, "entries", "list_rank");

async function readVocabLists(dictDb: SQLite.SQLiteDatabase): Promise<ListContents[]> {
  const rank = (await hasRanks(dictDb)) ? "list_rank IS NULL, list_rank, " : "";
  return Promise.all(
    VOCAB_LIST_DEFS.map(async ({ name, jlptLevel }) => ({
      name,
      rows: await dictDb.getAllAsync<{ id: number }>(
        `SELECT id FROM entries WHERE jlpt_level = ? ORDER BY ${rank}priority DESC`,
        [jlptLevel],
      ),
    })),
  );
}

/** The words of a dictionary with the level and the place that they have in it. */
const RANKED = `ranked AS MATERIALIZED (
  SELECT CAST(json_extract(value, '$[0]') AS INTEGER) AS entry_id,
    json_extract(value, '$[1]') AS level, key AS place FROM json_each(?))`;

/**
 * Word lists that nobody has begun or set up, with the words they were made with: in such a one
 * every word is live and has a rank. The others keep their order, as the place is a number of words.
 */
const UNTOUCHED_WORD_LISTS = `WITH ${RANKED} SELECT id FROM lists
  WHERE id IN (SELECT value FROM json_each(?))
    AND study_position = 0 AND configured = 0 AND updated_at = created_at
    AND NOT EXISTS (SELECT 1 FROM srs_cards WHERE list_id = lists.id
      AND (state != 0 OR simple_stage IS NOT NULL))
    AND NOT EXISTS (SELECT 1 FROM list_entries LEFT JOIN ranked USING (entry_id)
      WHERE list_id = lists.id AND (deleted_at IS NOT NULL OR place IS NULL))`;

/**
 * Once, brings the word lists that were made with an older dictionary into the order of this one.
 * A word that has another level now stands behind the others, as no list loses a word.
 */
async function orderUntouchedLists(userDb: WrappedUserDb, dictDb: SQLite.SQLiteDatabase) {
  const words = await dictDb.getAllAsync<{ id: number; jlpt_level: number | null }>(
    "SELECT id, jlpt_level FROM entries WHERE list_rank IS NOT NULL ORDER BY list_rank",
  );
  const ranked = JSON.stringify(words.map(({ id, jlpt_level }) => [id, jlpt_level]));
  const wordLists = JSON.stringify(VOCAB_LIST_DEFS.map(({ name }) => makeDefaultListId(name)));
  await writeForSure(userDb, async (tx) => {
    const untouched = await tx.getAllAsync<{ id: string }>(UNTOUCHED_WORD_LISTS, [
      ranked,
      wordLists,
    ]);
    const lists = JSON.stringify(untouched.map(({ id }) => id));
    await tx.runAsync(
      `WITH ${RANKED}, ordered AS (
         SELECT id, ROW_NUMBER() OVER (PARTITION BY list_id
           ORDER BY list_id IS NOT 'default-jlpt-n' || level || '-words', place) - 1 AS place
         FROM list_entries JOIN ranked USING (entry_id)
         WHERE list_id IN (SELECT value FROM json_each(?)))
       UPDATE list_entries SET position = ordered.place FROM ordered
       WHERE ordered.id = list_entries.id AND position IS NOT ordered.place`,
      [ranked, lists],
    );
    // New cards are asked in the order in which they were made. The next session makes them anew.
    await tx.runAsync(
      `DELETE FROM srs_cards WHERE list_id IN (SELECT value FROM json_each(?)) AND ${IS_SPARE_CARD}`,
      [lists],
    );
    await tx.runAsync("INSERT OR REPLACE INTO app_flags (key, value) VALUES (?, '1')", [
      WORD_ORDER_FLAG_KEY,
    ]);
  });
}

function rtkLists(frames: Frames): ListContents[] {
  const lessons = Array.from({ length: RTK_LESSON_COUNT }, (_, i) => ({
    name: `RTK Lesson ${i + 1}`,
    rows: [] as { literal: string }[],
  }));
  // They are in the order of the course.
  for (const [literal, { lesson }] of frames) {
    if (lesson !== null) lessons[lesson - 1]?.rows.push({ literal });
  }
  return lessons.filter(({ rows }) => rows.length > 0);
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
  frames: Frames,
  onMaking?: () => void,
): Promise<boolean> {
  const lists = rtkLists(frames);
  const flag = await userDb.getFirstAsync<{ value: string }>(
    "SELECT value FROM app_flags WHERE key = ?",
    [RTK_FLAG_KEY],
  );
  // Earlier builds also noted that with a dictionary that has no course, and made none.
  if (lists.length === 0 || (flag && (await haveLists(userDb, lists)))) return false;
  onMaking?.();

  const names = lists.map(({ name }) => name);
  await makeLists(userDb, RTK_FLAG_KEY, names, lists);
  return true;
}
