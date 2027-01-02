import * as SQLite from "expo-sqlite";
import { toHiragana, toKatakana, toRomaji } from "wanakana";
import { hasJapanese } from "@tradersamwise/jiten-reader-core";
import { inOneWidth } from "@/lib/one-width";
import { withSyllabicN } from "@/lib/syllabic-n";
import {
  autoLookupWithOffset,
  deinflect,
  entryAdmitsInflection,
  lookupExactJapaneseMany,
  nameLookup,
  posTagsToTypeMask,
} from "@tradersamwise/jiten-reader-react-native";
import { columnsOf } from "./dictionary-columns";
import { whileWanted } from "./while-wanted";
import { baseForms, comparedForms, isFormOfVerb } from "./english-forms";
import type {
  DictEntry,
  DictKanji,
  DictKana,
  DictSense,
  Gloss,
  NameEntry,
  PitchAccent,
  SearchResults,
  EnglishMatchEntry,
} from "./types";

// ─── Raw row types ───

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

interface ScoredEntry {
  entryId: number;
  score: number;
  matchedGloss?: string;
  /** The query, or a base form of it, is a whole meaning. */
  isWhole?: boolean;
  /** The query itself is a whole meaning. */
  isTyped?: boolean;
  /** A base form of the query is a whole meaning. */
  isBase?: boolean;
  /** An adjective whose first sense has the query as a whole meaning. */
  isAdjective?: boolean;
  /** A noun whose very first meaning is a base form of the query. */
  isNounForOne?: boolean;
  /** The score if the note that the first sense begins with did not count: "(public) park". */
  scoreWithoutNote?: number;
  /** The very first meaning is to become what is typed: "to get angry". */
  isBecoming?: boolean;
  /** The JLPT level, 5 the easiest, or 0. */
  level?: number;
  isCommon?: boolean;
  /** Only found by writing the input another way. */
  respelled?: boolean;
}

export const STOP_WORDS = new Set([
  "a",
  "an",
  "the",
  "to",
  "of",
  "in",
  "on",
  "at",
  "by",
  "for",
  "with",
  "from",
  "up",
  "or",
  "and",
  "is",
  "be",
  "as",
  "it",
  "not",
  "no",
]);

/** Crude stemming for LIKE search: drop last char so "starve" → "starv" matches "starving" */
function stemForLike(word: string): string {
  const w = word.toLowerCase().replace(/%/g, "").replace(/_/g, "");
  if (w.length >= 5) return w.slice(0, -1);
  return w;
}

/** An English word and what it can be a form of: "passing" → ["passing", "pass", "passe"]. */
const withBaseForms = (word: string): string[] => {
  const lower = word.toLowerCase();
  return [lower, ...baseForms(lower)];
};

/** Look up synonyms for a list of words from the synonyms table.
 *  Tries extendedDb first (v16+), falls back to main dict DB.
 *  maxPerWord caps synonyms per word to keep LIKE queries fast. */
async function expandWithSynonyms(
  db: SQLite.SQLiteDatabase,
  words: string[],
  maxPerWord: number = 8,
  extendedDb?: SQLite.SQLiteDatabase | null,
): Promise<Map<string, string[]>> {
  const map = new Map<string, string[]>();
  if (words.length === 0) return map;
  for (const w of words) map.set(w.toLowerCase(), []);

  // Try extended DB first (synonyms moved there in v16), fall back to main DB
  const synDb = extendedDb ?? db;

  try {
    const placeholders = words.map(() => "?").join(",");
    const lowerWords = words.map((w) => w.toLowerCase());

    // Forward: word → synonym
    const fwd = await synDb.getAllAsync<{ word: string; synonym: string }>(
      `SELECT word, synonym FROM synonyms WHERE word IN (${placeholders})`,
      lowerWords,
    );
    for (const r of fwd) {
      const arr = map.get(r.word);
      if (arr && arr.length < maxPerWord) {
        arr.push(r.synonym);
      }
    }

    // Reverse: synonym → word (bidirectional lookup)
    const rev = await synDb.getAllAsync<{ word: string; synonym: string }>(
      `SELECT word, synonym FROM synonyms WHERE synonym IN (${placeholders})`,
      lowerWords,
    );
    for (const r of rev) {
      const arr = map.get(r.synonym);
      if (arr && arr.length < maxPerWord) {
        arr.push(r.word);
      }
    }
  } catch {
    // No synonyms table in synDb — try main DB as fallback
    if (synDb !== db) {
      try {
        const placeholders = words.map(() => "?").join(",");
        const lowerWords = words.map((w) => w.toLowerCase());
        const fwd = await db.getAllAsync<{ word: string; synonym: string }>(
          `SELECT word, synonym FROM synonyms WHERE word IN (${placeholders})`,
          lowerWords,
        );
        for (const r of fwd) {
          const arr = map.get(r.word);
          if (arr && arr.length < maxPerWord) arr.push(r.synonym);
        }
        const rev = await db.getAllAsync<{ word: string; synonym: string }>(
          `SELECT word, synonym FROM synonyms WHERE synonym IN (${placeholders})`,
          lowerWords,
        );
        for (const r of rev) {
          const arr = map.get(r.synonym);
          if (arr && arr.length < maxPerWord) arr.push(r.word);
        }
      } catch {
        // No synonyms table anywhere — skip expansion
      }
    }
  }

  return map;
}

// ─── Input classification ───

/** With kana, kanji, or a sign that is typed among them, such as 々 and 。 */
const isInJapanese = (text: string) => hasJapanese(text) || /[\u3000-\u303f]/.test(text);

/** Longer than anything there is to find; wanakana overflows the stack on a pasted chapter. */
const MAX_QUERY_LENGTH = 200;

/** Without the NUL that ends a full-text query early. */
function trimQuery(query: string): string {
  return query.split("\0").join("").trim().slice(0, MAX_QUERY_LENGTH);
}

/** "dog" in quotes is dog, but quotes within a text are part of a meaning. */
function dropOuterQuotes(text: string): string {
  const inner = text.replace(/^["“”]+|["“”]+$/g, "").trim();
  return /["“”]/.test(inner) ? text : inner;
}

/** One spelling of what was typed: ﾃﾚﾋﾞ is テレビ, ｔａｂｅｒｕ is taberu, 食べる。 is 食べる. */
export function normalizeQuery(query: string): string {
  // One character can become eighteen, so the result is cut as well.
  const text = dropOuterQuotes(trimQuery(inOneWidth(trimQuery(query)).replace(/[‘’]/g, "'")));
  if (!isInJapanese(text)) return text;
  return (
    text.replace(/^[\s「『【（(〜~・]+|[\s」』】）)（(。、．，.,！!？?…：:；;・]+$/g, "") || text
  );
}

/** Headwords have full-width letters and digits: Ｔシャツ, ３月, ＣＤ. */
function toFullWidth(text: string): string {
  return text.replace(/[!-~]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) + 0xfee0));
}

// ─── Gloss matching ───

/** What a meaning is compared with: the query first, then what it is a form of.
 *  "passing over" → ["passing over", "pass over", "passe over"], "ate" → ["ate", "eat"] */
function stemmedQueryPhrases(query: string): string[] {
  const words = query.split(" ");
  // For each word, get its stems; produce cartesian product of phrases
  const stemSets = words.map((w) => withBaseForms(w));
  const phrases = new Set<string>([query]);
  // Only combine first-word stems with remaining words to avoid explosion
  for (const stem of stemSets[0]) {
    phrases.add([stem, ...words.slice(1)].join(" "));
  }
  // Also stem last word
  if (stemSets.length > 1) {
    for (const stem of stemSets[stemSets.length - 1]) {
      phrases.add([...words.slice(0, -1), stem].join(" "));
    }
  }
  // Stem all words at once
  const allStemmed = stemSets.map((s) => s[0]).join(" ");
  phrases.add(allStemmed);
  return [...phrases];
}

function withoutBrackets(text: string): string {
  const shorter = text.replace(/ ?\([^()]*\)/g, "");
  return shorter === text ? text : withoutBrackets(shorter);
}

/**
 * What a meaning says without its notes: "watching a (sports) game" is watching a game, and "to rob
 * (someone) of" also to rob, as only small words follow. "this (current) year" is not this.
 */
function unannotatedMeanings(gloss: string): string[] {
  const note = gloss.indexOf("(");
  if (note < 1) return [];
  const rest = withoutBrackets(gloss.slice(note)).match(/[^\s,;]+/g) ?? [];
  const beforeNote = rest.every((word) => STOP_WORDS.has(word));
  return [withoutBrackets(gloss), ...(beforeNote ? [gloss.slice(0, note).trimEnd()] : [])];
}

/** A note that a meaning begins with, unless the meaning is another one without it. */
const LEADING_NOTE = /^\((?!not\b|a\) (little|few)\b)/;

const BECOMING = /^to (?:get|become|grow|feel) (.+)$/;
/** "to get on" is no state, and has nothing to do with "on". */
const DIRECTIONS = new Set(["on", "out", "off", "up", "in", "down"]);

