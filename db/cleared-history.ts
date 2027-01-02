/**
 * Practice sessions have no deleted state, so a cleared history is told by a date that the
 * server keeps: sessions that ended until then are gone. See "Cleared practice history" in
 * docs/ARCHITECTURE.md.
 */
import type { Client, InStatement } from "@libsql/client/web";
import { TAG_OF } from "./changed-rows";
import { isStorageFullError } from "./db-errors";
import { receiptKey, type Sent } from "./receipts";
import {
  CLOUD_APPEND_TABLES,
  SESSIONS_ADDED_HERE_KEY,
  SESSIONS_CLEARED_HERE_KEY,
  SESSIONS_CLEARED_UNTIL_KEY,
} from "./sync-helpers";
import {
  COMPARED_AT_KEY,
  COMPARED_VERSION_KEY,
  EPOCH,
  getSyncMeta,
  NotStoredError,
  placeholdersFor,
  setSyncMeta,
  shifted,
  writeForSure,
} from "./sync-local";
import type { WrappedUserDb } from "./user-db";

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
/**
 * `mark` is the key under which the device that asks has its pushes counted, and `known` a version
 * whose note it knows.
 */
const readServer = (mark = "", known = 0): InStatement => ({
  sql: `SELECT ${valueOf("push_version")} AS version,
  (SELECT value FROM sync_meta WHERE key = ?) AS pushes,
  (SELECT value FROM sync_meta WHERE key = ?) AS taken, ${TAG_OF} AS tag,
  ${valueOf(SESSIONS_CLEARED_UNTIL_KEY)} AS cleared, ${valueOf(SESSIONS_ADDED_AT_KEY)} AS added,
  (julianday('now') - ${UNIX_EPOCH_IN_DAYS}) * 86400000 AS now`,
  args: [mark, receiptKey(mark), known],
});

const KEEP_LATER = "ON CONFLICT(key) DO UPDATE SET value = MAX(value, excluded.value)";
const raiseTo = (key: string, at: string): InStatement => ({
  sql: `INSERT INTO sync_meta (key, value) VALUES (?, ?) ${KEEP_LATER}`,
  args: [key, at],
});

export interface ServerState {
  /** Raised with every push that changed something. */
  version: number;
  /** How many pushes of this device it has counted, or null if it does not know it. */
  pushes: number | null;
  /** What it took of the last of them, if its answer matters. */
  taken: Sent[];
  /** Of the note of the version that was asked for. */
  tag: string | null;
  /** The date until which the practice history is cleared. */
  until: string | null;
  /** How long the answer took. */
  took: number;
  /** How far this device's clock may be behind the server's, and ahead of it. */
  slowBy: number;
  fastBy: number;
}

/** With `surely` it asks as for a change: the host may have copies to read from, which lag behind. */
export async function askServer(
  turso: Client,
  mark?: string,
  surely = false,
  known?: number,
): Promise<ServerState> {
  const askedAt = Date.now();
  const query = readServer(mark, known);
  const answer = surely ? (await turso.batch([query], "write"))[0] : await turso.execute(query);
  const [row] = answer.rows;
  const answeredAt = Date.now();
  const serverTime = Math.round(Number(row.now));
  return {
    version: Number(row.version ?? 0),
    pushes: row.pushes == null ? null : Number(row.pushes),
    taken: JSON.parse(String(row.taken ?? "[]")) as Sent[],
    tag: row.tag == null ? null : String(row.tag),
    until: row.cleared == null ? null : String(row.cleared),
    took: answeredAt - askedAt,
    slowBy: Math.max(0, serverTime - askedAt),
    fastBy: Math.max(0, answeredAt - serverTime),
  };
}

/** The id a session had before it was put back. */
export const ownSessionId = (id: string) =>
  id.startsWith(SPARED) ? id.slice(SPARED.length + EPOCH.length + 1) : id;

/** Sessions brought in from elsewhere, by their own ids, and when. */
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
  // Some may have been put back here before.
  await db.runAsync(
    `DELETE FROM ${SESSIONS} WHERE id IN (SELECT ${ownId} FROM ${SESSIONS} WHERE ${isSpared})`,
  );
}

/** The sessions a device has when its data gets an owner. */
export async function noteOwnSessions(db: WrappedUserDb) {
  // One put back after a clearing goes by its own id again, as it does on a device that knew
  // nothing of that. If the account has cleared it too, both give it the same new one.
  await db.runAsync(`UPDATE OR REPLACE ${SESSIONS} SET id = ${ownId} WHERE ${isSpared}`);
  const rows = await db.getAllAsync<{ id: string }>(`SELECT id FROM ${SESSIONS}`);
  const ids = rows.map((row) => row.id);
  await noteSessionsAdded(db, new Date().toISOString(), ids);
}

export interface ClearedHistory {
  /** The server's version, raised with every push that changed something. */
  version: number;
  /** The date until which the practice history is cleared. */
  clearedUntil: string;
  /** The server may lack sessions that it is known to have had. */
  hasAdded: boolean;
  /**
   * Why the server did not take what is noted here, which stays noted. The sync can go on to
   * fetch, but not to send: sessions brought in may still have an id that is cleared.
   */
  unsent?: { reason: unknown };
}

