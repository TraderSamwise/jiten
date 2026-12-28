import * as SQLite from "expo-sqlite";
import { toHiragana, toKatakana, toRomaji } from "wanakana";
import {
  deinflect,
  entryAdmitsInflection,
  lookupExactJapaneseMany,
  posTagsToTypeMask,
} from "@tradersamwise/jiten-reader-react-native";
import type {
  DictEntry,
  DictKanji,
  DictKana,
  DictSense,
  Gloss,
  PitchAccent,
  SearchResults,
  EnglishMatchEntry,
} from "./types";

// ─── Raw row types ───

interface RawEntryRow {
  entry_id: number;
  priority: number;
  common: number;
  jlpt_level: number | null;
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

interface ScoredEntry {
  entryId: number;
  score: number;
  matchedGloss?: string;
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

/** Simple English stemming for FTS: returns base forms so "passing" → ["passing", "pass"]. */
function stemForFts(word: string): string[] {
  const w = word.toLowerCase();
  const stems = new Set<string>([w]);
  // -ing: passing → pass, running → run, making → make
  if (w.endsWith("ing") && w.length > 4) {
    const base = w.slice(0, -3);
    stems.add(base); // pass
    stems.add(base + "e"); // make
    // doubled consonant: running → run
    if (base.length >= 2 && base[base.length - 1] === base[base.length - 2]) {
      stems.add(base.slice(0, -1));
    }
  }
  // -ed: passed → pass, closed → close
  if (w.endsWith("ed") && w.length > 3) {
    stems.add(w.slice(0, -2)); // pass
    stems.add(w.slice(0, -1)); // close (via "closed" → "close")
    const base = w.slice(0, -2);
    if (base.length >= 2 && base[base.length - 1] === base[base.length - 2]) {
      stems.add(base.slice(0, -1)); // stopped → stop
    }
  }
  // -s/-es: passes → pass, flies → fly
  if (w.endsWith("ies") && w.length > 4) {
    stems.add(w.slice(0, -3) + "y"); // flies → fly
  } else if (w.endsWith("es") && w.length > 3) {
    stems.add(w.slice(0, -2)); // passes → pass
    stems.add(w.slice(0, -1)); // closes → close
  } else if (w.endsWith("s") && !w.endsWith("ss") && w.length > 3) {
    stems.add(w.slice(0, -1)); // cats → cat
  }
  return [...stems];
}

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

function hasJapanese(input: string): boolean {
  for (const ch of input) {
    const c = ch.codePointAt(0)!;
    if (
      (c >= 0x3040 && c <= 0x309f) || // hiragana
      (c >= 0x30a0 && c <= 0x30ff) || // katakana
      (c >= 0x4e00 && c <= 0x9fff) || // CJK unified
      (c >= 0x3400 && c <= 0x4dbf) || // CJK ext A
      (c >= 0xf900 && c <= 0xfaff) || // CJK compat
      (c >= 0x3000 && c <= 0x303f) // CJK symbols
    ) {
      return true;
    }
  }
  return false;
}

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
  const text = dropOuterQuotes(trimQuery(trimQuery(query).normalize("NFKC").replace(/[‘’]/g, "'")));
  if (!hasJapanese(text)) return text;
  return (
    text.replace(/^[\s「『【（(〜~・]+|[\s」』】）)（(。、．，.,！!？?…：:；;・]+$/g, "") || text
  );
}

/** Headwords have full-width letters and digits: Ｔシャツ, ３月, ＣＤ. */
function toFullWidth(text: string): string {
  return text.replace(/[!-~]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) + 0xfee0));
}

// ─── Gloss matching ───

/** Generate stemmed variants of a multi-word query phrase.
 *  "passing over" → ["passing over", "pass over", "passe over"] */
