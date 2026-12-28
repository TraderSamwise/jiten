/**
 * Practice sessions have no deleted state, so a cleared history is told by a date that the
 * server keeps: sessions that ended until then are gone. See "Cleared practice history" in
 * docs/ARCHITECTURE.md.
 */
import type { Client } from "@libsql/client/web";
import {
  CLOUD_APPEND_TABLES,
  SESSIONS_CLEARED_HERE_KEY,
  SESSIONS_RESTORED_HERE_KEY,
} from "./sync-helpers";
import { EPOCH, getSyncMeta, LAST_PUSHED_AT_KEY, shifted, writeForSure } from "./sync-local";
import type { WrappedUserDb } from "./user-db";

/** On the server the date itself, and on a device the one it has last carried out. */
export const SESSIONS_CLEARED_UNTIL_KEY = "sessions_cleared_until";

const SESSIONS = CLOUD_APPEND_TABLES.find((table) => table.name === "practice_sessions")!;
const ENDED_UNTIL = `${SESSIONS.timestampCol} <= ?`;

const UNIX_EPOCH_IN_DAYS = 2440587.5;
const READ_SERVER = `SELECT
  (SELECT value FROM sync_meta WHERE key = 'push_version') AS version,
  (SELECT value FROM sync_meta WHERE key = '${SESSIONS_CLEARED_UNTIL_KEY}') AS cleared,
  (julianday('now') - ${UNIX_EPOCH_IN_DAYS}) * 86400000 AS now`;

export interface ServerState {
  /** Raised with every push that changed something. */
  version: number;
  /** Sessions that ended until then are not to be taken from the server. */
  clearedUntil: string;
  /** Sessions the server once had and lost are to be sent to it again. */
  isRestored: boolean;
}

/**
 * Read the server's version, and settle with it what was cleared here or elsewhere. A clock
 * that is wrong only ever moves a date back: rather keep an old session than lose a new one.
 */
export async function settleClearedHistory(db: WrappedUserDb, turso: Client): Promise<ServerState> {
  const asked = Date.now();
  const row = (await turso.execute(READ_SERVER)).rows[0];
  const slowBy = Math.max(0, Math.round(Number(row.now)) - asked);
  const fastBy = Math.max(0, Date.now() - Math.round(Number(row.now)));
  const version = Number(row.version ?? 0);
  let until = row.cleared == null ? null : String(row.cleared);

  const clearedHere = await getSyncMeta(db, SESSIONS_CLEARED_HERE_KEY);
  if (clearedHere) {
    const today = new Date().toISOString();
    const cleared = shifted(clearedHere < today ? clearedHere : today, -fastBy);
    await turso.batch(
      [
        {
          sql: `INSERT INTO sync_meta (key, value) VALUES (?, ?)
                ON CONFLICT(key) DO UPDATE SET value = MAX(value, excluded.value)`,
          args: [SESSIONS_CLEARED_UNTIL_KEY, cleared],
        },
        { sql: `DELETE FROM ${SESSIONS.name} WHERE ${ENDED_UNTIL}`, args: [cleared] },
      ],
      "write",
    );
    if (!until || until < cleared) until = cleared;
  }

  const restoredHere = await getSyncMeta(db, SESSIONS_RESTORED_HERE_KEY);
  const isNews = until !== null && until !== (await getSyncMeta(db, SESSIONS_CLEARED_UNTIL_KEY));
  if (!clearedHere && !restoredHere && !isNews)
    return { version, clearedUntil: until ?? EPOCH, isRestored: false };

  const untilHere = until && shifted(until, -slowBy);
  const isRestored = !!untilHere && (await isAddedSince(db, restoredHere, untilHere));
  if (isRestored) {
    await turso.execute({
      sql: "DELETE FROM sync_meta WHERE key = ? AND value = ?",
      args: [SESSIONS_CLEARED_UNTIL_KEY, until],
    });
    until = null;
  }
  await writeForSure(db, async (tx) => {
    if (until && isNews) {
      await tx.runAsync(`DELETE FROM ${SESSIONS.name} WHERE ${ENDED_UNTIL}`, [untilHere]);
      await tx.runAsync("INSERT OR REPLACE INTO sync_meta (key, value) VALUES (?, ?)", [
        SESSIONS_CLEARED_UNTIL_KEY,
        until,
      ]);
    }
    // Unless the user did it once more meanwhile.
    await tx.runAsync(
      "DELETE FROM sync_meta WHERE (key = ? AND value = ?) OR (key = ? AND value = ?)",
      [SESSIONS_CLEARED_HERE_KEY, clearedHere, SESSIONS_RESTORED_HERE_KEY, restoredHere],
    );
  });
  return { version, clearedUntil: until ?? EPOCH, isRestored };
}

/**
 * Whether sessions from before `until` were put here after that date: by restoring a backup,
 * or as those of a device that now syncs for the first time. The user wants to have them.
 */
async function isAddedSince(
  db: WrappedUserDb,
  restoredAt: string | null,
  until: string,
): Promise<boolean> {
  const isFirstSync = (await getSyncMeta(db, LAST_PUSHED_AT_KEY)) === null;
  if (!isFirstSync && !(restoredAt && restoredAt > until)) return false;
  return !!(await db.getFirstAsync(`SELECT 1 FROM ${SESSIONS.name} WHERE ${ENDED_UNTIL} LIMIT 1`, [
    until,
  ]));
}
