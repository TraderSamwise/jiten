/**
 * The letter size of a book is a setting, in the row that has the place too, and there the newest
 * row wins. So a new size does not date the row: it is noted here, and the next sync puts it on top
 * of the newest version of the book, whose place stays.
 */
import type { Client } from "@libsql/client/web";
import type { WrappedUserDb } from "./user-db";
import { isStorageFullError } from "./db-errors";
import { SENT_BOOK } from "./sync-helpers";
import {
  LETTER_SIZE_KEY,
  NEXT_VERSION,
  PAGE_SIZE,
  placeholdersFor,
  setSyncMeta,
  writeForSure,
} from "./sync-local";

const NOTE = `('${LETTER_SIZE_KEY}' || books.id)`;
/** SQL for a book whose size was chosen here, which the cloud has yet to hear. */
export const HAS_NEW_SIZE = `${NOTE} IN (SELECT key FROM sync_meta)`;

export const saveLetterSize = (db: WrappedUserDb, bookId: string, size: number): Promise<void> =>
  writeForSure(db, async (tx) => {
    await tx.runAsync("UPDATE books SET font_size = ? WHERE id = ?", [size, bookId]);
    await setSyncMeta(tx, LETTER_SIZE_KEY + bookId, new Date().toISOString());
  });

/** The books whose new size is to be sent, each with when it was chosen. */
async function readNewSizes(db: WrappedUserDb): Promise<Map<string, string>> {
  const rows = await db.getAllAsync<{ id: string; chosenAt: string }>(
    `SELECT books.id, value AS chosenAt FROM books JOIN sync_meta ON key = ${NOTE} WHERE ${SENT_BOOK}`,
  );
  return new Map(rows.map(({ id, chosenAt }) => [id, chosenAt]));
}

/** Whether a size was chosen here after `at` that the cloud has yet to hear. */
export const hasNewSize = async (db: WrappedUserDb, at = ""): Promise<boolean> =>
  [...(await readNewSizes(db)).values()].some((chosenAt) => chosenAt > at);

/** The books that were changed here since `since`. */
export const booksSince = async (db: WrappedUserDb, since: string): Promise<string[]> => {
  const query = `SELECT id FROM books WHERE updated_at >= ? AND ${SENT_BOOK}`;
  return (await db.getAllAsync<{ id: string }>(query, [since])).map(({ id }) => id);
};

interface Settling {
  /** The books that this sync sends anyway. */
  toSend: string[];
  /** Whether another device may have sent something that this one has not seen. */
  hasNews: boolean;
  /** Whether the cloud is an older copy of what it was. */
  isLost: boolean;
  /** Takes books from the cloud, where they are newer there. */
  pull: (ids: string[]) => Promise<unknown>;
}

/**
 * Before the push: a size chosen here goes on top of the newest version of its book, and a place
 * that was read here takes the size that the cloud has. Returns the books to send for it.
 */
export async function settleLetterSizes(
  db: WrappedUserDb,
  turso: Client,
  { toSend, hasNews, isLost, pull }: Settling,
): Promise<Map<string, string>> {
  const chosen = await readNewSizes(db);
  // A device without room still sends what it has, and settles this once there is some.
  const write = (sql: string, args: (string | number)[]) =>
    db.runAsync(sql, args).catch((err) => {
      if (!isStorageFullError(err)) throw err;
    });
  const asked = hasNews ? [...new Set([...chosen.keys(), ...toSend])] : [];
  for (let i = 0; i < asked.length; i += PAGE_SIZE) {
    const ids = asked.slice(i, i + PAGE_SIZE);
    const { rows } = await turso.execute({
      sql: `SELECT id, font_size, updated_at FROM books WHERE id IN (${placeholdersFor(ids)})`,
      args: ids,
    });
    await pull(rows.map(({ id }) => String(id)).filter((id) => chosen.has(id)));
    if (isLost) continue;
    for (const { id, font_size, updated_at } of rows)
      await write(
        `UPDATE books SET font_size = ?
         WHERE id = ? AND updated_at > ? AND font_size != ? AND NOT ${HAS_NEW_SIZE}`,
        [font_size, id, updated_at, font_size] as (string | number)[],
      );
  }
  for (const id of chosen.keys())
    await write(`UPDATE books SET updated_at = ${NEXT_VERSION} WHERE id = ?`, [id]);
  return chosen;
}

/** The cloud has these books as they were sent. A size that was chosen since stays noted. */
export async function noteSentSizes(
  db: WrappedUserDb,
  chosen: Map<string, string>,
  sent: string[],
): Promise<void> {
  for (const id of sent)
    if (chosen.has(id))
      await db.runAsync("DELETE FROM sync_meta WHERE key = ? AND value = ?", [
        LETTER_SIZE_KEY + id,
        chosen.get(id)!,
      ]);
}
