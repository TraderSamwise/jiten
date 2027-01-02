import { type ReaderKanjiCharacter } from "@tradersamwise/jiten-reader-core";
import { toHiragana } from "wanakana";
import type { ReaderSqlDb } from "./backend";
import { normalizeDigitsToKanji } from "./numerals";
import { isKanjiNumeralRun } from "./numerals";
import { hasNameFreqColumn } from "./ext-columns";
import { asSeenToday, isUsualReading, personOverWord } from "./names-by-hand";
import { readingsOfPlaces } from "./place-names";
import { fullSpelling } from "./short-okurigana";
import type {
  ReaderDictEntry,
  ReaderDictKana,
  ReaderDictKanji,
  ReaderDictSense,
  ReaderGloss,
  ReaderNameEntry,
  ReaderPitchAccent,
} from "./types";

/** `toHiragana`, which is slow and most text has nothing for it to change. */
export function inHiragana(text: string): string {
  return /^[\s\u3001-\u3003\u3005\u300c-\u300f\uff08\uff09\u3041-\u3096\u4e00-\u9fff]*$/.test(text)
    ? text
    : toHiragana(text);
}

interface RawEntryRow {
  id: number;
  common: number;
  jlpt_level: number | null;
  frequency?: number | null;
}

interface RawKanjiRow {
  entry_id: number;
  text: string;
  common: number;
  tags: string | null;
}

interface RawKanaRow {
  entry_id: number;
  text: string;
  romaji: string | null;
  common: number;
  tags: string | null;
}

interface RawSenseRow {
  entry_id: number;
  part_of_speech: string | null;
  glosses: string;
  field: string | null;
  misc: string | null;
  info: string | null;
}

interface RawPitchRow {
  entry_id: number;
  reading: string;
  pitch_number: number;
}

interface NameRow {
  id: number;
  kanji: string | null;
  kana: string;
  name_type: string | null;
  translation: string | null;
  name_freq?: number | null;
}

interface KanjiReadingRow {
  literal: string;
  readings_on: string | null;
  readings_kun: string | null;
  nanori: string | null;
}

function parseGlosses(raw: string): ReaderGloss[] {
  try {
    return JSON.parse(raw);
  } catch {
    return [{ lang: "eng", text: raw }];
  }
}

function parseTags(raw: string | null): string[] {
  if (!raw) return [];
  try {
    return JSON.parse(raw);
  } catch {
    return [];
  }
}

function parsePOS(raw: string | null): string[] {
  if (!raw) return [];
  try {
    return JSON.parse(raw);
  } catch {
    return [raw];
  }
}

function parseStringArray(raw: string | null): string[] {
  if (!raw) return [];
  try {
    return JSON.parse(raw);
  } catch {
    return [];
  }
}

function assembleEntries(
  entryIds: number[],
  entryRows: RawEntryRow[],
  kanjiRows: RawKanjiRow[],
  kanaRows: RawKanaRow[],
  senseRows: RawSenseRow[],
  pitchRows: RawPitchRow[],
): ReaderDictEntry[] {
  const entryMap = new Map(entryRows.map((row) => [row.id, row]));
  const kanjiMap = new Map<number, ReaderDictKanji[]>();
  for (const row of kanjiRows) {
    const arr = kanjiMap.get(row.entry_id) ?? [];
    arr.push({ text: row.text, common: !!row.common, tags: parseTags(row.tags) });
    kanjiMap.set(row.entry_id, arr);
  }

  const kanaMap = new Map<number, ReaderDictKana[]>();
  for (const row of kanaRows) {
    const arr = kanaMap.get(row.entry_id) ?? [];
    arr.push({
      text: row.text,
      romaji: row.romaji,
      common: !!row.common,
      tags: parseTags(row.tags),
    });
    kanaMap.set(row.entry_id, arr);
  }

  const senseMap = new Map<number, ReaderDictSense[]>();
  for (const row of senseRows) {
    const arr = senseMap.get(row.entry_id) ?? [];
    arr.push({
      partOfSpeech: parsePOS(row.part_of_speech),
      glosses: parseGlosses(row.glosses),
      field: row.field,
      misc: row.misc,
      info: row.info,
    });
    senseMap.set(row.entry_id, arr);
  }

  const pitchMap = new Map<number, ReaderPitchAccent[]>();
  for (const row of pitchRows) {
    const arr = pitchMap.get(row.entry_id) ?? [];
    arr.push({ reading: row.reading, pitchNumber: row.pitch_number });
    pitchMap.set(row.entry_id, arr);
  }

  return entryIds.map((id) => ({
    id,
    common: !!entryMap.get(id)?.common,
    jlptLevel: entryMap.get(id)?.jlpt_level ?? null,
    frequency: entryMap.get(id)?.frequency ?? null,
    kanji: kanjiMap.get(id) ?? [],
    kana: kanaMap.get(id) ?? [],
    senses: senseMap.get(id) ?? [],
    pitchAccents: pitchMap.get(id) ?? [],
  }));
}

