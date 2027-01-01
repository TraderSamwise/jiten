import type { SQLiteDatabase } from "expo-sqlite";
import { toHiragana, toKatakana, toRomaji } from "wanakana";
import { hasJapanese } from "@tradersamwise/jiten-reader-core";
import { hasNameFreqColumn } from "@tradersamwise/jiten-reader-react-native";
import type { NameEntry } from "./types";

export type NameFilter = "all" | "person" | "place";

const KANA = /^[ぁ-ゖァ-ヺー]+$/;

/** False once a query found it missing. Others under way at the time find it missing too. */
let fts5Available = true;

/**
 * Search the names table in the extended DB.
 * Japanese input → prefix match on kanji and kana columns (indexed).
 * English/romaji input → romaji→kana prefix match + FTS5 on translation (with LIKE fallback).
 * Results are merged, deduped, and ranked: whole names before those that only begin with the input.
 * See docs/dictionary-search-decisions.md.
 */
export async function searchNames(
  extDb: SQLiteDatabase,
  query: string,
  limit: number = 30,
  filter: NameFilter = "all",
): Promise<NameEntry[]> {
  const trimmed = query.trim();
  if (!trimmed) return [];

  // The + keeps SQLite off the index on category, which is slower than any of the others.
  const categoryClause = filter !== "all" ? " AND +category = ?" : "";
  const categoryParam = filter !== "all" ? [filter] : [];

  try {
    if (hasJapanese(trimmed)) {
      const names = await searchByPrefix(extDb, trimmed, limit, categoryClause, categoryParam);
      return names.map(toNameEntry);
    } else {
      return await searchEnglishRomaji(extDb, trimmed, limit, categoryClause, categoryParam);
    }
  } catch {
    // Names table may not exist yet
    return [];
  }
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
  categoryParam: string[],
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
         ELSE 3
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
      ...categoryParam,
      limit,
    ],
  );
}

/** More spellings than any name needs, so that a long text does not ask for thousands. */
const MOST_SPELLINGS = 250;

/**
 * The names that lose their long vowels in most romaji: とうきょう for ときょ (Tokyo), and おおた
 * for おた (Ota). An お is part of a long vowel only after the first sign: ひろおか is Hirooka, and
 * nobody writes it Hiroka.
 */
function withLongVowels(hiragana: string): string[] {
  let spellings = [""];
  const kana = [...hiragana];
  for (const [at, sign] of kana.entries()) {
    const vowel = toRomaji(sign).at(-1);
    const next = kana[at + 1] ?? "";
    const endings = [""];
    if (/[ou]/.test(vowel ?? "") && !/[うおー]/.test(next)) endings.push("う");
    // Also before an う: おおうち, Ouchi.
    if (vowel === "o" && at === 0 && !/[おー]/.test(next)) endings.push("お");
    spellings = spellings.flatMap((start) => endings.map((ending) => start + sign + ending));
    if (spellings.length > MOST_SPELLINGS) return [];
  }
  return spellings.filter((spelling) => spelling !== hiragana);
}

/**
 * English/romaji input:
 * 1. Convert to hiragana → prefix match on kana (fast, indexed)
 * 2. FTS5 MATCH on translation (with LIKE fallback)
 * 3. Merge + dedup: whole names, then whole translations, then the rest, each with kana first
 */
async function searchEnglishRomaji(
  extDb: SQLiteDatabase,
  input: string,
  limit: number,
  categoryClause: string,
  categoryParam: string[],
): Promise<NameEntry[]> {
  const hiragana = toHiragana(input.toLowerCase());

  // 1. Romaji→kana prefix match (fast, uses B-tree index)
  const results = KANA.test(hiragana)
    ? await searchByPrefix(
        extDb,
        hiragana,
        limit,
        categoryClause,
        categoryParam,
        withLongVowels(hiragana),
      )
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
      categoryParam,
    );
    for (const row of translationRows) {
      if (!seen.has(row.id)) {
        seen.add(row.id);
        results.push(row);
      }
    }
  }

  const isWhole = ({ place }: NameRow) => place < 3;
  return [...results.filter(isWhole), ...results.filter((name) => !isWhole(name))]
    .slice(0, limit)
    .map(toNameEntry);
}

/** 0 for a name that is the text, as in "Kōbe; Kobe" or "Sapporo (city)", and 3 for the others. */
const TRANSLATION_PLACE = `CASE
  WHEN instr('; ' || lower(translation) || ';', ?) OR instr('; ' || lower(translation), ?) THEN 0
  ELSE 3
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
  categoryParam: string[],
): Promise<NameRow[]> {
  if (!fts5Available) {
    return searchTranslationLike(extDb, input, limit, categoryClause, categoryParam);
  }

  try {
    return await searchTranslationFts(extDb, input, limit, categoryClause, categoryParam);
  } catch (e) {
    if (String(e).includes("no such module: fts5")) {
      console.warn("[Names] FTS5 not available, falling back to LIKE");
      fts5Available = false;
      return searchTranslationLike(extDb, input, limit, categoryClause, categoryParam);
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
  categoryParam: string[],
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
    [...asWholeTranslation(input), ftsQuery, ...categoryParam, limit],
  );
}

/** LIKE fallback for translation search when FTS5 is not available. */
async function searchTranslationLike(
  extDb: SQLiteDatabase,
  input: string,
  limit: number,
  categoryClause: string,
  categoryParam: string[],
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
    [
      ...asWholeTranslation(input),
      ...[`%${lower}%`, ...categoryParam, `${lower}%`, `% ${lower}%`, limit],
    ],
  );
}

interface NameRow {
  id: number;
  kanji: string | null;
  kana: string;
  name_type: string | null;
  translation: string | null;
  /** Below 3 if it is the whole name that was searched for, and not only begins so. */
  place: number;
}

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
