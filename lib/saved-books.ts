import { aozoraTitle, decodeHtmlEntities, parseStoredBook } from "@tradersamwise/jiten-reader-core";
import { REMOVED_BOOK, REMOVED_BOOK_KEY, SENT_BOOK, UNSENT_REMOVAL } from "@/db/sync-helpers";
import { generateId } from "@/db/helpers";
import { startsEdit } from "@/db/web-lock";
import type { WrappedUserDb } from "@/db/user-db";
import { withLimit } from "@/lib/with-limit";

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
  createdAt: string;
  hasText: 0 | 1;
}

// The first builds noted only the Aozora number.
const SOURCE_ID = "CAST(COALESCE(source_id, aozora_id) AS TEXT)";

/** Everything stored under these ids of a site, also what is of another book by now. */
function findStored(db: WrappedUserDb, source: DownloadSource, sourceIds: string[]) {
  return db.getAllAsync<StoredBook>(
    `SELECT id, ${SOURCE_ID} AS sourceId, saved, title, created_at AS createdAt,
       raw_content IS NOT NULL AS hasText
     FROM books
     WHERE source = ? AND ${SOURCE_ID} IN (${sourceIds.map(() => "?").join(",")})
       AND deleted_at IS NULL
     ORDER BY saved, last_read_at`,
    [source, ...sourceIds],
  );
}

function isCopyOf({ title, createdAt }: StoredBook, { titleEnd = "", numberedAt = "" }: SiteBook) {
  // Builds before 28 December 2026 stored a title with its entities, such as &amp;.
  const isSameTitle = title.endsWith(titleEnd) || decodeHtmlEntities(title).endsWith(titleEnd);
  return isSameTitle && createdAt >= numberedAt;
}

const isOutdated = (createdAt: string, { revisedAt = "" }: SiteBook) => createdAt < revisedAt;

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
    const { id, sourceId, saved, createdAt, hasText } = stored;
    const book = listed.get(sourceId)!;
    if (!hasText || !isCopyOf(stored, book)) continue;
    const copy = { id, sourceId, saved, isOutdated: isOutdated(createdAt, book) };
    if (copy.isOutdated && copies.get(sourceId)?.isOutdated === false) continue;
    copies.set(sourceId, copy);
  }
  return copies;
}

/** The copy to use from now on, in the library if it is to be `saved`. */
async function takeStored(
  db: WrappedUserDb,
  source: DownloadSource,
  book: SiteBook,
  saved: 0 | 1,
): Promise<LibraryCopy | undefined> {
  const copy = (await startsEdit(findDownloaded(db, source, [book]))).get(book.sourceId);
  if (!copy || copy.saved >= saved) return copy;
  await setBookSaved(db, copy.id, saved);
  return { ...copy, saved };
}

/** Whether an account has ever had the books here. */
const HAS_SYNCED = `EXISTS (
  SELECT 1 FROM sync_meta WHERE key IN ('data_owner', 'remote_schema_version'))`;

/** How long a tap waits for the cloud before the site is asked. */
const CLOUD_LIMIT_MS = 10_000;

/**
 * Give a copy that a sync brought without its text the one the cloud has, which `textOf` gets
 * by its id. The place in it belongs to that text, and the site's can be another by now.
 */
