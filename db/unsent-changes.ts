import type { Client } from "@libsql/client/web";
import { UNTOUCHED_DATE } from "@/lib/seed-default-lists";
import {
  CLOUD_APPEND_TABLES,
  MUTABLE_TABLES,
  REMOVED_BOOK,
  REMOVED_BOOK_KEY,
  UNSENT_QUEUED_KEY,
} from "./sync-helpers";
import { REFUSED_PUSH_KEY } from "./sync-engine";
import type { WrappedUserDb } from "./user-db";

const chunks = <T>(items: T[], size = 500): T[][] =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, i) =>
    items.slice(i * size, (i + 1) * size),
  );
const marks = (items: unknown[]) => items.map(() => "?").join(", ");

async function getMeta(db: WrappedUserDb, key: string): Promise<string | undefined> {
  const query = "SELECT value FROM sync_meta WHERE key = ?";
  return (await db.getFirstAsync<{ value: string }>(query, [key]))?.value;
}

/** The first sync writes this before it asks for anything. Until then the server may be empty. */
const hasSynced = async (db: WrappedUserDb) =>
  (await getMeta(db, "remote_schema_version")) !== undefined;

/**
 * Whether this device may hold changes the cloud does not have, by the same test
 * the push uses, or rows the server refused. A book's text goes last, so a sync
 * that ended early may lack it.
 */
export async function hasUnsentChanges(db: WrappedUserDb): Promise<boolean> {
  const pushedAt = (await getMeta(db, "last_pushed_at")) || UNTOUCHED_DATE;
  const completedAt = (await getMeta(db, "last_sync_completed_at")) ?? UNTOUCHED_DATE;
  if (pushedAt > completedAt) return true;
  if (((await getMeta(db, REFUSED_PUSH_KEY)) ?? "{}") !== "{}") return true;
  // What earlier builds never sent looks old, and only `queueUnsentChanges` can tell.
  if ((await hasSynced(db)) && !(await getMeta(db, UNSENT_QUEUED_KEY))) return true;
  for (const table of [...MUTABLE_TABLES, ...CLOUD_APPEND_TABLES]) {
    const filter = "pushFilter" in table ? ` AND ${table.pushFilter}` : "";
    const query = `SELECT 1 FROM ${table.name} WHERE ${table.timestampCol} > ?${filter} LIMIT 1`;
    if (await db.getFirstAsync(query, [pushedAt])) return true;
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
    await queueImportedCards(db, turso);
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

/** Imported cards kept the date in the file, so they are older than their own list. */
async function queueImportedCards(db: WrappedUserDb, turso: Client) {
  const cards = await db.getAllAsync<{ id: string; list_id: string; item: string }>(
    `SELECT c.id, c.list_id, COALESCE(c.kanji_literal, c.entry_id) AS item
     FROM srs_cards c JOIN lists l ON l.id = c.list_id
     WHERE c.updated_at < l.created_at AND c.deleted_at IS NULL
       AND l.deleted_at IS NULL AND l.is_default = 0
       AND EXISTS (SELECT 1 FROM list_entries e WHERE e.list_id = c.list_id
         AND e.entry_id = c.entry_id AND e.kanji_literal IS c.kanji_literal
         AND e.deleted_at IS NULL)`,
  );
  // Studying the list on another device made it cards of its own. Those stand.
  const there = new Set<string>();
  for (const chunk of chunks([...new Set(cards.map((card) => card.list_id))])) {
    const { rows } = await turso.execute({
      sql: `SELECT list_id, COALESCE(kanji_literal, entry_id) AS item FROM srs_cards
            WHERE list_id IN (${marks(chunk)})`,
      args: chunk,
    });
    for (const row of rows) there.add(`${row.list_id} ${row.item}`);
  }
  const unsent = cards.filter((card) => !there.has(`${card.list_id} ${card.item}`));
  for (const chunk of chunks(unsent)) {
    await db.runAsync(`UPDATE srs_cards SET updated_at = ? WHERE id IN (${marks(chunk)})`, [
      new Date().toISOString(),
      ...chunk.map((card) => card.id),
    ]);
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
