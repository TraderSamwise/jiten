import type { WrappedUserDb } from "@/db/user-db";
import type { WordList } from "@/db/types";
import type { MarkEntry } from "./review-marks";
import { isFeatureOn } from "@/stores/flags";
import { getDayStartISO, getLogicalToday, shiftDay } from "./day-boundary";
import { isCourseList, SMART_PREFIX, smartListIdFor } from "./list-scope";
import { answersWith } from "./practice-stats";

export const MARKED_PREFIX = "_marked_";

// 7-day half-life for time-decay of flag/fail events. Flagged-today events
// dominate; week-old events contribute half; older still drops off fast.
export const PRIORITY_HALF_LIFE_DAYS = 7;

// Base epoch for synthesised list_entries.added_at / srs_cards.created_at
// timestamps. Picking 2000-01-01 puts all priority-ordered rows safely before
// any "real" timestamps the user could observe, and gives 68 years of 1-second
// rank slots before overflowing into the present.
const PRIORITY_BASE_ISO = "2000-01-01T00:00:00.000Z";
const PRIORITY_BASE_MS = Date.parse(PRIORITY_BASE_ISO);

export function sourceListIdFromSmart(smartListId: string): string | null {
  return smartListId.startsWith(SMART_PREFIX) ? smartListId.slice(SMART_PREFIX.length) : null;
}

export function isSmartListId(id: string | null | undefined): boolean {
  return !!id && id.startsWith(SMART_PREFIX);
}

export function isMarkedListId(id: string | null | undefined): boolean {
  return !!id && id.startsWith(MARKED_PREFIX);
}

export function isEphemeralListId(id: string | null | undefined): boolean {
  return isSmartListId(id) || isMarkedListId(id);
}

type FlaggedWord = Pick<MarkEntry, "entryId" | "kanjiLiteral">;
const flagKey = (word: FlaggedWord) => word.kanjiLiteral ?? String(word.entryId);

/**
 * Where the answer to each word is to be stored: the description of a `_marked_` list, which is
 * never shown. Hard can also flag a word in a temporary list, and only a `_smart_` one tells
 * where the word is from. While the course is off none is stored in its lists, whose answers
 * count nowhere then.
 */
export function describeFlags(marks: MarkEntry[]): string {
  const hasRtk = isFeatureOn("rtk");
  const storedIn = ({ listId }: MarkEntry) =>
    listId && !isMarkedListId(listId) && (hasRtk || !isCourseList(listId))
      ? smartListIdFor(sourceListIdFromSmart(listId) ?? listId)
      : null;
  return JSON.stringify(Object.fromEntries(marks.map((mark) => [flagKey(mark), storedIn(mark)])));
}

/**
 * Where an answer in Marked for Review is stored: with those of the Smart Review of the list
 * the word was flagged in. A session goes there if all its words are from that one list.
 * Null for any other list, or if nobody knows.
 */
export function listFlaggedIn(list: WordList | undefined, word?: FlaggedWord): string | null {
  if (!list?.description || !isMarkedListId(list.id)) return null;
  const storedIn: Record<string, string | null> = JSON.parse(list.description);
  if (word) return storedIn[flagKey(word)] ?? null;
  const all = new Set(Object.values(storedIn));
  return all.size === 1 ? [...all][0] : null;
}

/** Lookback window in logical days; `null` means every retained flag. */
export type SmartReviewWindow = number | null;

function windowStartIso(days: SmartReviewWindow, resetHour: number): string {
  // Sorts before every ISO timestamp, so `marked_at >= ?` keeps every row.
  if (days == null) return "";
  // Inclusive window: "7 days" means today + the previous 6 logical days.
  // Subtracting `days` directly would yield an 8-day span.
  const first = shiftDay(getLogicalToday(resetHour), -Math.max(0, days - 1));
  return getDayStartISO(first, resetHour);
}

function decayWeight(eventIso: string, nowMs: number): number {
  const dt = Math.max(0, nowMs - Date.parse(eventIso));
  const days = dt / 86_400_000;
  return Math.pow(0.5, days / PRIORITY_HALF_LIFE_DAYS);
}

export interface SmartCandidate {
  entryId: number;
  kanjiLiteral: string | null;
  score: number;
  mostRecentMs: number;
}

/**
 * Count distinct cards flagged on `sourceListId` within the last `days` logical
 * days. Cheap probe for the UI to decide whether to surface the CTA.
 */
export async function countMarkedInWindow(
  userDb: WrappedUserDb,
  sourceListId: string,
  days: SmartReviewWindow,
  resetHour: number,
): Promise<number> {
  const start = windowStartIso(days, resetHour);
  const row = await userDb.getFirstAsync<{ n: number }>(
    `SELECT COUNT(DISTINCT entry_id || ':' || COALESCE(kanji_literal, '')) as n
     FROM review_marks
     WHERE list_id = ? AND marked_at >= ?`,
    [sourceListId, start],
  );
  return row?.n ?? 0;
}

