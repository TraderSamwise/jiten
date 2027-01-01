import type { Frames } from "./course";
import type { SrsCardRow } from "./types";
import type { WrappedUserDb } from "./user-db";
import { unitFrames } from "./rtk-frames";
import type { CourseProgressRow } from "./rtk-progress";
import { SRS_CARD_SELECT } from "./srs-card-columns";
import { cardsIn, singleList, type ListScope } from "@/lib/list-scope";
import { isCracked, splitUnitIntoNodes } from "@/lib/rtk-course";
import { isRtkLessonList, lessonListId } from "@/lib/rtk-graduate";
import { UNTOUCHED_DATE } from "@/lib/seed-default-lists";
import { endOfLogicalDayISO } from "@/stores/simple-srs";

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
 * Drops the cards without progress that a list can do without: a word may have got
 * one on each device, or have been removed on another.
 *
 * A card with progress always stays, even beside another. Two devices that each
 * chose one of two could delete both, as neither knows the other's latest answers.
 * For the same reason a drop is dated just after the version seen here, so an
 * answer given to that card elsewhere brings it back. Of cards without progress the
 * newest stays: it may have had an answer, now taken back, when others were dropped.
 */
export async function dropSpareCards(userDb: WrappedUserDb, scope: ListScope): Promise<void> {
  const spare = `SELECT id FROM (
    SELECT id, ROW_NUMBER() OVER (
      PARTITION BY list_id, entry_id, COALESCE(kanji_literal, '')
      ORDER BY state = 0 AND simple_stage IS NULL, updated_at DESC, id) AS place
    FROM srs_cards WHERE ${scope.clause} AND deleted_at IS NULL)
    WHERE place > 1`;
  // Never sent, so nothing has to be told that it is gone.
  await userDb.runAsync(
    `DELETE FROM srs_cards
     WHERE ${scope.clause} AND updated_at = '${UNTOUCHED_DATE}'
       AND (id IN (${spare}) OR (list_id, entry_id, COALESCE(kanji_literal, '')) IN (
         SELECT list_id, entry_id, COALESCE(kanji_literal, '') FROM srs_cards
         WHERE ${scope.clause}
         EXCEPT
         SELECT list_id, entry_id, COALESCE(kanji_literal, '') FROM list_entries
         WHERE ${scope.clause} AND deleted_at IS NULL))`,
    [...scope.args, ...scope.args, ...scope.args, ...scope.args],
  );
  await userDb.runAsync(
    `UPDATE srs_cards
     SET deleted_at = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0.001 seconds')
     WHERE state = 0 AND simple_stage IS NULL AND id IN (${spare})`,
    [new Date().toISOString(), ...scope.args],
  );
}

/**
 * Gives every word of a list a card, which is what an SRS session studies: the
 * default lists come without any, and adding a word can be cut off before its
 * card. One statement, so it cannot itself be cut off half way.
 *
 * The word may have a card that a sync has yet to bring. So until it is studied
 * the new one is dated as untouched: it is not sent, and gives way to any other.
 */
export async function addMissingCards(userDb: WrappedUserDb, listId: string): Promise<void> {
  if (await isLessonUnderWay(userDb, listId)) return;
  await insertMissingCards(userDb, listId);
}

/** For the words of a list, or only for these kanji of it. */
async function insertMissingCards(userDb: WrappedUserDb, listId: string, kanji?: string[]) {
  const only = kanji ? "AND kanji_literal IN (SELECT value FROM json_each(?))" : "";
  const now = new Date().toISOString();
  await userDb.runAsync(
    `INSERT OR IGNORE INTO srs_cards (id, entry_id, kanji_literal, list_id, due, stability, difficulty, elapsed_days, scheduled_days, reps, lapses, state, front_mode, back_mode, created_at, updated_at)
     SELECT lower(hex(randomblob(8))), entry_id, kanji_literal, list_id, ?, 0, 0, 0, 0, 0, 0, 0, 'kanji', 'english', ?, ?
     FROM list_entries
     WHERE list_id = ? AND deleted_at IS NULL ${only}
       AND (entry_id, COALESCE(kanji_literal, '')) IN (
         SELECT entry_id, COALESCE(kanji_literal, '') FROM list_entries
         WHERE list_id = ? AND deleted_at IS NULL
         EXCEPT
         SELECT entry_id, COALESCE(kanji_literal, '') FROM srs_cards
         WHERE list_id = ? AND deleted_at IS NULL)
     GROUP BY entry_id, kanji_literal
     ORDER BY MIN(position), MIN(added_at), id`,
    [now, now, UNTOUCHED_DATE, listId, ...(kanji ? [JSON.stringify(kanji)] : []), listId, listId],
  );
}