export async function addFromCloud(
  db: WrappedUserDb,
  source: DownloadSource,
  book: SiteBook,
  saved: 0 | 1,
  textOf: (id: string) => Promise<string | null>,
): Promise<LibraryCopy | undefined> {
  const stored = await startsEdit(findStored(db, source, [book.sourceId]));
  const rank = ({ createdAt }: StoredBook) => Number(isOutdated(createdAt, book));
  // In the order in which `findDownloaded()` prefers them.
  const copies = stored
    .reverse()
    .filter((copy) => isCopyOf(copy, book))
    .sort((a, b) => rank(a) - rank(b));
  const search = async () => {
    for (const { id } of copies) {
      const text = await textOf(id);
      if (text) return { id, text };
    }
  };
  if (!copies.some((copy) => copy.hasText)) {
    const found = await withLimit(search(), CLOUD_LIMIT_MS).catch((err) =>
      console.warn("[Reader] The cloud gave no text:", err),
    );
    if (found) {
      // The text is as old as the copy, which keeps its date: that tells if it was revised since.
      await db.runAsync(
        `UPDATE books SET raw_content = ?
         WHERE id = ? AND raw_content IS NULL AND deleted_at IS NULL`,
        [found.text, found.id],
      );
    }
  }
  // Also one that a sync brought meanwhile.
  return takeStored(db, source, book, saved);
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
  await db.runAsync(
    // As a recent book of today, or the next clean-up of old ones would drop it.
    `UPDATE books SET raw_content = ?, created_at = CASE saved WHEN 0 THEN ? ELSE created_at END
     WHERE source = ? AND ${SOURCE_ID} = ? AND deleted_at IS NULL AND raw_content IS NULL
       AND NOT ${isAnother}`,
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
  const copy = await takeStored(db, source, book, saved);
  if (!copy) throw new Error("The book could not be stored.");
  // Only for one more book. Its own older copies are not what has to make room for it.
  if (!saved && copy.id === id) await capUnsaved(db, "books", [id, ...others]);
  return copy;
}

/** 本 for 本 (1), as a browser names a file that it has downloaded before. */
const withoutNumber = (title: string) => title.replace(/ ?\(\d+\)$/, "");
const titleIn = (titles: string[]) => `title IN (${titles.map(() => "?").join(",")})`;

/**
 * The imported book that came here without its text, as from a backup or a sync, and that this is
 * most likely the text of. Builds have counted a text differently, so its length need only be
 * about the same, but not for 本 (2), which can be another volume. None if two are as likely.
 */
async function findWithoutText(
  db: WrappedUserDb,
  { titles, bases, author }: { titles: string[]; bases: string[]; author: string },
  rawContent: string,
  tried: string[],
) {
  const all = [...titles, ...bases];
  const found = await startsEdit(
    db.getAllAsync<{ id: string; title: string; author: string; saved: 0 | 1; length: number }>(
      `SELECT id, title, author, saved, total_chars AS length FROM books
       WHERE source = 'import' AND ${titleIn(all)} AND raw_content IS NULL AND deleted_at IS NULL`,
      all,
    ),
  );
  const books = found.filter(
    (book) => !tried.includes(book.id) && (!book.author || book.author === author),
  );
  if (books.length === 0) return;
  const { totalChars } = parseStoredBook("import", rawContent);
  const offBy = ({ length }: { length: number }) => Math.abs(length - totalChars);
  const named = books.filter((book) => titles.includes(book.title));
  const alike = named.filter((book) => book.length > 0 && offBy(book) <= totalChars / 10);
  const [book, next] =
    named.length === 0
      ? books.filter((book) => offBy(book) === 0)
      : alike.length > 0
        ? alike.sort((a, b) => offBy(a) - offBy(b))
        : // Never opened, or not since places were counted.
          named.filter(({ length }) => length === 0);
  if (!book || (next && offBy(next) === offBy(book))) return;
  return { ...book, isSameLength: offBy(book) === 0 };
}

const giveText = async (db: WrappedUserDb, id: string, rawContent: string) =>
  (
    await db.runAsync(
      "UPDATE books SET raw_content = ? WHERE id = ? AND raw_content IS NULL AND deleted_at IS NULL",
      [rawContent, id],
    )
  ).changes > 0;

/**
 * Store an imported file, or put the book it already is back in the library, with
 * the place that was reached in it. Returns its id. Another text under the same
 * name is another book.
 *
 * A text of Aozora's has the title and the author it begins with, as they are not shown in it.
 * One that was imported under the name of its file keeps that, and is known by it.
 *
 * With an account, `textOf` gets the text that the cloud has of a book. One that came without its
 * text gets that, as other devices have the same place in it, and else the file's.
 */
export async function addImported(
  db: WrappedUserDb,
  fileName: string,
  rawContent: string,
  textOf?: (id: string) => Promise<string | null>,
  /** Books that could not be given the text. */
  tried: string[] = [],
): Promise<string> {
  const ownName = fileName.replace(/\.txt$/i, "");
  // A Mac writes が as two characters.
  const name = ownName.normalize("NFC").trim() || "Imported Book";
  const { title, author } = aozoraTitle(rawContent) ?? { title: name, author: "" };
  const titles = [title, name, ownName, name.normalize("NFD")];
  const findText = (names: string[]) =>
    startsEdit(
      db.getFirstAsync<{ id: string; saved: 0 | 1 }>(
        `SELECT id, saved FROM books
         WHERE source = 'import' AND ${titleIn(names)} AND raw_content = ? AND deleted_at IS NULL
         ORDER BY saved DESC, last_read_at DESC LIMIT 1`,
        [...names, rawContent],
      ),
    );
  const open = async ({ id, saved }: { id: string; saved: 0 | 1 }) => {
    if (!saved) await setBookSaved(db, id, 1);
    return id;
  };

  const known = await findText(titles);
  if (known) return open(known);
  const bases = titles.map(withoutNumber);
  const first = await findText(bases);
  // Of 本 (1) a book 本 that lacks the text counts only if none has it.
  const names = { titles, bases: first ? [] : bases, author };
  const book = await findWithoutText(db, names, rawContent, tried);
  if (book) {
    const inCloud =
      textOf && (await withLimit(textOf(book.id), CLOUD_LIMIT_MS).catch(() => undefined));
    // Without an answer it is only sure of a text that is as long as the one that was read.
    const isSure = !textOf || inCloud !== undefined || book.isSameLength;
    if (isSure) {
      const isGiven = await giveText(db, book.id, inCloud || rawContent);
      if (isGiven && (!inCloud || inCloud === rawContent)) {
        return open(book);
      }
      // It has another text by now, or is deleted.
      return addImported(db, fileName, rawContent, textOf, [...tried, book.id]);
    }
  }

  if (first) return open(first);

  const id = generateId();
  const now = new Date().toISOString();
  await db.runAsync(
    `INSERT OR IGNORE INTO books (id, title, author, source, raw_content, created_at, updated_at)
     VALUES (?, ?, ?, 'import', ?, ?, ?)`,
    [id, title, author, rawContent, now, now],
  );
  return id;
}

/**
 * Delete a book. Its text goes at once if no other device can know the book, which was only
 * previewed or is on a device that never synced. Otherwise a later sync drops it.
 */
export async function deleteBook(db: WrappedUserDb, bookId: string) {
  const now = new Date().toISOString();
  await db.runAsync(
    `UPDATE books SET deleted_at = ?, updated_at = ?,
       raw_content = CASE WHEN ${SENT_BOOK} AND ${HAS_SYNCED} THEN raw_content END
     WHERE id = ?`,
    [now, now, bookId],
  );
}

/** What to tell the reader of a book that is here without its text, or null if there is none. */
export async function describeMissingText(
  db: WrappedUserDb,
  bookId: string,
  { canSync, hasSyosetu }: { canSync: boolean; hasSyosetu: boolean },
): Promise<string | null> {
  const book = await db.getFirstAsync<{ title: string; source: string; hasTwin: 0 | 1 }>(
    `SELECT title, source, EXISTS (
       SELECT 1 FROM books twin WHERE twin.title = books.title AND twin.source = books.source
         AND twin.raw_content IS NOT NULL AND twin.deleted_at IS NULL) AS hasTwin
     FROM books WHERE id = ? AND raw_content IS NULL AND deleted_at IS NULL`,
    [bookId],
  );
  if (!book) return null;
  const missing = `The text of “${book.title}” is not on this device.`;
  const again = {
    import: "import its file again.",
    article: "open the page again and share it to Jiten.",
    aozora: "download it again.",
    syosetu: hasSyosetu && "download it again.",
  }[book.source];
  const sync = canSync ? " The next sync brings it if another device has sent it." : "";
  if (book.source === "import" && book.hasTwin)
    return `${missing}${sync} Your library has another book of that name. If that is not the same, import the file again.`;
  if (!again) return missing + sync;
  return canSync
    ? `${missing}${sync} Otherwise, ${again}`
    : `${missing} ${again[0].toUpperCase()}${again.slice(1)}`;
}

/** Put a book in the library, or take it out and leave it among the recent ones. */
export async function setBookSaved(db: WrappedUserDb, bookId: string, saved: 0 | 1) {
  if (!saved) {
    // Noted for the push filter, unless no account has ever had the books here.
    await db.runAsync(
      `INSERT OR IGNORE INTO sync_meta (key, value)
       SELECT ? || id, '1' FROM books WHERE id = ? AND saved = 1
         AND ${HAS_SYNCED}`,
      [REMOVED_BOOK_KEY, bookId],
    );
  }
  await db.runAsync("UPDATE books SET saved = ?, updated_at = ? WHERE id = ?", [
    saved,
    new Date().toISOString(),
    bookId,
  ]);
}

/** When a book was added, or last opened if that was later. */
const LAST_USED = "MAX(created_at, COALESCE(last_read_at, ''))";

const MOST_UNSAVED = 10;
type Kind = "books" | "articles";

/** The unsaved ones beyond the `most` that were last used. Articles have a cap of their own. */
const beyond = (kind: Kind, most: number, lastUsed = LAST_USED) => {
  const unsaved = `saved = 0 AND deleted_at IS NULL
     AND source ${kind === "articles" ? "=" : "!="} 'article'`;
  return `${unsaved}
     AND NOT ${UNSENT_REMOVAL}
     AND id NOT IN (SELECT id FROM books WHERE ${unsaved} ORDER BY ${lastUsed} DESC LIMIT ${most})`;
};
const idsIn = (ids: string[]) => `id IN (${ids.map(() => "?").join(",")})`;

/** Those that have to make room for one more. */
export const findPushedOut = (db: WrappedUserDb, kind: Kind) =>
  db.getAllAsync<{ id: string; title: string }>(
    `SELECT id, title FROM books WHERE ${beyond(kind, MOST_UNSAVED - 1)}`,
  );

/**
 * Drop all but the ten unsaved books last used and `spared`. With `only`, which the user was told
 * of, no others.
 */
export async function capUnsaved(
  db: WrappedUserDb,
  kind: Kind,
  spared: string[] = [],
  only?: string[],
) {
  await db.runAsync(
    `DELETE FROM books WHERE ${beyond(kind, MOST_UNSAVED)}
     AND NOT ${idsIn(spared)}${only ? ` AND ${idsIn(only)}` : ""}`,
    [...spared, ...(only ?? [])],
  );
}

/**
 * A sync brings all that another device took out of its library, whatever the number. Of these the
 * ones beyond ten go, and no others: a preview is on this device alone, and may be half read. To
 * take one out counts as using it, or it could go the moment after.
 */
export async function capRemoved(db: WrappedUserDb) {
  for (const kind of ["books", "articles"] as const)
    await db.runAsync(
      `DELETE FROM books
       WHERE ${beyond(kind, MOST_UNSAVED, `MAX(${LAST_USED}, updated_at)`)} AND ${REMOVED_BOOK}`,
    );
}
