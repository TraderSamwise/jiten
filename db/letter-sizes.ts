/**
 * The letter size of a book is a setting, in the row that has the place too, and there the newest
 * row wins. So a new size does not date the row: it is noted here, and the next sync puts it on top
 * of the newest version of the book, whose place stays.
 */
import type { Client } from "@libsql/client/web";
import type { WrappedUserDb } from "./user-db";
import { isStorageFullError } from "./db-errors";
import type { Sent } from "./receipts";
import { SENT_BOOK } from "./sync-helpers";
import {
  DATED_FOR_SIZE_KEY,
  getSyncMeta,
  LETTER_SIZE_KEY,
  NEXT_VERSION,
  NotStoredError,
  PAGE_SIZE,
  placeholdersFor,
  setSyncMeta,
  shifted,
  SIZES_NOTED_KEY,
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

interface SizedBook {
  id: string;
  size: number;
  updatedAt: string;
  /** When the size was chosen here, until the cloud has it. */
  chosenAt: string | null;
}

/** What is sent of the books. */
const readBooks = (db: WrappedUserDb, where = "1", args: string[] = []): Promise<SizedBook[]> =>
  db.getAllAsync<SizedBook>(
    `SELECT id, font_size AS size, updated_at AS updatedAt, value AS chosenAt
     FROM books LEFT JOIN sync_meta ON key = ${NOTE} WHERE ${SENT_BOOK} AND (${where})`,
    args,
  );

/**
 * For a backup, which has no notes: a book with a size that the cloud has yet to hear is newer than
 * the version that it is on, or a device with that version would not take it. Left as it is where
 * the database is damaged.
 */
export async function dateNewSizes(
  db: WrappedUserDb,
  books: { id: string; updated_at?: string | null }[],
): Promise<void> {
  const query = `SELECT id FROM books WHERE ${HAS_NEW_SIZE}`;
  const rows = await db.getAllAsync<{ id: string }>(query).catch(() => []);
  const noted = new Set(rows.map(({ id }) => id));
  for (const book of books) {
    // From its own date, as a sync can have brought another version since the book was read.
    const { id, updated_at: at } = book;
    if (at && noted.has(id) && !Number.isNaN(Date.parse(at))) book.updated_at = shifted(at, 1);
  }
}

/** Whether a size was chosen here after `at` that the cloud has yet to hear. */
export const hasNewSize = async (db: WrappedUserDb, at = ""): Promise<boolean> =>
  (await readBooks(db, "value > ?", [at])).length > 0;

/** The books that were changed here since `since`, each with its version. */
export const booksSince = (db: WrappedUserDb, since: string): Promise<SizedBook[]> =>
  readBooks(db, "updated_at >= ?", [since]);

interface Settling {
  /** The books that this sync sends anyway. */
  toSend: string[];
  /** Whether another device may have sent something that this one has not seen. */
  hasNews: boolean;
  /** The version that the cloud is known to have of a book. An answer with an older one is late. */
  versionThere: (id: string) => string | undefined;
  /** Takes books from the cloud. */
  pull: (ids: string[]) => Promise<unknown>;
}

/**
 * Before the push: a size chosen here goes on top of the newest version of its book, and a place
 * that was read here takes the size that the cloud has. Returns the books to send for it.
 */
export async function settleLetterSizes(
  db: WrappedUserDb,
  turso: Client,
  { toSend, hasNews, versionThere, pull }: Settling,
): Promise<Map<string, string>> {
  // A device without room still sends what it has, and settles this once there is some.
  const ifRoom = async (change: () => Promise<unknown>): Promise<boolean> => {
    try {
      await change();
      return true;
    } catch (err) {
      // A phone does not say why it refused a write. By its name, as its module brings the screens.
      const isNoRoom =
        err instanceof NotStoredError || (err as Error | null)?.name === "RefusedWriteError";
      if (isNoRoom || isStorageFullError(err)) return false;
      throw err;
    }
  };

  // Of what an older build or a backup brought, or a cloud that is an older copy by now, nothing
  // tells which size is the later one. So once, what is here stays, if it is no older.
  const isFirst = !(await getSyncMeta(db, SIZES_NOTED_KEY));
  let isNoted = true;
  const sent = new Set(toSend);
  const asked =
    isFirst || hasNews
      ? (await readBooks(db)).filter(({ id, chosenAt }) => isFirst || chosenAt || sent.has(id))
      : [];
  for (let i = 0; i < asked.length; i += PAGE_SIZE) {
    const books = new Map(asked.slice(i, i + PAGE_SIZE).map((book) => [book.id, book]));
    const { rows } = await turso.execute({
      sql: `SELECT id, font_size, updated_at FROM books WHERE id IN (${placeholdersFor([...books])})`,
      args: [...books.keys()],
    });
    const newer: string[] = [];
    for (const row of rows) {
      const { id, size, updatedAt, chosenAt } = books.get(String(row.id))!;
      const [theirSize, theirs] = [Number(row.font_size), String(row.updated_at)];
      if (theirs > updatedAt) newer.push(id);
      else if (chosenAt || theirSize === size || theirs < (versionThere(id) ?? "")) continue;
      else if (isFirst)
        isNoted =
          (await ifRoom(() => setSyncMeta(db, LETTER_SIZE_KEY + id, new Date().toISOString()))) &&
          isNoted;
      else if (theirs < updatedAt)
        // Dated anew, as the row may be on its way with the other size.
        await ifRoom(() =>
          db.runAsync(
            `UPDATE books SET font_size = ?, updated_at = ${NEXT_VERSION}
             WHERE id = ? AND NOT ${HAS_NEW_SIZE}`,
            [theirSize, id],
          ),
        );
    }
    if (newer.length > 0) await ifRoom(() => pull(newer));
  }
  if (isFirst && isNoted) await ifRoom(() => setSyncMeta(db, SIZES_NOTED_KEY, "1"));

  const chosen = new Map<string, string>();
  for (const { id, chosenAt, updatedAt } of await readBooks(db, "value IS NOT NULL")) {
    const date = async () => {
      const [dated, from] = ((await getSyncMeta(db, DATED_FOR_SIZE_KEY + id)) ?? "").split(" ");
      const next = Number.isNaN(Date.parse(updatedAt)) ? updatedAt : shifted(updatedAt, 1);
      const note = `${next} ${updatedAt === dated ? from : updatedAt}`;
      await setSyncMeta(db, DATED_FOR_SIZE_KEY + id, note);
      // Not if somebody has read on since, which dated it too.
      const sql = "UPDATE books SET updated_at = ? WHERE id = ? AND updated_at = ?";
      await db.runAsync(sql, [next, id, updatedAt]);
    };
    if (await ifRoom(date)) chosen.set(id, chosenAt!);
  }
  return chosen;
}

/** The cloud has these books as they were sent. A size that was chosen since stays noted. */
export async function noteSentSizes(db: WrappedUserDb, sent: Sent[]): Promise<void> {
  const sizes = sent.filter(({ chosenAt }) => chosenAt);
  if (sizes.length === 0) return;
  const books = await readBooks(db, "value IS NOT NULL");
  const noted = new Map(books.map(({ id, chosenAt }) => [id, chosenAt]));
  for (const { key, at, chosenAt } of sizes) {
    if (noted.get(key) !== chosenAt) continue;
    // Back to what arrived, if a later try has only dated it anew. Else what another device chose
    // since could have the same date, and would never come.
    const [dated, from = ""] = ((await getSyncMeta(db, DATED_FOR_SIZE_KEY + key)) ?? "").split(" ");
    if (from < at && at < dated)
      await db.runAsync("UPDATE books SET updated_at = ? WHERE id = ? AND updated_at = ?", [
        ...[at, key, dated],
      ]);
    await db.runAsync("DELETE FROM sync_meta WHERE key = ? OR (key = ? AND value = ?)", [
      ...[DATED_FOR_SIZE_KEY + key, LETTER_SIZE_KEY + key, chosenAt!],
    ]);
  }
}
