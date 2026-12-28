import { decodeHtmlEntities } from "@tradersamwise/jiten-reader-core";
import { REMOVED_BOOK_KEY, UNSENT_REMOVAL } from "@/db/sync-helpers";
import { generateId } from "@/db/helpers";
import { startsEdit } from "@/db/web-lock";
import type { WrappedUserDb } from "@/db/user-db";

export type DownloadSource = "aozora" | "syosetu";

/** A book as its site lists it. The times are written as those in the database. */
export interface SiteBook {
  sourceId: string;
  /** How the title of a copy ends, on a site that can give the id to another book. */
  titleEnd?: string;
  /** Since when the site is known to use the id for this book. */
  numberedAt?: string;
  /** When its text was last changed. */
  revisedAt?: string;
}

export interface DownloadedBook extends SiteBook {
  source: DownloadSource;
  title: string;
  author: string;
  rawContent: string;
}

export interface LibraryCopy {
  id: string;
  sourceId: string;
  saved: 0 | 1;
  /** The text was changed on the site after this copy was made. */
  isOutdated: boolean;
}

interface StoredBook extends Omit<LibraryCopy, "isOutdated"> {
  title: string;
  /** When its text was downloaded. */
  textAt: string;
  hasText: 0 | 1;
}

// The first builds noted only the Aozora number.
const SOURCE_ID = "CAST(COALESCE(source_id, aozora_id) AS TEXT)";

/**
 * `sync_meta` key prefix for when this device downloaded the text of a book that had
 * come without it. Not in the book, whose dates the other devices get.
 */
const TEXT_AT_KEY = "book_text_at:";

/** Everything stored under these ids of a site, also what is of another book by now. */
function findStored(db: WrappedUserDb, source: DownloadSource, sourceIds: string[]) {
  return db.getAllAsync<StoredBook>(
    `SELECT id, ${SOURCE_ID} AS sourceId, saved, title,
       COALESCE((SELECT value FROM sync_meta WHERE key = ? || id), created_at) AS textAt,
       raw_content IS NOT NULL AS hasText
     FROM books
     WHERE source = ? AND ${SOURCE_ID} IN (${sourceIds.map(() => "?").join(",")})
       AND deleted_at IS NULL
     ORDER BY saved, last_read_at`,
    [TEXT_AT_KEY, source, ...sourceIds],
  );
}

function isCopyOf({ title, textAt }: StoredBook, { titleEnd = "", numberedAt = "" }: SiteBook) {
  // Builds before 28 December 2026 stored a title with its entities, such as &amp;.
  const isSameTitle = title.endsWith(titleEnd) || decodeHtmlEntities(title).endsWith(titleEnd);
  return isSameTitle && textAt >= numberedAt;
}

/**
 * The copies in the library of these books of a site, by the site's id for them.
 * Of several copies, one with the text of today, then a saved one, then the last
 * read. A row that came from another device without its text is no copy yet:
 * there is nothing to open.
 */
export async function findDownloaded(
  db: WrappedUserDb,
  source: DownloadSource,
  books: SiteBook[],
): Promise<Map<string, LibraryCopy>> {
  const listed = new Map(books.map((book) => [book.sourceId, book]));
  const copies = new Map<string, LibraryCopy>();
  for (const stored of await findStored(db, source, [...listed.keys()])) {
    const { id, sourceId, saved, textAt, hasText } = stored;
    const book = listed.get(sourceId)!;
    if (!hasText || !isCopyOf(stored, book)) continue;
    const isOutdated = textAt < (book.revisedAt ?? "");
    if (isOutdated && copies.get(sourceId)?.isOutdated === false) continue;
    copies.set(sourceId, { id, sourceId, saved, isOutdated });
  }
  return copies;
}

/** Store a download, unless a copy came while it was on its way. Returns the copy to use. */
export async function addDownloaded(
  db: WrappedUserDb,
  book: DownloadedBook,
  saved: 0 | 1,
): Promise<LibraryCopy> {
  const { source, sourceId, title, author, rawContent, numberedAt = "", revisedAt = "" } = book;
  const now = new Date().toISOString();
  // Not before what the site says, or on a device whose clock is slow it would be no copy.
  const createdAt = [now, numberedAt, revisedAt].sort()[2];
  const id = generateId();
  const others = (await startsEdit(findStored(db, source, [sourceId])))
    .filter((stored) => !isCopyOf(stored, book))
    .map((stored) => stored.id);
  const isAnother = `id IN (${others.map(() => "?").join(",")})`;
  const withoutText = `source = ? AND ${SOURCE_ID} = ? AND deleted_at IS NULL
    AND raw_content IS NULL AND NOT ${isAnother}`;
  await db.runAsync(
    `INSERT OR REPLACE INTO sync_meta (key, value)
     SELECT ? || id, ? FROM books WHERE ${withoutText}`,
    [TEXT_AT_KEY, createdAt, source, sourceId, ...others],
  );
  await db.runAsync(
    // As a recent book of today, or the next clean-up of old ones would drop it.
    `UPDATE books SET raw_content = ?, created_at = CASE saved WHEN 0 THEN ? ELSE created_at END
     WHERE ${withoutText}`,
    [rawContent, createdAt, source, sourceId, ...others],
  );
  // In one statement, so that two downloads of a book cannot both find none.
  await db.runAsync(
    `INSERT OR IGNORE INTO books (id, title, author, aozora_id, source, source_id, raw_content, saved, created_at, updated_at)
     SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
     WHERE NOT EXISTS (
       SELECT 1 FROM books WHERE source = ? AND ${SOURCE_ID} = ? AND deleted_at IS NULL
         AND NOT ${isAnother}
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
      createdAt,
      now,
      source,
      sourceId,
      ...others,
    ],
  );
  const copy = (await startsEdit(findDownloaded(db, source, [book]))).get(sourceId);
  if (!copy) throw new Error("The book could not be stored.");
  if (saved && !copy.saved) {
    await setBookSaved(db, copy.id, 1);
    return { ...copy, saved };
  }
  // Only for one more book. Its own older copies are not what has to make room for it.
  if (!saved && copy.id === id) await capUnsavedBooks(db, [id, ...others]);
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

/** Drop all but the ten newest unsaved books and `spared`. Articles have a cap of their own. */
export async function capUnsavedBooks(db: WrappedUserDb, spared: string[] = []) {
  await db.runAsync(
    `DELETE FROM books WHERE saved = 0 AND deleted_at IS NULL AND source != 'article'
     AND NOT ${UNSENT_REMOVAL}
     AND id NOT IN (SELECT id FROM books WHERE saved = 0 AND deleted_at IS NULL AND source != 'article' ORDER BY created_at DESC LIMIT 10)
     AND id NOT IN (${spared.map(() => "?").join(",")})`,
    spared,
  );
}
