import type { WrappedUserDb } from "./user-db";
import { isRtkLessonList } from "@/lib/rtk-graduate";

/**
 * The course makes a lesson's cards as its nodes are crowned. Once it has
 * begun, a frame without one is a frame not met yet.
 */
async function isLessonUnderWay(userDb: WrappedUserDb, listId: string): Promise<boolean> {
  if (!isRtkLessonList(listId)) return false;
  const card = await userDb.getFirstAsync(
    "SELECT 1 FROM srs_cards WHERE list_id = ? AND deleted_at IS NULL LIMIT 1",
    [listId],
  );
  return card != null;
}

/**
 * Gives every word of a list a card, which is what an SRS session studies: the
 * default lists come without any, and adding a word can be cut off before its
 * card. One statement, so it cannot itself be cut off half way.
 */
export async function addMissingCards(userDb: WrappedUserDb, listId: string): Promise<void> {
  if (await isLessonUnderWay(userDb, listId)) return;
  const now = new Date().toISOString();
  await userDb.runAsync(
    `INSERT OR IGNORE INTO srs_cards (id, entry_id, kanji_literal, list_id, due, stability, difficulty, elapsed_days, scheduled_days, reps, lapses, state, front_mode, back_mode, created_at, updated_at)
     SELECT lower(hex(randomblob(8))), entry_id, kanji_literal, list_id, ?, 0, 0, 0, 0, 0, 0, 0, 'kanji', 'english', ?, ?
     FROM list_entries
     WHERE list_id = ? AND deleted_at IS NULL
       AND (entry_id, COALESCE(kanji_literal, '')) NOT IN (
         SELECT entry_id, COALESCE(kanji_literal, '') FROM srs_cards
         WHERE list_id = ? AND deleted_at IS NULL)
     GROUP BY entry_id, kanji_literal
     ORDER BY MIN(position), MIN(added_at), id`,
    [now, now, now, listId, listId],
  );
}

/** Words an FSRS session would show as new, with or without a card yet. */
export async function countNewWords(userDb: WrappedUserDb, listId: string): Promise<number> {
  const words = (await isLessonUnderWay(userDb, listId)) ? "srs_cards" : "list_entries";
  const row = await userDb.getFirstAsync<{ count: number }>(
    `SELECT COUNT(*) AS count FROM (
       SELECT entry_id, COALESCE(kanji_literal, '') FROM ${words}
       WHERE list_id = ? AND deleted_at IS NULL
       EXCEPT
       SELECT entry_id, COALESCE(kanji_literal, '') FROM srs_cards
       WHERE list_id = ? AND deleted_at IS NULL AND state != 0)`,
    [listId, listId],
  );
  return row?.count ?? 0;
}
