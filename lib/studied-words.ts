import type * as SQLite from "expo-sqlite";
import type { WrappedUserDb } from "@/db/user-db";
import { isUpToDate } from "@/db/user-migrations";
import { JLPT_LIST_IDS } from "./seed-default-lists";

interface Word {
  entry_id: number;
  kanji_literal: string | null;
}

/**
 * Words with progress in a built-in JLPT list that lacks them. A session gives every word of its
 * list a card, so one without progress says nothing. A list without words is yet to be made.
 */
const LACKING = `SELECT list_id, entry_id, kanji_literal FROM srs_cards
  WHERE list_id IN (SELECT value FROM json_each(?)) AND deleted_at IS NULL
    AND (state != 0 OR simple_stage IS NOT NULL)
    AND list_id IN (SELECT id FROM lists WHERE deleted_at IS NULL
      AND EXISTS (SELECT 1 FROM list_entries WHERE list_id = lists.id))
  EXCEPT
  SELECT list_id, entry_id, kanji_literal FROM list_entries
  WHERE list_id IN (SELECT value FROM json_each(?))`;
const LISTS = JSON.stringify(JLPT_LIST_IDS);

/** Those of these words that the dictionary on this device has. */
async function readKnown(dictDb: SQLite.SQLiteDatabase, words: Word[]) {
  const ids = words.filter((word) => word.kanji_literal === null).map((word) => word.entry_id);
  const kanji = words.flatMap((word) => word.kanji_literal ?? []);
  const entries = await dictDb.getAllAsync<{ id: number }>(
    "SELECT id FROM entries WHERE id IN (SELECT value FROM json_each(?))",
    [JSON.stringify(ids)],
  );
  const literals = await dictDb.getAllAsync<{ literal: string }>(
    "SELECT literal FROM kanji_characters WHERE literal IN (SELECT value FROM json_each(?))",
    [JSON.stringify(kanji)],
  );
  return [entries.map(({ id }) => id), literals.map(({ literal }) => literal)];
}

/**
 * Adds to the built-in JLPT lists, at the end, what the user studies in them and they lack. The
 * levels change with the dictionary, so a device can have made a list without a word that has its
 * card there on another one. Lists are made without waiting for a sync, so this runs after both.
 */
export async function addStudiedWords(
  userDb: WrappedUserDb,
  dictDb: SQLite.SQLiteDatabase,
): Promise<void> {
  // One of the steps gives the words their positions.
  if (!(await isUpToDate(userDb))) return;
  const lacking = await userDb.getAllAsync<Word>(LACKING, [LISTS, LISTS]);
  if (lacking.length === 0) return;
  const [ids, kanji] = await readKnown(dictDb, lacking);
  // Looked up again as it is written, so two at once add a word once. The row of the list stays
  // as it is: its date says what the place in it counts.
  await userDb.runAsync(
    `INSERT OR IGNORE INTO list_entries (id, list_id, entry_id, kanji_literal, position, added_at)
     SELECT lower(hex(randomblob(8))), list_id, entry_id, kanji_literal,
       (SELECT COALESCE(MAX(position), -1) FROM list_entries WHERE list_id = word.list_id)
         + ROW_NUMBER() OVER (PARTITION BY list_id ORDER BY entry_id, kanji_literal), ?
     FROM (${LACKING}) AS word
     WHERE CASE WHEN kanji_literal IS NULL THEN entry_id IN (SELECT value FROM json_each(?))
       ELSE kanji_literal IN (SELECT value FROM json_each(?)) END`,
    [new Date().toISOString(), LISTS, LISTS, JSON.stringify(ids), JSON.stringify(kanji)],
  );
}