function computeGlossBonus(
  glosses: string,
  [query, ...forms]: string[],
  senseIndex: number,
  isCommon: boolean,
  synonyms?: string[],
): {
  score: number;
  matchedGloss: string | null;
  isTyped: boolean;
  isBase: boolean;
  isFirstBase: boolean;
  withoutNote: number;
  isBecoming: boolean;
} {
  const senseBonus = senseIndex === 0 ? 3000 : 1000;
  const exactBonus = isCommon ? 5000 : 0;
  try {
    const parsed = JSON.parse(glosses) as { lang: string; text: string }[];
    let best = 0;
    let bestGloss: string | null = null;
    let isTyped = false;
    let isBase = false;
    let isFirstBase = false;
    let withoutNote = 0;
    let isBecoming = false;
    let gi = 0;
    for (const g of parsed) {
      if (g.lang !== "eng") continue;
      const gl = g.text.toLowerCase();
      const unannotated = unannotatedMeanings(gl);
      if (senseIndex === 0 && LEADING_NOTE.test(gl)) {
        const meaning = withoutBrackets(gl).trim();
        if (meaning === query || meaning === "to " + query)
          withoutNote = Math.max(withoutNote, senseBonus + exactBonus * (gi === 0 ? 1 : 0.5));
      }
      if (senseIndex === 0 && gi === 0)
        isBecoming =
          gl.match(BECOMING)?.[1] === query && !STOP_WORDS.has(query) && !DIRECTIONS.has(query);
      for (const q of [query, ...forms]) {
        const isExact = gl === q || gl === "to " + q;
        const isAnnotated = unannotated.includes(q) || unannotated.includes("to " + q);
        if (isExact || isAnnotated) {
          if (q === query) isTyped = true;
          else isBase = true;
          if (q !== query && gi === 0) isFirstBase = true;
          const posFactor = gi === 0 ? 1.0 : 0.5;
          // Stemmed variants get slightly less bonus than exact query
          const stemPenalty = q === query ? 1.0 : 0.9;
          const s = Math.floor((senseBonus + Math.floor(exactBonus * posFactor)) * stemPenalty);
          if (s > best) {
            best = s;
            bestGloss = g.text;
          }
        } else if (
          gl.startsWith(q + " ") ||
          gl.startsWith(q + ",") ||
          gl.startsWith("to " + q + " ") ||
          gl.startsWith("to " + q + ",")
        ) {
          const s = Math.floor(senseBonus * (q === query ? 1.0 : 0.9));
          if (s > best) {
            best = s;
            bestGloss = g.text;
          }
        }
        // Substring containment: query appears word-bounded inside the gloss
        if (best < senseBonus && q.length > 2) {
          const idx = gl.indexOf(q);
          if (idx > 0) {
            const before = gl[idx - 1];
            const after = gl[idx + q.length] ?? "";
            const wordStart = before === " " || before === ";" || before === "," || before === "(";
            const wordEnd =
              after === "" || after === " " || after === ";" || after === "," || after === ")";
            if (wordStart && wordEnd) {
              const containsBonus = Math.floor(senseBonus * 0.8 * (q === query ? 1.0 : 0.9));
              if (containsBonus > best) {
                best = containsBonus;
                bestGloss = g.text;
              }
            }
          }
        }
      }
      // Synonym match: boost entries whose gloss matches a synonym exactly
      if (synonyms && best < senseBonus) {
        for (const syn of synonyms) {
          if (gl === syn || gl === "to " + syn) {
            best = senseBonus;
            bestGloss = g.text;
            break;
          }
        }
      }
      gi++;
    }
    return {
      score: best,
      matchedGloss: bestGloss,
      isTyped,
      isBase,
      isFirstBase,
      withoutNote,
      isBecoming,
    };
  } catch {}
  return {
    score: 0,
    matchedGloss: null,
    isTyped: false,
    isBase: false,
    isFirstBase: false,
    withoutNote: 0,
    isBecoming: false,
  };
}

/** Find the first English gloss that contains the query (fallback for tier 3 / OR results). */
function findFirstMatchingGloss(entry: DictEntry, query: string): string {
  const lq = query.toLowerCase();
  for (const sense of entry.senses) {
    for (const g of sense.glosses) {
      if (g.lang === "eng" && g.text.toLowerCase().includes(lq)) {
        return g.text;
      }
    }
  }
  // Ultimate fallback: first English gloss
  for (const sense of entry.senses) {
    for (const g of sense.glosses) {
      if (g.lang === "eng") return g.text;
    }
  }
  return "";
}

// ─── How common a word is ───

/** Dictionaries before version 12 have no `jlpt_level`, and those before 32 no `frequency`. */
const entryColumns = new WeakMap<SQLite.SQLiteDatabase, Promise<Set<string>>>();

function columnsOfEntries(db: SQLite.SQLiteDatabase): Promise<Set<string>> {
  let known = entryColumns.get(db);
  if (!known) {
    known = columnsOf(db, "entries").catch((e) => {
      entryColumns.delete(db);
      throw e;
    });
    entryColumns.set(db, known);
  }
  return known;
}

/** Common words have at least this frequency, and all others less. */
const COMMON = 100;

/** What one JLPT level is worth. */
const LEVEL = 10;

/**
 * SQL for the JLPT level of the word `e`, 5 the easiest, or for its frequency on the same scale if
 * the dictionary has that: 漢字 is N5 and 感じ N3, but かんじ is mostly 感じ. Null if it has neither.
 */
async function levelOf(db: SQLite.SQLiteDatabase): Promise<string | null> {
  const columns = await columnsOfEntries(db);
  if (columns.has("frequency")) return "(e.frequency / 100.0)";
  return columns.has("jlpt_level") ? "e.jlpt_level" : null;
}

/**
 * SQL for how common the word `e` is. Every common word has a level. `priority` only says how short
 * the word is, 52 to 80, and decides within one JLPT level, where it gives 0 to 7.
 */
async function frequencyOf(db: SQLite.SQLiteDatabase): Promise<string> {
  const priority = "e.priority + e.common * 50";
  const level = await levelOf(db);
  if (!level) return `(${priority})`;
  if (level !== "e.jlpt_level")
    return `(CASE WHEN ${level} IS NULL THEN ${priority} ELSE ${COMMON} + ${level} * ${LEVEL} END)`;
  return `(CASE WHEN e.jlpt_level IS NULL THEN ${priority}
           ELSE ${COMMON} + e.jlpt_level * ${LEVEL} + (e.priority - 50) / 4 END)`;
}

// ─── Search paths ───

/** Sorts after every other character, so it ends the range of the texts with one prefix. */
const LAST_CHARACTER = "\u{10FFFF}";

interface Prefix {
  column: "kanji.text" | "kana.text" | "kana.romaji";
  prefix: string;
  /** Not as it was typed, so below the words that are. */
  respelled?: boolean;
}

interface PrefixMatch {
  entry_id: number;
  frequency: number;
  /** 0 the whole text, 1 the whole text respelled, 2 its beginning, 3 its beginning respelled */
  rank: 0 | 1 | 2 | 3;
}

/** Texts, not entries: enough for the 500 entries that searching inside a list asks for. */
const MAX_PREFIX_ROWS = 1000;

/**
 * Entries with a text that begins with one of `prefixes`, by rank and then by frequency.
 * Ranked before the limit, since one kana begins thousands of words. A range and not
 * LIKE, which cannot use the indexes and takes % for a wildcard.
 * Of the entries in `list` it gives all, also past the limit.
 */
async function matchPrefixes(
  db: SQLite.SQLiteDatabase,
  prefixes: Prefix[],
  list?: Set<number>,
): Promise<PrefixMatch[]> {
  const sources = prefixes.map(({ column, respelled }) => {
    const table = column.split(".")[0];
    const rank = respelled ? "THEN 1 ELSE 3" : "THEN 0 ELSE 2";
    return `SELECT entry_id, CASE WHEN ${column} = ? ${rank} END AS rank
            FROM ${table} WHERE ${column} >= ? AND ${column} < ?`;
  });
  const frequency = await frequencyOf(db);
  const read = (which: string, args: string[] = []) =>
    db.getAllAsync<PrefixMatch>(
      `SELECT m.entry_id, ${frequency} AS frequency, m.rank
       FROM (${sources.join(" UNION ALL ")}) m
       JOIN entries e ON e.id = m.entry_id
       ${which}`,
      [...prefixes.flatMap(({ prefix }) => [prefix, prefix, prefix + LAST_CHARACTER]), ...args],
    );
  const order = "ORDER BY m.rank, frequency DESC, m.entry_id";
  const rows = await read(`${order} LIMIT ${MAX_PREFIX_ROWS}`);
  if (list && rows.length === MAX_PREFIX_ROWS) {
    const ofList = "WHERE m.entry_id IN (SELECT value FROM json_each(?))";
    rows.push(...(await read(`${ofList} ${order}`, [JSON.stringify([...list])])));
  }
  // An entry comes once for each of its texts. Grouping them in SQL takes longer.
  const best = new Map<number, PrefixMatch>();
  for (const row of rows) if (!best.has(row.entry_id)) best.set(row.entry_id, row);
  const typed = new Set(prefixes.filter((p) => !p.respelled).map((p) => p.prefix));
  const whole = [...best].filter(([, match]) => match.rank === 0);
  await weighSpellings(db, new Map(whole), () => typed, 1);
  return [...best.values()].sort(
    (a, b) => a.rank - b.rank || b.frequency - a.frequency || a.entry_id - b.entry_id,
  );
}

/** Particles, the copula and auxiliaries. Some have a level for rare words: と is level 1. */
const GRAMMAR = /"(prt|cop|aux|aux-v|aux-adj)"/;

/** Only a suffix, prefix or counter: 力 by itself is ちから before it is りょく. */
const AFFIX = /^\["(n-suf|suf|n-pref|pref|ctr)"(,"(n-suf|suf|n-pref|pref|ctr)")*\]$/;

/** Nearly all that the levels are apart: typed as カツ, the cutlet is before 勝つ. */
const KATAKANA_GAIN = 5;

/** A verb or an adjective, but not a noun that する can follow. */
const INFLECTED = /"(v[15k]|vs-|adj-i)/;

/**
 * The level is that of a word as it is usually written, so it is corrected for the spelling that
 * was typed: は is the particle before it is 歯, and 彼 is かれ before it is あれ. A word usually
 * written in kana gains `kanaGain` levels in kana, and one in katakana more if it was typed so.
 */
