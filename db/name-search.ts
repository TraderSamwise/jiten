import type { SQLiteDatabase } from "expo-sqlite";
import { toHiragana, toKatakana, toRomaji } from "wanakana";
import { hasJapanese } from "@tradersamwise/jiten-reader-core";
import { hasNameFreqColumn } from "@tradersamwise/jiten-reader-react-native";
import { withSyllabicN } from "@/lib/syllabic-n";
import type { NameEntry } from "./types";
import { whileWanted } from "./while-wanted";

export type NameFilter = "all" | "person" | "place";

/**
 * In the data, `category` is "person" for whatever is also a name of people, such as 東京, which
 * somebody who looks for a place wants all the same. The + keeps SQLite off the index on category,
 * which is slower than any of the others.
 */
const IN_FILTER: Record<NameFilter, string> = {
  all: "",
  person: " AND +category = 'person'",
  place: " AND (+category = 'place' OR name_type LIKE '%place%')",
};

const KANA = /^[ぁ-ゖァ-ヺー]+$/;
const HIRAGANA = /^[ぁ-ゖー]+$/;

/** False once a query found it missing. Others under way at the time find it missing too. */
let fts5Available = true;

/**
 * Search the names table in the extended DB.
 * Japanese input → prefix match on kanji and kana columns (indexed).
 * English/romaji input → romaji→kana prefix match + FTS5 on translation (with LIKE fallback).
 * Results are merged, deduped, and ranked: whole names before those that only begin with the input.
 * It runs to its end, unless `isWanted` says no before one of its statements: then it is rejected.
 * See docs/dictionary-search-decisions.md.
 */
export async function searchNames(
  extDb: SQLiteDatabase,
  query: string,
  limit: number = 30,
  filter: NameFilter = "all",
  isWanted: () => boolean = () => true,
): Promise<NameEntry[]> {
  const trimmed = query.trim();
  if (!trimmed) return [];

  const categoryClause = IN_FILTER[filter];

  const db = whileWanted(extDb, isWanted);
  const search = hasJapanese(trimmed) ? searchByPrefix : searchEnglishRomaji;
  const names = await search(db, trimmed, limit, categoryClause);
  // In kanji there is nothing to choose between, and katakana is for what is written in it: カナダ.
  const isBySound = HIRAGANA.test(trimmed) || !hasJapanese(trimmed);
  const sorted = filter === "place" && isBySound ? await knownFirst(db, names) : names;
  return sorted.map(toNameEntry);
}

/** What the names of known places also come with, and its reading, from a station to a prefecture. */
const KNOWN_BY = [
  ["駅", "えき"],
  ["区", "く"],
  ["市", "し"],
  ["府", "ふ"],
  ["県", "けん"],
];

/**
 * Of the places that are the whole text, a prefecture comes first, then a city, a ward, and one
 * with a station: 大阪府 and 大阪市 tell 大阪 from 大坂, which more people are called. Only if
 * that is read alike: 河辺駅 is かべえき and says nothing of 河辺, こうべ, and 五日市 is not the
 * city of 五日. The others stay as they are.
 */
async function knownFirst(extDb: SQLiteDatabase, names: NameRow[]): Promise<NameRow[]> {
  const whole = names.filter(isWhole);
  if (whole.length < 2) return names;
  const spellings = whole.flatMap(({ kanji }) => kanji?.split(", ")[0] ?? []);
  const asked = spellings.flatMap((spelling) => KNOWN_BY.map(([end]) => spelling + end));
  const found = await extDb.getAllAsync<{ kanji: string; kana: string }>(
    `SELECT kanji, kana FROM names WHERE kanji IN (${asked.map(() => "?").join(", ")})`,
    asked,
  );
  const known = new Set(found.map(({ kanji, kana }) => `${kanji} ${kana}`));
  const weigh = ({ kanji, kana }: NameRow) =>
    KNOWN_BY.reduce(
      (sum, [end, read], i) =>
        known.has(`${kanji?.split(", ")[0]}${end} ${kana}${read}`) ? sum + 2 ** i : sum,
      0,
    );
  const weight = new Map(whole.map((name) => [name, weigh(name)]));
  const isAsTyped = ({ place }: NameRow) => Number(place < AS_ON_SIGNS);
  whole.sort((a, b) => isAsTyped(b) - isAsTyped(a) || weight.get(b)! - weight.get(a)!);
  return [...whole, ...names.filter((name) => !isWhole(name))];
}