async function getEntries(db: ReaderSqlDb, entryIds: number[]): Promise<ReaderDictEntry[]> {
  if (entryIds.length === 0) return [];

  const placeholders = entryIds.map(() => "?").join(",");
  const [entryRows, kanjiRows, kanaRows, senseRows, pitchRows] = await Promise.all([
    // The whole row, as the dictionary on a phone can be one without `frequency`.
    db.getAllAsync<RawEntryRow>(`SELECT * FROM entries WHERE id IN (${placeholders})`, entryIds),
    db.getAllAsync<RawKanjiRow>(
      `SELECT entry_id, text, common, tags FROM kanji WHERE entry_id IN (${placeholders})`,
      entryIds,
    ),
    db.getAllAsync<RawKanaRow>(
      `SELECT entry_id, text, romaji, common, tags FROM kana WHERE entry_id IN (${placeholders})`,
      entryIds,
    ),
    db.getAllAsync<RawSenseRow>(
      `SELECT entry_id, part_of_speech, glosses, field, misc, info FROM senses WHERE entry_id IN (${placeholders})`,
      entryIds,
    ),
    db.getAllAsync<RawPitchRow>(
      `SELECT entry_id, reading, pitch_number FROM pitch_accents WHERE entry_id IN (${placeholders})`,
      entryIds,
    ),
  ]);

  return assembleEntries(entryIds, entryRows, kanjiRows, kanaRows, senseRows, pitchRows);
}

/**
 * Entries by id. `db/search.ts` exports the same thing for the app, but this
 * package cannot import app code, so the one line is repeated rather than the
 * dependency inverted. Ids with no senses are dropped: `getEntries` returns a
 * shell for an id the dictionary does not have.
 */
export async function lookupEntriesByIds(
  db: ReaderSqlDb,
  entryIds: readonly number[],
): Promise<ReaderDictEntry[]> {
  const entries = await getEntries(db, [...entryIds]);
  return entries.filter((entry) => entry.senses.length > 0);
}

export async function lookupExactJapanese(
  db: ReaderSqlDb,
  text: string,
): Promise<ReaderDictEntry[]> {
  if (fullSpelling(text)) return (await lookupExactJapaneseMany(db, [text])).get(text) ?? [];
  const hiragana = inHiragana(text);
  const normalized = normalizeDigitsToKanji(text);
  const rows = await db.getAllAsync<{ entry_id: number }>(
    `SELECT DISTINCT entry_id FROM (
       SELECT entry_id FROM kanji WHERE text = ? OR text = ?
       UNION
       SELECT entry_id FROM kana WHERE text = ? OR text = ?
     )`,
    [text, normalized, hiragana, text],
  );

  if (rows.length === 0) return [];
  return getEntries(
    db,
    rows.map((row) => row.entry_id),
  );
}

