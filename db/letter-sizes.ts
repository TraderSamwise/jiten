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
  getSyncMeta,
  LETTER_SIZE_KEY,
  NEXT_VERSION,
  NotStoredError,
  PAGE_SIZE,
  placeholdersFor,
  setSyncMeta,
  shifted,
  SIZE_UNSURE_KEY,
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

/**
 * For a restore: only of the books whose size it changes, or that it brings, nothing tells whether
 * that size is later than the cloud's. Call this before, and what it returns once all is restored
 * and `takeNothingAsSent()` has forgotten that the sizes were noted.
 */
export async function keepSizesNoted(db: WrappedUserDb): Promise<() => Promise<void>> {
  const noted = await getSyncMeta(db, SIZES_NOTED_KEY);
  if (!noted) return async () => {};
  const readSizes = () =>
    db.getAllAsync<{ id: string; size: number }>("SELECT id, font_size AS size FROM books");
  // A damaged table must not cost the restore. All sizes are then asked for.
  const sizes = await readSizes().catch(() => null);
  if (!sizes) return async () => {};
  const before = new Map(sizes.map(({ id, size }) => [id, size]));
  return async () => {
    const changed = (await readSizes()).filter(({ id, size }) => before.get(id) !== size);
    const unnoted = new Set([...readUnnoted(noted), ...changed.map(({ id }) => id)]);
    await setSyncMeta(db, SIZES_NOTED_KEY, unnoted.size > 0 ? JSON.stringify([...unnoted]) : "1");
  };
}

/** The value of `SIZES_NOTED_KEY` is 1, or after a restore the ids of the books still to be noted. */
const readUnnoted = (noted: string): string[] => (noted === "1" ? [] : JSON.parse(noted));

/** Whether a size was chosen here after `at` that the cloud has yet to hear. */
export const hasNewSize = async (db: WrappedUserDb, at = ""): Promise<boolean> =>
  (await readBooks(db, "value > ?", [at])).length > 0;

/** The books that were changed here since `since`, each with its version. */
export const booksSince = (db: WrappedUserDb, since: string): Promise<SizedBook[]> =>
  readBooks(db, "updated_at >= ?", [since]);

/** The unsure books, each with the version that arrived. */
async function readUnsure(db: WrappedUserDb): Promise<Map<string, string>> {
  const rows = await db.getAllAsync<{ key: string; value: string }>(
    `SELECT key, value FROM sync_meta WHERE key LIKE '${SIZE_UNSURE_KEY}%'`,
  );
  return new Map(rows.map(({ key, value }) => [key.slice(SIZE_UNSURE_KEY.length), value]));
}