/** Sorts after every other character, so it ends the range of the names with one prefix. */
const LAST_CHARACTER = "\u{10FFFF}";

/**
 * Names that begin with `input` in kanji or in kana. Whole names come first: in the script
 * they were typed in, by how many people have them, and then in the other script. マリア has
 * no count, so for まりあ it comes before the many spellings that have none either.
 *
 * The counts say little about two spellings that are close (see data/README.md), but in
 * a list that only moves a row, and without them 鈴木 is not among the first thirty すずき.
 *
 * `spellings` are further kana that count as the whole name.
 */
async function searchByPrefix(
  extDb: SQLiteDatabase,
  input: string,
  limit: number,
  categoryClause: string,
  spellings: string[] = [],
): Promise<NameRow[]> {
  const hiragana = toHiragana(input);
  const katakana = toKatakana(input);
  const kana = [...new Set([input, hiragana, katakana])];
  const sources = [["kanji", input], ...kana.map((text) => ["kana", text])];
  const hasCounts = await hasNameFreqColumn(extDb);
  const byFrequency = hasCounts ? "name_freq IS NULL, name_freq DESC," : "";
  const uncounted = hasCounts && input !== katakana ? "name_freq IS NULL" : "0";
  const whole = [input, ...spellings];
  const marks = whole.map(() => "?").join(", ");
  return extDb.getAllAsync<NameRow>(
    `SELECT id, kanji, kana, name_type, translation,
       CASE
         WHEN kanji = ? OR kana IN (${marks}) THEN CASE WHEN ${uncounted} THEN 2 ELSE 0 END
         WHEN kana IN (?, ?) THEN 1
         ELSE 4
       END AS place
     FROM names
     WHERE (${sources.map(([column]) => `${column} >= ? AND ${column} < ?`).join(" OR ")}
       OR kana IN (${marks}))
     ${categoryClause}
     ORDER BY place, ${byFrequency} LENGTH(kana), id
     LIMIT ?`,
    [
      input,
      ...whole,
      hiragana,
      katakana,
      ...sources.flatMap(([, text]) => [text, text + LAST_CHARACTER]),
      ...whole,
      limit,
    ],
  );
}

/** More spellings than any name needs, so that a long text does not ask for thousands. */
const MOST_SPELLINGS = 250;

/** Longer than any name that somebody writes so, as for words. */
const MOST_LETTERS_ON_SIGNS = 30;

/**
 * What the text means if it is written as on signs and in passports: しんばし for shimbashi,
 * じゅんいち for junichi, はっち for hatchi, and ちゅうおう for chuo. Without what it says as it is,
 * as that is searched for already, and is most of the time for one or two letters.
 */
function asOnSigns(romaji: string): string[] {
  if (romaji.length > MOST_LETTERS_ON_SIGNS) return [];
  const typed = toHiragana(romaji);
  const kana = withSyllabicN(romaji.replace(/tch/g, "cch"))
    .map((spelling) => toHiragana(spelling))
    .filter((spelling) => KANA.test(spelling) && !spelling.startsWith("ん"))
    // The one as typed last: longer names are looked for that begin with the first.
    .reverse();
  const known = new Set([typed, ...(KANA.test(typed) ? withLongVowels(typed) : [])]);
  return [...new Set([...kana, ...kana.flatMap((each) => withLongVowels(each, true))])]
    .filter((spelling) => !known.has(spelling))
    .slice(0, MOST_SPELLINGS);
}

/**
 * The names that lose their long vowels in most romaji: とうきょう for ときょ (Tokyo), and おおた
 * for おた (Ota). An お is part of a long vowel only after the first sign, as ひろおか is Hirooka.
 * On signs it can be one `anywhere`: 東大阪 is Higashiosaka.
 */
function withLongVowels(hiragana: string, anywhere = false): string[] {
  let spellings = [""];
  const kana = [...hiragana];
  for (const [at, sign] of kana.entries()) {
    const vowel = toRomaji(sign).at(-1);
    const next = kana[at + 1] ?? "";
    const endings = [""];
    const isLong = /[うおー]/.test(next) && !(anywhere && next === "お");
    if (/[ou]/.test(vowel ?? "") && !isLong) endings.push("う");
    // Also before an う: おおうち, Ouchi.
    if (vowel === "o" && (at === 0 || anywhere) && !/[おー]/.test(next)) endings.push("お");
    spellings = spellings.flatMap((start) => endings.map((ending) => start + sign + ending));
    if (spellings.length > MOST_SPELLINGS) return [];
  }
  return spellings.filter((spelling) => spelling !== hiragana);
}

