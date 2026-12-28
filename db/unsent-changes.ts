import type { Client } from "@libsql/client/web";
import { UNTOUCHED_DATE } from "@/lib/seed-default-lists";
import {
  CLOUD_APPEND_TABLES,
  MUTABLE_TABLES,
  REMOVED_BOOK,
  REMOVED_BOOK_KEY,
  UNSENT_QUEUED_KEY,
} from "./sync-helpers";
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
  const query = "SELECT (SELECT value FROM sync_meta WHERE key = ?) AS value";
  return (await readRow<{ value: string | null }>(db, query, [key])).value ?? undefined;
}

/** For a query that always gives a row: native gives none for a read that failed. */
async function readRow<T>(db: WrappedUserDb, query: string, params: string[] = []): Promise<T> {
  const row = await db.getFirstAsync<T>(query, params);
  if (!row) throw new Error("The database could not be read.");
  return row;
}

/** The first sync writes this before it asks for anything. Until then the server may be empty. */
const hasSynced = async (db: WrappedUserDb) =>
  (await getMeta(db, "remote_schema_version")) !== undefined;

/** Whether the server refused rows of this device, which a sync that succeeds leaves out. */
export async function hasRefusedChanges(db: WrappedUserDb): Promise<boolean> {
  const refused: string[] = JSON.parse((await getMeta(db, REFUSED_KEY)) ?? "[]");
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
  if (await hasRefusedChanges(db)) return true;
  // What earlier builds never sent looks old. `queueUnsentChanges` and a compare find it.
  const found = (await getMeta(db, UNSENT_QUEUED_KEY)) && (await getMeta(db, COMPARED_VERSION_KEY));
  if ((await hasSynced(db)) && !found) return true;
  return hasRowsDated(db, pushedAt, "9999");
}

/** What a sync leaves as it was when it settles a pair anew, which changes its id and date. */
const PAIR_CONTENT = `json_array(entry_id_a, kanji_literal_a, entry_id_b, kanji_literal_b,
  confusion_type, confusion_count, last_confused_at, created_at, deleted_at)`;

export interface Moment {
  at: string;
  /** The confused pairs there were, as JSON. */
  pairs: string;
}

/** Now, for `hasChangedSince()`. */
export async function takeMoment(db: WrappedUserDb): Promise<Moment> {
  const at = new Date().toISOString();
  const query = `SELECT json_group_array(${PAIR_CONTENT}) AS pairs FROM confusion_pairs`;
  return { at, pairs: (await readRow<{ pairs: string }>(db, query)).pairs };
}

/**
 * Whether something the cloud would get was changed here after `moment`. A row dated later
 * than now does not count, as another device with a wrong clock made it.
 */
export const hasChangedSince = (db: WrappedUserDb, { at, pairs }: Moment) =>
  hasRowsDated(db, at, new Date().toISOString(), pairs);

async function hasRowsDated(
  db: WrappedUserDb,
  after: string,
  until: string,
  knownPairs = "[]",
): Promise<boolean> {
  for (const table of [...MUTABLE_TABLES, ...CLOUD_APPEND_TABLES]) {
    const at = table.timestampCol;
    const params = [after, until];
    let filter = "pushFilter" in table ? ` AND ${table.pushFilter}` : "";
    if (table.name === "confusion_pairs") {
      filter += ` AND ${PAIR_CONTENT} NOT IN (SELECT value FROM json_each(?))`;
      params.push(knownPairs);
    }
    const query = `SELECT EXISTS (SELECT 1 FROM ${table.name} WHERE ${at} > ? AND ${at} <= ?${filter}) AS found`;
    if ((await readRow<{ found: number }>(db, query, params)).found) return true;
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
    `SELECT ${cols} FROM practice_sessions WHERE started_at <= ?`,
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
