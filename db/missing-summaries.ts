/**
 * Summaries of sessions that have none: the app was ended in the midst of one, or it was one of the
 * course's drills. Other devices have only the summary to know of it.
 */
import { daysOfSession, ANSWER_MS, IS_HELPED, MADE } from "@/lib/session-days";
import { SESSIONS_CLEARED_UNTIL_KEY, SESSIONS_MADE_HERE_KEY } from "./sync-helpers";
import { getSyncMeta, setSyncMeta, writeForSure } from "./sync-local";
import type { WrappedUserDb } from "./user-db";

/** In `app_flags`: the date of the newest answer when this was last done. */
export const SUMMARIES_MADE_KEY = "summaries_made_until";

const ISO = "'%Y-%m-%dT%H:%M:%fZ'";

/** When the last answer was that a summary knows of, in seconds. */
const LAST_KNOWN = "(SELECT MAX(json_extract(value, '$[2]')) FROM json_each(summary.days))";

/**
 * At each start, when no session is going on. One can go on all the same, as in another window of
 * the browser. Then its own summary replaces this at its end (`isReplaced()`), or, if the app is
 * ended once more, the one that the next start makes. So the id has the time of the last answer.
 *
 * None for a session that ended before the history was cleared: the answers of it that are still
 * here are this device's own, and the clearing did away with the rest.
 */
export async function makeMissingSummaries(db: WrappedUserDb): Promise<void> {
  // An answer from a clock that was ahead has its turn when its date has come.
  const { newest, since } = (await db.getFirstAsync<{ newest: string | null; since: string }>(
    `SELECT (SELECT MAX(reviewed_at) FROM practice_events WHERE reviewed_at <= ?) AS newest,
       COALESCE((SELECT value FROM app_flags WHERE key = ?), '') AS since`,
    [new Date().toISOString(), SUMMARIES_MADE_KEY],
  ))!;
  if (!newest || newest <= since) return;
  const clearedUntil = (await getSyncMeta(db, SESSIONS_CLEARED_UNTIL_KEY)) ?? "";
  const lacking = await db.getAllAsync<{ id: string }>(
    // The "+" has SQLite go by date, as there are few answers since the last start.
    `SELECT id FROM (
       SELECT +session_id AS id, CAST(strftime('%s', MAX(reviewed_at)) AS INTEGER) AS last
       FROM practice_events WHERE reviewed_at BETWEEN ? AND ? GROUP BY 1) given
     WHERE id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM practice_sessions summary
       WHERE summary.session_id = given.id AND (summary.days IS NULL OR ${LAST_KNOWN} >= last))`,
    [since, newest],
  );
  await writeForSure(db, async (tx) => {
    if (lacking.length > 0) {
      // Dated as a game is: the sync goes by when it ended, which is the start and the time of practice.
      const sessions = JSON.stringify(lacking.map(({ id }) => id));
      await tx.runAsync(
        `INSERT OR IGNORE INTO practice_sessions
           (id, session_id, list_id, practice_mode, started_at, duration_ms, total_items,
            correct_count, days)
         SELECT '${MADE}' || strftime('%s', MAX(reviewed_at)) || ':' || session_id, session_id,
           CASE WHEN COUNT(DISTINCT COALESCE(list_id, '')) = 1 THEN MAX(list_id) END,
           (SELECT practice_mode FROM practice_events most WHERE most.session_id = given.session_id
            GROUP BY practice_mode ORDER BY COUNT(*) DESC, practice_mode LIMIT 1),
           strftime(${ISO}, MAX(reviewed_at), '-' || (COALESCE(SUM(${ANSWER_MS}), 0) / 1000.0) || ' seconds'),
           COALESCE(SUM(${ANSWER_MS}), 0), SUM(NOT ${IS_HELPED}), SUM(correct AND NOT ${IS_HELPED}),
           ${daysOfSession("given.session_id")}
         FROM practice_events given
         WHERE session_id IN (SELECT value FROM json_each(?)) AND JULIANDAY(reviewed_at) IS NOT NULL
         GROUP BY session_id HAVING MAX(reviewed_at) > ?`,
        [sessions, clearedUntil],
      );
      const made = await tx.getAllAsync<{ id: string }>(
        `SELECT id FROM practice_sessions
         WHERE session_id IN (SELECT value FROM json_each(?)) AND id LIKE '${MADE}%'`,
        [sessions],
      );
      await noteMade(
        tx,
        made.map(({ id }) => id),
      );
    }
    await tx.runAsync("INSERT OR REPLACE INTO app_flags (key, value) VALUES (?, ?)", [
      SUMMARIES_MADE_KEY,
      newest,
    ]);
  });
}

/** For the next sync, which finds sessions by when they ended, and these may be old. */
async function noteMade(db: WrappedUserDb, ids: string[]) {
  if (ids.length === 0) return;
  const before = await getSyncMeta(db, SESSIONS_MADE_HERE_KEY);
  const all = new Set([...(before ? (JSON.parse(before) as string[]) : []), ...ids]);
  await setSyncMeta(db, SESSIONS_MADE_HERE_KEY, JSON.stringify([...all]));
}
