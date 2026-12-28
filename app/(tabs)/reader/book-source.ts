import { parseStoredBook } from "@tradersamwise/jiten-reader-core";
import type { ReaderBookRecord, ReaderBookSource } from "@tradersamwise/jiten-reader-react-native";

/** Until March 2026 a place was the share of the book read, in `scroll_position`. */
function readPlace(row: any): Pick<ReaderBookRecord, "charOffset" | "totalChars"> {
  if (row.char_offset || !row.scroll_position || !row.raw_content)
    return { charOffset: row.char_offset ?? 0, totalChars: row.total_chars ?? 0 };
  // Aozora's own ruby reaches the page as markup, where readings are not counted.
  const text =
    row.source === "aozora"
      ? row.raw_content.replace(/<(rt|rp)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "")
      : row.raw_content;
  const { totalChars } = parseStoredBook(row.source, text);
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
  userDb: {
    getFirstAsync<T = any>(sql: string, params?: any): Promise<T | null>;
    runAsync(sql: string, params?: any): Promise<unknown>;
  },
  markDirty: () => void,
): ReaderBookSource {
  return {
    async loadBook(bookId) {
      const row = await userDb.getFirstAsync<any>("SELECT * FROM books WHERE id = ?", [bookId]);
      return row ? parseReaderBookRow(row) : null;
    },
    async saveProgress({ bookId, charOffset, totalChars, readComplete }) {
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
      await userDb.runAsync("UPDATE books SET font_size = ?, updated_at = ? WHERE id = ?", [
        fontSize,
        new Date().toISOString(),
        bookId,
      ]);
      markDirty();
    },
    async markOpened(bookId) {
      const now = new Date().toISOString();
      await userDb.runAsync("UPDATE books SET last_read_at = ?, updated_at = ? WHERE id = ?", [
        now,
        now,
        bookId,
      ]);
      markDirty();
    },
  };
}
