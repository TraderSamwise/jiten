import type { WrappedUserDb } from "./user-db";
import { isRtkLessonList, lessonCardIdPrefix } from "@/lib/rtk-graduate";
import { UNTOUCHED_DATE } from "@/lib/seed-default-lists";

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

/** For a lesson, the ids that crowning a node gives its cards. */
const cardIdPrefix = (listId: string) =>
  isRtkLessonList(listId) ? lessonCardIdPrefix(listId) : `card:${listId}:`;

/**
 * Gives every word of a list a card, which is what an SRS session studies: the
 * default lists come without any, and adding a word can be cut off before its
 * card. One statement, so it cannot itself be cut off half way.
 *
 * Another device may do the same, or have studied the word already. So the id is
 * derived, and until the card is studied its date is older than any other copy,
 * which then replaces it.
 */
export async function addMissingCards(
  userDb: WrappedUserDb,
  listId: string,
  /** Whether there is an account, whose cards can still be on their way. */
  syncs: boolean,
): Promise<void> {
  // Cards made before ids were derived, or by adding a word, arrive under others.
  await userDb.runAsync(
    `DELETE FROM srs_cards
     WHERE list_id = ? AND updated_at = ?
       AND (entry_id, COALESCE(kanji_literal, '')) IN (
         SELECT entry_id, COALESCE(kanji_literal, '') FROM srs_cards
         WHERE list_id = ? AND deleted_at IS NULL AND updated_at <> ?)`,
    [listId, UNTOUCHED_DATE, listId, UNTOUCHED_DATE],
  );
  if (await isLessonUnderWay(userDb, listId)) return;

  // A sync brings the words before their cards, and can stop in between. The
  // words of a default list do not come from there.
  const waits = syncs && !listId.startsWith("default-");
  const arrived = waits
    ? `AND COALESCE(updated_at, added_at) <=
         COALESCE((SELECT value FROM sync_meta WHERE key = 'last_sync_completed_at'), '')`
    : "";
  const now = new Date().toISOString();
  await userDb.runAsync(
    `INSERT INTO srs_cards (id, entry_id, kanji_literal, list_id, due, stability, difficulty, elapsed_days, scheduled_days, reps, lapses, state, front_mode, back_mode, created_at, updated_at)
     SELECT ? || COALESCE(kanji_literal, entry_id), entry_id, kanji_literal, list_id, ?, 0, 0, 0, 0, 0, 0, 0, 'kanji', 'english', ?, ?
     FROM list_entries
     WHERE list_id = ? AND deleted_at IS NULL ${arrived}
       AND (entry_id, COALESCE(kanji_literal, '')) IN (
         SELECT entry_id, COALESCE(kanji_literal, '') FROM list_entries
         WHERE list_id = ? AND deleted_at IS NULL
         EXCEPT
         SELECT entry_id, COALESCE(kanji_literal, '') FROM srs_cards
         WHERE list_id = ? AND deleted_at IS NULL)
     GROUP BY entry_id, kanji_literal
     ORDER BY MIN(position), MIN(added_at), id
     -- A deleted card still holds its id. Its deletion may have been sent, so
     -- coming back has to be newer than that.
     ON CONFLICT(id) DO UPDATE SET
       due = excluded.due, stability = 0, difficulty = 0, elapsed_days = 0, scheduled_days = 0,
       reps = 0, lapses = 0, state = 0, last_review = NULL, learning_steps = 0,
       simple_stage = NULL, simple_n = NULL, simple_interval = NULL, simple_relearning = 0,
       simple_run = 0, updated_at = excluded.created_at, deleted_at = NULL
     WHERE srs_cards.deleted_at IS NOT NULL`,
    [cardIdPrefix(listId), now, now, UNTOUCHED_DATE, listId, listId, listId],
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
