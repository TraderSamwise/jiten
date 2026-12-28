import { REMOVED_BOOK_KEY, UNSENT_REMOVAL } from "@/db/sync-helpers";
import { generateId } from "@/db/helpers";
import { startsEdit } from "@/db/web-lock";
import type { WrappedUserDb } from "@/db/user-db";

export type DownloadSource = "aozora" | "syosetu";

export interface DownloadedBook {
  source: DownloadSource;
  sourceId: string;
  title: string;
  author: string;
  rawContent: string;
}

export interface LibraryCopy {
  id: string;
  sourceId: string;
  saved: 0 | 1;
}

// The first builds noted only the Aozora number.
const SOURCE_ID = "CAST(COALESCE(source_id, aozora_id) AS TEXT)";

/**
 * The copies in the library of these books of a site, by the site's id for them.
 * Of several copies, a saved one and then the last read. A row that came from
 * another device without its text is no copy yet: there is nothing to open.
 */
export async function findDownloaded(
  db: WrappedUserDb,
  source: DownloadSource,
  sourceIds: string[],
): Promise<Map<string, LibraryCopy>> {
  const rows = await db.getAllAsync<LibraryCopy>(
    `SELECT id, ${SOURCE_ID} AS sourceId, saved FROM books
     WHERE source = ? AND ${SOURCE_ID} IN (${sourceIds.map(() => "?").join(",")})
       AND deleted_at IS NULL AND raw_content IS NOT NULL
     ORDER BY saved, last_read_at`,
    [source, ...sourceIds],
  );
  return new Map(rows.map((row) => [row.sourceId, row]));
}

/** Store a download, unless a copy came while it was on its way. Returns the copy to use. */
export async function addDownloaded(
  db: WrappedUserDb,
  book: DownloadedBook,
  saved: 0 | 1,
): Promise<LibraryCopy> {
  const { source, sourceId, title, author, rawContent } = book;
  const now = new Date().toISOString();
  const id = generateId();
  await db.runAsync(
    // As a recent book of today, or the next clean-up of old ones would drop it.
    `UPDATE books SET raw_content = ?, created_at = CASE saved WHEN 0 THEN ? ELSE created_at END
     WHERE source = ? AND ${SOURCE_ID} = ? AND deleted_at IS NULL AND raw_content IS NULL`,
    [rawContent, now, source, sourceId],
  );
  // In one statement, so that two downloads of a book cannot both find none.
  await db.runAsync(
    `INSERT OR IGNORE INTO books (id, title, author, aozora_id, source, source_id, raw_content, saved, created_at, updated_at)
     SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
     WHERE NOT EXISTS (
       SELECT 1 FROM books WHERE source = ? AND ${SOURCE_ID} = ? AND deleted_at IS NULL
     )`,
    [
      id,
      title,
      author,
      source === "aozora" ? Number(sourceId) : null,
      source,
      sourceId,
      rawContent,
      saved,
      now,
      now,
      source,
      sourceId,
    ],
  );
  const copy = (await startsEdit(findDownloaded(db, source, [sourceId]))).get(sourceId);
  if (!copy) throw new Error("The book could not be stored.");
  if (saved && !copy.saved) {
    await setBookSaved(db, copy.id, 1);
    return { ...copy, saved };
  }
  // Only for one more book, or it could drop the older one that is to be opened.
  if (!saved && copy.id === id) await capUnsavedBooks(db);
  return copy;
}

/**
 * Store an imported file, or put the book it already is back in the library, with
 * the place that was reached in it. Returns its id. Another text under the same
 * name is another book.
 */
export async function addImported(
  db: WrappedUserDb,
  title: string,
  rawContent: string,
): Promise<string> {
  const known = await startsEdit(
    db.getFirstAsync<{ id: string; saved: 0 | 1 }>(
      `SELECT id, saved FROM books
       WHERE source = 'import' AND title = ? AND raw_content = ? AND deleted_at IS NULL
       ORDER BY saved DESC, last_read_at DESC LIMIT 1`,
      [title, rawContent],
    ),
  );
  if (known) {
    if (!known.saved) await setBookSaved(db, known.id, 1);
    return known.id;
  }
  const id = generateId();
  const now = new Date().toISOString();
  await db.runAsync(
    `INSERT OR IGNORE INTO books (id, title, author, source, raw_content, created_at, updated_at)
     VALUES (?, ?, '', 'import', ?, ?, ?)`,
    [id, title, rawContent, now, now],
  );
  return id;
}

/** Put a book in the library, or take it out and leave it among the recent ones. */
export async function setBookSaved(db: WrappedUserDb, bookId: string, saved: 0 | 1) {
  if (!saved) {
    // Noted for the push filter, unless this device has never begun to sync.
    await db.runAsync(
      `INSERT OR IGNORE INTO sync_meta (key, value)
       SELECT ? || id, '1' FROM books WHERE id = ? AND saved = 1
         AND EXISTS (SELECT 1 FROM sync_meta WHERE key = 'remote_schema_version')`,
      [REMOVED_BOOK_KEY, bookId],
    );
  }
  await db.runAsync("UPDATE books SET saved = ?, updated_at = ? WHERE id = ?", [
    saved,
    new Date().toISOString(),
    bookId,
  ]);
}

/** Drop unsaved books and articles added before `cutoff`. */
export async function dropStaleUnsaved(db: WrappedUserDb, cutoff: string) {
  await db.runAsync(
    `DELETE FROM books WHERE saved = 0 AND created_at < ? AND deleted_at IS NULL
     AND NOT ${UNSENT_REMOVAL}`,
    [cutoff],
  );
}

/** Drop all but the ten newest unsaved books. Articles have a cap of their own. */
export async function capUnsavedBooks(db: WrappedUserDb) {
  await db.runAsync(
    `DELETE FROM books WHERE saved = 0 AND deleted_at IS NULL AND source != 'article'
     AND NOT ${UNSENT_REMOVAL}
     AND id NOT IN (SELECT id FROM books WHERE saved = 0 AND deleted_at IS NULL AND source != 'article' ORDER BY created_at DESC LIMIT 10)`,
    [],
  );
}
