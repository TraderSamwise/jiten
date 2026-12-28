/**
 * Practice sessions have no deleted state, so a cleared history is told by a date that the
 * server keeps: sessions that ended until then are gone. See "Cleared practice history" in
 * docs/ARCHITECTURE.md.
 */
import type { Client, InStatement } from "@libsql/client/web";
import {
  CLOUD_APPEND_TABLES,
  SESSIONS_ADDED_HERE_KEY,
  SESSIONS_CLEARED_HERE_KEY,
} from "./sync-helpers";
import {
  COMPARED_VERSION_KEY,
  EPOCH,
  getSyncMeta,
  placeholdersFor,
  setSyncMeta,
  shifted,
  writeForSure,
} from "./sync-local";
import type { WrappedUserDb } from "./user-db";

/** On the server the date itself, and on a device the one it has last carried out. */
export const SESSIONS_CLEARED_UNTIL_KEY = "sessions_cleared_until";
/** On the server: when a device last brought in sessions from elsewhere. */
const SESSIONS_ADDED_AT_KEY = "sessions_added_at";

const { name: SESSIONS, timestampCol: ENDED_AT } = CLOUD_APPEND_TABLES.find(
  (table) => table.name === "practice_sessions",
)!;

/** Starts the id of a session put back after a clearing. The date up to which it is spared follows. */
const SPARED = "spared:";
const isSpared = `id LIKE '${SPARED}%'`;
const sparedUntil = `CASE WHEN ${isSpared} THEN substr(id, ${SPARED.length + 1}, ${EPOCH.length}) ELSE '' END`;
const ownId = `CASE WHEN ${isSpared} THEN substr(id, ${SPARED.length + EPOCH.length + 2}) ELSE id END`;

/** SQL for a session that a clearing dated `?` does away with. */
export const IS_CLEARED = `MAX(${ENDED_AT}, ${sparedUntil}) <= ?`;

/** Past this an answer says too little about the clocks. A phone can sleep while it is on its way. */
const SLOW_ANSWER_MS = 5000;
const MAX_ASKED = 3;
const IDS_AT_ONCE = 500;

const UNIX_EPOCH_IN_DAYS = 2440587.5;
const valueOf = (key: string) => `(SELECT value FROM sync_meta WHERE key = '${key}')`;
const READ_SERVER = `SELECT ${valueOf("push_version")} AS version,
  ${valueOf(SESSIONS_CLEARED_UNTIL_KEY)} AS cleared, ${valueOf(SESSIONS_ADDED_AT_KEY)} AS added,
  (julianday('now') - ${UNIX_EPOCH_IN_DAYS}) * 86400000 AS now`;

const raiseTo = (key: string, at: string): InStatement => ({
  sql: `INSERT INTO sync_meta (key, value) VALUES (?, ?)
        ON CONFLICT(key) DO UPDATE SET value = MAX(value, excluded.value)`,
  args: [key, at],
});

async function askServer(turso: Client) {
  const askedAt = Date.now();
  const row = (await turso.execute(READ_SERVER)).rows[0];
  const answeredAt = Date.now();
  const serverTime = Math.round(Number(row.now));
  return {
    version: Number(row.version ?? 0),
    until: row.cleared == null ? null : String(row.cleared),
    addedAt: row.added == null ? "" : String(row.added),
    took: answeredAt - askedAt,
    /** How far this device's clock may be behind the server's, and ahead of it. */
    slowBy: Math.max(0, serverTime - askedAt),
    fastBy: Math.max(0, answeredAt - serverTime),
  };
}

/** Sessions brought in from elsewhere, and when. */
interface Added {
  at: string;
  ids: string[];
}

/** Note sessions that an earlier clearing, also one not heard of yet, must not do away with. */
export async function noteSessionsAdded(db: WrappedUserDb, at: string, ids: string[]) {
  if (ids.length === 0) return;
  const noted = await getSyncMeta(db, SESSIONS_ADDED_HERE_KEY);
  const before: string[] = noted ? (JSON.parse(noted) as Added).ids : [];
  const added: Added = { at, ids: [...new Set([...before, ...ids])] };
  await setSyncMeta(db, SESSIONS_ADDED_HERE_KEY, JSON.stringify(added));
}

