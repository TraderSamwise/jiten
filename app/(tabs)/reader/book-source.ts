import { lengthBeforeBars } from "@tradersamwise/jiten-reader-core";
import type { ReaderBookRecord, ReaderBookSource } from "@tradersamwise/jiten-reader-react-native";
import { saveLetterSize } from "@/db/letter-sizes";
import type { WrappedUserDb } from "@/db/user-db";
import { startsEdit } from "@/db/web-lock";
import { seedDefaultBookIfNeeded } from "@/lib/seed-default-lists";

/** Until March 2026 a place was the share of the book read, in `scroll_position`. */
function readPlace(row: any): Pick<ReaderBookRecord, "charOffset" | "totalChars"> {
  if (row.char_offset || !row.scroll_position || !row.raw_content)
    return { charOffset: row.char_offset ?? 0, totalChars: row.total_chars ?? 0 };
  // In the count of then, which the reader converts with the place.
  const totalChars = lengthBeforeBars(row.source, row.raw_content);
  return { charOffset: Math.round(row.scroll_position * totalChars), totalChars };
}

function parseReaderBookRow(row: any): ReaderBookRecord {
  return {
    id: row.id,
    title: row.title,
    source: row.source ?? "import",
    rawContent: row.raw_content ?? null,
    ...readPlace(row),
    fontSize: row.font_size ?? 22,
    readComplete: !!row.read_complete,
    saved: row.saved ?? 1,
  };
}

export function createJitenReaderBookSource(
  userDb: WrappedUserDb,
  markDirty: () => void,
): ReaderBookSource {
  /** The `updated_at` of the book as it was last read. */
  let loadedVersion: string | null = null;
  return {
    async loadBook(bookId) {
      const read = () =>
        userDb.getFirstAsync<any>("SELECT * FROM books WHERE id = ? AND deleted_at IS NULL", [
          bookId,
        ]);
      let row = await read();
      if (!row?.raw_content) {
        // Otherwise only the library makes the starter book, and a link can come before it.
        await seedDefaultBookIfNeeded(userDb).catch((err) =>
          console.error("[reader] could not make the starter book", err),
        );
        row = await read();
      }
      loadedVersion = row?.updated_at ?? null;
      return row ? parseReaderBookRow(row) : null;
    },
    async saveProgress({ bookId, charOffset, totalChars, readComplete, isDerived }) {
      if (isDerived) {
        // A newer row that a sync brought meanwhile keeps its own place. One that only got
        // another font size, or was saved to the library, is still at this one.
        await userDb.runAsync(
          "UPDATE books SET char_offset = ?, scroll_position = 0, total_chars = ?, read_complete = COALESCE(?, read_complete) WHERE id = ? AND (updated_at = ? OR char_offset = ?)",
          [
            charOffset,
            totalChars,
            readComplete == null ? null : Number(readComplete),
            bookId,
            loadedVersion,
            charOffset,
          ],
        );
        return;
      }
      await userDb.runAsync(
        "UPDATE books SET char_offset = COALESCE(?, char_offset), scroll_position = CASE WHEN ? IS NULL THEN scroll_position ELSE 0 END, total_chars = COALESCE(?, total_chars), read_complete = COALESCE(?, read_complete), updated_at = ? WHERE id = ?",
        [
          charOffset ?? null,
          charOffset ?? null,
          totalChars ?? null,
          readComplete == null ? null : Number(readComplete),
          new Date().toISOString(),
          bookId,
        ],
      );
      markDirty();
    },
    async savePreferences({ bookId, fontSize }) {
      if (fontSize == null) return;
      // Another window refuses the BEGIN, which is not reported as an edit by itself.
      await startsEdit(saveLetterSize(userDb, bookId, fontSize));
      markDirty();
    },
    async markOpened(bookId) {
      // Not an edit, so `updated_at` stays: a book opened before the first sync would win over
      // the place read on another device since. It is sent with the next place saved here.
      await userDb.runAsync("UPDATE books SET last_read_at = ? WHERE id = ?", [
        new Date().toISOString(),
        bookId,
      ]);
    },
  };
}