/**
 * English/romaji input:
 * 1. Convert to hiragana → prefix match on kana (fast, indexed)
 * 2. FTS5 MATCH on translation (with LIKE fallback)
 * 3. What the text means if it is written as on signs
 * 4. Merge + dedup: whole names, then whole translations, then whole names of 3, then the rest
 */
async function searchEnglishRomaji(
  extDb: SQLiteDatabase,
  input: string,
  limit: number,
  categoryClause: string,
): Promise<NameRow[]> {
  const hiragana = toHiragana(input.toLowerCase());

  // 1. Romaji→kana prefix match (fast, uses B-tree index)
  const results = KANA.test(hiragana)
    ? await searchByPrefix(extDb, hiragana, limit, categoryClause, withLongVowels(hiragana))
    : [];
  const seen = new Set(results.map((name) => name.id));

  // 2. Translation search — FTS5 with LIKE fallback
  const remaining = limit - results.length;
  if (remaining > 0) {
    const translationRows = await searchTranslation(
      extDb,
      input,
      remaining + seen.size, // fetch extra to account for dedup
      categoryClause,
    );
    for (const row of translationRows) {
      if (!seen.has(row.id)) {
        seen.add(row.id);
        results.push(row);
      }
    }
  }

  const spellings = asOnSigns(input.toLowerCase());
  if (spellings.length > 0) {
    const [first, ...others] = spellings;
    const names = await searchByPrefix(extDb, first, limit, categoryClause, others);
    for (const name of names) {
      const at = results.findIndex(({ id }) => id === name.id);
      // It may be there as one that only begins with the text, or has it in its translation.
      if (at >= 0 && (isWhole(results[at]) || !isWhole(name))) continue;
      if (at >= 0) results.splice(at, 1);
      results.push(isWhole(name) ? { ...name, place: AS_ON_SIGNS } : name);
    }
  }

  return results.sort((a, b) => rankOf(a) - rankOf(b)).slice(0, limit);
}

/** 0 for a name that is the text, as in "Kōbe; Kobe" or "Sapporo (city)", and 4 for the others. */
const TRANSLATION_PLACE = `CASE
  WHEN instr('; ' || lower(translation) || ';', ?) OR instr('; ' || lower(translation), ?) THEN 0
  ELSE 4
END AS place`;
const asWholeTranslation = (input: string) => {
  const start = `; ${input.toLowerCase()}`;
  return [`${start};`, `${start} (`];
};

/** Search translation column: try FTS5 first, fall back to LIKE. */
async function searchTranslation(
  extDb: SQLiteDatabase,
  input: string,
  limit: number,
  categoryClause: string,
): Promise<NameRow[]> {
  if (!fts5Available) {
    return searchTranslationLike(extDb, input, limit, categoryClause);
  }

  try {
    return await searchTranslationFts(extDb, input, limit, categoryClause);
  } catch (e) {
    if (String(e).includes("no such module: fts5")) {
      console.warn("[Names] FTS5 not available, falling back to LIKE");
      fts5Available = false;
      return searchTranslationLike(extDb, input, limit, categoryClause);
    }
    throw e;
  }
}

/** FTS5 MATCH on names_fts, ranked by BM25. */
async function searchTranslationFts(
  extDb: SQLiteDatabase,
  input: string,
  limit: number,
  categoryClause: string,
): Promise<NameRow[]> {
  // In quotes everything is text: Shin'ichirou is the words "shin" and "ichirou".
  const ftsQuery = `"${input.replace(/"/g, "")}"*`;

  return extDb.getAllAsync<NameRow>(
    `SELECT n.id, n.kanji, n.kana, n.name_type, n.translation,
       ${TRANSLATION_PLACE.replaceAll("translation", "n.translation")}
     FROM names_fts fts
     JOIN names n ON fts.rowid = n.id
     WHERE names_fts MATCH ?${categoryClause}
     ORDER BY place, rank
     LIMIT ?`,
    [...asWholeTranslation(input), ftsQuery, limit],
  );
}

/** LIKE fallback for translation search when FTS5 is not available. */
async function searchTranslationLike(
  extDb: SQLiteDatabase,
  input: string,
  limit: number,
  categoryClause: string,
): Promise<NameRow[]> {
  const lower = input.toLowerCase();
  return extDb.getAllAsync<NameRow>(
    `SELECT id, kanji, kana, name_type, translation, ${TRANSLATION_PLACE} FROM names
     WHERE translation LIKE ?${categoryClause}
     ORDER BY place, CASE
       WHEN translation LIKE ? THEN 0
       WHEN translation LIKE ? THEN 1
       ELSE 2
     END, LENGTH(kana) ASC
     LIMIT ?`,
    [...asWholeTranslation(input), ...[`%${lower}%`, `${lower}%`, `% ${lower}%`, limit]],
  );
}

