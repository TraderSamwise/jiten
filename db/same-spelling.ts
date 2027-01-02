import type * as SQLite from "expo-sqlite";

import { shouldDeEmphasize } from "@/lib/tags";
import { getAcceptedReadings, getTargetReading, toHira } from "@/lib/typing-utils";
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
  for (const other of await getEntries(
    dictDb,
    rows.map((row) => row.id),
  )) {
    const isInList = inList.has(other.id);
    if (!isInList && !other.common) continue;
    const isInUse = (form: { common: boolean; tags: string[] }) =>
      !shouldDeEmphasize(form.tags) && (form.common || isInList);
    // Its rare ones may belong to another of its spellings: たにんごと is 他人事, not 人事.
    const first = isInList ? getTargetReading(other) : null;
    const others = other.kana.filter((form) => form.common || form.text === first);
    for (const { text } of other.kanji.filter(isInUse)) {
      readings.set(text, [...(readings.get(text) ?? []), ...others.map((form) => form.text)]);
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
