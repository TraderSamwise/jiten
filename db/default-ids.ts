import { makeDefaultListId } from "@/lib/seed-default-lists";
import { captureException } from "@/lib/sentry";
import { generateId } from "./helpers";
import { softDelete } from "./sync-helpers";
import { writeTogether } from "./sync-local";

/** What the app's handle and the web driver itself both offer. */
interface Db {
  getAllAsync<T>(sql: string, params: any[]): Promise<T[]>;
  getFirstAsync<T>(sql: string, params: any[]): Promise<T | null>;
  runAsync(sql: string): Promise<unknown>;
  runAsync(sql: string, params: any[]): Promise<unknown>;
}

const marks = (items: unknown[]) => items.map(() => "?").join(", ");

/**
 * Once per install: gives the built-in lists and the starter book, which used to get
 * random ids, their fixed ones. Two made under one name become one.
 *
 * It is all done or not at all, and never stops the launch. The flag is part of it,
 * so the next launch tries again.
 */
export async function giveDefaultsFixedIds(db: Db): Promise<void> {
  try {
    const done = await db.getFirstAsync(
      "SELECT value FROM app_flags WHERE key = 'default_ids_migrated'",
      [],
    );
    if (done) return;
    await writeTogether(db, async () => {
      // Words and cards move to the new id before their list does. Ends with the transaction.
      await db.runAsync("PRAGMA defer_foreign_keys = ON");
      await fixLists(db);
      await fixStarterBook(db);
      await db.runAsync(
        "INSERT OR REPLACE INTO app_flags (key, value) VALUES ('default_ids_migrated', '1')",
      );
    });
    // Native hides a failed COMMIT, which would leave the app's own writes in this transaction.
    await db.runAsync("ROLLBACK").catch(() => {});
  } catch (err) {
    console.warn("[UserDB] default id migration failed:", String(err));
    captureException(err, { tags: { type: "database", source: "default_ids" } });
  }
}

async function fixLists(db: Db) {
  // Of two, the one in use keeps its settings and place.
  const lists = await db.getAllAsync<{ id: string; name: string }>(
    `SELECT id, name FROM lists WHERE is_default = 1
     ORDER BY deleted_at IS NOT NULL, updated_at DESC, id`,
    [],
  );
  const sameName = new Map<string, string[]>();
  for (const { id, name } of lists) {
    const fixedId = makeDefaultListId(name);
    sameName.set(fixedId, [...(sameName.get(fixedId) ?? []), id]);
  }
  for (const [fixedId, ids] of sameName) {
    for (const table of ["list_entries", "srs_cards"])
      await db.runAsync(`UPDATE ${table} SET list_id = ? WHERE list_id IN (${marks(ids)})`, [
        fixedId,
        ...ids,
      ]);
    const doubles = await takeFixedId(db, "lists", fixedId, ids);
    if (doubles.length === 0) continue;
    await softDelete(db, "lists", `deleted_at IS NULL AND id IN (${marks(doubles)})`, doubles);
    await keepOneOfEach(db, "list_entries", fixedId, "position, added_at, id");
    await keepOneOfEach(db, "srs_cards", fixedId, "reps DESC, updated_at DESC, id");
  }
}

/** Ranked in one pass, since a built-in list has thousands of words. */
const keepOneOfEach = (db: Db, table: "list_entries" | "srs_cards", listId: string, best: string) =>
  softDelete(
    db,
    table,
    `id IN (SELECT id FROM (
       SELECT id, ROW_NUMBER() OVER (PARTITION BY entry_id, kanji_literal ORDER BY ${best}) AS nth
       FROM ${table} WHERE list_id = ? AND deleted_at IS NULL) WHERE nth > 1)`,
    [listId],
  );

async function fixStarterBook(db: Db) {
  // Builds before March 2026 noted the place in `scroll_position`.
  const wasRead = "(char_offset > 0 OR scroll_position > 0)";
  const books = await db.getAllAsync<{ id: string }>(
    `SELECT id FROM books WHERE is_default = 1
     ORDER BY deleted_at IS NOT NULL, ${wasRead} DESC, updated_at DESC, id`,
    [],
  );
  if (books.length === 0) return;
  const ids = books.map((book) => book.id);
  const doubles = await takeFixedId(db, "books", makeDefaultListId("yume-juuya"), ids);
  if (doubles.length === 0) return;
  const isDouble = `deleted_at IS NULL AND id IN (${marks(doubles)})`;
  await softDelete(db, "books", `NOT ${wasRead} AND ${isDouble}`, doubles);
  // One with a place of its own stays, as the user's: a built-in book syncs without its text.
  await db.runAsync(`UPDATE books SET is_default = 0, updated_at = ? WHERE ${isDouble}`, [
    new Date().toISOString(),
    ...doubles,
  ]);
}

/** Gives the first of these rows the fixed id, and returns the ids of the others. */
async function takeFixedId(
  db: Db,
  table: "lists" | "books",
  fixedId: string,
  [first, ...others]: string[],
): Promise<string[]> {
  if (first === fixedId) return others;
  const rename = (from: string, to: string) =>
    db.runAsync(`UPDATE ${table} SET id = ? WHERE id = ?`, [to, from]);
  // Builds that stopped halfway on web left the fixed id with whichever came first.
  const aside = generateId();
  if (others.includes(fixedId)) await rename(fixedId, aside);
  await rename(first, fixedId);
  return others.map((id) => (id === fixedId ? aside : id));
}