interface NameRow {
  id: number;
  kanji: string | null;
  kana: string;
  name_type: string | null;
  translation: string | null;
  /** Below 4 if it is the whole name that was searched for, and not only begins so. 3 as on signs. */
  place: number;
}

const isWhole = ({ place }: NameRow) => place < 4;
const AS_ON_SIGNS = 3;
/** Whole names as typed, whole names as on signs, and the rest. */
const rankOf = ({ place }: NameRow) => Math.max(place, AS_ON_SIGNS - 1);

/**
 * Exact name lookup for reader fallback: matches kanji = ? or kana = ? (or hiragana-converted).
 * No prefix matching or FTS — just exact hits for known names.
 */
export async function lookupExactName(extDb: SQLiteDatabase, text: string): Promise<NameEntry[]> {
  if (!text) return [];
  try {
    const hiragana = toHiragana(text);
    const rows = await extDb.getAllAsync<Omit<NameRow, "place">>(
      `SELECT id, kanji, kana, name_type, translation FROM names
       WHERE kanji = ? OR kana = ? OR kana = ?
       LIMIT 20`,
      [text, text, hiragana],
    );
    return rows.map(toNameEntry);
  } catch {
    return [];
  }
}

/** A name as its page shows it. */
export interface NamePage {
  name: NameEntry;
  /** How else its kanji are read, as far as that is known the usual ones first. */
  readings: NameEntry[];
  /** If these kanji have a reading that is clearly the usual one for people, this or another. */
  usual: NameEntry | null;
  /** How else people with this reading write their names, the most frequent ones first. */
  spellings: NameEntry[];
}

const MOST_OTHER_SPELLINGS = 8;
/** The counts hold some people twice, and lack others (see data/README.md): only these tell enough. */
const USUAL = { leastCount: 10, timesTheNext: 3 };

/** A name by its id, which is that of JMnedict and stays the same in other versions of the data. */
export async function getNamePage(extDb: SQLiteDatabase, id: number): Promise<NamePage | null> {
  const count = (await hasNameFreqColumn(extDb)) ? "name_freq" : "NULL";
  const read = (rest: string, params: (string | number)[]) =>
    extDb.getAllAsync<Omit<NameRow, "place"> & { count: number | null }>(
      `SELECT id, kanji, kana, name_type, translation, ${count} AS count FROM names ${rest}`,
      params,
    );
  const [own] = await read("WHERE id = ?", [id]);
  if (!own) return null;
  // Some rows have several spellings, 高木, 髙木. One that is not the first there is not found.
  const kanji = own.kanji?.split(", ") ?? [];
  const sameKanji = await read(
    `WHERE ${kanji.map(() => "kanji = ? OR (kanji >= ? AND kanji < ?)").join(" OR ") || "0"}
     ORDER BY count IS NULL, count DESC, id`,
    kanji.flatMap((text) => [text, `${text}, `, `${text}, ${LAST_CHARACTER}`]),
  );
  const sameKana = await read(
    "WHERE kana = ? AND kanji IS NOT NULL AND count IS NOT NULL ORDER BY count DESC, id LIMIT ?",
    [own.kana, 2 * MOST_OTHER_SPELLINGS],
  );
  const [first] = sameKanji;
  const next = sameKanji.find((row) => row.kana !== first.kana);
  const isUsual =
    !!next &&
    (first.count ?? 0) >= USUAL.leastCount &&
    first.count! >= USUAL.timesTheNext * (next.count ?? 0);
  return {
    name: toNameEntry(own),
    readings: sameKanji.filter((row) => row.kana !== own.kana).map(toNameEntry),
    usual: isUsual ? toNameEntry(first) : null,
    spellings: sameKana
      .filter((row) => !row.kanji!.split(", ").some((text) => kanji.includes(text)))
      .slice(0, MOST_OTHER_SPELLINGS)
      .map(toNameEntry),
  };
}

function toNameEntry(row: Omit<NameRow, "place">): NameEntry {
  return {
    id: row.id,
    kanji: row.kanji,
    kana: row.kana,
    nameType: row.name_type,
    translation: row.translation,
  };
}