/**
 * Exact lookups for many surfaces in one pass. The tap walk asks about a few
 * hundred candidate spellings and the great majority do not exist at all, so
 * asking one at a time spends most of its queries proving absence. Same
 * matching as lookupExactJapanese, one round trip for the lot. 始る gives what 始まる does, as if
 * the dictionary had that spelling too.
 */
export async function lookupExactJapaneseMany(
  db: ReaderSqlDb,
  words: readonly string[],
): Promise<Map<string, ReaderDictEntry[]>> {
  const out = new Map<string, ReaderDictEntry[]>();
  const unique = [...new Set(words)];
  if (unique.length === 0) return out;

  const kanjiForms = new Map<string, string[]>();
  const kanaForms = new Map<string, string[]>();
  for (const word of unique) {
    const full = fullSpelling(word) ?? word;
    kanjiForms.set(word, [...new Set([word, normalizeDigitsToKanji(word), full])]);
    kanaForms.set(word, [...new Set([inHiragana(word), word])]);
  }
  const kanjiSurfaces = [...new Set([...kanjiForms.values()].flat())];
  const kanaSurfaces = [...new Set([...kanaForms.values()].flat())];

  const [kanjiHits, kanaHits] = await Promise.all([
    selectEntryIdsBySurface(db, "kanji", kanjiSurfaces),
    selectEntryIdsBySurface(db, "kana", kanaSurfaces),
  ]);

  const idsByWord = new Map<string, number[]>();
  const wanted = new Set<number>();
  for (const word of unique) {
    const ids = new Set<number>();
    for (const surface of kanjiForms.get(word) ?? []) {
      for (const id of kanjiHits.get(surface) ?? []) ids.add(id);
    }
    for (const surface of kanaForms.get(word) ?? []) {
      for (const id of kanaHits.get(surface) ?? []) ids.add(id);
    }
    if (ids.size === 0) {
      out.set(word, []);
      continue;
    }
    const sorted = [...ids].sort((a, b) => a - b);
    idsByWord.set(word, sorted);
    for (const id of sorted) wanted.add(id);
  }

  const entries = await getEntries(db, [...wanted]);
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  for (const [word, ids] of idsByWord) {
    out.set(
      word,
      ids
        .map((id) => byId.get(id))
        .filter((entry): entry is ReaderDictEntry => !!entry)
        .map((entry) => withShortSpelling(entry, word)),
    );
  }
  return out;
}

function withShortSpelling(entry: ReaderDictEntry, word: string): ReaderDictEntry {
  const full = fullSpelling(word);
  const spells = (text: string) => entry.kanji.some((kanji) => kanji.text === text);
  if (!full || !spells(full) || spells(word)) return entry;
  return { ...entry, kanji: [...entry.kanji, { text: word, common: false, tags: ["sK"] }] };
}

/** SQLite caps bound parameters, and a tap can ask about a few hundred surfaces. */
const SURFACE_CHUNK = 400;

async function selectEntryIdsBySurface(
  db: ReaderSqlDb,
  table: "kanji" | "kana",
  surfaces: string[],
): Promise<Map<string, number[]>> {
  const found = new Map<string, number[]>();
  for (let i = 0; i < surfaces.length; i += SURFACE_CHUNK) {
    const chunk = surfaces.slice(i, i + SURFACE_CHUNK);
    const placeholders = chunk.map(() => "?").join(",");
    const rows = await db.getAllAsync<{ text: string; entry_id: number }>(
      `SELECT text, entry_id FROM ${table} WHERE text IN (${placeholders})`,
      chunk,
    );
    for (const row of rows) {
      const list = found.get(row.text);
      if (list) list.push(row.entry_id);
      else found.set(row.text, [row.entry_id]);
    }
  }
  return found;
}