interface Settling {
  /** The books that this sync sends anyway. */
  toSend: string[];
  /** Whether another device may have sent something that this one has not seen. */
  hasNews: boolean;
  /** Whether no sync has got through yet, or none since a restore or since the cloud was lost. */
  isUnsent: boolean;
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
  { toSend, hasNews, isUnsent, versionThere, pull }: Settling,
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
  const noted = await getSyncMeta(db, SIZES_NOTED_KEY);
  const unnoted = new Set(noted ? readUnnoted(noted) : []);
  const isFirst = (id: string) => !noted || unnoted.has(id);
  let isNoted = true;
  const sent = new Set(toSend);
  const unsure = await readUnsure(db);
  const mayDiffer = ({ id, chosenAt }: SizedBook) =>
    isFirst(id) || isUnsent || unsure.has(id) || (hasNews && (chosenAt || sent.has(id)));
  const asked =
    noted !== "1" || isUnsent || hasNews || unsure.size > 0
      ? (await readBooks(db)).filter(mayDiffer)
      : [];
  for (let i = 0; i < asked.length; i += PAGE_SIZE) {
    const books = new Map(asked.slice(i, i + PAGE_SIZE).map((book) => [book.id, book]));
    const { rows } = await turso.execute({
      sql: `SELECT id, font_size, updated_at FROM books WHERE id IN (${placeholdersFor([...books])})`,
      args: [...books.keys()],
    });
    const newer: string[] = [];
    const sure = new Set<string>();
    for (const row of rows) {
      const { id, size, updatedAt, chosenAt } = books.get(String(row.id))!;
      const [theirSize, theirs] = [Number(row.font_size), String(row.updated_at)];
      const isLate = [versionThere(id), unsure.get(id)].some((at) => at && theirs < at);
      // What is chosen elsewhere from now on is dated after this, so its date tells.
      if (unsure.has(id) && theirs >= updatedAt && !isLate) sure.add(id);
      if (theirs > updatedAt) newer.push(id);
      else if (chosenAt || theirSize === size || isLate) continue;
      else if (isFirst(id) && !unsure.has(id))
        isNoted =
          (await ifRoom(() => setSyncMeta(db, LETTER_SIZE_KEY + id, new Date().toISOString()))) &&
          isNoted;
      else if (theirs < updatedAt)
        // Dated anew, as the row may be on its way with the other size.
        await ifRoom(() =>
          db.runAsync(
            `UPDATE books SET font_size = ?, updated_at = ${NEXT_VERSION}
             WHERE id = ? AND font_size IS ? AND NOT ${HAS_NEW_SIZE}`,
            [theirSize, id, size],
          ),
        );
      // A try before this one may have asked a cloud that had no such book yet. Another device has
      // sent it since, with another size under the same date.
      else if (isUnsent || unsure.has(id)) {
        // Not if another window has taken or sent a later one meanwhile. That dates the book, and its
        // sync ends or changes the note of an unsure one. A page that is turned only dates it.
        const take = `UPDATE books SET font_size = ?
          WHERE id = ? AND font_size IS ? AND NOT ${HAS_NEW_SIZE} AND (updated_at = ?
            OR EXISTS (SELECT 1 FROM sync_meta WHERE key = ? AND value = ?))`;
        const note = [SIZE_UNSURE_KEY + id, unsure.get(id) ?? ""];
        const args = [theirSize, id, size, updatedAt, ...note];
        if (!(await ifRoom(() => db.runAsync(take, args)))) sure.delete(id);
      }
    }
    if (newer.length > 0 && !(await ifRoom(() => pull(newer)))) continue;
    const forget = "DELETE FROM sync_meta WHERE key = ? AND value = ?";
    for (const id of sure)
      await ifRoom(() => db.runAsync(forget, [SIZE_UNSURE_KEY + id, unsure.get(id)!]));
  }
  if (noted !== "1" && isNoted) await ifRoom(() => setSyncMeta(db, SIZES_NOTED_KEY, "1"));

  const chosen = new Map<string, string>();
  for (const { id, chosenAt } of await readBooks(db, "value IS NOT NULL")) {
    const date = `UPDATE books SET updated_at = ${NEXT_VERSION} WHERE id = ?`;
    if (await ifRoom(() => db.runAsync(date, [id]))) chosen.set(id, chosenAt!);
  }
  return chosen;
}

/** The cloud has these books as they were sent. A size that was chosen since stays noted. */
export async function noteSentSizes(db: WrappedUserDb, sent: Sent[]): Promise<void> {
  const sizes = sent.filter(({ chosenAt }) => chosenAt);
  if (sizes.length === 0) return;
  const books = await readBooks(db, "value IS NOT NULL");
  const noted = new Map(books.map((book) => [book.id, book]));
  for (const { key, at, chosenAt } of sizes) {
    const book = noted.get(key);
    if (!book || book.chosenAt !== chosenAt) continue;
    // Unsure if it was dated since, by a later try or a download that left the size alone, which can
    // be another window's at this moment. Before the choice is forgotten, as the app can be ended.
    const isDated = "EXISTS (SELECT 1 FROM books WHERE id = ? AND updated_at > ?)";
    const unsure = SIZE_UNSURE_KEY + key;
    await db.runAsync(`DELETE FROM sync_meta WHERE key = ? AND NOT ${isDated}`, [unsure, key, at]);
    await db.runAsync(
      `INSERT OR REPLACE INTO sync_meta (key, value) SELECT ?, ? WHERE ${isDated}`,
      [unsure, at, key, at],
    );
    await db.runAsync("DELETE FROM sync_meta WHERE key = ? AND value = ?", [
      ...[LETTER_SIZE_KEY + key, chosenAt!],
    ]);
    noted.delete(key);
  }
}
