import type { SQLiteDatabase } from "expo-sqlite";
import { toHiragana, toKatakana } from "wanakana";
import { hasJapanese } from "@tradersamwise/jiten-reader-core";
import { baseForms } from "./english-forms";
import { normalizeQuery } from "./search";
import type { CounterEntry, CounterReading } from "./types";

interface CounterRow {
  counter_id: number;
  counter_kanji: string;
  counter_reading: string;
  counter_gloss: string | null;
  number: string;
  number_kanji: string;
  combined_kanji: string;
  reading: string;
}

function groupRows(rows: CounterRow[]): CounterEntry[] {
  const map = new Map<
    number,
    { entry: Omit<CounterEntry, "readings">; readings: CounterReading[] }
  >();

  for (const row of rows) {
    let group = map.get(row.counter_id);
    if (!group) {
      group = {
        entry: {
          counterId: row.counter_id,
          counterKanji: row.counter_kanji,
          counterReading: row.counter_reading,
          counterGloss: row.counter_gloss,
        },
        readings: [],
      };
      map.set(row.counter_id, group);
    }
    group.readings.push({
      number: row.number,
      numberKanji: row.number_kanji,
      combinedKanji: row.combined_kanji,
      reading: row.reading,
    });
  }

  return [...map.values()].map(({ entry, readings }) => ({ ...entry, readings }));
}

/**
 * Search counters in the extended DB.
 * Japanese input → prefix match on counter_kanji and counter_reading.
 * English/romaji input → romaji→kana match + words of counter_gloss + nouns that are counted so.
 * Returns full counter entries with all 11 readings each.
 */
export async function searchCounters(
  extDb: SQLiteDatabase,
  dictDb: SQLiteDatabase | null,
  query: string,
  limit: number = 20,
): Promise<CounterEntry[]> {
  const trimmed = normalizeQuery(query)
    .replace(/[%_]/g, "")
    // 3 本, but not "100 mon", which is part of a meaning.
    .replace(/^(\d+)\s+(?![!-~])/, "$1");
  if (!trimmed) return [];

  try {
    const counterIds = hasJapanese(trimmed)
      ? await matchJapanese(extDb, trimmed, limit)
      : await matchEnglishRomaji(extDb, dictDb, trimmed, limit);

    if (counterIds.length === 0) return [];

    // Fetch all readings for matched counters
    const placeholders = counterIds.map(() => "?").join(",");
    const rows = await extDb.getAllAsync<CounterRow>(
      `SELECT counter_id, counter_kanji, counter_reading, counter_gloss,
              number, number_kanji, combined_kanji, reading
       FROM counter_readings
       WHERE counter_id IN (${placeholders})
       ORDER BY counter_id, CASE number WHEN '何' THEN 11 ELSE CAST(number AS INTEGER) END`,
      counterIds,
    );

    return groupRows(rows).sort(
      (a, b) => counterIds.indexOf(a.counterId) - counterIds.indexOf(b.counterId),
    );
  } catch {
    return [];
  }
}

/**
 * Get a single counter by ID with all its readings.
 */
export async function getCounter(
  extDb: SQLiteDatabase,
  counterId: number,
): Promise<CounterEntry | null> {
  const rows = await extDb.getAllAsync<CounterRow>(
    `SELECT counter_id, counter_kanji, counter_reading, counter_gloss,
            number, number_kanji, combined_kanji, reading
     FROM counter_readings
     WHERE counter_id = ?
     ORDER BY CASE number WHEN '何' THEN 11 ELSE CAST(number AS INTEGER) END`,
    [counterId],
  );

  if (rows.length === 0) return null;
  return groupRows(rows)[0];
}

/** Dictionaries before version 33 do not say which counters go with a noun. */
async function hasNounCounters(dictDb: SQLiteDatabase): Promise<boolean> {
  const tables = await dictDb.getAllAsync(
    "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'noun_counters'",
    [],
  );
  return tables.length > 0;
}

/** The ids of the nouns that are counted with a counter, the most common first, by a column of version 32. */
export async function getNounsForCounter(
  dictDb: SQLiteDatabase,
  counterId: number,
): Promise<number[]> {
  if (!(await hasNounCounters(dictDb))) return [];
  const rows = await dictDb.getAllAsync<{ id: number }>(
    `SELECT e.id FROM noun_counters nc JOIN entries e ON e.id = nc.entry_id
     WHERE nc.counter_id = ?
     ORDER BY e.frequency DESC, e.id`,
    [counterId],
  );
  return rows.map(({ id }) => id);
}

export type CounterOfWord = Omit<CounterEntry, "readings">;

/** The counters of a noun, the usual one first. Their names are in the extended data. */
export async function getCountersForWord(
  dictDb: SQLiteDatabase,
  extDb: SQLiteDatabase,
  entryId: number,
): Promise<CounterOfWord[]> {
  if (!(await hasNounCounters(dictDb))) return [];
  const pairs = await dictDb.getAllAsync<{ counter_id: number }>(
    "SELECT counter_id FROM noun_counters WHERE entry_id = ? ORDER BY place",
    [entryId],
  );
  if (pairs.length === 0) return [];
  const ids = pairs.map(({ counter_id }) => counter_id);
  const counters = await extDb.getAllAsync<CounterOfWord>(
    `SELECT DISTINCT counter_id AS counterId, counter_kanji AS counterKanji,
            counter_reading AS counterReading, counter_gloss AS counterGloss
     FROM counter_readings WHERE counter_id IN (${ids.map(() => "?").join(",")})`,
    ids,
  );
  return counters.sort((a, b) => ids.indexOf(a.counterId) - ids.indexOf(b.counterId));
}