function stemmedQueryPhrases(query: string): string[] {
  const words = query.split(" ");
  if (words.length < 2) return [query];
  // For each word, get its stems; produce cartesian product of phrases
  const stemSets = words.map((w) => stemForFts(w));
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

function computeGlossBonus(
  glosses: string,
  query: string,
  senseIndex: number,
  isCommon: boolean,
  synonyms?: string[],
): { score: number; matchedGloss: string | null } {
  const senseBonus = senseIndex === 0 ? 3000 : 1000;
  const exactBonus = isCommon ? 5000 : 0;
  // Generate stemmed variants for multi-word queries
  const queryVariants = stemmedQueryPhrases(query);
  try {
    const parsed = JSON.parse(glosses) as { lang: string; text: string }[];
    let best = 0;
    let bestGloss: string | null = null;
    let gi = 0;
    for (const g of parsed) {
      if (g.lang !== "eng") continue;
      const gl = g.text.toLowerCase();
      for (const q of queryVariants) {
        const isExact = gl === q || gl === "to " + q;
        const isAnnotated =
          !isExact &&
          (gl.startsWith(q + " (") ||
            gl.startsWith(q + "(") ||
            gl.startsWith("to " + q + " (") ||
            gl.startsWith("to " + q + "("));
        if (isExact || isAnnotated) {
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
    return { score: best, matchedGloss: bestGloss };
  } catch {}
  return { score: 0, matchedGloss: null };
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
  priority: number;
  common: number;
  /** 0 the whole text, 1 the whole text respelled, 2 its beginning, 3 its beginning respelled */
  rank: 0 | 1 | 2 | 3;
}

/** Texts, not entries: enough for the 500 entries that searching inside a list asks for. */
const MAX_PREFIX_ROWS = 1000;

/**
 * Entries with a text that begins with one of `prefixes`, by rank and then by priority.
 * Ranked before the limit, since one kana begins thousands of words. A range and not
 * LIKE, which cannot use the indexes and takes % for a wildcard.
 */
async function matchPrefixes(
  db: SQLite.SQLiteDatabase,
  prefixes: Prefix[],
): Promise<PrefixMatch[]> {
  const sources = prefixes.map(({ column, respelled }) => {
    const table = column.split(".")[0];
    const rank = respelled ? "THEN 1 ELSE 3" : "THEN 0 ELSE 2";
    return `SELECT entry_id, CASE WHEN ${column} = ? ${rank} END AS rank
            FROM ${table} WHERE ${column} >= ? AND ${column} < ?`;
  });
  const rows = await db.getAllAsync<PrefixMatch>(
    `SELECT m.entry_id, e.priority, e.common, m.rank
     FROM (${sources.join(" UNION ALL ")}) m
     JOIN entries e ON e.id = m.entry_id
     ORDER BY m.rank, e.priority + e.common * 50 DESC, m.entry_id
     LIMIT ${MAX_PREFIX_ROWS}`,
    prefixes.flatMap(({ prefix }) => [prefix, prefix, prefix + LAST_CHARACTER]),
  );
  // An entry comes once for each of its texts. Grouping them in SQL takes longer.
  const best = new Map<number, PrefixMatch>();
  for (const row of rows) if (!best.has(row.entry_id)) best.set(row.entry_id, row);
  return [...best.values()];
}

const JAPANESE_SCORES = [10000, 8000, 5000, 4000];

/** `raw` is the input before `normalizeQuery`: ﾀﾋぬ and オビ＝ワン are headwords as they are. */
async function searchJapanese(
  db: SQLite.SQLiteDatabase,
  input: string,
  limit: number,
  raw: string = input,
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
  const rows = await matchPrefixes(db, prefixes);
  return rows.slice(0, limit).map((r) => ({
    entryId: r.entry_id,
    score: JAPANESE_SCORES[r.rank] + r.priority + r.common * 50,
  }));
}

const MACRONS: Record<string, string> = { ā: "aa", ī: "ii", ū: "uu", ē: "ee" };

const ROMAJI_SCORES = [9000, 6000, 4000, 3500];

async function searchRomaji(
  db: SQLite.SQLiteDatabase,
  input: string,
  limit: number,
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
  const rows = await matchPrefixes(db, prefixes);
  const results: ScoredEntry[] = rows.map((r) => ({
    entryId: r.entry_id,
    score: ROMAJI_SCORES[r.rank] + r.priority + r.common * 50,
    respelled: r.rank % 2 === 1,
  }));

  // Sense count tiebreaker: words with more senses are more common/fundamental
  const exactIds = results.filter((r) => r.score >= 9000).map((r) => r.entryId);
  if (exactIds.length > 1) {
    const ph = exactIds.map(() => "?").join(",");
    const senseCounts = await db.getAllAsync<{ entry_id: number; c: number }>(
      `SELECT entry_id, COUNT(*) as c FROM senses WHERE entry_id IN (${ph}) GROUP BY entry_id`,
      exactIds,
    );
    const countMap = new Map(senseCounts.map((r) => [r.entry_id, r.c]));
    for (const r of results) {
      if (r.score >= 9000) {
        r.score += Math.min((countMap.get(r.entryId) ?? 0) * 2, 20);
      }
    }
  }

  results.sort((a, b) => b.score - a.score);
  return results.slice(0, limit);
}

/** Below every exact and prefix match: `searchRomaji`'s prefix hits start at 4000. */
const DICTIONARY_FORM_SCORE = 3000;

/** Longer than any conjugated headword; repeated endings make `deinflect` slow. */
const MAX_CONJUGATED_LENGTH = 40;

/**
 * Append the words `text` is a conjugation of, below what already matched.
 * The part-of-speech check keeps out nouns that merely share the kana: 行った
 * is 行く and 行う, but した is not 汁.
 */
async function addDictionaryForms(
  db: SQLite.SQLiteDatabase,
  text: string,
  matches: ScoredEntry[],
  limit: number,
): Promise<ScoredEntry[]> {
  if (matches.length >= limit || text.length > MAX_CONJUGATED_LENGTH) return matches;
  const candidates = deinflect(text).filter((c) => c.reasons.length > 0);
  if (candidates.length === 0) return matches;
  const entriesByWord = await lookupExactJapaneseMany(
    db,
    candidates.map((c) => c.word),
  );

  const matched = new Set(matches.map((m) => m.entryId));
  const bonusById = new Map<number, number>();
  for (const { word, entryMask, reasons } of candidates) {
    for (const entry of entriesByWord.get(word) ?? []) {
      if (matched.has(entry.id)) continue;
      const tags = entry.senses.flatMap((sense) => sense.partOfSpeech);
      if (!entryAdmitsInflection(entryMask, posTagsToTypeMask(tags))) continue;
      const isHeadword = entry.kanji[0]?.text === word || entry.kana[0]?.text === word;
      const bonus =
        (isHeadword ? 20 : 0) + Math.min(entry.senses.length * 2, 20) - reasons.length * 5;
      bonusById.set(entry.id, Math.max(bonus, bonusById.get(entry.id) ?? -Infinity));
    }
  }
  if (bonusById.size === 0) return matches;

  const ids = [...bonusById.keys()];
  const rows = await db.getAllAsync<RawEntryRow>(
    `SELECT id as entry_id, priority, common FROM entries WHERE id IN (${ids.map(() => "?").join(",")})`,
    ids,
  );
  const forms = rows
    .map((r) => ({
      entryId: r.entry_id,
      score: DICTIONARY_FORM_SCORE + r.priority + r.common * 50 + (bonusById.get(r.entry_id) ?? 0),
    }))
    .sort((a, b) => b.score - a.score);
  return [...matches, ...forms].slice(0, limit);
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
  const verbs = await addDictionaryForms(db, `${stem}ます`, [], limit);
  const adjectives = await addDictionaryForms(db, `${stem}くない`, [], limit);
  const forms = [...adjectives, ...verbs].sort((a, b) => b.score - a.score);
  if (forms.length > 0) return forms.slice(0, limit);
  const matches = await searchJapanese(db, stem, limit);
  return matches.filter((match) => match.score >= JAPANESE_SCORES[0]);
}

let fts5Available: boolean | null = null;
let hasJlptColumn: boolean | null = null;

/** SELECT from entries with graceful fallback if jlpt_level column doesn't exist (old DB). */
async function queryEntryRows(
  db: SQLite.SQLiteDatabase,
  whereClause: string,
  params: any[],
): Promise<{ id: number; common: number; jlpt_level: number | null }[]> {
  if (hasJlptColumn !== false) {
    try {
      const rows = await db.getAllAsync<{ id: number; common: number; jlpt_level: number | null }>(
        `SELECT id, common, jlpt_level FROM entries WHERE ${whereClause}`,
        params,
      );
      hasJlptColumn = true;
      return rows;
    } catch (e) {
      if (hasJlptColumn === null && String(e).includes("jlpt_level")) {
        hasJlptColumn = false;
      } else {
        throw e;
      }
    }
  }
  // Fallback: no jlpt_level column
  const rows = await db.getAllAsync<{ id: number; common: number }>(
    `SELECT id, common FROM entries WHERE ${whereClause}`,
    params,
  );
  return rows.map((r) => ({ ...r, jlpt_level: null }));
}

async function searchEnglishFts(
  db: SQLite.SQLiteDatabase,
  input: string,
  limit: number,
  extendedDb?: SQLite.SQLiteDatabase | null,
): Promise<ScoredEntry[]> {
  const cleaned = input.replace(/"/g, "").replace(/\s+/g, " ").trim();
  if (!cleaned) return [];

  const seenIds = new Set<number>();
  const allResults: ScoredEntry[] = [];

  // Tier 0: Exact word match — ensures entries with the exact token (e.g. "go")
  // aren't drowned out by prefix matches ("go*" → good, going, government, ...)
  const tier0Rows = await db.getAllAsync<{ entry_id: number; priority: number; common: number }>(
    `SELECT fts.entry_id, e.priority, e.common
     FROM glosses_fts fts
     JOIN entries e ON fts.entry_id = e.id
     WHERE glosses_fts MATCH ?
     ORDER BY e.priority + (e.common * 50) DESC
     LIMIT ?`,
    [`"${cleaned}"`, limit * 2],
  );
  const tier0 = await applyGlossBonus(db, tier0Rows, input, 1500);
  for (const r of tier0) {
    seenIds.add(r.entryId);
    allResults.push(r);
  }

  // Tier 1: Phrase prefix match (broader — catches partial word matches)
  const tier1Rows = await db.getAllAsync<{ entry_id: number; priority: number; common: number }>(
    `SELECT fts.entry_id, e.priority, e.common
     FROM glosses_fts fts
     JOIN entries e ON fts.entry_id = e.id
     WHERE glosses_fts MATCH ?
     ORDER BY e.priority + (e.common * 50) DESC
     LIMIT ?`,
    [`"${cleaned}"*`, limit * 4],
  );
  const tier1 = await applyGlossBonus(db, tier1Rows, input, 1000);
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
      const stems = stemForFts(w);
      if (stems.length === 1) return `"${stems[0]}"*`;
      return "(" + stems.map((s) => `"${s}"*`).join(" OR ") + ")";
    });
    const stemAndQuery = stemmedGroups.join(" AND ");
    try {
      const tier15Rows = await db.getAllAsync<{
        entry_id: number;
        priority: number;
        common: number;
      }>(
        `SELECT fts.entry_id, e.priority, e.common
         FROM glosses_fts fts
         JOIN entries e ON fts.entry_id = e.id
         WHERE glosses_fts MATCH ?
         ORDER BY e.priority + (e.common * 50) DESC
         LIMIT ?`,
        [stemAndQuery, limit * 4],
      );
      const tier15 = await applyGlossBonus(db, tier15Rows, input, 750);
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
    const tier2Rows = await db.getAllAsync<{ entry_id: number; priority: number; common: number }>(
      `SELECT fts.entry_id, e.priority, e.common
       FROM glosses_fts fts
       JOIN entries e ON fts.entry_id = e.id
       WHERE glosses_fts MATCH ?
       ORDER BY e.priority + (e.common * 50) DESC
       LIMIT ?`,
      [andQuery, limit * 4],
    );
    const tier2 = await applyGlossBonus(db, tier2Rows, input, 500);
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
      const tier25Rows = await db.getAllAsync<{
        entry_id: number;
        priority: number;
        common: number;
      }>(
        `SELECT fts.entry_id, e.priority, e.common
         FROM glosses_fts fts
         JOIN entries e ON fts.entry_id = e.id
         WHERE glosses_fts MATCH ?
         ORDER BY e.priority + (e.common * 50) DESC
         LIMIT ?`,
        [synQuery, limit * 4],
      );
      const tier25 = await applyGlossBonus(db, tier25Rows, input, 250, allSyns);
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
    const tier3Rows = await db.getAllAsync<{ entry_id: number; priority: number; common: number }>(
      `SELECT fts.entry_id, e.priority, e.common
       FROM glosses_fts fts
       JOIN entries e ON fts.entry_id = e.id
       WHERE glosses_fts MATCH ?
       ORDER BY e.priority + (e.common * 50) DESC
       LIMIT ?`,
      [orQuery, limit * 4],
    );
    const tier3 = await applyGlossBonus(db, tier3Rows, input, 0);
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

/** The stored JSON without its keys: "text", "lang" and "eng" would match every sense. */
const GLOSS_TEXT = `LOWER(REPLACE(s.glosses, '"lang":"eng","text":', ''))`;

/** What GLOB takes for the edge of a word. Letters with an accent are part of it: café, shō. */
const WORD_EDGE = "[^a-z0-9À-ỿ]";

async function searchEnglishLike(
  db: SQLite.SQLiteDatabase,
  input: string,
  limit: number,
  extendedDb?: SQLite.SQLiteDatabase | null,
): Promise<ScoredEntry[]> {
  const cleaned = input
    .toLowerCase()
    .replace(/%/g, "")
    .replace(/_/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return [];

  const seenIds = new Set<number>();
  const allResults: ScoredEntry[] = [];

  // GLOB can say "no letter before or after", as in "dog (Canis familiaris)" and "to hurry".
  // It has to look at every character, so LIKE sorts out most of the rows first.
  const literal = cleaned.replace(/[*?[]/g, "[$&]");

  // Tier 0: Exact word — ensures entries with the exact word aren't
  // drowned by prefix matches (e.g. "go" vs "good", "going", ...)
  const tier0Rows = await db.getAllAsync<{ entry_id: number; priority: number; common: number }>(
    `SELECT DISTINCT s.entry_id, e.priority, e.common
     FROM senses s
     JOIN entries e ON s.entry_id = e.id
     WHERE s.glosses LIKE ? AND ${GLOSS_TEXT} GLOB ?
     ORDER BY e.priority + (e.common * 50) DESC
     LIMIT ?`,
    [`%${cleaned}%`, `*${WORD_EDGE}${literal}${WORD_EDGE}*`, limit * 2],
  );
  const tier0 = await applyGlossBonus(db, tier0Rows, input, 1500);
  for (const r of tier0) {
    seenIds.add(r.entryId);
    allResults.push(r);
  }

  // Tier 1: Full phrase LIKE (word-boundary prefix match)
  const tier1Rows = await db.getAllAsync<{ entry_id: number; priority: number; common: number }>(
    `SELECT DISTINCT s.entry_id, e.priority, e.common
     FROM senses s
     JOIN entries e ON s.entry_id = e.id
     WHERE s.glosses LIKE ? AND ${GLOSS_TEXT} GLOB ?
     ORDER BY e.priority + (e.common * 50) DESC
     LIMIT ?`,
    [`%${cleaned}%`, `*${WORD_EDGE}${literal}*`, limit * 4],
  );
  const tier1 = await applyGlossBonus(db, tier1Rows, input, 1000);
  for (const r of tier1) {
    if (!seenIds.has(r.entryId)) {
      seenIds.add(r.entryId);
      allResults.push(r);
    }
  }

  // Tier 1.5 (LIKE): Stemmed AND — catches inflected forms (e.g. "passing over" → "pass" AND "over")
  const contentWords = cleaned.split(" ").filter((w) => !STOP_WORDS.has(w));
  if (contentWords.length > 1) {
    const stemGroups = contentWords.map((w) => stemForFts(w));
    const whereGroupClauses = stemGroups.map(
      (stems) => "(" + stems.map(() => "s.glosses LIKE ?").join(" OR ") + ")",
    );
    const havingGroupClauses = stemGroups.map(
      (stems) =>
        "SUM(CASE WHEN " +
        stems.map(() => "s.glosses LIKE ?").join(" OR ") +
        " THEN 1 ELSE 0 END) > 0",
    );
    const whereParams = stemGroups.flat().map((s) => `%${s}%`);
    const havingParams = stemGroups.flat().map((s) => `%${s}%`);

    const tier15Rows = await db.getAllAsync<{ entry_id: number; priority: number; common: number }>(
      `SELECT s.entry_id, e.priority, e.common
       FROM senses s
       JOIN entries e ON s.entry_id = e.id
       WHERE ${whereGroupClauses.join(" OR ")}
       GROUP BY s.entry_id, e.priority, e.common
       HAVING ${havingGroupClauses.join(" AND ")}
       ORDER BY e.priority + (e.common * 50) DESC
       LIMIT ?`,
      [...whereParams, ...havingParams, limit * 4],
    );
    const tier15 = await applyGlossBonus(db, tier15Rows, input, 750);
    for (const r of tier15) {
      if (!seenIds.has(r.entryId)) {
        seenIds.add(r.entryId);
        allResults.push(r);
      }
    }
  }

  // Tier 2: AND of stemmed content words
  if (contentWords.length > 1) {
    const stems = contentWords.map(stemForLike);
    const likePatterns = stems.map((s) => `%${s}%`);
    const whereClause = stems.map(() => "s.glosses LIKE ?").join(" OR ");
    const havingClause = stems
      .map(() => "SUM(CASE WHEN s.glosses LIKE ? THEN 1 ELSE 0 END) > 0")
      .join(" AND ");

    const tier2Rows = await db.getAllAsync<{ entry_id: number; priority: number; common: number }>(
      `SELECT s.entry_id, e.priority, e.common
       FROM senses s
       JOIN entries e ON s.entry_id = e.id
       WHERE ${whereClause}
       GROUP BY s.entry_id, e.priority, e.common
       HAVING ${havingClause}
       ORDER BY e.priority + (e.common * 50) DESC
       LIMIT ?`,
      [...likePatterns, ...likePatterns, limit * 4],
    );
    const tier2 = await applyGlossBonus(db, tier2Rows, input, 500);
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
    // WHERE: any group's pattern matches (for efficient index use)
    const allPatterns: string[] = [];
    const whereTerms: string[] = [];
    for (const group of groups) {
      const groupPatterns = group.map((s) => `%${s}%`);
      allPatterns.push(...groupPatterns);
      whereTerms.push(group.map(() => "s.glosses LIKE ?").join(" OR "));
    }
    const whereClause = whereTerms.map((t) => `(${t})`).join(" OR ");
    // HAVING: all groups must match
    const havingTerms: string[] = [];
    const havingPatterns: string[] = [];
    for (const group of groups) {
      const groupPatterns = group.map((s) => `%${s}%`);
      havingPatterns.push(...groupPatterns);
      havingTerms.push(
        "(" + group.map(() => "CASE WHEN s.glosses LIKE ? THEN 1 ELSE 0 END").join(" + ") + ") > 0",
      );
    }
    const havingClause = havingTerms.join(" AND ");

    try {
      const tier25Rows = await db.getAllAsync<{
        entry_id: number;
        priority: number;
        common: number;
      }>(
        `SELECT s.entry_id, e.priority, e.common
         FROM senses s
         JOIN entries e ON s.entry_id = e.id
         WHERE ${whereClause}
         GROUP BY s.entry_id, e.priority, e.common
         HAVING ${havingClause}
         ORDER BY e.priority + (e.common * 50) DESC
         LIMIT ?`,
        [...allPatterns, ...havingPatterns, limit * 4],
      );
      const tier25 = await applyGlossBonus(db, tier25Rows, input, 250, allSynsLike);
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
    const stems = contentWords.map(stemForLike);
    const likePatterns = stems.map((s) => `%${s}%`);
    const whereClause = stems.map(() => "s.glosses LIKE ?").join(" OR ");

    const tier3Rows = await db.getAllAsync<{ entry_id: number; priority: number; common: number }>(
      `SELECT DISTINCT s.entry_id, e.priority, e.common
       FROM senses s
       JOIN entries e ON s.entry_id = e.id
       WHERE ${whereClause}
       ORDER BY e.priority + (e.common * 50) DESC
       LIMIT ?`,
      [...likePatterns, limit * 4],
    );
    const tier3 = await applyGlossBonus(db, tier3Rows, input, 0);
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
  rows: { entry_id: number; priority: number; common: number }[],
  input: string,
  tierBonus: number = 0,
  synonyms?: string[],
): Promise<ScoredEntry[]> {
  const lowerQuery = input.toLowerCase();
  const lowerSyns = synonyms?.map((s) => s.toLowerCase());
  const results: ScoredEntry[] = [];

  for (const r of rows) {
    let bonus = 0;
    let matchedGloss: string | null = null;
    const senseRows = await db.getAllAsync<{ glosses: string }>(
      `SELECT glosses FROM senses WHERE entry_id = ?`,
      [r.entry_id],
    );
    for (let si = 0; si < senseRows.length; si++) {
      const result = computeGlossBonus(
        senseRows[si].glosses,
        lowerQuery,
        si,
        !!r.common,
        lowerSyns,
      );
      if (result.score > bonus) {
        bonus = result.score;
        matchedGloss = result.matchedGloss;
      }
    }
    results.push({
      entryId: r.entry_id,
      score: 2000 + r.priority + r.common * 50 + bonus + tierBonus,
      matchedGloss: matchedGloss ?? undefined,
    });
  }

  return results;
}

async function searchEnglish(
  db: SQLite.SQLiteDatabase,
  input: string,
  limit: number,
  extendedDb?: SQLite.SQLiteDatabase | null,
): Promise<ScoredEntry[]> {
  if (fts5Available === false) {
    return searchEnglishLike(db, input, limit, extendedDb);
  }

  try {
    const results = await searchEnglishFts(db, input, limit, extendedDb);
    fts5Available = true;
    return results;
  } catch (e) {
    if (fts5Available === null && String(e).includes("fts5")) {
      console.warn("FTS5 not available, falling back to LIKE-based English search");
      fts5Available = false;
      return searchEnglishLike(db, input, limit, extendedDb);
    }
    throw e;
  }
}

/** Every scored match for a query, before anything is fetched for display. */
async function collectMatches(
  db: SQLite.SQLiteDatabase,
  query: string,
  limit: number,
  extendedDb?: SQLite.SQLiteDatabase | null,
): Promise<{ japanese: ScoredEntry[]; english: ScoredEntry[]; isJapanese: boolean }> {
  const text = normalizeQuery(query);
  if (!text) return { japanese: [], english: [], isJapanese: false };
  if (hasJapanese(text)) {
    const raw = trimQuery(query);
    let japanese = await searchJapanese(db, text, limit, raw);
    japanese = await addDictionaryForms(db, text, japanese, limit);
    if (raw !== text) japanese = await addDictionaryForms(db, raw, japanese, limit);
    if (japanese.length > 0) return { japanese, english: [], isJapanese: true };
    return { japanese: await findOverdone(db, text, limit), english: [], isJapanese: true };
  }

  const [romaji, english] = await Promise.all([
    searchRomaji(db, text, limit),
    searchEnglish(db, text, limit, extendedDb),
  ]);
  // Only where English found nothing, so an English search is never reordered
  // or pruned by a conjugation its letters happen to spell.
  const japanese =
    english.length === 0
      ? await addDictionaryForms(db, toHiragana(text.toLowerCase()), romaji, limit)
      : romaji;
  return { japanese, english, isJapanese: false };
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

// ─── Main search ───

export async function searchDictionary(
  db: SQLite.SQLiteDatabase,
  query: string,
  limit: number = 50,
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
 * Search within a user's list by intersecting dict search results with list entry IDs.
 *
 * WORKAROUND: Because the dict DB and user DB are separate SQLite databases,
 * we can't do a cross-DB join. Instead we run a normal dict search with a high
 * limit (500), then filter to only entries present in the given set. This means
 * that if a list has thousands of entries and the search term matches many in
 * the dict but only a few are in the list, results may be incomplete if those
 * few fall outside the top 500 dict results. If this becomes a problem, the
 * search functions would need an `entryIdFilter` parameter with IN-clause
 * constraints pushed into each SQL query.
 */
export async function searchListEntries(
  dictDb: SQLite.SQLiteDatabase,
  query: string,
  listEntryIds: Set<number>,
  extendedDb?: SQLite.SQLiteDatabase | null,
): Promise<number[]> {
  const trimmed = query.trim();
  if (!trimmed || listEntryIds.size === 0) return [];

  const { japanese, english } = await collectMatches(dictDb, trimmed, 500, extendedDb);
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

/** The small dictionary has common entries only. */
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
): Promise<{ words: DictEntry[]; total: number; searchOnly: SearchOnlySpelling | null }> {
  // A word page does not show a search-only spelling, so none makes it a word of this kanji.
  const rows = await db.getAllAsync<{ entry_id: number; total: number }>(
    `SELECT k.entry_id, COUNT(*) OVER () AS total
     FROM kanji k
     JOIN entries e ON k.entry_id = e.id
     WHERE k.text LIKE ? AND (k.tags IS NULL OR k.tags NOT LIKE '%"sK"%')
     GROUP BY k.entry_id
     ORDER BY e.priority + (e.common * 50) DESC
     LIMIT 30`,
    [`%${kanjiChar}%`],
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