async function weighSpellings(
  db: SQLite.SQLiteDatabase,
  words: Map<number, { frequency: number }>,
  spellingsOf: (id: number) => Set<string>,
  kanaGain: number,
): Promise<void> {
  const level = await levelOf(db);
  if (words.size < 2 || !level) return;
  const first = (column: string, table: string) =>
    `(SELECT ${column} FROM ${table} WHERE entry_id = e.id ORDER BY id LIMIT 1)`;
  const rows = await db.getAllAsync<{
    id: number;
    level: number;
    kanji: string | null;
    kana: string;
    romaji: string | null;
    pos: string | null;
    misc: string | null;
    senses: number;
  }>(
    `SELECT e.id, ${level} AS level, ${first("text", "kanji")} AS kanji,
       ${first("text", "kana")} AS kana, ${first("romaji", "kana")} AS romaji,
       ${first("part_of_speech", "senses")} AS pos, ${first("misc", "senses")} AS misc,
       (SELECT COUNT(*) FROM senses WHERE entry_id = e.id) AS senses
     FROM entries e
     WHERE ${level} IS NOT NULL AND e.id IN (${[...words].map(() => "?").join(",")})`,
    [...words.keys()],
  );
  for (const { id, level, kanji, kana, romaji, pos, misc, senses } of rows) {
    const spellings = spellingsOf(id);
    const usuallyKana = !kanji || /\buk\b/.test(misc ?? "");
    // For a side spelling, as いえ is of いいえ and 案 of 机.
    let weighed = 0;
    // Nearly only between equals, less than a tenth of a level: いる is 居る before it is 要る.
    let meanings = Math.min(senses, 9) / 10;
    if (kanji && spellings.has(kanji)) {
      if (!AFFIX.test(pos ?? "")) weighed = usuallyKana ? level - 1 : level;
      if (!INFLECTED.test(pos ?? "")) meanings = 0;
    } else if (spellings.has(kana) || (romaji && spellings.has(romaji))) {
      if (!kanji && GRAMMAR.test(pos ?? "")) weighed = 5 + kanaGain;
      else weighed = usuallyKana ? level + kanaGain : level;
      // Only if typed so: for かつ and "katsu" the katakana is not in `spellings`.
      if (spellings.has(kana) && kana !== toHiragana(kana)) weighed += KATAKANA_GAIN;
    } else meanings = 0;
    words.get(id)!.frequency += (weighed - level) * LEVEL + meanings;
  }
}

/** The first `limit` matches, and all others of `list`. */
const upTo = <T>(matches: T[], limit: number, idOf: (match: T) => number, list?: Set<number>) =>
  matches.filter((match, i) => i < limit || list?.has(idOf(match)));

/** Of whole matches, whole ones respelled, beginnings and beginnings respelled. */
const JAPANESE_SCORES = [10000, 8000, 5000, 4000];

/** `raw` is the input before `normalizeQuery`: ﾀﾋぬ and オビ＝ワン are headwords as they are. */
async function searchJapanese(
  db: SQLite.SQLiteDatabase,
  input: string,
  limit: number,
  raw: string = input,
  list?: Set<number>,
): Promise<ScoredEntry[]> {
  const typed = new Set([toHiragana(input), input, raw]);
  const katakana = toKatakana(input);
  const fullWidth = new Set([toFullWidth(input), toFullWidth(input.toUpperCase())]);
  const prefixes: Prefix[] = [
    ...[...new Set([input, raw])].map((prefix): Prefix => ({ column: "kanji.text", prefix })),
    ...[...typed].map((prefix): Prefix => ({ column: "kana.text", prefix })),
  ];
  for (const prefix of fullWidth) {
    if (prefix !== input) prefixes.push({ column: "kanji.text", prefix, respelled: true });
  }
  if (!typed.has(katakana)) {
    prefixes.push({ column: "kana.text", prefix: katakana, respelled: true });
  }
  const rows = await matchPrefixes(db, prefixes, list);
  return upTo(rows, limit, (r) => r.entry_id, list).map((r) => ({
    entryId: r.entry_id,
    score: JAPANESE_SCORES[r.rank] + r.frequency,
  }));
}

const MACRONS: Record<string, string> = { ā: "aa", ī: "ii", ū: "uu", ē: "ee" };

const ROMAJI_SCORES = [9000, 6000, 4000, 3500];

async function searchRomaji(
  db: SQLite.SQLiteDatabase,
  input: string,
  limit: number,
  list?: Set<number>,
): Promise<ScoredEntry[]> {
  const macronless = input.toLowerCase().replace(/[āīūē]/g, (vowel) => MACRONS[vowel]);
  // ō is ou in tōkyō and oo in ōsaka.
  const spellings = new Set([macronless.replace(/ō/g, "ou"), macronless.replace(/ō/g, "oo")]);
  const prefixes: Prefix[] = [
    // Only as typed: KY is the headword ＫＹ, but ky is the beginning of きょう.
    { column: "kanji.text", prefix: toFullWidth(input), respelled: true },
  ];
  for (const spelling of spellings) {
    prefixes.push({ column: "kana.romaji", prefix: spelling });
    // "si" and "tu" are stored as "shi" and "tsu". For the rest the kana would only add
    // words that are written differently in romaji, such as しゃ for "shi".
    const hiragana = toHiragana(spelling);
    if (toRomaji(hiragana) !== spelling) prefixes.push({ column: "kana.text", prefix: hiragana });
  }
  const rows = await matchPrefixes(db, prefixes, list);
  return upTo(rows, limit, (r) => r.entry_id, list).map((r) => ({
    entryId: r.entry_id,
    score: ROMAJI_SCORES[r.rank] + r.frequency,
    respelled: r.rank % 2 === 1,
  }));
}

const LONG_VOWELS: Record<string, string[]> = {
  a: ["aa"],
  i: ["ii"],
  u: ["uu"],
  e: ["ee"],
  o: ["ou", "oo"],
};

/** Longer than any word somebody writes that way; each vowel more means more spellings. */
const MAX_LOOSE_LENGTH = 30;

/**
 * What okii, gakko, shimbun and renai stand for: ookii, gakkou, shinbun and ren'ai. Up to two long
 * vowels, as in toukyou, which is enough for 1,689 of the 1,694 words of N5 to N3 that have any.
 */
function fullSpellings(romaji: string): string[] {
  if (romaji.length < 3 || romaji.length > MAX_LOOSE_LENGTH) return [];
  const spellings = new Set(withSyllabicN(romaji));
  for (let round = 0; round < 2; round++) {
    for (const spelling of [...spellings]) {
      for (const { 0: vowel, index } of spelling.matchAll(
        /a(?!a)|i(?!i)|u(?!u)|e(?!e)|o(?![ou])/g,
      )) {
        if (spelling[index - 1] === vowel || (vowel === "u" && spelling[index - 1] === "o"))
          continue;
        for (const long of LONG_VOWELS[vowel])
          spellings.add(spelling.slice(0, index) + long + spelling.slice(index + 1));
      }
    }
  }
  return [...spellings].filter((spelling) => spelling !== romaji);
}

/** Particles as they are said, and as their kana is written in romaji. */
const SAID_PARTICLES: Record<string, string> = { wa: "ha", o: "wo", e: "he" };

/** "onna no ko" is onnanoko, and "ki o tsukete" kiwotsukete. */
const withoutSpaces = (romaji: string) =>
  romaji
    .toLowerCase()
    .split(" ")
    .map((word, i) => (i > 0 && SAID_PARTICLES[word]) || word)
    .join("");

/** Shorter than this, several words are the beginning of an English phrase: "a bite", "do you". */
const MIN_LETTERS_OF_WORDS = 7;

/** wanakana makes a small ぁ of the "la" in "lanka", and か of the "ca" in "canto". */
const canBeRomaji = (text: string) =>
  !/[lqx]|c(?!c?h)/i.test(text) &&
  (!text.includes(" ") || withoutSpaces(text).length >= MIN_LETTERS_OF_WORDS);

/**
 * Common words whose reading is `romaji` as learners write it. Rare ones only as they are spelled.
 */
async function searchLooseRomaji(
  db: SQLite.SQLiteDatabase,
  romaji: string,
  isEnglish: boolean,
  list?: Set<number>,
): Promise<(ScoredEntry & { isLoanword: boolean })[]> {
  const joined = toRomaji(toHiragana(withoutSpaces(romaji)));
  const rows = await db.getAllAsync<{
    entry_id: number;
    text: string;
    romaji: string;
    frequency: number;
  }>(
    `SELECT k.entry_id, k.text, k.romaji, ${await frequencyOf(db)} AS frequency
     FROM kana k JOIN entries e ON e.id = k.entry_id
     WHERE k.romaji IN (SELECT value FROM json_each(?))`,
    [JSON.stringify([joined, ...fullSpellings(joined)])],
  );
  return rows
    .filter((r) => r.frequency >= COMMON || (r.romaji === joined && !isEnglish))
    .filter((r) => !list || list.has(r.entry_id))
    .map((r) => ({
      entryId: r.entry_id,
      score: ROMAJI_SCORES[0] + r.frequency,
      isLoanword: r.romaji !== joined && r.text.includes("ー"),
    }));
}

/** Lifts common dictionary forms above the beginnings, and leaves them below the whole matches. */
const DICTIONARY_FORM_LIFT = 900;

/** As much as the levels are apart, so 続けた is 続ける before 続く, which takes a rule more. */
const RULE_COST = 60;

/** As much as six meanings. With a whole level all forms of いった would be 要る before 行く. */
const FORM_KANA_GAIN = 0.06;

/** 貸している takes two rules and 食べている one, so the て inside a form costs next to nothing. */
const costOf = (reasons: string[]) =>
  reasons.reduce((cost, r, i) => cost + (i > 0 && r === "te-form" ? LEVEL / 2 : RULE_COST), 0);

/**
 * "zu" is ず or づ, and "ji" じ or ぢ: tsuzuita is つづいた. No verb or adjective has two of them.
 * No form ends in しょ, so ikimasho is いきましょう.
 */
function kanaOfRomaji(romaji: string): string[] {
  const kana = toHiragana(romaji.toLowerCase().replace(/sho$/, "shou"));
  const respelled = [...kana.matchAll(/[ずじ]/g)].map(
    ({ 0: ch, index }) =>
      kana.slice(0, index) + (ch === "ず" ? "づ" : "ぢ") + kana.slice(index + 1),
  );
  return [kana, ...respelled];
}

/** Longer than any conjugated headword; repeated endings make `deinflect` slow. */
const MAX_CONJUGATED_LENGTH = 40;

/**
 * Add the words that `texts` conjugate. `beginnings` is the score of those that begin with them.
 * An entry can be in `matches` too; its better score counts. The part-of-speech check keeps out
 * nouns that merely share the kana: 行った is 行く and 行う, but した is not 汁.
 */