/**
 * Japanese input: a counter (本, ほん) or a number with it (三本, 3本, さんぼん), or the
 * beginning of one. Whole counters first, then whole counted forms.
 */
async function matchJapanese(
  extDb: SQLiteDatabase,
  input: string,
  limit: number,
): Promise<number[]> {
  const rows = await extDb.getAllAsync<{ counter_id: number }>(
    `WITH q AS (SELECT ? AS typed, ? AS hiragana, ? AS katakana)
     SELECT counter_id FROM counter_readings, q
     WHERE counter_kanji LIKE typed || '%' OR combined_kanji LIKE typed || '%'
           OR number || counter_kanji LIKE typed || '%'
           OR counter_reading LIKE hiragana || '%' OR counter_reading LIKE katakana || '%'
           OR reading LIKE hiragana || '%' OR reading LIKE typed || '%'
     GROUP BY counter_id
     ORDER BY MIN(CASE
       WHEN counter_kanji = typed OR counter_reading IN (hiragana, katakana) THEN 0
       WHEN typed IN (combined_kanji, number || counter_kanji, reading) OR reading = hiragana THEN 1
       WHEN counter_kanji LIKE typed || '%' OR counter_reading LIKE hiragana || '%'
            OR counter_reading LIKE katakana || '%' THEN 2
       ELSE 3
     END), counter_id
     LIMIT ?`,
    [input, toHiragana(input), toKatakana(input), limit],
  );
  return rows.map((r) => r.counter_id);
}

/** English/romaji input: the kana it stands for, then what the counters count or are described as. */
async function matchEnglishRomaji(
  extDb: SQLiteDatabase,
  dictDb: SQLiteDatabase | null,
  input: string,
  limit: number,
): Promise<number[]> {
  const typed = input.toLowerCase();
  const hiragana = toHiragana(typed);
  const byKana =
    hiragana === typed
      ? []
      : await extDb.getAllAsync<{ counter_id: number }>(
          `SELECT DISTINCT counter_id FROM counter_readings
           WHERE counter_reading LIKE ?
           ORDER BY CASE WHEN counter_reading = ? THEN 0 ELSE 1 END
           LIMIT ?`,
          [`${hiragana}%`, hiragana, limit],
        );
  const words = [typed, ...baseForms(typed)];
  const described = await matchDescriptions(extDb, words);
  const counting = dictDb
    ? await matchNouns(dictDb, words).catch((err) => {
        console.warn("could not look among the nouns:", err);
        return [];
      })
    : [];
  const ids = [
    ...byKana.map((row) => row.counter_id),
    ...counting,
    ...described.byWord,
    ...described.byBeginning,
  ];
  return [...new Set(ids)].slice(0, limit);
}

/** Counters described with one of the words, or with one that begins as the first: never inside one. */
async function matchDescriptions(extDb: SQLiteDatabase, words: string[]) {
  const rows = await extDb.getAllAsync<{ id: number; gloss: string }>(
    `SELECT DISTINCT counter_id AS id, counter_gloss AS gloss FROM counter_readings
     WHERE counter_gloss IS NOT NULL ORDER BY counter_id`,
    [],
  );
  const escape = (word: string) => word.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
  const start = "(?<![\\p{L}\\p{N}])";
  const beginning = new RegExp(start + escape(words[0]), "iu");
  const any = words.map(escape).join("|");
  const word = new RegExp(`${start}(?:${any})(?:e?s)?(?![\\p{L}\\p{N}])`, "iu");
  const find = (pattern: RegExp) =>
    rows
      .map(({ id, gloss }) => ({ id, at: gloss.search(pattern) }))
      .filter(({ at }) => at >= 0)
      .sort((a, b) => Number(a.at > 0) - Number(b.at > 0))
      .map(({ id }) => id);
  return { byWord: find(word), byBeginning: find(beginning) };
}

/** "dog" of "dog (Canis (lupus) familiaris)". */
function withoutNotes(meaning: string): string {
  const shorter = meaning.replace(/\([^()]*\)/g, "");
  return shorter === meaning ? meaning.replace(/\s+/g, " ").trim() : withoutNotes(shorter);
}

/** The counters of the nouns that mean one of the words first of all: 匹 for "cat", by 猫. */
async function matchNouns(dictDb: SQLiteDatabase, words: string[]): Promise<number[]> {
  if (!(await hasNounCounters(dictDb))) return [];
  const rows = await dictDb.getAllAsync<{ counter_id: number; glosses: string }>(
    `SELECT nc.counter_id, s.glosses FROM noun_counters nc
     JOIN entries e ON e.id = nc.entry_id
     JOIN senses s ON s.id = (SELECT MIN(id) FROM senses WHERE entry_id = nc.entry_id)
     WHERE ${words.map(() => "s.glosses LIKE ?").join(" OR ")}
     ORDER BY nc.place, e.frequency DESC, e.id`,
    words.map((word) => `%${word}%`),
  );
  const isMeant = ({ glosses }: { glosses: string }) =>
    (JSON.parse(glosses) as { text: string }[]).some(({ text }) =>
      words.includes(withoutNotes(text).toLowerCase()),
    );
  return rows.filter(isMeant).map((row) => row.counter_id);
}