/** How often people were seen with a name read `kana`, in any spelling. Null where the dictionary cannot tell. */
export async function timesSeenAsName(db: ReaderSqlDb, kana: string): Promise<number | null> {
  if (!(await hasNameFreqColumn(db))) return null;
  try {
    const row = await db.getFirstAsync<{ seen: number | null }>(
      "SELECT SUM(name_freq) AS seen FROM names WHERE kana = ?",
      [kana],
    );
    return row?.seen ?? 0;
  } catch {
    return null;
  }
}

export async function lookupExactName(db: ReaderSqlDb, text: string): Promise<ReaderNameEntry[]> {
  if (!text) return [];
  // 四十三 and 五十八 are given names in JMnedict and numbers everywhere else, so
  // in running prose a run written only in numerals is never a name.
  if (isKanjiNumeralRun(text)) return [];
  try {
    const hiragana = inHiragana(text);
    // Ordered by how often the spelling is actually read each way, so a tap on
    // 杏子 leads with きょうこ like its furigana does rather than with
    // whichever of thirteen rows SQLite returned first. Readings with no count
    // keep their existing order behind the counted ones.
    //
    // Only for a kanji query, where every row is the same spelling. A kana
    // query matches several spellings at once, and the counts are undercounts
    // that say nothing across spellings — ordering あゆみ's 歩美 against 亜由美
    // by them would be comparing two different measurements.
    const freq =
      (await hasNameFreqColumn(db)) && /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/.test(text);
    const rows = await db.getAllAsync<NameRow>(
      `SELECT id, kanji, kana, name_type, translation${freq ? ", name_freq" : ""} FROM names
       WHERE kanji = ? OR kana = ? OR kana = ?
       ${freq ? "ORDER BY name_freq IS NULL, name_freq DESC" : ""}
       LIMIT 20`,
      [text, text, hiragana],
    );
    const names: ReaderNameEntry[] = rows.map((row) => ({
      id: row.id,
      kanji: row.kanji,
      kana: row.kana,
      translation: row.translation,
      ...asSeenToday({
        kanjiForm: row.kanji,
        kana: row.kana,
        nameType: row.name_type,
        freq: row.name_freq ?? null,
      }),
    }));
    const usual = names.findIndex(
      ({ kanji, kana }) => isUsualReading(kanji, kana) || personOverWord(kanji ?? "") === kana,
    );
    if (usual > 0) names.unshift(...names.splice(usual, 1));
    const place = (await readingsOfPlaces(db, new Map([[text, names]]))).get(text);
    const asPlace = names.find(({ kana }) => kana === place);
    if (!asPlace) return names;
    return [{ ...asPlace, isPlace: true }, ...names.filter((name) => name !== asPlace)];
  } catch {
    return [];
  }
}

/** The names spelled like one of `spellings`, those that people were seen with first. None where that fails. */
export async function namesSpelledAs(
  db: ReaderSqlDb,
  spellings: string[],
): Promise<{ kanji: string; kana: string }[]> {
  try {
    const freq = (await hasNameFreqColumn(db)) ? "name_freq IS NULL, name_freq DESC, " : "";
    return await db.getAllAsync<{ kanji: string; kana: string }>(
      `SELECT kanji, kana FROM names WHERE kanji IN (${spellings.map(() => "?").join(",")})
       ORDER BY ${freq}length(kanji) DESC, id`,
      spellings,
    );
  } catch {
    return [];
  }
}

export async function getKanjiAsync(
  db: ReaderSqlDb,
  literal: string,
): Promise<ReaderKanjiCharacter | null> {
  const row = await db.getFirstAsync<KanjiReadingRow>(
    "SELECT literal, readings_on, readings_kun, nanori FROM kanji_characters WHERE literal = ?",
    [literal],
  );
  if (!row) return null;
  return {
    literal: row.literal,
    readingsOn: parseStringArray(row.readings_on),
    readingsKun: parseStringArray(row.readings_kun),
    nanori: parseStringArray(row.nanori),
  };
}