/**
 * Settle with the server, which has just said `server` of itself, what was cleared or brought in
 * here or elsewhere. What a clock leaves open is decided for keeping a session.
 */
export async function settleClearedHistory(
  db: WrappedUserDb,
  turso: Client,
  server: ServerState,
): Promise<ClearedHistory> {
  const clearedHere = await getSyncMeta(db, SESSIONS_CLEARED_HERE_KEY);
  const addedHere = await getSyncMeta(db, SESSIONS_ADDED_HERE_KEY);
  const carriedOut = await getSyncMeta(db, SESSIONS_CLEARED_UNTIL_KEY);
  const added: Added | null = addedHere ? JSON.parse(addedHere) : null;

  const isSettled = () => !clearedHere && !added && (!server.until || server.until === carriedOut);
  for (let n = 1; n < MAX_ASKED && server.took > SLOW_ANSWER_MS && !isSettled(); n++)
    server = await askServer(turso);
  const { version, slowBy, fastBy } = server;
  let { until } = server;
  if (isSettled()) return { version, clearedUntil: until ?? EPOCH, hasAdded: false };

  const now = new Date().toISOString();
  /** None is later than now, or it would outdo whatever comes until then. */
  const byServerClock = (at: string) => shifted(at < now ? at : now, slowBy - fastBy);

  let isDropped = false;
  if (clearedHere || added) {
    const at = clearedHere && shifted(clearedHere < now ? clearedHere : now, -fastBy);
    const clearing = at ? sendClearing(at, byServerClock(clearedHere)) : [];
    const adding = added ? [raiseTo(SESSIONS_ADDED_AT_KEY, byServerClock(added.at))] : [];
    // In one batch, as another device may be doing the same.
    const batch = [readServer(), ...clearing, ...adding, readServer()];
    let results;
    try {
      results = await turso.batch(batch, "write");
    } catch (reason) {
      const clearedUntil = [at ?? EPOCH, until ?? EPOCH].sort()[1];
      return { version, clearedUntil, hasAdded: false, unsent: { reason } };
    }
    const [before, after] = [results[0].rows[0], results[results.length - 1].rows[0]];
    until = after.cleared == null ? null : String(after.cleared);
    // Another device has brought a history in since.
    isDropped = !!clearedHere && byServerClock(clearedHere) <= String(before.added ?? "");
  }

  const settled = writeForSure(db, async (tx) => {
    if (added && until && byServerClock(added.at) > until) await spare(tx, added.ids, until);
    if (until && until !== carriedOut) {
      await tx.runAsync(`DELETE FROM ${SESSIONS} WHERE ${IS_CLEARED}`, [shifted(until, -slowBy)]);
      await setSyncMeta(tx, SESSIONS_CLEARED_UNTIL_KEY, until);
    }
    // This device takes that history too, and not by what a sync that failed had found before.
    if (isDropped)
      await tx.runAsync("DELETE FROM sync_meta WHERE key IN (?, ?)", [
        COMPARED_VERSION_KEY,
        COMPARED_AT_KEY,
      ]);
    // Unless there is a new one meanwhile.
    for (const [key, value] of [
      [SESSIONS_CLEARED_HERE_KEY, clearedHere],
      [SESSIONS_ADDED_HERE_KEY, addedHere],
    ])
      await tx.runAsync("DELETE FROM sync_meta WHERE key = ? AND value = ?", [key, value]);
  });
  await settled.catch((err) => {
    // A device without room can still send, and does this later. But not what it brings in,
    // which would go under an id that is cleared.
    if (added || !(isStorageFullError(err) || err instanceof NotStoredError)) throw err;
  });
  return { version, clearedUntil: until ?? EPOCH, hasAdded: !!added };
}

/** Clear the server's history until `at`, unless one was brought in after `madeAt`. */
export function sendClearing(at: string, madeAt: string): InStatement[] {
  const isLast = `NOT EXISTS (SELECT 1 FROM sync_meta WHERE key = '${SESSIONS_ADDED_AT_KEY}' AND value >= ?)`;
  return [
    {
      sql: `INSERT INTO sync_meta (key, value) SELECT ?, ? WHERE ${isLast} ${KEEP_LATER}`,
      args: [SESSIONS_CLEARED_UNTIL_KEY, at, madeAt],
    },
    { sql: `DELETE FROM ${SESSIONS} WHERE ${IS_CLEARED} AND ${isLast}`, args: [at, madeAt] },
  ];
}

/**
 * Give those of `ids` that are cleared an id that says they are not. It depends only on the
 * session and the clearing, so two devices that put the same one back agree.
 */
async function spare(tx: WrappedUserDb, ids: string[], until: string) {
  const start = `${SPARED}${shifted(until, 1)}:`;
  for (let i = 0; i < ids.length; i += IDS_AT_ONCE) {
    const chunk = ids.slice(i, i + IDS_AT_ONCE);
    await tx.runAsync(
      `UPDATE OR REPLACE ${SESSIONS} SET id = ? || ${ownId}
       WHERE ${ownId} IN (${placeholdersFor(chunk)}) AND ${IS_CLEARED}`,
      [start, ...chunk, until],
    );
  }
}
