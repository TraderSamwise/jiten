import type * as SQLite from "expo-sqlite";
import type { DictEntry } from "./types";
import { plainSpelling, soundOf } from "@/lib/heard-word";

/**
 * Whether a transcript is another word that is said like this one: speech recognition picks one of
 * them, and 橋 may have been said for 箸. Only by readings in use, or 生 would also be き.
 */
export async function isSaidLike(
  dictDb: SQLite.SQLiteDatabase,
  transcript: string,
  entry: DictEntry,
): Promise<boolean> {
  const spelling = plainSpelling(transcript);
  // The dictionary has Ｘ線 with a wide letter.
  const wide = spelling.replace(/[!-~]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) + 0xfee0));
  const rows = await dictDb.getAllAsync<{ text: string }>(
    `SELECT DISTINCT kana.text FROM kanji JOIN kana ON kana.entry_id = kanji.entry_id
     WHERE kanji.text IN (?, ?) AND kana.common = 1`,
    [spelling, wide],
  );
  const own = new Set(entry.kana.map((form) => soundOf(form.text)));
  return rows.some(({ text }) => own.has(soundOf(text)));
}
