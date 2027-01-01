/** The order of the words in the built-in lists, which is not the same on every device. */
import { EPOCH } from "@/db/sync-local";
import type { WrappedUserDb } from "@/db/user-db";

/** The order the words of a list are shown and studied in. */
export const IN_ORDER = "COALESCE(position, -1), added_at, id";

/** A word of a list and where it goes: list, entry, kanji or "", place. */
export type PlacedWord = [listId: unknown, entryId: unknown, literal: string, place: number];

/**
 * Brings the words of built-in lists into this order. Words that it lacks come last.
 * Without the casts SQLite looks through all of them for each word: 36 s for 20,000.
 *
 * New cards are asked in the order in which they were made, so those without progress go. The
 * next session gives every word one again, but not in a lesson of the course.
 */
export async function putInOrder(db: WrappedUserDb, listIds: unknown[], words: PlacedWord[]) {
  await db.runAsync(
    `WITH wanted AS (
       SELECT CAST(json_extract(value, '$[0]') AS TEXT) AS list_id,
         CAST(json_extract(value, '$[1]') AS INTEGER) AS entry_id,
         json_extract(value, '$[2]') AS literal, MIN(json_extract(value, '$[3]')) AS place
       FROM json_each(?) GROUP BY 1, 2, 3),
     ordered AS (
       SELECT e.id, ROW_NUMBER() OVER (PARTITION BY e.list_id
         ORDER BY place IS NULL, place, COALESCE(e.position, -1), e.added_at, e.id) - 1 AS place
       FROM list_entries e LEFT JOIN wanted ON wanted.list_id = e.list_id
         AND wanted.entry_id = e.entry_id AND wanted.literal = COALESCE(e.kanji_literal, '')
       WHERE e.list_id IN (SELECT list_id FROM wanted))
     UPDATE list_entries SET position = ordered.place FROM ordered WHERE ordered.id = list_entries.id`,
    [JSON.stringify(words)],
  );
  await db.runAsync(
    `DELETE FROM srs_cards WHERE list_id IN (SELECT value FROM json_each(?))
       AND list_id LIKE 'default-%' AND list_id NOT LIKE 'default-rtk-lesson-%'
       AND updated_at = '${EPOCH}' AND state = 0 AND simple_stage IS NULL`,
    [JSON.stringify(listIds)],
  );
}

/** An entry of the dictionary, or a kanji. */
export type Word = number | string;

/**
 * Puts these words at the beginning of a built-in list. One that the list lacks is added, as the
 * dictionary of another device can have it at another level.
 */
export async function putWordsFirst(db: WrappedUserDb, listId: string, words: Word[]) {
  const first = await db.getAllAsync<{ word: Word }>(
    `SELECT COALESCE(kanji_literal, entry_id) AS word FROM list_entries
     WHERE list_id = ? AND deleted_at IS NULL ORDER BY ${IN_ORDER} LIMIT ?`,
    [listId, words.length],
  );
  if (words.every((word, i) => word === first[i]?.word)) return;
  const placed = words.map(
    (word, i): PlacedWord =>
      typeof word === "string" ? [listId, 0, word, i] : [listId, word, "", i],
  );
  await db.runAsync(
    `INSERT INTO list_entries (id, list_id, entry_id, kanji_literal, added_at)
     SELECT lower(hex(randomblob(12))), ?, json_extract(value, '$[1]'),
       NULLIF(json_extract(value, '$[2]'), ''), ?
     FROM json_each(?)
     WHERE (json_extract(value, '$[1]'), json_extract(value, '$[2]')) NOT IN (
       SELECT entry_id, COALESCE(kanji_literal, '') FROM list_entries
       WHERE list_id = ? AND deleted_at IS NULL)`,
    [listId, new Date().toISOString(), JSON.stringify(placed), listId],
  );
  await putInOrder(db, [listId], placed);
}
