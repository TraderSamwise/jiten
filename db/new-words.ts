/**
 * How many new words an FSRS list has left for a study day. See "New words a day" in
 * docs/ARCHITECTURE.md.
 */
import type { WrappedUserDb } from "./user-db";
import { countNewWords } from "./missing-cards";
import { getDayStartISO, getLogicalToday } from "@/lib/day-boundary";
import { isEphemeralListId } from "@/lib/smart-review";
import { resolveNewPerSession } from "@/stores/simple-srs";

/** `app_flags` key: what was added to the limits of lists for a day, on this device only. */
const EXTRA_KEY = "extra_new_words";

interface Extra {
  day: string;
  lists: Record<string, number>;
}

async function readExtra(userDb: WrappedUserDb, day: string): Promise<Extra> {
  const row = await userDb.getFirstAsync<{ value: string }>(
    "SELECT value FROM app_flags WHERE key = ?",
    [EXTRA_KEY],
  );
  const extra: Extra | null = row ? JSON.parse(row.value) : null;
  return extra?.day === day ? extra : { day, lists: {} };
}

/**
 * Words of a list that had their first answer in this study day, on any device. Reviews stay on
 * their device, so of a word begun on another one only the card tells: no day has passed between
 * its last two answers and it was never forgotten. That is also so of a card left overnight in
 * its step and answered twice today, unless a review here says that it is older. What was failed
 * in simple SRS counts as forgotten too, so of a card with a stage there it says nothing.
 */
async function countBegun(userDb: WrappedUserDb, listId: string, since: string): Promise<number> {
  const row = await userDb.getFirstAsync<{ count: number }>(
    `SELECT COUNT(DISTINCT entry_id || '/' || COALESCE(kanji_literal, '')) AS count
     FROM srs_cards card
     WHERE list_id = ? AND state != 0 AND last_review >= ? AND (
       EXISTS (SELECT 1 FROM review_logs
               WHERE card_id = card.id AND state = 0 AND reviewed_at >= ?)
       OR (elapsed_days = 0 AND (lapses = 0 OR simple_stage IS NOT NULL) AND NOT EXISTS (
             SELECT 1 FROM review_logs WHERE card_id = card.id AND reviewed_at < ?)))`,
    [listId, since, since, since],
  );
  return row?.count ?? 0;
}

async function readLimit(userDb: WrappedUserDb, listId: string, resetHour: number) {
  const day = getLogicalToday(resetHour);
  const list = await userDb.getFirstAsync<{ new_per_session: number | null }>(
    "SELECT new_per_session FROM lists WHERE id = ?",
    [listId],
  );
  const perDay = resolveNewPerSession(list?.new_per_session);
  const extra = await readExtra(userDb, day);
  const begun = await countBegun(userDb, listId, getDayStartISO(day, resetHour));
  return { perDay, extra, begun };
}

/** The new words a list may still begin today. Flagged words and Smart Review have no limit. */
export async function readNewWordsLeft(
  userDb: WrappedUserDb,
  listId: string,
  resetHour: number,
): Promise<{ left: number; perDay: number }> {
  const { perDay, extra, begun } = await readLimit(userDb, listId, resetHour);
  if (isEphemeralListId(listId)) return { left: Infinity, perDay };
  return { left: Math.max(0, perDay + (extra.lists[listId] ?? 0) - begun), perDay };
}

/** The words a list has yet to begin, and how many of them a session would ask today. */
export async function countNewWordsToday(
  userDb: WrappedUserDb,
  listId: string,
  resetHour: number,
): Promise<{ unseen: number; left: number; perDay: number }> {
  const unseen = await countNewWords(userDb, listId);
  const { left, perDay } = await readNewWordsLeft(userDb, listId, resetHour);
  return { unseen, left: Math.min(unseen, left), perDay };
}

/** Lets a list begin so many more words today, or as many as a new day has if one began since. */
export async function allowMoreNewWords(
  userDb: WrappedUserDb,
  listId: string,
  resetHour: number,
  count: number,
): Promise<void> {
  const { perDay, extra, begun } = await readLimit(userDb, listId, resetHour);
  extra.lists[listId] = Math.max(extra.lists[listId] ?? 0, begun + count - perDay);
  await userDb.runAsync("INSERT OR REPLACE INTO app_flags (key, value) VALUES (?, ?)", [
    EXTRA_KEY,
    JSON.stringify(extra),
  ]);
}
