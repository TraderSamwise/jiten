import type * as SQLite from "expo-sqlite";

import { shouldDeEmphasize } from "@/lib/tags";
import { getAcceptedReadings, toHira } from "@/lib/typing-utils";
import { kanjiSpellingOf } from "@/lib/word-spelling";
import type { DictEntry } from "./types";
import { getEntries } from "./search";

/**
 * For each of these words, how others with its spelling are read: 人気 is にんき and ひとけ. Those in `listIds` count,
 * and of the rest the common ones, as 山 is no さん by itself.
 */
export async function readOtherReadings(
  dictDb: SQLite.SQLiteDatabase,
  entries: DictEntry[],
  listIds: number[],
): Promise<Map<number, string[]>> {
  const spellings = [...new Set(entries.flatMap((entry) => kanjiSpellingOf(entry) ?? []))];
  const rows = await dictDb.getAllAsync<{ id: number }>(
    "SELECT DISTINCT entry_id AS id FROM kanji WHERE text IN (SELECT value FROM json_each(?))",
    [JSON.stringify(spellings)],
  );
  const inList = new Set(listIds);
  const readings = new Map<string, string[]>();
  for (const { id, common, kanji, kana } of await getEntries(
    dictDb,
    rows.map((row) => row.id),
  )) {
    const isInUse = (form: { common: boolean; tags: string[] }) =>
      !shouldDeEmphasize(form.tags) && (inList.has(id) || (common && form.common));
    for (const { text } of kanji.filter(isInUse)) {
      const others = kana.filter(isInUse).map((form) => form.text);
      readings.set(text, [...(readings.get(text) ?? []), ...others]);
    }
  }
  return new Map(
    entries.map((entry) => {
      const own = new Set(getAcceptedReadings(entry).map(toHira));
      const all = readings.get(kanjiSpellingOf(entry) ?? "") ?? [];
      const others = all.filter((kana) => !own.has(toHira(kana)));
      return [entry.id, [...new Set(others)]];
    }),
  );
}
