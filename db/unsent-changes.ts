import type { Client } from "@libsql/client/web";
import { hasNewSize } from "./letter-sizes";
import { UNTOUCHED_DATE } from "@/lib/seed-default-lists";
import {
  CLOUD_APPEND_TABLES,
  MUTABLE_TABLES,
  REMOVED_BOOK,
  REMOVED_BOOK_KEY,
  SESSIONS_CLEARED_HERE_KEY,
  SESSIONS_MADE_HERE_KEY,
  UNSENT_QUEUED_KEY,
} from "./sync-helpers";
import { IS_CHANGED_BUILT_IN, IS_NOT_NOTED } from "./built-in-lists";
import { hasAnythingToCompare } from "./sync-compare";
import { REFUSED_KEY } from "./sync-engine";
import { COMPARED_VERSION_KEY } from "./sync-local";
import type { WrappedUserDb } from "./user-db";
import { isUpToDate } from "./user-migrations";

const chunks = <T>(items: T[], size = 500): T[][] =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, i) =>
    items.slice(i * size, (i + 1) * size),
  );
const marks = (items: unknown[]) => items.map(() => "?").join(", ");

async function getMeta(db: WrappedUserDb, key: string): Promise<string | undefined> {
  const query = "SELECT value FROM sync_meta WHERE key = ?";
  return (await db.getFirstAsync<{ value: string }>(query, [key]))?.value;
}

/** For a query that always gives a row: native gives none for a read that failed. */
async function readRow<T>(db: WrappedUserDb, query: string, params: string[]): Promise<T> {
  const row = await db.getFirstAsync<T>(query, params);
  if (!row) throw new Error("The database could not be read.");
  return row;
}

/** The first sync writes this before it asks for anything. Until then the server may be empty. */
const hasSynced = async (db: WrappedUserDb) =>
  (await getMeta(db, "remote_schema_version")) !== undefined;

/** Whether the server refused rows of this device, which a sync that succeeds leaves out. */
export async function hasRefusedChanges(db: WrappedUserDb): Promise<boolean> {
  const query = "SELECT (SELECT value FROM sync_meta WHERE key = ?) AS value";
  const { value } = await readRow<{ value: string | null }>(db, query, [REFUSED_KEY]);
  const refused: string[] = JSON.parse(value ?? "[]");
  return refused.some((row) => row.startsWith("push "));
}

/**
 * Whether this device may hold changes the cloud does not have: edits since the
 * last push that the push would send, or rows the server refused. A book's text
 * goes last, so a sync that ended early may lack it.
 */
export async function hasUnsentChanges(db: WrappedUserDb): Promise<boolean> {
  if (!(await isUpToDate(db))) return true;
  const pushedAt = (await getMeta(db, "last_pushed_at")) || UNTOUCHED_DATE;
  const completedAt = (await getMeta(db, "last_sync_completed_at")) ?? UNTOUCHED_DATE;
  if (pushedAt > completedAt) return true;
  // The clock was set back, so what was edited since looks as if it had been sent.
  if (pushedAt > new Date().toISOString()) return true;
  if (await hasRefusedChanges(db)) return true;
  if (await getMeta(db, SESSIONS_CLEARED_HERE_KEY)) return true;
  if (await getMeta(db, SESSIONS_MADE_HERE_KEY)) return true;
  // What earlier builds never sent looks old. `queueUnsentChanges` and a compare find it.
  const found = (await getMeta(db, UNSENT_QUEUED_KEY)) && (await getMeta(db, COMPARED_VERSION_KEY));
  if ((await hasSynced(db)) && !found) return true;
  // Changed during the last sync, or in a build before these were sent.
  const isLeft = `SELECT EXISTS (SELECT 1 FROM lists WHERE ${IS_NOT_NOTED}) AS found`;
  if ((await readRow<{ found: number }>(db, isLeft, [])).found) return true;
  return (await hasNewSize(db)) || hasRowsDated(db, pushedAt);
}

/**
 * Whether the account needs a database in the cloud for what is here. A device that has synced
 * always does: if the database is gone, this one may be all that can fill another.
 */
export const needsCloud = async (db: WrappedUserDb): Promise<boolean> =>
  (await hasSynced(db)) || (await hasAnythingToCompare(db)) || (await hasUnsentChanges(db));

/** What is sent, by date. A sync first writes the built-in lists into a table of their own. */
const SENT: { name: string; pk: string; timestampCol: string; pushFilter?: string }[] = [
  ...MUTABLE_TABLES,
  ...CLOUD_APPEND_TABLES,
  { name: "lists", pk: "id", timestampCol: "updated_at", pushFilter: IS_CHANGED_BUILT_IN },
];

/** A time, and what this device had then with a date after it, from a clock that was ahead. */
export interface Moment {
  at: string;
  ahead: Set<string>;
}

/** What `hasChangedSince` later compares with. */
export async function thisMoment(db: WrappedUserDb): Promise<Moment> {
  const at = new Date().toISOString();
  return { at, ahead: await versionsAfter(db, at) };
}

/**
 * Whether something the cloud would get was changed here since. A row with a date in the
 * future counts only if it has another one than it had: an edit moves that on.
 */
export async function hasChangedSince(db: WrappedUserDb, { at, ahead }: Moment): Promise<boolean> {
  // It leaves no row behind.
  if (((await getMeta(db, SESSIONS_CLEARED_HERE_KEY)) ?? "") > at) return true;
  if (await hasNewSize(db, at)) return true;
  return [...(await versionsAfter(db, at))].some((version) => !ahead.has(version));
}

