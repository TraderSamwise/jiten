import { REMOVED_BOOK_KEY, UNSENT_REMOVAL } from "@/db/sync-helpers";
import type { WrappedUserDb } from "@/db/user-db";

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