/**
 * Gives the kanji of every crowned node a card. A node could once be crowned without
 * them, and nothing asks about one crowned for the last time. Two devices that each
 * took an answer back can also have dropped each other's card.
 */
export async function addCrownedCards(
  userDb: WrappedUserDb,
  frames: Frames,
  progress: Iterable<CourseProgressRow>,
): Promise<void> {
  const units = new Map<number, Set<number>>();
  for (const { unit, node, crown } of progress) {
    if (isCracked(crown)) units.set(unit, (units.get(unit) ?? new Set()).add(node));
  }
  const lists = JSON.stringify([...units.keys()].map(lessonListId));
  const rows = await userDb.getAllAsync<{ list_id: string; kanji_literal: string }>(
    `SELECT list_id, kanji_literal FROM list_entries
     WHERE list_id IN (SELECT value FROM json_each(?)) AND deleted_at IS NULL
       AND kanji_literal IS NOT NULL
     EXCEPT
     SELECT list_id, kanji_literal FROM srs_cards
     WHERE list_id IN (SELECT value FROM json_each(?)) AND deleted_at IS NULL`,
    [lists, lists],
  );
  const lacking = new Map<string, Set<string>>();
  for (const { list_id, kanji_literal } of rows) {
    lacking.set(list_id, (lacking.get(list_id) ?? new Set()).add(kanji_literal));
  }
  for (const [unit, crowned] of units) {
    const listId = lessonListId(unit);
    const without = lacking.get(listId);
    if (!without) continue;
    const nodes = splitUnitIntoNodes(unitFrames(frames, unit));
    const kanji = nodes
      .flatMap((own, node) => (crowned.has(node) ? own : []))
      .map((frame) => frame.literal)
      .filter((literal) => without.has(literal));
    // Most of a lesson under way is not crowned yet, and has no card for that reason.
    if (kanji.length > 0) await insertMissingCards(userDb, listId, kanji);
  }
}

/** Cards an FSRS session would ask today, waiting for those whose learning step ends later. */
export async function countDueCards(
  userDb: WrappedUserDb,
  listId: string,
  dayResetHour: number,
): Promise<number> {
  const inList = cardsIn(singleList(listId));
  const row = await userDb.getFirstAsync<{ count: number }>(
    `SELECT COUNT(*) AS count FROM srs_cards
     WHERE ${inList.clause} AND deleted_at IS NULL
       AND state IN (1, 2, 3) AND due < ?`,
    [...inList.args, endOfLogicalDayISO(dayResetHour)],
  );
  return row?.count ?? 0;
}

/** The card itself, or if another screen has dropped it since, the one the word still has. */
export async function readLiveCard(
  userDb: WrappedUserDb,
  card: SrsCardRow,
): Promise<SrsCardRow | null> {
  const own = await userDb.getFirstAsync(
    "SELECT 1 FROM srs_cards WHERE id = ? AND deleted_at IS NULL",
    [card.id],
  );
  if (own) return card;
  return userDb.getFirstAsync<SrsCardRow>(
    `${SRS_CARD_SELECT} FROM srs_cards
     WHERE list_id = ? AND entry_id = ? AND kanji_literal IS ? AND deleted_at IS NULL
     ORDER BY state = 0 AND simple_stage IS NULL, updated_at DESC, id LIMIT 1`,
    [card.listId, card.entryId, card.kanjiLiteral],
  );
}

/** Words a session of this mode would show as new, with or without a card yet. */
export async function countNewWords(
  userDb: WrappedUserDb,
  listId: string,
  mode: "srs" | "simple_srs" = "srs",
): Promise<number> {
  const isBegun = mode === "srs" ? "state != 0" : "simple_stage IS NOT NULL";
  const words = (await isLessonUnderWay(userDb, listId)) ? "srs_cards" : "list_entries";
  const row = await userDb.getFirstAsync<{ count: number }>(
    `SELECT COUNT(*) AS count FROM (
       SELECT entry_id, COALESCE(kanji_literal, '') FROM ${words}
       WHERE list_id = ? AND deleted_at IS NULL
       EXCEPT
       SELECT entry_id, COALESCE(kanji_literal, '') FROM srs_cards
       WHERE list_id = ? AND deleted_at IS NULL AND ${isBegun})`,
    [listId, listId],
  );
  return row?.count ?? 0;
}