/** The rows dated after `at`, each as its table, key and date. In one query, so of one moment. */
async function versionsAfter(db: WrappedUserDb, at: string): Promise<Set<string>> {
  const versions = SENT.map(({ name, pk, timestampCol, pushFilter = "1" }) => {
    return `SELECT '${name} ' || ${pk} || ' ' || ${timestampCol} AS version FROM ${name} WHERE ${timestampCol} > ? AND ${pushFilter}`;
  });
  const query = `SELECT json_group_array(version) AS found FROM (${versions.join(" UNION ALL ")})`;
  const { found } = await readRow<{ found: string }>(
    db,
    query,
    SENT.map(() => at),
  );
  return new Set(JSON.parse(found) as string[]);
}

async function hasRowsDated(db: WrappedUserDb, after: string): Promise<boolean> {
  for (const { name, timestampCol: at, pushFilter = "1" } of SENT) {
    const query = `SELECT EXISTS (SELECT 1 FROM ${name} WHERE ${at} > ? AND ${pushFilter}) AS found`;
    if ((await readRow<{ found: number }>(db, query, [after])).found) return true;
  }
  return false;
}

/**
 * Once per install, before a sync: make up for what earlier builds never sent,
 * and for the starter book they would send though nobody had opened it.
 *
 * Rows are dated now only where the server shows that no newer version is there
 * to lose. If this fails it can simply run again.
 */
export async function queueUnsentChanges(db: WrappedUserDb, turso: Client): Promise<void> {
  if (await getMeta(db, UNSENT_QUEUED_KEY)) return;

  await db.runAsync(
    `UPDATE books SET updated_at = ?
     WHERE is_default = 1 AND updated_at = created_at AND saved = 1 AND deleted_at IS NULL`,
    [UNTOUCHED_DATE],
  );
  if (await hasSynced(db)) {
    await sendSessions(db, turso, (await getMeta(db, "last_pushed_at")) ?? "");
    await queueRemovedBooks(db, turso);
  }
  await db.runAsync("INSERT OR REPLACE INTO sync_meta (key, value) VALUES (?, '1')", [
    UNSENT_QUEUED_KEY,
  ]);
}

/** Their dates cannot change, so they are sent from here. The server ignores those it has. */
async function sendSessions(db: WrappedUserDb, turso: Client, pushedAt: string) {
  const cols =
    "id, session_id, list_id, practice_mode, started_at, duration_ms, total_items, correct_count";
  const rows = await db.getAllAsync<Record<string, any>>(
    // One made since has more columns, and is sent by the sync itself.
    `SELECT ${cols} FROM practice_sessions WHERE started_at <= ? AND days IS NULL`,
    [pushedAt],
  );
  const names = cols.split(", ");
  for (const chunk of chunks(rows)) {
    await turso.batch(
      chunk.map((row) => ({
        sql: `INSERT OR IGNORE INTO practice_sessions (${cols}) VALUES (${marks(names)})`,
        args: names.map((name) => row[name] ?? null),
      })),
      "write",
    );
  }
}

/**
 * Note which unsaved books the server has. Those were removed on some device, and
 * are not previews, so what is done with them here is sent. Run before every sync,
 * and as soon as one brings rows, so that a single failure loses nothing.
 */
export async function noteRemovedBooks(db: WrappedUserDb, turso: Client): Promise<void> {
  if (!(await hasSynced(db))) return;
  const books = await db.getAllAsync<{ id: string }>(
    `SELECT id FROM books WHERE saved = 0 AND NOT ${REMOVED_BOOK} AND (deleted_at IS NULL OR
       updated_at > COALESCE((SELECT value FROM sync_meta WHERE key = 'last_pushed_at'), ''))`,
  );
  for (const chunk of chunks(books.map((book) => book.id))) {
    const { rows } = await turso.execute({
      sql: `SELECT id FROM books WHERE id IN (${marks(chunk)})`,
      args: chunk,
    });
    for (const row of rows) await noteRemoved(db, String(row.id));
  }
}

const noteRemoved = (db: WrappedUserDb, id: string) =>
  db.runAsync("INSERT OR IGNORE INTO sync_meta (key, value) VALUES (?, '1')", [
    REMOVED_BOOK_KEY + id,
  ]);

/** Earlier builds noted no removals, and sent none. */
async function queueRemovedBooks(db: WrappedUserDb, turso: Client) {
  const books = await db.getAllAsync<{ id: string; updated_at: string; deleted_at: string | null }>(
    "SELECT id, updated_at, deleted_at FROM books WHERE saved = 0",
  );
  const here = new Map(books.map((book) => [book.id, book]));
  for (const chunk of chunks([...here.keys()])) {
    const { rows } = await turso.execute({
      sql: `SELECT id, saved, updated_at, deleted_at FROM books WHERE id IN (${marks(chunk)})`,
      args: chunk,
    });
    for (const row of rows) {
      const id = String(row.id);
      await noteRemoved(db, id);
      // Read or saved elsewhere since: that is the newer wish.
      const ours = here.get(id)!;
      const newerThere = String(row.updated_at) > ours.updated_at;
      const known = row.deleted_at != null || (!Number(row.saved) && ours.deleted_at == null);
      if (known || newerThere) continue;
      await db.runAsync("UPDATE books SET updated_at = ? WHERE id = ?", [
        new Date().toISOString(),
        id,
      ]);
    }
  }
}