/**
 * Rank the cards eligible for a smart-review session of `sourceListId`.
 *
 * Selection: distinct cards flagged on `sourceListId` within the window.
 * Score: time-decayed sum of flag events (within window) + wrong answers
 *   (all-time, on the source list, in its Smart Review or in Marked for Review, in every
 *   mode). Half-life is PRIORITY_HALF_LIFE_DAYS.
 * Sort: score DESC, tie-break by most recent flag DESC.
 *
 * Exported for testability; callers normally use `getOrCreateSmartList`.
 */
export async function rankSmartCandidates(
  userDb: WrappedUserDb,
  sourceListId: string,
  days: SmartReviewWindow,
  resetHour: number,
  nowMs: number = Date.now(),
): Promise<SmartCandidate[]> {
  const startIso = windowStartIso(days, resetHour);

  const flagRows = await userDb.getAllAsync<{
    entry_id: number;
    kanji_literal: string | null;
    marked_at: string;
  }>(
    `SELECT entry_id, kanji_literal, marked_at FROM review_marks
     WHERE list_id = ? AND marked_at >= ?`,
    [sourceListId, startIso],
  );
  if (flagRows.length === 0) return [];

  // Only of flagged cards: a fail does not make a candidate of another.
  const answers = answersWith(
    { list_id: sourceListId },
    {
      sql: `SELECT entry_id, COALESCE(kanji_literal, '') FROM review_marks
            WHERE list_id = ? AND marked_at >= ?`,
      args: [sourceListId, startIso],
    },
  );
  const failRows = await userDb.getAllAsync<{
    entry_id: number;
    kanji_literal: string | null;
    reviewed_at: string;
  }>(
    `SELECT entry_id, kanji_literal, reviewed_at FROM (${answers.sql}) WHERE correct = 0`,
    answers.args,
  );

  type Bucket = {
    entryId: number;
    kanjiLiteral: string | null;
    score: number;
    mostRecentMs: number;
  };
  const map = new Map<string, Bucket>();
  const keyOf = (eid: number, kl: string | null) => `${eid}|${kl ?? ""}`;

  for (const r of flagRows) {
    const k = keyOf(r.entry_id, r.kanji_literal);
    const b = map.get(k) ?? {
      entryId: r.entry_id,
      kanjiLiteral: r.kanji_literal,
      score: 0,
      mostRecentMs: 0,
    };
    b.score += decayWeight(r.marked_at, nowMs);
    const t = Date.parse(r.marked_at);
    if (t > b.mostRecentMs) b.mostRecentMs = t;
    map.set(k, b);
  }

  for (const r of failRows) {
    const b = map.get(keyOf(r.entry_id, r.kanji_literal));
    if (b) b.score += decayWeight(r.reviewed_at, nowMs);
  }

  return [...map.values()].sort((a, b) => b.score - a.score || b.mostRecentMs - a.mostRecentMs);
}

function makeId(prefix: string, entryId: number, kanji: string | null): string {
  return `${prefix}-${entryId}-${kanji ?? ""}-${Math.random().toString(36).slice(2, 8)}`;
}

function priorityTimestamp(rank: number): string {
  return new Date(PRIORITY_BASE_MS + rank * 1000).toISOString();
}

/**
 * Insert a device-local review list that studies like `sourceList`: its card
 * faces, audio, input mode and animations, in `simple_srs` so pass/fail works.
 * Without a source (flags spanning several lists) the defaults apply.
 */
export async function insertEphemeralList(
  userDb: WrappedUserDb,
  id: string,
  name: string,
  sourceList: WordList | undefined,
  now: string,
  description = "",
): Promise<void> {
  await userDb.runAsync(
    `INSERT OR IGNORE INTO lists (
       id, name, description, flashcard_mode,
       front_faces, back_faces, configured,
       study_position, auto_play_audio, confusion_detection,
       voice_mode, typing_mode, mnemonic_cloze,
       disable_flip_animation, disable_swipe_animation,
       is_default, learning_steps, relearning_steps,
       created_at, updated_at
     ) VALUES (?, ?, ?, 'simple_srs', ?, ?, 1, 0, ?, ?, ?, ?, ?, ?, ?, 0, NULL, NULL, ?, ?)`,
    [
      id,
      name,
      description,
      JSON.stringify(sourceList?.frontFaces ?? ["kanji"]),
      JSON.stringify(sourceList?.backFaces ?? ["english"]),
      sourceList?.autoPlayAudio ? 1 : 0,
      sourceList?.confusionDetection === false ? 0 : 1,
      sourceList?.voiceMode ? 1 : 0,
      sourceList?.typingMode ? 1 : 0,
      sourceList?.mnemonicCloze ? 1 : 0,
      sourceList?.disableFlipAnimation ? 1 : 0,
      sourceList?.disableSwipeAnimation ? 1 : 0,
      now,
      now,
    ],
  );
}

