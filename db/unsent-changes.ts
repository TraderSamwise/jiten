import type { Client } from "@libsql/client/web";
import { UNTOUCHED_DATE } from "@/lib/seed-default-lists";
import { REMOVED_BOOK_KEY } from "./sync-helpers";
import type { WrappedUserDb } from "./user-db";

const DONE_KEY = "unsent_changes_queued";

const chunks = <T>(items: T[], size = 500): T[][] =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, i) =>
    items.slice(i * size, (i + 1) * size),
  );
const marks = (items: unknown[]) => items.map(() => "?").join(", ");

/**
 * Once per install, before a sync: make up for what earlier builds never sent,
 * and for the starter book they would send though nobody had opened it.
 *
 * Rows are dated now only where the server shows that no newer version is there
 * to lose. If this fails it can simply run again.
 */
export async function queueUnsentChanges(db: WrappedUserDb, turso: Client): Promise<void> {
  const meta = async (key: string) =>
    (await db.getFirstAsync<{ value: string }>("SELECT value FROM sync_meta WHERE key = ?", [key]))
      ?.value;
  if (await meta(DONE_KEY)) return;

  await db.runAsync(
    `UPDATE books SET created_at = ?, updated_at = ?
     WHERE is_default = 1 AND updated_at = created_at AND saved = 1 AND deleted_at IS NULL`,
    [UNTOUCHED_DATE, UNTOUCHED_DATE],
  );

  // Before a first upload nothing is behind the cursor, and the server may have no tables.
  const pushedAt = await meta("last_pushed_at");
  if (pushedAt !== undefined) {
    await sendSessions(db, turso, pushedAt);
    await queueImportedCards(db, turso);
    await queueRemovedBooks(db, turso);
  }
  await db.runAsync("INSERT OR REPLACE INTO sync_meta (key, value) VALUES (?, '1')", [DONE_KEY]);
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

/** A removed book looks like a preview here, except that the server has it. */
async function queueRemovedBooks(db: WrappedUserDb, turso: Client) {
  const books = await db.getAllAsync<{ id: string; updated_at: string }>(
    "SELECT id, updated_at FROM books WHERE saved = 0",
  );
  const removedAt = new Map(books.map((book) => [book.id, book.updated_at]));
  for (const chunk of chunks([...removedAt.keys()])) {
    const { rows } = await turso.execute({
      sql: `SELECT id, saved, updated_at, deleted_at FROM books WHERE id IN (${marks(chunk)})`,
      args: chunk,
    });
    for (const row of rows) {
      const id = String(row.id);
      await db.runAsync("INSERT OR IGNORE INTO sync_meta (key, value) VALUES (?, '1')", [
        REMOVED_BOOK_KEY + id,
      ]);
      // Read or saved elsewhere since: that is the newer wish.
      const newerThere = String(row.updated_at) > removedAt.get(id)!;
      if (!Number(row.saved) || row.deleted_at != null || newerThere) continue;
      await db.runAsync("UPDATE books SET updated_at = ? WHERE id = ?", [
        new Date().toISOString(),
        id,
      ]);
    }
  }
}