/** The sessions a device already has when it gets its first owner. */
export async function noteOwnSessions(db: WrappedUserDb) {
  const rows = await db.getAllAsync<{ id: string }>(`SELECT id FROM ${SESSIONS}`);
  const ids = rows.map((row) => row.id);
  await noteSessionsAdded(db, new Date().toISOString(), ids);
}

/**
 * Read the server's version, and settle with it what was cleared or brought in here or
 * elsewhere. What a clock leaves open is decided for keeping a session.
 */
export async function settleClearedHistory(
  db: WrappedUserDb,
  turso: Client,
): Promise<{ version: number; clearedUntil: string }> {
  const clearedHere = await getSyncMeta(db, SESSIONS_CLEARED_HERE_KEY);
  const addedHere = await getSyncMeta(db, SESSIONS_ADDED_HERE_KEY);
  const carriedOut = await getSyncMeta(db, SESSIONS_CLEARED_UNTIL_KEY);

  let server = await askServer(turso);
  const isSettled = () =>
    !clearedHere && !addedHere && (!server.until || server.until === carriedOut);
  for (let n = 1; n < MAX_ASKED && server.took > SLOW_ANSWER_MS && !isSettled(); n++)
    server = await askServer(turso);
  const { version, addedAt, slowBy, fastBy } = server;
  let { until } = server;
  if (isSettled()) return { version, clearedUntil: until ?? EPOCH };
  const byServerClock = (at: string) => shifted(at, slowBy - fastBy);

  if (clearedHere && byServerClock(clearedHere) <= addedAt) {
    // Another device has put a history back since. This one takes it again.
    await db.runAsync("DELETE FROM sync_meta WHERE key = ?", [COMPARED_VERSION_KEY]);
  } else if (clearedHere) {
    const now = new Date().toISOString();
    const at = shifted(clearedHere < now ? clearedHere : now, -fastBy);
    const forget = { sql: `DELETE FROM ${SESSIONS} WHERE ${IS_CLEARED}`, args: [at] };
    await turso.batch([raiseTo(SESSIONS_CLEARED_UNTIL_KEY, at), forget], "write");
    if (!until || until < at) until = at;
  }

  const added: Added | null = addedHere ? JSON.parse(addedHere) : null;
  if (added) await turso.execute(raiseTo(SESSIONS_ADDED_AT_KEY, byServerClock(added.at)));

  await writeForSure(db, async (tx) => {
    if (added && until && byServerClock(added.at) > until) await spare(tx, added.ids, until);
    if (until && until !== carriedOut) {
      await tx.runAsync(`DELETE FROM ${SESSIONS} WHERE ${IS_CLEARED}`, [shifted(until, -slowBy)]);
      await setSyncMeta(tx, SESSIONS_CLEARED_UNTIL_KEY, until);
    }
    // Unless there is a new one meanwhile.
    for (const [key, value] of [
      [SESSIONS_CLEARED_HERE_KEY, clearedHere],
      [SESSIONS_ADDED_HERE_KEY, addedHere],
    ])
      await tx.runAsync("DELETE FROM sync_meta WHERE key = ? AND value = ?", [key, value]);
  });
  return { version, clearedUntil: until ?? EPOCH };
}

/**
 * Give those of `ids` that are cleared an id that says they are not. It depends only on the
 * session and the clearing, so two devices that put the same one back agree.
 */
async function spare(tx: WrappedUserDb, ids: string[], until: string) {
  const start = `${SPARED}${shifted(until, 1)}:`;
  for (let i = 0; i < ids.length; i += IDS_AT_ONCE) {
    const chunk = ids.slice(i, i + IDS_AT_ONCE);
    const which = `WHERE id IN (${placeholdersFor(chunk)}) AND ${IS_CLEARED}`;
    await tx.runAsync(`UPDATE OR IGNORE ${SESSIONS} SET id = ? || ${ownId} ${which}`, [
      start,
      ...chunk,
      until,
    ]);
    // Those that were already here under the new id.
    await tx.runAsync(`DELETE FROM ${SESSIONS} ${which}`, [...chunk, until]);
  }
}