/**
 * Create or rebuild the per-source smart-review list.
 *
 * - Creates `_smart_${sourceListId}` if missing, inheriting visual settings
 *   (front/back faces, audio, animations) from the source list but always
 *   using `simple_srs` mode so the pass/fail UX is available.
 * - Every call rebuilds the cards from scratch: each card flagged in the window
 *   enters as new, ordered by {@link rankSmartCandidates}. The source list's own
 *   cards are never touched, and these rows never sync.
 *
 * Returns the smart list id.
 */
export async function getOrCreateSmartList(
  userDb: WrappedUserDb,
  sourceList: WordList,
  days: SmartReviewWindow,
  resetHour: number,
): Promise<string> {
  const smartId = smartListIdFor(sourceList.id);
  const now = new Date().toISOString();

  const existing = await userDb.getFirstAsync<{ id: string }>(`SELECT id FROM lists WHERE id = ?`, [
    smartId,
  ]);

  if (!existing) {
    await insertEphemeralList(
      userDb,
      smartId,
      `Smart Review — ${sourceList.name}`,
      sourceList,
      now,
    );
  } else {
    await userDb.runAsync(`UPDATE lists SET updated_at = ?, deleted_at = NULL WHERE id = ?`, [
      now,
      smartId,
    ]);
  }

  await userDb.runAsync(`DELETE FROM srs_cards WHERE list_id = ?`, [smartId]);
  await userDb.runAsync(`DELETE FROM list_entries WHERE list_id = ?`, [smartId]);

  const ranked = await rankSmartCandidates(userDb, sourceList.id, days, resetHour);

  for (let rank = 0; rank < ranked.length; rank++) {
    const cand = ranked[rank];
    // created_at carries priority: the new-card pool reads ORDER BY created_at.
    const ts = priorityTimestamp(rank);
    await userDb.runAsync(
      `INSERT OR IGNORE INTO list_entries (id, list_id, entry_id, kanji_literal, added_at, position, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        makeId(smartId, cand.entryId, cand.kanjiLiteral),
        smartId,
        cand.entryId,
        cand.kanjiLiteral,
        ts,
        rank,
        now,
      ],
    );
    await userDb.runAsync(
      `INSERT OR IGNORE INTO srs_cards (
         id, entry_id, kanji_literal, list_id,
         due, stability, difficulty, elapsed_days, scheduled_days,
         reps, lapses, state, front_mode, back_mode,
         created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, 0, 0, 0, 0, 0, 0, 0, 'kanji', 'english', ?, ?)`,
      [
        makeId(`${smartId}-srs`, cand.entryId, cand.kanjiLiteral),
        cand.entryId,
        cand.kanjiLiteral,
        smartId,
        ts,
        ts,
        now,
      ],
    );
  }

  return smartId;
}

/**
 * Drop stale (`updated_at < now - idleDays`) and orphaned (source list missing)
 * `_smart_%` lists, along with their srs_cards and list_entries.
 *
 * Order matters: srs_cards.list_id is `ON DELETE SET NULL`, so we delete the
 * cards *before* their parent smart list. Otherwise the FK trigger nulls the
 * link and we can't reach the rows afterward.
 */
export async function cleanupOrphanedSmartLists(
  userDb: WrappedUserDb,
  idleDays: number = 30,
): Promise<void> {
  const targets = `
    SELECT id FROM lists
    WHERE id LIKE '\\_smart\\_%' ESCAPE '\\'
      AND (
        updated_at < datetime('now', '-' || ? || ' days')
        OR substr(id, ?) NOT IN (SELECT id FROM lists)
      )
  `;
  const args = [idleDays, SMART_PREFIX.length + 1];

  await userDb.runAsync(`DELETE FROM srs_cards WHERE list_id IN (${targets})`, args);
  await userDb.runAsync(`DELETE FROM list_entries WHERE list_id IN (${targets})`, args);
  await userDb.runAsync(`DELETE FROM lists WHERE id IN (${targets})`, args);

  // Belt-and-braces: drop orphans left by an earlier code path that deleted a
  // smart list without cascading. srs_cards.list_id SET NULL hides the
  // link once the parent is gone, so we can only catch rows whose list_id
  // still references a missing _smart_ id (e.g. deletes from list_entries).
  await userDb.runAsync(
    `DELETE FROM list_entries
     WHERE list_id LIKE '\\_smart\\_%' ESCAPE '\\'
       AND list_id NOT IN (SELECT id FROM lists)`,
  );
}