async function addDictionaryForms(
  db: SQLite.SQLiteDatabase,
  texts: string[],
  matches: ScoredEntry[],
  beginnings: number,
): Promise<ScoredEntry[]> {
  const candidates = texts
    .filter((text) => text.length <= MAX_CONJUGATED_LENGTH)
    .flatMap((text) => deinflect(text))
    .filter((c) => c.reasons.length > 0);
  if (candidates.length === 0) return matches;
  const entriesByWord = await lookupExactJapaneseMany(
    db,
    candidates.map((c) => c.word),
  );

  const forms = new Map<number, { word: string; cost: number }>();
  for (const { word, entryMask, reasons } of candidates) {
    const cost = costOf(reasons);
    for (const entry of entriesByWord.get(word) ?? []) {
      if (cost >= (forms.get(entry.id)?.cost ?? Infinity)) continue;
      const tags = entry.senses.flatMap((sense) => sense.partOfSpeech);
      if (!entryAdmitsInflection(entryMask, posTagsToTypeMask(tags))) continue;
      forms.set(entry.id, { word, cost });
    }
  }
  if (forms.size === 0) return matches;

  const ids = [...forms.keys()];
  const rows = await db.getAllAsync<{ entry_id: number; frequency: number }>(
    `SELECT e.id AS entry_id, ${await frequencyOf(db)} AS frequency FROM entries e WHERE e.id IN (${ids.map(() => "?").join(",")})`,
    ids,
  );
  const spellingsOf = (id: number) => {
    const { word } = forms.get(id)!;
    return new Set([word, toHiragana(word)]);
  };
  // Before they are weighed, as a common word can weigh less than that in another spelling.
  const common = new Set(rows.filter((r) => r.frequency >= COMMON).map((r) => r.entry_id));
  await weighSpellings(db, new Map(rows.map((r) => [r.entry_id, r])), spellingsOf, FORM_KANA_GAIN);
  // A rare word stays among the beginnings: かれ is the beginning of 彼ら before it is 嗄れる.
  const scored = rows.map(({ entry_id, frequency }) => ({
    entryId: entry_id,
    score:
      beginnings +
      (common.has(entry_id) ? DICTIONARY_FORM_LIFT : 0) +
      frequency -
      forms.get(entry_id)!.cost,
  }));
  return [...matches, ...scored];
}

/**
 * What someone overdoes in 食べすぎる, 高すぎた or 静かすぎて, for a search that found
 * nothing. The reader leaves ～すぎる out, as both of its halves can be tapped.
 */
async function findOverdone(
  db: SQLite.SQLiteDatabase,
  text: string,
  limit: number,
): Promise<ScoredEntry[]> {
  const stem = /^(.+?)(?:すぎ|過ぎ)/.exec(text)?.[1];
  if (!stem) return [];
  // Both, as 正しすぎる can be 正しい and 正す.
  const verbs = await addDictionaryForms(db, [`${stem}ます`], [], JAPANESE_SCORES[2]);
  const adjectives = await addDictionaryForms(db, [`${stem}くない`], [], JAPANESE_SCORES[2]);
  const forms = [...adjectives, ...verbs].sort((a, b) => b.score - a.score);
  if (forms.length > 0) return forms.slice(0, limit);
  const matches = await searchJapanese(db, stem, limit);
  return matches.filter((match) => match.score >= JAPANESE_SCORES[0]);
}

/** False once a query found it missing. Others under way at the time find it missing too. */
let fts5Available = true;

async function queryEntryRows(
  db: SQLite.SQLiteDatabase,
  whereClause: string,
  params: any[],
): Promise<{ id: number; common: number; jlpt_level: number | null }[]> {
  const hasLevel = (await columnsOfEntries(db)).has("jlpt_level");
  const level = hasLevel ? "jlpt_level" : "NULL AS jlpt_level";
  return db.getAllAsync(`SELECT id, common, ${level} FROM entries WHERE ${whereClause}`, params);
}

interface GlossMatch {
  entry_id: number;
  common: number;
  jlpt_level: number | null;
  frequency: number;
}

/**
 * The most common `limit` entries that `from` selects, and all others of `list`. The JLPT
 * lists are split by the level that orders this, so a limit alone would cut a whole list off.
 * `byEntry` selects the same as `from` but looks at one entry after the other, common ones first.
 */
async function matchByFrequency(
  db: SQLite.SQLiteDatabase,
  from: string,
  args: string[],
  limit: number,
  list?: Set<number>,
  byEntry?: string,
): Promise<GlossMatch[]> {
  const level = (await columnsOfEntries(db)).has("jlpt_level") ? "e.jlpt_level" : "NULL";
  const frequency = await frequencyOf(db);
  const select = `SELECT DISTINCT e.id AS entry_id, e.common, ${level} AS jlpt_level,
                         ${frequency} AS frequency`;
  const order = "ORDER BY frequency DESC, e.id";
  const most = (source: string, by: string, count: number) =>
    db.getAllAsync<GlossMatch>(`${select} FROM ${source} ${by} LIMIT ?`, [...args, count]);
  let rows = byEntry ? await most(`${byEntry} AND ${frequency} >= ${COMMON}`, order, limit) : [];
  // If few common words match, often few others do, and looking for these one by one takes longest.
  if (rows.length < limit / 4) rows = await most(from, order, limit);
  else if (rows.length < limit) {
    // All others have the frequency 0. In the order of their ids SQLite can stop at the limit.
    const others = `${byEntry} AND ${frequency} < ${COMMON}`;
    rows = [...rows, ...(await most(others, "ORDER BY e.id", limit - rows.length))];
  }
  if (!list || rows.length < limit) return rows;
  const ofList = await db.getAllAsync<GlossMatch>(
    `${select} FROM ${from} AND e.id IN (SELECT value FROM json_each(?)) ${order}`,
    [...args, JSON.stringify([...list])],
  );
  const found = new Set(rows.map((row) => row.entry_id));
  return [...rows, ...ofList.filter((row) => !found.has(row.entry_id))];
}

const matchFts = (
  db: SQLite.SQLiteDatabase,
  match: string,
  limit: number,
  list?: Set<number>,
): Promise<GlossMatch[]> =>
  matchByFrequency(
    db,
    "glosses_fts fts JOIN entries e ON fts.entry_id = e.id WHERE glosses_fts MATCH ?",
    [match],
    limit,
    list,
  );

/**
 * The base forms to look for. One that a word compares only counts where the word itself is no
 * meaning: "cheaper" is cheap, but "letter" is not let.
 */
function basesFor([query, ...forms]: string[], asTyped: ScoredEntry[]): string[] {
  if (query.includes(" ")) return [];
  return forms.length > 0 || asTyped.some((r) => r.isWhole) ? forms : comparedForms(query);
}

/** Only an adjective can be compared: "snapper" is not snap. */
async function wordsForBases(
  db: SQLite.SQLiteDatabase,
  rows: GlossMatch[],
  [, ...forms]: string[],
): Promise<GlossMatch[]> {
  if (forms.length > 0) return rows;
  const adjectives = await db.getAllAsync<{ entry_id: number }>(
    `SELECT DISTINCT entry_id FROM senses
     WHERE entry_id IN (SELECT value FROM json_each(?)) AND part_of_speech LIKE '["adj-%'`,
    [JSON.stringify(rows.map((row) => row.entry_id))],
  );
  const ids = new Set(adjectives.map((row) => row.entry_id));
  return rows.filter((row) => ids.has(row.entry_id));
}

async function searchEnglishFts(
  db: SQLite.SQLiteDatabase,
  input: string,
  limit: number,
  extendedDb?: SQLite.SQLiteDatabase | null,
  list?: Set<number>,
): Promise<ScoredEntry[]> {
  const cleaned = input.replace(/"/g, "").replace(/\s+/g, " ").trim();
  if (!cleaned) return [];

  const seenIds = new Set<number>();
  const allResults: ScoredEntry[] = [];
  const variants = stemmedQueryPhrases(input.toLowerCase());
  const unseen = (rows: GlossMatch[]) => rows.filter((r) => !seenIds.has(r.entry_id));

  // Tier 0: Exact word match — ensures entries with the exact token (e.g. "go")
  // aren't drowned out by prefix matches ("go*" → good, going, government, ...)
  const tier0Rows = await matchFts(db, `"${cleaned}"`, limit * 2, list);
  const tier0 = await applyGlossBonus(db, tier0Rows, variants, 1500);
  for (const r of tier0) {
    seenIds.add(r.entryId);
    allResults.push(r);
  }

  // The words it is a form of. Full-text search finds "cat" for "cats", but not "eat" for "ate".
  const bases = basesFor(variants, tier0);
  if (bases.length > 0) {
    const baseRows = await matchFts(db, bases.map((w) => `"${w}"`).join(" OR "), limit * 2, list);
    const rows = await wordsForBases(db, unseen(baseRows), variants);
    for (const r of await applyGlossBonus(db, rows, [variants[0], ...bases], 1500)) {
      seenIds.add(r.entryId);
      allResults.push(r);
    }
  }

  // Tier 1: Phrase prefix match (broader — catches partial word matches)
  const tier1Rows = await matchFts(db, `"${cleaned}"*`, limit * 4, list);
  const tier1 = await applyGlossBonus(db, unseen(tier1Rows), variants, 1000);
  for (const r of tier1) {
    if (!seenIds.has(r.entryId)) {
      seenIds.add(r.entryId);
      allResults.push(r);
    }
  }

  // Tier 1.5: Stemmed AND — catches inflected forms (e.g. "passing over" → "pass" AND "over")
  const contentWords = cleaned.split(" ").filter((w) => !STOP_WORDS.has(w.toLowerCase()));
  if (contentWords.length > 1) {
    const stemmedGroups = contentWords.map((w) => {
      const stems = withBaseForms(w);
      if (stems.length === 1) return `"${stems[0]}"*`;
      return "(" + stems.map((s) => `"${s}"*`).join(" OR ") + ")";
    });
    const stemAndQuery = stemmedGroups.join(" AND ");
    try {
      const tier15Rows = await matchFts(db, stemAndQuery, limit * 4, list);
      const tier15 = await applyGlossBonus(db, unseen(tier15Rows), variants, 750);
      for (const r of tier15) {
        if (!seenIds.has(r.entryId)) {
          seenIds.add(r.entryId);
          allResults.push(r);
        }
      }
    } catch {}
  }

  // Tier 2: AND of content words (only for multi-word queries)
  if (contentWords.length > 1) {
    const andQuery = contentWords.map((w) => `"${w}"*`).join(" AND ");
    const tier2Rows = await matchFts(db, andQuery, limit * 4, list);
    const tier2 = await applyGlossBonus(db, unseen(tier2Rows), variants, 500);
    for (const r of tier2) {
      if (!seenIds.has(r.entryId)) {
        seenIds.add(r.entryId);
        allResults.push(r);
      }
    }
  }

  // Tier 2.5: Synonym-expanded AND
  const synMap = await expandWithSynonyms(db, contentWords, 8, extendedDb);
  const allSyns = [...synMap.values()].flat();
  if (contentWords.length > 0) {
    const groupQueries = contentWords.map((w) => {
      const syns = synMap.get(w.toLowerCase()) ?? [];
      const all = [w, ...syns];
      if (all.length === 1) return `"${all[0]}"*`;
      return "(" + all.map((s) => `"${s}"*`).join(" OR ") + ")";
    });
    const synQuery = groupQueries.join(" AND ");
    try {
      const tier25Rows = await matchFts(db, synQuery, limit * 4, list);
      const tier25 = await applyGlossBonus(db, unseen(tier25Rows), variants, 250, allSyns);
      for (const r of tier25) {
        if (!seenIds.has(r.entryId)) {
          seenIds.add(r.entryId);
          allResults.push(r);
        }
      }
    } catch {}
  }

  // Tier 3: OR fallback (only if tiers 1+2 returned < 5 results)
  if (allResults.length < 5 && contentWords.length > 1) {
    const orQuery = contentWords.map((w) => `"${w}"*`).join(" OR ");
    const tier3Rows = await matchFts(db, orQuery, limit * 4, list);
    const tier3 = await applyGlossBonus(db, unseen(tier3Rows), variants, 0);
    // Bonus for matching more content words (entries matching 2/3 words rank above 1/3)
    await addWordCountBonus(db, tier3, contentWords);
    for (const r of tier3) {
      if (!seenIds.has(r.entryId)) {
        seenIds.add(r.entryId);
        allResults.push(r);
      }
    }
  }

  return allResults;
}

/** What stands before each meaning in the stored JSON. */
const GLOSS_KEYS = '"lang":"eng","text":';
const GLOSSES_WITHOUT_KEYS = `REPLACE(s.glosses, '${GLOSS_KEYS}', '')`;

/** Where to look for `text`: "la" and "text" are in the keys too, and so in every sense. */
function glossColumn(text: string): string {
  return GLOSS_KEYS.includes(text) ? GLOSSES_WITHOUT_KEYS : "s.glosses";
}

/** One group of so many texts is found faster by asking for the common words first. */
const MANY_TEXTS = 5;

/** Entries that have, for each of `groups`, a sense with one of its texts, by frequency. */
function matchGlosses(
  db: SQLite.SQLiteDatabase,
  groups: string[][],
  limit: number,
  list?: Set<number>,
): Promise<GlossMatch[]> {
  // The group with the fewest texts finds the words, and only these are asked for the other groups.
  // A single letter is in most words, so a group with one comes last.
  const hasLetter = (texts: string[]) => Number(texts.some((text) => text.length === 1));
  const sorted = [...groups].sort((a, b) => hasLetter(a) - hasLetter(b) || a.length - b.length);
  const conditions = sorted.map((texts) =>
    texts.map((text) => `${glossColumn(text)} LIKE ?`).join(" OR "),
  );
  const inSense = (condition: string) =>
    `EXISTS (SELECT 1 FROM senses s WHERE s.entry_id = e.id AND (${condition}))`;
  const [fewest, ...others] = conditions;
  const found = `e.id IN (SELECT s.entry_id FROM senses s WHERE ${fewest})`;
  const from = `entries e WHERE ${[found, ...others.map(inSense)].join(" AND ")}`;
  // Few words match a phrase, so asking for the common ones first would only take longer.
  const byEntry =
    groups.length === 1 && groups[0].length >= MANY_TEXTS
      ? `entries e WHERE ${inSense(fewest)}`
      : undefined;
  const args = sorted.flat().map((text) => `%${text}%`);
  return matchByFrequency(db, from, args, limit, list, byEntry);
}

/** What GLOB takes for the edge of a word. Letters with an accent are part of it: café, shō. */
const WORD_EDGE = "[^a-z0-9À-ỿ]";

async function searchEnglishLike(
  db: SQLite.SQLiteDatabase,
  input: string,
  limit: number,
  extendedDb?: SQLite.SQLiteDatabase | null,
  list?: Set<number>,
): Promise<ScoredEntry[]> {
  const cleaned = input
    .toLowerCase()
    .replace(/%/g, "")
    .replace(/_/g, "")
    .replace(/\s+/g, " ")
    .trim();
  // These are in the stored JSON of every sense.
  if (/^[\s[\]{},:"\\]*$/.test(cleaned)) return [];

  const seenIds = new Set<number>();
  const allResults: ScoredEntry[] = [];
  const variants = stemmedQueryPhrases(input.toLowerCase());
  const unseen = (rows: GlossMatch[]) => rows.filter((r) => !seenIds.has(r.entry_id));

  // GLOB can say "no letter before or after", as in "dog (Canis familiaris)" and "to hurry".
  // It has to look at every character, so LIKE sorts out most of the rows first.
  const matchGlob = (text: string, end: string, most: number) =>
    matchByFrequency(
      db,
      `senses s JOIN entries e ON s.entry_id = e.id
       WHERE ${glossColumn(text)} LIKE ? AND LOWER(${GLOSSES_WITHOUT_KEYS}) GLOB ?`,
      [`%${text}%`, `*${WORD_EDGE}${text.replace(/[*?[]/g, "[$&]")}${end}*`],
      most,
      list,
    );

  // Tier 0: Exact word — ensures entries with the exact word aren't
  // drowned by prefix matches (e.g. "go" vs "good", "going", ...)
  const tier0Rows = await matchGlob(cleaned, WORD_EDGE, limit * 2);
  const tier0 = await applyGlossBonus(db, tier0Rows, variants, 1500);
  for (const r of tier0) {
    seenIds.add(r.entryId);
    allResults.push(r);
  }

  const bases = basesFor(variants, tier0);
  for (const base of bases) {
    const baseRows = await matchGlob(base, WORD_EDGE, limit * 2);
    const rows = await wordsForBases(db, unseen(baseRows), variants);
    for (const r of await applyGlossBonus(db, rows, [variants[0], ...bases], 1500)) {
      seenIds.add(r.entryId);
      allResults.push(r);
    }
  }

  // Tier 1: Full phrase LIKE (word-boundary prefix match)
  const tier1Rows = await matchGlob(cleaned, "", limit * 4);
  const tier1 = await applyGlossBonus(db, unseen(tier1Rows), variants, 1000);
  for (const r of tier1) {
    if (!seenIds.has(r.entryId)) {
      seenIds.add(r.entryId);
      allResults.push(r);
    }
  }

  // Tier 1.5 (LIKE): Stemmed AND — catches inflected forms (e.g. "passing over" → "pass" AND "over")
  const contentWords = cleaned.split(" ").filter((w) => !STOP_WORDS.has(w));
  if (contentWords.length > 1) {
    const tier15Rows = await matchGlosses(db, contentWords.map(withBaseForms), limit * 4, list);
    const tier15 = await applyGlossBonus(db, unseen(tier15Rows), variants, 750);
    for (const r of tier15) {
      if (!seenIds.has(r.entryId)) {
        seenIds.add(r.entryId);
        allResults.push(r);
      }
    }
  }

  // Tier 2: AND of stemmed content words
  if (contentWords.length > 1) {
    const groups = contentWords.map((w) => [stemForLike(w)]);
    const tier2Rows = await matchGlosses(db, groups, limit * 4, list);
    const tier2 = await applyGlossBonus(db, unseen(tier2Rows), variants, 500);
    for (const r of tier2) {
      if (!seenIds.has(r.entryId)) {
        seenIds.add(r.entryId);
        allResults.push(r);
      }
    }
  }

  // Tier 2.5: Synonym-expanded AND (LIKE)
  const synMapLike = await expandWithSynonyms(db, contentWords, 15, extendedDb);
  const allSynsLike = [...synMapLike.values()].flat();
  if (contentWords.length > 0) {
    const groups = contentWords.map((w) => {
      const syns = synMapLike.get(w.toLowerCase()) ?? [];
      // Use stemmed original word + full synonym words (synonyms are already canonical forms).
      // Filter out very short synonyms (<=3 chars) to avoid excessive LIKE false positives.
      const parts: string[] = [stemForLike(w)];
      for (const s of syns) {
        if (s.length > 3 && !parts.includes(s)) parts.push(s);
      }
      return parts;
    });
    try {
      const tier25Rows = await matchGlosses(db, groups, limit * 4, list);
      const tier25 = await applyGlossBonus(db, unseen(tier25Rows), variants, 250, allSynsLike);
      for (const r of tier25) {
        if (!seenIds.has(r.entryId)) {
          seenIds.add(r.entryId);
          allResults.push(r);
        }
      }
    } catch {}
  }

  // Tier 3: OR of stemmed content words (only if < 5 results)
  if (allResults.length < 5 && contentWords.length > 1) {
    const tier3Rows = await matchGlosses(db, [contentWords.map(stemForLike)], limit * 4, list);
    const tier3 = await applyGlossBonus(db, unseen(tier3Rows), variants, 0);
    await addWordCountBonus(db, tier3, contentWords);
    for (const r of tier3) {
      if (!seenIds.has(r.entryId)) {
        seenIds.add(r.entryId);
        allResults.push(r);
      }
    }
  }

  return allResults;
}

/** Add bonus to OR-tier results based on how many content words appear in their glosses. */
async function addWordCountBonus(
  db: SQLite.SQLiteDatabase,
  results: ScoredEntry[],
  contentWords: string[],
): Promise<void> {
  if (contentWords.length < 2) return;
  const lowerWords = contentWords.map((w) => w.toLowerCase());
  for (const r of results) {
    const senseRows = await db.getAllAsync<{ glosses: string }>(
      `SELECT glosses FROM senses WHERE entry_id = ?`,
      [r.entryId],
    );
    const allGlossText = senseRows.map((s) => s.glosses.toLowerCase()).join(" ");
    let matchCount = 0;
    for (const w of lowerWords) {
      if (allGlossText.includes(w)) matchCount++;
    }
    r.score += Math.max(0, matchCount - 1) * 500;
  }
}

async function applyGlossBonus(
  db: SQLite.SQLiteDatabase,
  rows: GlossMatch[],
  variants: string[],
  tierBonus: number = 0,
  synonyms?: string[],
): Promise<ScoredEntry[]> {
  const lowerSyns = synonyms?.map((s) => s.toLowerCase());
  const results: ScoredEntry[] = [];
  const [query, ...forms] = variants;
  // "looked" is not the noun "look", but "studied" is a noun that する makes a verb of.
  const asVerb = isFormOfVerb(query) ? [query, ...forms.map((verb) => `to ${verb}`)] : variants;

  const senses = await sensesOf(
    db,
    rows.map((r) => r.entry_id),
  );
  for (const r of rows) {
    let bonus = 0;
    let matchedGloss: string | null = null;
    let isTyped = false;
    let isBase = false;
    let isAdjective = false;
    let isNounForOne = false;
    let withoutNote = 0;
    let isBecoming = false;
    for (const [si, { glosses, part_of_speech }] of senses.get(r.entry_id)!.entries()) {
      const phrases = part_of_speech?.includes('"vs"') ? variants : asVerb;
      const result = computeGlossBonus(glosses, phrases, si, !!r.common, lowerSyns);
      isTyped ||= result.isTyped;
      isBase ||= result.isBase;
      if (si === 0) {
        isAdjective = result.isTyped && /"adj-(i|na)"/.test(part_of_speech ?? "");
        isNounForOne =
          result.isFirstBase &&
          /"n"/.test(part_of_speech ?? "") &&
          !/"adj-(i|na)"/.test(part_of_speech ?? "");
        // ずるずる, "(dragging a large or heavy item) slowly", is not "slowly".
        if (!part_of_speech?.includes('"adv-to"')) withoutNote = result.withoutNote;
        isBecoming = result.isBecoming;
      }
      if (result.score > bonus) {
        bonus = result.score;
        matchedGloss = result.matchedGloss;
      }
    }
    results.push({
      entryId: r.entry_id,
      score: 2000 + r.frequency + bonus + tierBonus,
      matchedGloss: matchedGloss ?? undefined,
      isWhole: isTyped || isBase,
      isTyped,
      isBase,
      isAdjective,
      isNounForOne,
      scoreWithoutNote:
        withoutNote > bonus ? 2000 + r.frequency + withoutNote + tierBonus : undefined,
      isBecoming,
      level: r.jlpt_level ?? 0,
      isCommon: !!r.common,
    });
  }

  return results;
}

interface StoredSense {
  entry_id: number;
  glosses: string;
  part_of_speech: string | null;
}

/** The meanings of each entry as stored. One query, as each has its cost on a phone. */
async function sensesOf(
  db: SQLite.SQLiteDatabase,
  entryIds: number[],
): Promise<Map<number, StoredSense[]>> {
  const senses = new Map<number, StoredSense[]>(entryIds.map((id) => [id, []]));
  if (entryIds.length === 0) return senses;
  const rows = await db.getAllAsync<StoredSense>(
    `SELECT entry_id, glosses, part_of_speech FROM senses
     WHERE entry_id IN (SELECT value FROM json_each(?)) ORDER BY id`,
    [JSON.stringify(entryIds)],
  );
  for (const row of rows) senses.get(row.entry_id)!.push(row);
  return senses;
}

async function searchEnglish(
  db: SQLite.SQLiteDatabase,
  input: string,
  limit: number,
  extendedDb?: SQLite.SQLiteDatabase | null,
  list?: Set<number>,
): Promise<ScoredEntry[]> {
  if (!fts5Available) {
    return searchEnglishLike(db, input, limit, extendedDb, list);
  }

  try {
    return await searchEnglishFts(db, input, limit, extendedDb, list);
  } catch (e) {
    if (String(e).includes("no such module: fts5")) {
      console.warn("FTS5 not available, falling back to LIKE-based English search");
      fts5Available = false;
      return searchEnglishLike(db, input, limit, extendedDb, list);
    }
    throw e;
  }
}

const better = (a: ScoredEntry, b: ScoredEntry) => (b.score > a.score ? b : a);

/**
 * 公園, "(public) park", counts as "park", and 怒る, "to get angry", comes first for "angry". No word
 * takes the first place from an easier one this way: with a note it stays just behind it.
 */
function withNearMeanings(results: ScoredEntry[]): ScoredEntry[] {
  if (results.length === 0) return results;
  const top = results.reduce(better);
  const noted = results.map((r) => {
    if (!r.scoreWithoutNote || !r.level) return r;
    const most = r.level >= top.level! ? Infinity : top.score - 1;
    return { ...r, score: Math.max(r.score, Math.min(r.scoreWithoutNote, most)) };
  });
  const first = noted.reduce(better);
  const becoming = noted.filter((r) => r.isBecoming && r !== first && r.level! > first.level!);
  if (becoming.length === 0) return noted;
  const best = becoming.reduce(better);
  return noted.map((r) => (r === best ? { ...r, score: first.score + 1 } : r));
}

/** Easy words have at least this JLPT level. */
const EASY = 4;

/**
 * Verbs for the base form outweigh 賑やか, "crowded", and シューズ, "shoes", outweighs 靴, "shoe": an
 * easy adjective comes first, and so does the noun for one if easier than all for just the plural.
 */
function withEasyWordFirst(query: string, results: ScoredEntry[]): ScoredEntry[] {
  const word = query.toLowerCase();
  if (results.length === 0 || /[ ']/.test(word)) return results;
  const top = results.reduce(better);
  const forPlural = results.filter((r) => r === top || (r.isTyped && !r.isBase));
  const easiest = Math.max(...forPlural.map((r) => r.level!));
  const isEasier = isFormOfVerb(word)
    ? (r: ScoredEntry) =>
        /(ed|ing)$/.test(word) && r.isAdjective && r.level! >= EASY && !top.isTyped
    : (r: ScoredEntry) => r.isNounForOne && r.level! > easiest && !top.isBase;
  const easier = results.filter(isEasier);
  if (easier.length === 0) return results;
  const first = easier.reduce(better);
  return results.map((r) => (r === first ? { ...r, score: top.score + 1 } : r));
}

/**
 * 琴 means "koto" in English, but whoever types that mostly wants 事. So a word that is found by its
 * reading too gets nothing for such a meaning, unless it is the most common with that reading.
 */
function belowCommonerReadings(
  text: string,
  romaji: ScoredEntry[],
  english: ScoredEntry[],
): ScoredEntry[] {
  // "can" would be かん, which nobody writes that way.
  if (toRomaji(toHiragana(text)) !== text.toLowerCase()) return english;
  const readings = romaji.filter((match) => match.score >= ROMAJI_SCORES[0]);
  const scores = new Map(readings.slice(1).map((match) => [match.entryId, match.score]));
  return english.map((match) => ({
    ...match,
    score: Math.min(match.score, scores.get(match.entryId) ?? match.score),
  }));
}

/**
 * Every scored match for a query, before anything is fetched for display: `limit` of them,
 * and of the entries in `list` all that begin with it.
 */
async function collectMatches(
  db: SQLite.SQLiteDatabase,
  query: string,
  limit: number,
  extendedDb?: SQLite.SQLiteDatabase | null,
  list?: Set<number>,
): Promise<{ japanese: ScoredEntry[]; english: ScoredEntry[]; isJapanese: boolean }> {
  const text = normalizeQuery(query);
  if (!text) return { japanese: [], english: [], isJapanese: false };
  if (isInJapanese(text)) {
    const raw = trimQuery(query);
    let japanese = await searchJapanese(db, text, limit, raw, list);
    japanese = await addDictionaryForms(db, [text], japanese, JAPANESE_SCORES[2]);
    if (raw !== text) japanese = await addDictionaryForms(db, [raw], japanese, JAPANESE_SCORES[2]);
    if (japanese.length > 0) return { japanese, english: [], isJapanese: true };
    return { japanese: await findOverdone(db, text, limit), english: [], isJapanese: true };
  }

  const [romaji, found] = await Promise.all([
    searchRomaji(db, text, limit, list),
    searchEnglish(db, text, limit, extendedDb, list),
  ]);
  const english = withEasyWordFirst(text, withNearMeanings(found));
  const meant = english.filter((match) => match.isWhole);
  const words = text.includes(" ") ? text.toLowerCase() : undefined;
  // Where a common word has the text as a whole, its letters are not read in another way. Nor are
  // several words that a meaning of any begins with: "how are you".
  const isFound =
    meant.some((match) => match.isCommon) ||
    (words && english.some((m) => m.matchedGloss?.toLowerCase().startsWith(words))) ||
    romaji.some((match) => match.score >= ROMAJI_SCORES[0] + COMMON);
  // "a kimono" stands in meanings. Of "ki o tsukete" only "ki" does, which makes no English of it.
  const isEnglish = english.some((match) => match.matchedGloss !== undefined);
  const isLoose = !isFound && (english.length === 0 || canBeRomaji(text));
  const respelled = isLoose ? await searchLooseRomaji(db, text, isEnglish, list) : [];
  const beginnings = ROMAJI_SCORES[english.length > 0 ? 1 : 2];
  const forms =
    !isLoose && english.length > 0
      ? []
      : await addDictionaryForms(db, kanaOfRomaji(withoutSpaces(text)), [], beginnings);
  // シミーズ comes behind 清水 for "shimizu", and カッター behind 買う for "katta". Rare verbs do not
  // count: エッセイ is before 謁す for "esse".
  const asTyped = Math.max(
    ...romaji.filter((match) => match.score >= ROMAJI_SCORES[0]).map((match) => match.score),
    ...forms.map((match) => match.score).filter((s) => s >= beginnings + DICTIONARY_FORM_LIFT / 2),
  );
  const readAsJapanese = [
    ...respelled.map(({ isLoanword, ...match }) =>
      isLoanword && asTyped > 0 ? { ...match, score: Math.min(match.score, asTyped - 1) } : match,
    ),
    ...forms,
  ];
  // An English word keeps its place, however rare: soda before そうだ.
  const above = Math.max(...readAsJapanese.map((match) => match.score));
  const shift = Math.max(0, above + 1 - Math.min(...meant.map((match) => match.score)));
  const japanese = [
    ...romaji,
    ...readAsJapanese.map((match) => ({ ...match, score: match.score - shift })),
  ];
  return { japanese, english: belowCommonerReadings(text, romaji, english), isJapanese: false };
}

// ─── Helpers ───

function parseGlosses(raw: string): Gloss[] {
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
    return raw ? [raw] : [];
  }
}

function assembleEntries(
  entryIds: number[],
  kanjiRows: RawKanjiRow[],
  kanaRows: RawKanaRow[],
  senseRows: RawSenseRow[],
  pitchRows: RawPitchRow[],
  commonMap: Map<number, boolean>,
  jlptMap: Map<number, number | null>,
): DictEntry[] {
  const kanjiMap = new Map<number, DictKanji[]>();
  for (const r of kanjiRows) {
    const arr = kanjiMap.get(r.entry_id) ?? [];
    arr.push({ text: r.text, common: !!r.common, tags: parseTags(r.tags) });
    kanjiMap.set(r.entry_id, arr);
  }

  const kanaMap = new Map<number, DictKana[]>();
  for (const r of kanaRows) {
    const arr = kanaMap.get(r.entry_id) ?? [];
    arr.push({ text: r.text, romaji: r.romaji, common: !!r.common, tags: parseTags(r.tags) });
    kanaMap.set(r.entry_id, arr);
  }

  const senseMap = new Map<number, DictSense[]>();
  for (const r of senseRows) {
    const arr = senseMap.get(r.entry_id) ?? [];
    arr.push({
      partOfSpeech: parsePOS(r.part_of_speech),
      glosses: parseGlosses(r.glosses),
      field: r.field,
      misc: r.misc,
      info: r.info,
    });
    senseMap.set(r.entry_id, arr);
  }

  const pitchMap = new Map<number, PitchAccent[]>();
  for (const r of pitchRows) {
    const arr = pitchMap.get(r.entry_id) ?? [];
    arr.push({ reading: r.reading, pitchNumber: r.pitch_number });
    pitchMap.set(r.entry_id, arr);
  }

  return entryIds.map((id) => ({
    id,
    common: commonMap.get(id) ?? false,
    jlptLevel: jlptMap.get(id) ?? null,
    kanji: kanjiMap.get(id) ?? [],
    kana: kanaMap.get(id) ?? [],
    senses: senseMap.get(id) ?? [],
    pitchAccents: pitchMap.get(id) ?? [],
  }));
}

// ─── A text with no entry of its own ───

/** What the reader sends from a tap on. */
const LENGTH_FROM_TAP = 20;

const PARTICLE =
  /^(?:[がをはにのとでもへやかなねよだ]|から|まで|より|には|では|とは|です|でした|だった)$/;

/** What follows a word in kana. With any other letters a misspelling would be cut: せん|せえ. */
const BEHIND_KANA =
  /^(?:[、。，．！？!?\s]|[がをはにのともへでだ]|から|まで|より|じゃ|って|なら|ください)/;

/** Somebody typing 動かす is at 動か, which is not 動 and a particle. */
const isStemOf = (text: string, { kanji, senses }: DictEntry) =>
  kanji.some(
    (spelling) =>
      spelling.text.startsWith(text) && /^[ぁ-ん]+$/.test(spelling.text.slice(text.length)),
  ) &&
  senses.some(
    ({ partOfSpeech }) => !partOfSpeech.includes("exp") && posTagsToTypeMask(partOfSpeech) !== 0,
  );

const TITLE = /^(?:さん|くん|ちゃん|さま|[君様氏])/;
const BEHIND_LONG_NAME =
  /^(?:たち|しか|かも|こそ|さえ|など|なの|みたい|らしい|ほど|ばかり|っぽい|ったら|あたり|や|[^ぁ-ん])/;

/** Whether `name` is one before `rest`: 追込た and 押って are verbs, エリザ is half a name in エリザベス. */
const isNameBefore = (name: string, rest: string) => {
  if (/[ァ-ヺー]$/.test(name) && /^[ァ-ヺー]/.test(rest)) return false;
  if (TITLE.test(rest)) return true;
  return name.length > 1
    ? BEHIND_KANA.test(rest) || BEHIND_LONG_NAME.test(rest)
    : BEHIND_KANA.test(rest) && !rest.startsWith("って");
};

/** 曹操, a person the names have in full, where the reader takes the one letter 曹 as a word. */
async function findPersonNotLetter(text: string, word: string, extendedDb: SQLite.SQLiteDatabase) {
  const letters = /^\p{Script=Han}{2,}/u.exec(text)?.[0];
  if (word.length !== 1 || !letters) return undefined;
  const [person] = await nameLookup(letters, extendedDb);
  const name = person?.matchedText ?? "";
  // 床一 is a person too, but not in 床一面.
  if (name.length < 2 || /[一二三四五六七八九十百千万]$/.test(name)) return undefined;
  if (!isNameBefore(name, text.slice(name.length))) return undefined;
  return person.nameMatches?.[0].nameType?.includes("person") ? person : undefined;
}

/**
 * The word, or else the name, that `text` begins with, as the reader finds it, where `found` has
 * nothing for the whole text. Longer entries are something unless only a particle is left: 猫が.
 * `word` is left out if that is the whole text, in a spelling no entry has.
 */
async function findFirstWord(
  db: SQLite.SQLiteDatabase,
  text: string,
  found: DictEntry[],
  extendedDb?: SQLite.SQLiteDatabase | null,
): Promise<{ word?: string; entryIds: number[]; name?: NameEntry } | undefined> {
  const isLonger = (entry: DictEntry) => {
    const spellings = [...entry.kanji, ...entry.kana].map((spelling) => spelling.text);
    return !spellings.includes(text) && spellings.some((spelling) => spelling.includes(text));
  };
  if (!found.every(isLonger)) return undefined;
  const isInKana = !/\p{Script=Han}/u.test(text);
  if (found.length > 0 && (isInKana || found.some((entry) => isStemOf(text, entry))))
    return undefined;

  const start = toFullWidth(text.slice(0, LENGTH_FROM_TAP));
  const [tapped] = await autoLookupWithOffset(start, 0, db, extendedDb);
  if (!tapped || tapped.matchStart) return undefined;
  const person = extendedDb && (await findPersonNotLetter(start, tapped.matchedText, extendedDb));
  const result = person || tapped;
  const word = text.slice(0, result.matchedText.length);
  const rest = text.slice(word.length);
  if (!hasJapanese(word)) return undefined;
  const entryIds = result.entries.map((entry) => entry.id);
  if (found.length > 0 && !PARTICLE.test(rest)) return undefined;
  // 行きはじめる is in no entry, but the reader reads it as 行き始める.
  if (!rest) return entryIds.length > 0 ? { entryIds } : undefined;
  if (isInKana && word.length < 2) return undefined;
  if (entryIds.length > 0)
    return isInKana && !BEHIND_KANA.test(rest) ? undefined : { word, entryIds };
  const name = result.nameMatches?.[0];
  if (!name || found.length > 0 || !isNameBefore(word, rest)) return undefined;
  // マイケル has no kanji, and たなか may be any of the names read like that.
  return {
    word,
    entryIds,
    name: { ...name, kanji: /\p{Script=Han}/u.test(word) ? name.kanji : null },
  };
}

// ─── Main search ───

/**
 * Runs to its end, unless `isWanted` says no before one of its statements. What it gives then,
 * mostly an error, is not for showing.
 */
export async function searchDictionary(
  dictDb: SQLite.SQLiteDatabase,
  query: string,
  limit: number = 50,
  extDb?: SQLite.SQLiteDatabase | null,
  isWanted: () => boolean = () => true,
): Promise<SearchResults> {
  const db = whileWanted(dictDb, isWanted);
  const extendedDb = extDb && whileWanted(extDb, isWanted);
  const results = await searchWholeText(db, query, limit, extendedDb);
  const text = normalizeQuery(query);
  if (!isInJapanese(text)) return results;
  const first = await findFirstWord(db, text, results.japanese, extendedDb);
  if (!first) return results;
  const entries = await getEntries(db, first.entryIds);
  const others = results.japanese.filter((entry) => !first.entryIds.includes(entry.id));
  return {
    ...results,
    japanese: [...entries, ...others].slice(0, limit),
    firstWord: first.word,
    firstName: first.name,
  };
}

async function searchWholeText(
  db: SQLite.SQLiteDatabase,
  query: string,
  limit: number,
  extendedDb?: SQLite.SQLiteDatabase | null,
): Promise<SearchResults> {
  const trimmed = query.trim();
  if (!trimmed) return { japanese: [], english: [] };

  const {
    japanese: japaneseResults,
    english: englishResults,
    isJapanese,
  } = await collectMatches(db, trimmed, limit, extendedDb);

  // Deduplicate within each group (keep max score per entry)
  const dedup = (entries: ScoredEntry[]): ScoredEntry[] => {
    const bestMap = new Map<number, ScoredEntry>();
    for (const r of entries) {
      const existing = bestMap.get(r.entryId);
      if (!existing || r.score > existing.score) {
        bestMap.set(r.entryId, r);
      }
    }
    return [...bestMap.values()].sort((a, b) => b.score - a.score).slice(0, limit);
  };

  const japSorted = dedup(japaneseResults);
  const engSorted = dedup(englishResults);

  // Gather all unique entry IDs to fetch
  const allIds = new Set([...japSorted.map((r) => r.entryId), ...engSorted.map((r) => r.entryId)]);

  if (allIds.size === 0) return { japanese: [], english: [] };

  const entryIds = [...allIds];
  const placeholders = entryIds.map(() => "?").join(",");

  const [entryRows, kanjiRows, kanaRows, senseRows, pitchRows] = await Promise.all([
    queryEntryRows(db, `id IN (${placeholders})`, entryIds),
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

  const commonMap = new Map<number, boolean>();
  const jlptMap = new Map<number, number | null>();
  for (const r of entryRows) {
    commonMap.set(r.id, !!r.common);
    jlptMap.set(r.id, r.jlpt_level);
  }

  // Build a lookup map of assembled entries
  const allAssembled = assembleEntries(
    entryIds,
    kanjiRows,
    kanaRows,
    senseRows,
    pitchRows,
    commonMap,
    jlptMap,
  );
  const entryMap = new Map<number, DictEntry>();
  for (const e of allAssembled) {
    entryMap.set(e.id, e);
  }

  // Map scored lists to DictEntry arrays, preserving sort order
  const toEntries = (scored: ScoredEntry[]): DictEntry[] =>
    scored.map((r) => entryMap.get(r.entryId)!).filter(Boolean);

  // Build englishMatches with matched gloss text
  // For English or romaji input, merge romaji results into the same pool so everything
  // appears in one unified, ranked gloss-group list
  const lowerQuery = normalizeQuery(query).toLowerCase();
  let allMatchSources: ScoredEntry[];
  if (!isJapanese && japSorted.length > 0) {
    // Cross-category pruning: when both romaji and English have results,
    // drop low-scoring entries from either category if the other scores
    // much higher. Keeps high scorers from both, removes noise. A full-width headword
    // alone is no romaji result: "2" and "TV" keep their English list.
    let prunedJap = japSorted;
    let prunedEng = engSorted;
    if (japSorted.some((r) => !r.respelled) && engSorted.length > 0) {
      const overallMax = Math.max(japSorted[0].score, engSorted[0].score);
      const threshold = overallMax * 0.4;
      prunedJap = japSorted.filter((r) => r.score >= threshold);
      prunedEng = engSorted.filter((r) => r.score >= threshold);
    }

    const merged = new Map<number, ScoredEntry>();
    for (const r of prunedEng) {
      merged.set(r.entryId, r);
    }
    for (const r of prunedJap) {
      const existing = merged.get(r.entryId);
      if (!existing || r.score > existing.score) {
        merged.set(r.entryId, {
          ...r,
          matchedGloss: r.matchedGloss ?? existing?.matchedGloss,
        });
      }
    }
    allMatchSources = [...merged.values()].sort((a, b) => b.score - a.score);
  } else {
    allMatchSources = engSorted;
  }

  const englishMatches: EnglishMatchEntry[] = allMatchSources
    .map((r) => {
      const entry = entryMap.get(r.entryId);
      if (!entry) return null;
      const gloss = r.matchedGloss ?? findFirstMatchingGloss(entry, lowerQuery);
      return { entry, matchedGloss: gloss };
    })
    .filter((m): m is EnglishMatchEntry => m !== null);

  return {
    japanese: toEntries(japSorted),
    english: toEntries(engSorted),
    englishMatches,
  };
}

/**
 * Fast exact-match Japanese lookup for reader mode.
 * Only does `WHERE text = ?` on kanji/kana tables — no prefix matching,
 * no English/romaji search, no synonym expansion, no scoring.
 */
const DIGIT_TO_KANJI: Record<string, string> = {
  "0": "〇",
  "\uff10": "〇",
  "1": "一",
  "\uff11": "一",
  "2": "二",
  "\uff12": "二",
  "3": "三",
  "\uff13": "三",
  "4": "四",
  "\uff14": "四",
  "5": "五",
  "\uff15": "五",
  "6": "六",
  "\uff16": "六",
  "7": "七",
  "\uff17": "七",
  "8": "八",
  "\uff18": "八",
  "9": "九",
  "\uff19": "九",
};

function normalizeDigitsToKanji(s: string): string {
  return s.replace(/[0-9\uff10-\uff19]/g, (ch) => DIGIT_TO_KANJI[ch] ?? ch);
}

export async function lookupExactJapanese(
  db: SQLite.SQLiteDatabase,
  text: string,
): Promise<DictEntry[]> {
  const hiragana = toHiragana(text);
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
    rows.map((r) => r.entry_id),
  );
}

/** How many words and kanji of a list the dictionary does not have. */
export async function countMissing(
  db: SQLite.SQLiteDatabase,
  rows: { entry_id: number; kanji_literal: string | null }[],
): Promise<number> {
  const kanji = new Set(rows.flatMap((row) => row.kanji_literal ?? []));
  const words = new Set(rows.filter((row) => row.kanji_literal == null).map((row) => row.entry_id));
  const found = await db.getFirstAsync<{ count: number }>(
    `SELECT (SELECT COUNT(*) FROM entries WHERE id IN (SELECT value FROM json_each(?)))
       + (SELECT COUNT(*) FROM kanji_characters WHERE literal IN (SELECT value FROM json_each(?)))
       AS count`,
    [JSON.stringify([...words]), JSON.stringify([...kanji])],
  );
  return words.size + kanji.size - (found?.count ?? 0);
}

export async function getEntries(
  db: SQLite.SQLiteDatabase,
  entryIds: number[],
): Promise<DictEntry[]> {
  if (entryIds.length === 0) return [];

  const placeholders = entryIds.map(() => "?").join(",");

  const [entryRows, kanjiRows, kanaRows, senseRows, pitchRows] = await Promise.all([
    queryEntryRows(db, `id IN (${placeholders})`, entryIds),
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

  const commonMap = new Map<number, boolean>();
  const jlptMap = new Map<number, number | null>();
  for (const r of entryRows) {
    commonMap.set(r.id, !!r.common);
    jlptMap.set(r.id, r.jlpt_level);
  }

  // Only ids with a real entries row. Callers pass ids from user data, which can
  // hold the entry_id = 0 kanji sentinel or an id a later dictionary build
  // dropped; assembling those anyway yields an entry with no kanji, kana or
  // senses, which renders as a blank word and, in the typing game, as a word
  // with no reading to type and therefore no way to advance.
  const present = entryIds.filter((id) => commonMap.has(id));
  if (present.length !== entryIds.length) {
    const missing = [...new Set(entryIds.filter((id) => !commonMap.has(id)))];
    console.warn(`[dict] getEntries: no dictionary entry for id(s) ${missing.join(", ")}`);
  }

  return assembleEntries(present, kanjiRows, kanaRows, senseRows, pitchRows, commonMap, jlptMap);
}

/**
 * Search within a user's list. The dictionary and the user's data are separate databases, so
 * the ids of the list are given to the search. It finds all of its words that begin with the
 * query or have it in a meaning.
 */
export async function searchListEntries(
  dictDb: SQLite.SQLiteDatabase,
  query: string,
  listEntryIds: Set<number>,
  extendedDb?: SQLite.SQLiteDatabase | null,
): Promise<number[]> {
  const trimmed = query.trim();
  if (!trimmed || listEntryIds.size === 0) return [];

  const { japanese, english } = await collectMatches(
    dictDb,
    trimmed,
    500,
    extendedDb,
    listEntryIds,
  );
  const scored = [...japanese, ...english];

  // Deduplicate, keep highest score per entry
  const best = new Map<number, number>();
  for (const r of scored) {
    if (!listEntryIds.has(r.entryId)) continue;
    const existing = best.get(r.entryId);
    if (!existing || r.score > existing) {
      best.set(r.entryId, r.score);
    }
  }

  // Return entry IDs sorted by relevance
  return [...best.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => id);
}

/** The small dictionary has common entries only: `build-mini.ts` marks all of its words so. */
export async function hasAllEntries(db: SQLite.SQLiteDatabase): Promise<boolean> {
  const row = await db.getFirstAsync<{ found: number }>(
    "SELECT EXISTS (SELECT 1 FROM entries WHERE common = 0) AS found",
  );
  return row?.found === 1;
}

/** A spelling that is only searched for, and how the page of its word writes it. */
export interface SearchOnlySpelling {
  text: string;
  shown: string;
}

const getSearchOnlySpelling = (db: SQLite.SQLiteDatabase, kanjiChar: string) =>
  db.getFirstAsync<SearchOnlySpelling>(
    `SELECT k.text, COALESCE(
       (SELECT text FROM kanji WHERE entry_id = e.id
          AND (tags IS NULL OR tags NOT LIKE '%"sK"%') ORDER BY id LIMIT 1),
       (SELECT text FROM kana WHERE entry_id = e.id
          AND (tags IS NULL OR tags NOT LIKE '%"sk"%') ORDER BY id LIMIT 1)) AS shown
     FROM kanji k
     JOIN entries e ON k.entry_id = e.id
     WHERE k.text LIKE ?
     ORDER BY e.priority + (e.common * 50) DESC, k.id
     LIMIT 1`,
    [`%${kanjiChar}%`],
  );

export async function getWordsForKanjiAsync(
  db: SQLite.SQLiteDatabase,
  kanjiChar: string,
  limit: number = 30,
): Promise<{ words: DictEntry[]; total: number; searchOnly: SearchOnlySpelling | null }> {
  // A word page does not show a search-only spelling, so none makes it a word of this kanji.
  const rows = await db.getAllAsync<{ entry_id: number; total: number }>(
    `SELECT k.entry_id, COUNT(*) OVER () AS total
     FROM kanji k
     JOIN entries e ON k.entry_id = e.id
     WHERE k.text LIKE ? AND (k.tags IS NULL OR k.tags NOT LIKE '%"sK"%')
     GROUP BY k.entry_id
     ORDER BY e.priority + (e.common * 50) DESC
     LIMIT ?`,
    [`%${kanjiChar}%`, limit],
  );

  const words = await getEntries(
    db,
    rows.map((r) => r.entry_id),
  );
  // The small dictionary may only lack the words that are written with it.
  const searchOnly =
    rows.length === 0 && (await hasAllEntries(db))
      ? await getSearchOnlySpelling(db, kanjiChar)
      : null;
  return { words, total: rows[0]?.total ?? 0, searchOnly };
}

export async function getEntry(
  db: SQLite.SQLiteDatabase,
  entryId: number,
): Promise<DictEntry | null> {
  const entryRows = await queryEntryRows(db, "id = ?", [entryId]);
  const row = entryRows[0];
  if (!row) return null;

  const [kanjiRows, kanaRows, senseRows, pitchRows] = await Promise.all([
    db.getAllAsync<RawKanjiRow>(
      "SELECT entry_id, text, common, tags FROM kanji WHERE entry_id = ?",
      [entryId],
    ),
    db.getAllAsync<RawKanaRow>(
      "SELECT entry_id, text, romaji, common, tags FROM kana WHERE entry_id = ?",
      [entryId],
    ),
    db.getAllAsync<RawSenseRow>(
      "SELECT entry_id, part_of_speech, glosses, field, misc, info FROM senses WHERE entry_id = ?",
      [entryId],
    ),
    db.getAllAsync<RawPitchRow>(
      "SELECT entry_id, reading, pitch_number FROM pitch_accents WHERE entry_id = ?",
      [entryId],
    ),
  ]);

  const commonMap = new Map([[row.id, !!row.common]]);
  const jlptMap = new Map<number, number | null>([[row.id, row.jlpt_level]]);
  const entries = assembleEntries(
    [row.id],
    kanjiRows,
    kanaRows,
    senseRows,
    pitchRows,
    commonMap,
    jlptMap,
  );
  return entries[0] ?? null;
}
