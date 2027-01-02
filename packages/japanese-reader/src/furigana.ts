import {
  characterAt,
  inNewForms,
  isKanji,
  readingAsWritten,
  wordInNewForms,
} from "@tradersamwise/jiten-reader-core";
import { toHiragana } from "wanakana";
import {
  AUTO_NAME_ONLY_CONFIDENCE,
  computeAutoNameConfidence,
  isDominantNameReading,
  NAME_SEEN_OFTEN,
  nameMayOverrideCount,
  nameMayOverrideShorterWord,
  PROFESSION,
  TITLE,
  TITLE_BEHIND_NAME,
  type AutoNameNameCandidate,
  type AutoNameWordCandidate,
} from "./auto-name";
import {
  ANY_TYPE_MASK,
  SURU_NOUN_REASON,
  deinflect,
  posTagsToTypeMask,
  readingOfKuru,
} from "./deinflect";
import { countInPlace } from "./count-in-place";
import {
  beginsInsideNumber,
  beginsWithVagueNumber,
  concernsCount,
  countAt,
  countsWithWhat,
  countLikeName,
  counterAtStart,
  counterBehindWhat,
  isAlsoAWord,
  isSaidAsCounted,
  counterOnPage,
  cutsNumberedWord,
  beginsAnotherWord,
  countOf,
  endsInsideCount,
  endsInsideDivision,
  endsInsideNumber,
  goesOnFromNumber,
  isParticleBehindSuffix,
  type CountOnPage,
  numberBeforeCounter,
  readingBehindTime,
  readingOfHowMany,
  readingOfCount,
  readingsToTen,
  wordsOutOfCounter,
} from "./counts";
import {
  isKanjiNumeralRun,
  isOfNumber,
  kanjiNumeralReading,
  normalizeDigitsToKanji,
  numberInKanji,
} from "./numerals";
import { AFTER_NOUN, cutsKanjiWord, isClearlyVerbForm } from "./kanji-word";
import { getKanjiBatchAsync, getKanjiLiteralsByJlptAsync } from "./furigana-db";
import { readingOfHou } from "./hou-or-kata";
import { mayBeReadByPlace, readingInPlace } from "./reading-in-place";
import type { ReaderSqlDb } from "./backend";
import { lookupExactJapanese } from "./lookup-db";
import { asSeenToday, isPersonHere, mayBePersonWithTitle, personOverWord } from "./names-by-hand";
import { goesPastNoun } from "./noun-before-particle";
import { personsReadOn } from "./person-names";
import { isOtherwiseAPerson, isPersonBefore, placeOverWord, readingsOfPlaces } from "./place-names";
import type { ReaderDictEntry } from "./types";
import { hasNameFreqColumn } from "./ext-columns";
import { dependsOnPlace, isNoFormHere } from "./form-in-place";
import {
  fullSpelling,
  isNounBeforeSuru,
  isNounInstead,
  nounBeforeSuru,
  withoutShortRivals,
} from "./short-okurigana";
import {
  frontOfKanji,
  isNameAndKun,
  kindOfFront,
  mayBeRareWord,
  mayBeSuffixAndMore,
  readingAsSuffix,
  readingBehindNoun,
  readingOfRareWordHere,
  suffixOfKanji,
  type FrontKind,
} from "./suffix-behind-noun";
import {
  bareKunReadings,
  commonerFirst,
  compareUsage,
  givesWayToForm,
  isSuffix,
  isTail,
  nounReadingUsage,
  takesEnding,
  usageOf,
  USUAL_READING,
  usageOfForm,
  withoutImpossibleForms,
  wordOfLoneKanji,
  type Usage,
} from "./usage";
import {
  asksTheHour,
  cutsFormOfEat,
  endsInsideChan,
  isGreeting,
  isSeveralWordsHere,
  mataAndWord,
  readingOfThis,
  withoutWordAndParticle,
  wordsInFront,
} from "./word-and-particle";
import {
  classifyReaderReadingPattern,
  characterBehind,
  textOfLineBefore,
  BREAKS_LINE,
  decodeHtmlEntities,
  escapeHtmlText,
  type ReaderReadingPattern,
} from "@tradersamwise/jiten-reader-core";
import {
  defaultReaderFuriganaSettings,
  type FuriganaEntry,
  type ReaderFuriganaPinMap,
  type FuriganaKanjiSet,
  type FuriganaMatchLevel,
  type ReaderFuriganaRule,
  type ReaderFuriganaSettings,
} from "./furigana-types";

export type {
  FuriganaEntry,
  FuriganaKanjiSet,
  FuriganaMatchLevel,
  ReaderFuriganaRule,
  ReaderFuriganaSettings,
} from "./furigana-types";
export {
  defaultFuriganaMatchLevels,
  defaultReaderFuriganaRuleLevels,
  defaultReaderFuriganaSettings,
} from "./furigana-types";

const LEVEL_MAP: Record<FuriganaMatchLevel, number | null> = {
  n5: 5,
  n4: 4,
  n3: 3,
  n2: 2,
  n1: 1,
  nonJouyou: null,
};

export async function buildFuriganaKanjiSet(
  dictDb: ReaderSqlDb,
  levels: Record<FuriganaMatchLevel, boolean>,
): Promise<FuriganaKanjiSet> {
  const chars = new Set<string>();
  const queries: Promise<string[]>[] = [];
  for (const [key, dbLevel] of Object.entries(LEVEL_MAP)) {
    if (levels[key as FuriganaMatchLevel]) {
      queries.push(getKanjiLiteralsByJlptAsync(dictDb, dbLevel));
    }
  }
  const results = await Promise.all(queries);
  for (const literals of results) {
    for (const lit of literals) {
      if (isKanji(lit)) chars.add(lit);
    }
  }
  return { all: false, chars };
}

/** Serialize a FuriganaKanjiSet for sending to the WebView. */
export function serializeKanjiSet(set: FuriganaKanjiSet): string {
  if (set.all) return "all";
  if (set.chars.size === 0) return "";
  return [...set.chars].join("");
}

// ─── Character classification (RN-side, mirrors lib/reader/src/japanese.ts) ───

function isDigit(ch: string): boolean {
  const code = ch.charCodeAt(0);
  return (code >= 0x0030 && code <= 0x0039) || (code >= 0xff10 && code <= 0xff19);
}

// ─── Okurigana stripping ───

function isKana(ch: string): boolean {
  const code = ch.charCodeAt(0);
  return (code >= 0x3040 && code <= 0x309f) || (code >= 0x30a0 && code <= 0x30ff);
}

export function stripOkurigana(
  kanjiForm: string,
  kanaForm: string,
): { kanjiPart: string; reading: string; kanjiPartLen: number } {
  const kanjiChars = [...kanjiForm];
  const kanaChars = [...kanaForm];

  let okuCount = 0;
  while (
    okuCount < kanjiChars.length &&
    okuCount < kanaChars.length &&
    kanjiChars[kanjiChars.length - 1 - okuCount] === kanaChars[kanaChars.length - 1 - okuCount] &&
    isKana(kanjiChars[kanjiChars.length - 1 - okuCount])
  ) {
    okuCount++;
  }

  const kanjiPart = kanjiChars.slice(0, kanjiChars.length - okuCount).join("");
  const reading = kanaChars.slice(0, kanaChars.length - okuCount).join("");

  return { kanjiPart, reading, kanjiPartLen: kanjiChars.length - okuCount };
}

/** `text` with `reading` over it, and over the kanji only, as in print: かね over the 金 of お金. */
function withReading(text: string, reading: string): string {
  const [kana] = /^[\u3040-\u30ff]*/.exec(text)!;
  // カ所 is かしょ and ユーザ名 ユーザーめい, so there the reading stays over all of it.
  const isAsPrinted = reading.startsWith(kana) && /^[^ーん]/.test(reading.slice(kana.length));
  const front = isAsPrinted ? kana : "";
  // Marks, a tap on the reading and a long press are about the whole word.
  const word = front && ` data-front="${front}"`;
  const [base, above] = [text, reading].map((part) => escapeHtmlText(part.slice(front.length)));
  return `${front}<ruby${word}>${base}<rt>${above}</rt></ruby>`;
}

/**
 * What 来る is read as in `surface`: 持ってき over 持って来た. The dictionary form's own
 * reading, 持ってく, is only right in 来る and 来れば.
 */
function readingInSurface(
  surface: string,
  { kanjiForm, kanaForm }: Pick<DictMatch, "kanjiForm" | "kanaForm">,
): string | null {
  if (!/[来來]る$/.test(kanjiForm) || !kanaForm.endsWith("くる")) return null;
  const ending = /[来來]([^来來]*)$/.exec(surface)?.[1];
  const kuru = ending && readingOfKuru(ending);
  return kuru ? kanaForm.slice(0, -2) + kuru : null;
}

/** What `surface` is read as if it is a form of `kanjiForm`, いった for 行った. Null if it does not show. */
export function readingOfForm(surface: string, kanjiForm: string, kanaForm: string): string | null {
  const { kanjiPart, reading } = stripOkurigana(kanjiForm, kanaForm);
  if (!surface.startsWith(kanjiPart)) return null;
  const stem = readingInSurface(surface, { kanjiForm, kanaForm }) ?? reading;
  return stem + surface.slice(kanjiPart.length);
}

/** Whether `surface` is read alike as the entry `listed` and as a form of `word`, as far as that can be told. */
function mayBeReadAlike(surface: string, listed: DictMatch, word: DictMatch): boolean {
  const asForm = readingOfForm(surface, word.kanjiForm, word.kanaForm);
  return asForm === null || toHiragana(asForm) === toHiragana(listed.kanaForm);
}

// ─── Batch dictionary lookup ───

const BATCH_SIZE = 500;
let hasJlptCol: boolean | null = null;
type KanjiInfo = Awaited<ReturnType<typeof getKanjiBatchAsync>>[number];
const kanjiInfoCache = new Map<string, KanjiInfo>();

export interface DictMatch {
  kanjiForm: string;
  kanaForm: string;
  common: boolean;
  /**
   * Whether the matched SPELLING is itself common, not merely some spelling of
   * a common entry. 杏子 belongs to the common entry for あんず, whose common
   * spelling is 杏 — 杏子 is a rare variant of it, and treating it as a common
   * word is what let the apricot outrank a character's name.
   */
  commonForm: boolean;
  headsEntry: boolean;
  /** See `givesWayToForm`, and whether `readingOfRareWordHere` may still have it. */
  givesWay: boolean;
  mayBeMeant: boolean;
  jlptLevel: number | null;
  /** Null for a noun, see `usageOf`. */
  usage: Usage | null;
  /** The same against another dictionary form, see `usageOfForm`. */
  formUsage: Usage | null;
  /** What the entry inflects as, to tell 解る from 解く at 解った. */
  typeMask: number;
  /**
   * The likelier of equal nouns, where the page has the word and nothing on it. With する or
   * a digit it can be the other: 心中 is しんちゅう, but 心中する しんじゅうする and 1行 mostly a line.
   */
  asWritten?: DictMatch;
}

interface WordMatch extends DictMatch {
  /** The same among the entries that take an ending, 向う is むこう and 向って むかって. Null if none does. */
  withEnding: (candidate: SearchWord) => DictMatch | null;
  /** The same among the nouns that take する, 立直 たてなおし and not リーチ. Null if none does. */
  withSuru: () => DictMatch | null;
  /** The same among the entries with this reading, 二時 as にじ and not ふたとき. Null if none has it. */
  readAs: (kana: string) => DictMatch | null;
  endsCount: boolean;
  asSuffix?: string;
  frontKind: FrontKind;
  /** Of a short spelling, 重る for 重なる: what the dictionary has for the spelling itself, おもる. */
  asListed?: WordMatch | null;
}

interface CounterMatch {
  kanjiForm: string;
  kanaForm: string;
}

export interface NameMatch {
  kanjiForm: string;
  kanaForm: string;
  nameType: string | null;
  translation: string | null;
  /**
   * How often this spelling is read this way when it names a person, or null
   * where nothing was observed. Comparable only against other readings of the
   * SAME spelling — see docs/reader-lookup-decisions.md.
   */
  freq: number | null;
  /** The true count where `freq` is set by hand, 陽葵 ひまり. */
  reallySeen?: number | null;
  /** Whether a second entry proves it a place with this reading, 新宿 by 新宿駅. */
  isPlace?: boolean;
}

export interface ResolveFuriganaBatchOptions {
  includeNames?: boolean;
  includeCounters?: boolean;
}

async function batchLookupCounters(
  extDb: ReaderSqlDb | null | undefined,
  surfaces: string[],
): Promise<Map<string, CounterMatch>> {
  const result = new Map<string, CounterMatch>();
  if (!extDb || surfaces.length === 0) return result;

  // A page can write one count three ways, 二分, 2分 and ２分, and 八巻 as 八卷 too.
  const surfacesByForm = new Map<string, string[]>();
  for (const surface of surfaces) {
    const written = normalizeDigitsToKanji(surface);
    for (const form of new Set([written, inNewForms(written)])) {
      surfacesByForm.set(form, [...(surfacesByForm.get(form) ?? []), surface]);
    }
  }

  const allForms = [...surfacesByForm.keys()];
  for (let i = 0; i < allForms.length; i += BATCH_SIZE) {
    const batch = allForms.slice(i, i + BATCH_SIZE);
    const ph = batch.map(() => "?").join(",");
    const rows = await extDb.getAllAsync<{ combined_kanji: string; reading: string }>(
      `SELECT combined_kanji, reading
       FROM counter_readings
       WHERE combined_kanji IN (${ph})`,
      batch,
    );
    for (const row of rows) {
      for (const surface of surfacesByForm.get(row.combined_kanji) ?? []) {
        if (!result.has(surface)) {
          result.set(surface, { kanjiForm: surface, kanaForm: row.reading });
        }
      }
    }
  }

  return result;
}

/** The readings of each of these kanji. */
async function loadReadings(
  dictDb: ReaderSqlDb,
  literals: string[],
): Promise<Map<string, KanjiInfo>> {
  const byLiteral = new Map<string, KanjiInfo>();
  if (literals.length === 0) return byLiteral;
  for (let i = 0; i < literals.length; i += BATCH_SIZE) {
    for (const kanji of await getKanjiBatchAsync(dictDb, literals.slice(i, i + BATCH_SIZE))) {
      byLiteral.set(kanji.literal, kanji);
    }
  }
  return byLiteral;
}

async function batchLookup(
  dictDb: ReaderSqlDb,
  searchWords: string[],
): Promise<Map<string, WordMatch>> {
  if (searchWords.length === 0) return new Map();

  // Phase A: Find which search words exist in the kanji table
  const wordToEntryIds = new Map<string, number[]>();
  const asWritten = [...searchWords, ...searchWords.flatMap(wordsInFront)];
  const allWords = [
    ...new Set(
      asWritten.flatMap((word) => [word, wordInNewForms(word) ?? word, fullSpelling(word) ?? word]),
    ),
  ];

  for (let i = 0; i < allWords.length; i += BATCH_SIZE) {
    const batch = allWords.slice(i, i + BATCH_SIZE);
    const ph = batch.map(() => "?").join(",");
    const rows = await dictDb.getAllAsync<{ text: string; entry_id: number }>(
      `SELECT text, entry_id FROM kanji WHERE text IN (${ph})`,
      batch,
    );
    for (const r of rows) {
      if (!wordToEntryIds.has(r.text)) wordToEntryIds.set(r.text, []);
      wordToEntryIds.get(r.text)!.push(r.entry_id);
    }
  }

  /** 讀者 is in the dictionary as 読者, and 學校 as it is. 集る is たかる too, but 集まる is meant. */
  const listedAs = (word: string) => {
    const full = fullSpelling(word);
    if (full && wordToEntryIds.has(full)) return full;
    return wordToEntryIds.has(word) ? word : (wordInNewForms(word) ?? word);
  };

  const allIds = new Set<number>();
  for (const ids of wordToEntryIds.values()) {
    for (const id of ids) allIds.add(id);
  }
  if (allIds.size === 0) return new Map();

  const idList = [...allIds];

  // Phase B: Batch fetch forms + common flag + jlpt_level
  const entryKanji = new Map<number, string[]>();
  /** Spellings JMdict marks common in their own right, not via their entry. */
  const commonForms = new Set<string>();
  const entryKana = new Map<number, string[]>();
  const entryCommon = new Map<number, boolean>();
  const entryJlpt = new Map<number, number | null>();
  const entrySenses = new Map<number, { partOfSpeech: string[]; misc: string | null }[]>();

  for (let i = 0; i < idList.length; i += BATCH_SIZE) {
    const batch = idList.slice(i, i + BATCH_SIZE);
    const ph = batch.map(() => "?").join(",");

    // Fetch entries with jlpt_level (fallback for old DBs without the column)
    let entryRowsPromise: Promise<{ id: number; common: number; jlpt_level: number | null }[]>;
    if (hasJlptCol !== false) {
      entryRowsPromise = dictDb
        .getAllAsync<{ id: number; common: number; jlpt_level: number | null }>(
          `SELECT id, common, jlpt_level FROM entries WHERE id IN (${ph})`,
          batch,
        )
        .then((rows) => {
          hasJlptCol = true;
          return rows;
        })
        .catch((e) => {
          if (hasJlptCol === null && String(e).includes("jlpt_level")) {
            hasJlptCol = false;
            return dictDb
              .getAllAsync<{
                id: number;
                common: number;
              }>(`SELECT id, common FROM entries WHERE id IN (${ph})`, batch)
              .then((rows) => rows.map((r) => ({ ...r, jlpt_level: null as number | null })));
          }
          throw e;
        });
    } else {
      entryRowsPromise = dictDb
        .getAllAsync<{
          id: number;
          common: number;
        }>(`SELECT id, common FROM entries WHERE id IN (${ph})`, batch)
        .then((rows) => rows.map((r) => ({ ...r, jlpt_level: null as number | null })));
    }

    const [senseRows, kanjiRows, kanaRows, entryRows] = await Promise.all([
      dictDb.getAllAsync<{ entry_id: number; part_of_speech: string | null; misc: string | null }>(
        `SELECT entry_id, part_of_speech, misc FROM senses WHERE entry_id IN (${ph}) ORDER BY rowid`,
        batch,
      ),
      dictDb.getAllAsync<{ entry_id: number; text: string; common: number }>(
        `SELECT entry_id, text, common FROM kanji WHERE entry_id IN (${ph}) ORDER BY rowid`,
        batch,
      ),
      dictDb.getAllAsync<{ entry_id: number; text: string }>(
        `SELECT entry_id, text FROM kana WHERE entry_id IN (${ph}) ORDER BY rowid`,
        batch,
      ),
      entryRowsPromise,
    ]);

    for (const r of senseRows) {
      const partOfSpeech: string[] = JSON.parse(r.part_of_speech ?? "[]");
      entrySenses.set(r.entry_id, [
        ...(entrySenses.get(r.entry_id) ?? []),
        { partOfSpeech, misc: r.misc },
      ]);
    }
    for (const r of entryRows) {
      entryCommon.set(r.id, !!r.common);
      entryJlpt.set(r.id, r.jlpt_level);
    }
    for (const r of kanjiRows) {
      if (!entryKanji.has(r.entry_id)) entryKanji.set(r.entry_id, []);
      entryKanji.get(r.entry_id)!.push(r.text);
      if (r.common) commonForms.add(`${r.entry_id}\u0000${r.text}`);
    }
    for (const r of kanaRows) {
      if (!entryKana.has(r.entry_id)) entryKana.set(r.entry_id, []);
      entryKana.get(r.entry_id)!.push(r.text);
    }
  }

  // Phase C: For each search word, pick best entry
  const result = new Map<string, WordMatch>();

  const readingsByLiteral = await loadReadings(
    dictDb,
    [...wordToEntryIds.keys()].filter((word) => [...word].length === 1 && isKanji(word)),
  );

  const spelledAs = (id: number) => ({
    id,
    common: entryCommon.get(id) ?? false,
    kanji: (entryKanji.get(id) ?? []).map((text) => ({
      text,
      common: commonForms.has(`${id}\u0000${text}`),
    })),
    jlptLevel: entryJlpt.get(id) ?? null,
    senses: entrySenses.get(id) ?? [],
    kana: (entryKana.get(id) ?? []).map((text) => ({ text })),
  });
  const entriesOf = (word: string) => (wordToEntryIds.get(listedAs(word)) ?? []).map(spelledAs);

  const typeMaskOf = (id: number) =>
    posTagsToTypeMask((entrySenses.get(id) ?? []).flatMap(({ partOfSpeech }) => partOfSpeech));

  const bestMatchOf = (word: string, ids: number[], isInflected = false): DictMatch | null => {
    let bestMatch: DictMatch | null = null;
    let bestRank = -1;
    let bestNoun: { match: DictMatch; usage: Usage } | null = null;
    const isLikelier = (usage: Usage | null, best: Usage | null | undefined) =>
      !!usage && !!best && compareUsage(usage, best) > 0;

    for (const id of ids) {
      const kana = readingAsWritten(word, entryKana.get(id) ?? [], isInflected);
      if (!kana) continue;
      const common = entryCommon.get(id) ?? false;
      const kanjiTexts = entryKanji.get(id) ?? [];
      const kanjiForm = kanjiTexts.find((k) => k === word) || kanjiTexts[0] || word;
      // JMdict lists an entry's spellings most-prevalent first, so a word that
      // is an entry's headword is better evidence than the same word listed as
      // someone else's variant. 二度 heads にど and is a second spelling of
      // ふたたび, whose headword is 再び; both are common, so without this the
      // tie fell to whichever row came back first. The tap ranking has carried
      // the same term since 3046072.
      // Only for a compound: a lone kanji is settled by `wordOfLoneKanji`.
      const headsEntry = [...word].length > 1 && kanjiTexts[0] === word;
      const rank = (common ? 2 : 0) + (headsEntry ? 1 : 0);

      const usage = usageOf(spelledAs(id), word);
      const nounUsage = nounReadingUsage(spelledAs(id), word);
      const match: DictMatch = {
        kanjiForm,
        kanaForm: kana,
        common,
        commonForm: commonForms.has(`${id}\u0000${kanjiForm}`),
        headsEntry,
        givesWay: givesWayToForm(spelledAs(id), word),
        mayBeMeant: isSuffix(spelledAs(id)) || mayBeRareWord(word),
        jlptLevel: entryJlpt.get(id) ?? null,
        usage,
        formUsage: usageOfForm(spelledAs(id), word),
        typeMask: typeMaskOf(id),
      };
      const isTied = rank === bestRank;
      if (rank > bestRank) bestNoun = nounUsage && { match, usage: nounUsage };
      else if (isTied && nounUsage && isLikelier(nounUsage, bestNoun?.usage))
        bestNoun = { match, usage: nounUsage };
      if (rank > bestRank || (isTied && isLikelier(usage, bestMatch?.usage))) bestMatch = match;
      bestRank = Math.max(rank, bestRank);
    }
    return bestMatch && { ...bestMatch, asWritten: bestNoun?.match };
  };

  const matchFor = (written: string, word: string): WordMatch | null => {
    const onPage = <Match extends DictMatch | null | undefined>(match: Match): Match =>
      match && word !== written && match.kanjiForm === word
        ? { ...match, kanjiForm: written, asWritten: onPage(match.asWritten) }
        : match;
    const listed = (wordToEntryIds.get(word) ?? []).map(spelledAs);
    const entries = withoutWordAndParticle(word, listed, entriesOf);
    const readings = readingsByLiteral.get(word);
    const loneWord =
      readings && wordOfLoneKanji(entries, word, bareKunReadings(readings.readingsKun));
    const asSuffix = readings && suffixOfKanji(entries, word, readings)?.kana[0]?.text;
    const frontKind = kindOfFront(entries);
    const usual = entries.filter(({ kana }) => kana[0]?.text === USUAL_READING.get(word));
    const meant = loneWord ? [loneWord] : usual.length > 0 ? usual : entries;
    const ids = meant.map(({ id }) => id);
    const best = bestMatchOf(word, ids);
    if (!best) return null;
    const withEnding = (candidate: SearchWord) => {
      // Any noun can stand before する, so the usual one is meant there too. A noun has no class.
      const isNoun = (id: number) =>
        candidate.reasons.includes(SURU_NOUN_REASON) && typeMaskOf(id) === 0;
      const taking = ids.filter((id) => takesEnding(typeMaskOf(id), candidate) || isNoun(id));
      // 人がいく is no form of 人がいい, which has none.
      const isPlain = candidate.reasons.length === 0 || !/(?<!い)い$/.test(word);
      const isAsListed = isPlain && taking.length === ids.length;
      return onPage(isAsListed ? best : bestMatchOf(word, taking, !isPlain));
    };
    const withSuru = () => {
      const isSuru = (id: number) =>
        entrySenses.get(id)?.some(({ partOfSpeech }) => partOfSpeech.some((t) => /^vs/.test(t)));
      return bestMatchOf(word, ids.filter(isSuru));
    };
    const readAs = (kana: string) =>
      bestMatchOf(
        word,
        ids.filter((id) => entryKana.get(id)?.includes(kana)),
      );
    const endsCount = entries.some((entry) => entry.common && !isTail(entry));
    return { ...onPage(best), withEnding, withSuru, readAs, endsCount, asSuffix, frontKind };
  };

  for (const written of searchWords) {
    const word = listedAs(written);
    const match = matchFor(written, word);
    if (!match) continue;
    const isShort = word === fullSpelling(written);
    result.set(written, isShort ? { ...match, asListed: matchFor(written, written) } : match);
  }

  return result;
}

interface NameRow {
  id: number;
  kanji: string | null;
  kana: string;
  name_type: string | null;
  translation: string | null;
  name_freq?: number | null;
}

async function batchLookupNames(
  extDb: ReaderSqlDb | null | undefined,
  surfaces: string[],
): Promise<Map<string, NameMatch[]>> {
  const result = new Map<string, NameMatch[]>();
  if (!extDb || surfaces.length === 0) return result;

  const formsBySurface = new Map<string, Set<string>>();
  const surfacesByForm = new Map<string, Set<string>>();
  const allForms = new Set<string>();
  for (const surface of surfaces) {
    const forms = new Set<string>([surface]);
    const hiragana = toHiragana(surface);
    if (hiragana !== surface) forms.add(hiragana);
    formsBySurface.set(surface, forms);
    for (const form of forms) {
      allForms.add(form);
      if (!surfacesByForm.has(form)) surfacesByForm.set(form, new Set());
      surfacesByForm.get(form)!.add(surface);
    }
  }

  const formList = [...allForms];
  const rowsOf = new Map<string, Map<number, NameRow>>();
  for (let i = 0; i < formList.length; i += BATCH_SIZE) {
    const batch = formList.slice(i, i + BATCH_SIZE);
    const ph = batch.map(() => "?").join(",");
    const freqColumn = (await hasNameFreqColumn(extDb)) ? ", name_freq" : "";
    const rows = await extDb.getAllAsync<NameRow>(
      `SELECT id, kanji, kana, name_type, translation${freqColumn}
       FROM names
       WHERE kanji IN (${ph}) OR kana IN (${ph})`,
      [...batch, ...batch],
    );

    for (const row of rows) {
      const matchedSurfaces = new Set<string>();
      for (const surface of surfacesByForm.get(row.kana) ?? []) matchedSurfaces.add(surface);
      if (row.kanji) {
        for (const surface of surfacesByForm.get(row.kanji) ?? []) matchedSurfaces.add(surface);
      }

      for (const surface of matchedSurfaces) {
        const found = rowsOf.get(surface) ?? new Map<number, NameRow>();
        rowsOf.set(surface, found.set(row.id, row));
      }
    }
  }

  for (const [surface, found] of rowsOf) {
    // The first of equal readings is taken, and which part of a page finds a row first is chance.
    const inOrder = [...found.values()].sort((a, b) => a.id - b.id);
    const matches = inOrder.map((row) => ({
      kanjiForm: row.kanji ?? surface,
      kanaForm: row.kana,
      translation: row.translation,
      ...asSeenToday({
        kanjiForm: row.kanji,
        kana: row.kana,
        nameType: row.name_type,
        freq: row.name_freq ?? null,
      }),
    }));
    result.set(surface, matches);
  }

  const spelledSo = [...result].map(([surface, matches]) => {
    const own = matches.filter(({ kanjiForm }) => kanjiForm === surface);
    return [surface, own.map((match) => ({ ...match, kana: match.kanaForm }))] as const;
  });
  for (const [surface, reading] of await readingsOfPlaces(extDb, new Map(spelledSo)))
    for (const match of result.get(surface) ?? [])
      if (match.kanjiForm === surface && match.kanaForm === reading) match.isPlace = true;

  return result;
}

function hasKana(text: string): boolean {
  for (const ch of text) {
    if (isKana(ch)) return true;
  }
  return false;
}

function hasKanjiText(text: string): boolean {
  for (const ch of text) {
    if (isKanji(ch)) return true;
  }
  return false;
}

function firstKanjiIndex(text: string): number {
  const chars = [...text];
  for (let i = 0; i < chars.length; i++) {
    if (isKanji(chars[i])) return i;
  }
  return -1;
}

function scoreFuriganaWordMatch(
  surface: string,
  match: DictMatch,
  deinflectedWord: string,
): number {
  let score = [...surface].length * 1000;
  if (match.kanjiForm === surface || match.kanaForm === surface) score += 260;
  if (match.common) score += 120;
  if (deinflectedWord !== surface) score -= 80;
  if (hasKanjiText(surface) && hasKana(surface)) score += 120;
  if (hasKana(surface) && !hasKanjiText(surface)) score += 30;
  return score;
}

/** Counts by their spelling, though a book means the word: 一文字に is in a straight line. 1文字 is a count. */
const WORDS_LIKE_COUNTS = new Set(["一文字"]);

/**
 * Counter readings are a generated number × counter cross-product, so they
 * exist for spellings nobody writes — 一種 is いっしゅ, not the 種/くさ "counter
 * for varieties". A common dictionary entry for the exact same spelling is the
 * better evidence, so a counter that contradicts one loses. A counter that
 * agrees with it, or one for a spelling the dictionary lacks, is untouched.
 */
function counterContradictedByCommonWord(
  surface: string,
  counterLookupMap: Map<string, CounterMatch>,
  bestWordMatch: { match: DictMatch; deinflectedWord: string } | null,
): boolean {
  const counterMatch = counterLookupMap.get(surface);
  if (!counterMatch || !bestWordMatch) return false;
  if (WORDS_LIKE_COUNTS.has(surface)) return true;
  const { match, deinflectedWord } = bestWordMatch;
  if (!match.common || deinflectedWord !== surface || match.kanjiForm !== surface) return false;
  return counterMatch.kanaForm !== match.kanaForm;
}

function scoreFuriganaNameMatch(surface: string, match: NameMatch): number {
  let score = [...surface].length * 1000;
  if (match.kanjiForm === surface || match.kanaForm === surface) score += 260;
  if (match.translation) score += 25;

  const strongTypes = new Set([
    "surname",
    "given",
    "fem",
    "masc",
    "person",
    "place",
    "station",
    "organization",
    "company",
    "product",
    "work",
  ]);
  const types = (match.nameType ?? "").split(",");
  if (types.some((type) => strongTypes.has(type))) score += 90;
  if (types.length === 1 && types[0] === "unclass") score -= 25;
  if (hasKanjiText(surface) && !hasKana(surface)) score += 80;
  return score;
}

/**
 * The surface is a spelling of this word that JMdict does not mark common.
 *
 * 杏子 belongs to the common entry for あんず, whose common spelling is 杏.
 * Only meaningful for a COMMON entry: a word marked common nowhere has no
 * common form to be a rare variant of, so without that condition this reduces
 * to "not a common word" and quietly discounts every exact match — which read
 * 和音 as かずね and 一矢 as かずや.
 */
export function isExactRareForm(
  match: Pick<DictMatch, "common" | "commonForm" | "kanjiForm">,
  surface: string,
): boolean {
  return match.common && match.kanjiForm === surface && !match.commonForm;
}

/**
 * The best reading for a surface.
 *
 * JMnedict ranks nothing, so thirteen readings of 杏子 score identically and
 * whichever row SQLite returned first used to win. Observed frequency breaks
 * that tie — but only between readings OF ONE SPELLING. The counts are
 * undercounts drawn from a corpus that covers half the spellings at all, so
 * 高遠's 4 and 洋子's 267 say nothing about each other, and the contest
 * between different spellings is left to the score exactly as before.
 */
export function pickBestNameMatch(surface: string, matches: NameMatch[]): NameMatch | null {
  const place = matches.find(({ isPlace }) => isPlace);
  if (place) return place;
  let best: NameMatch | null = null;
  let bestScore = Number.NEGATIVE_INFINITY;
  for (const match of matches) {
    const score = scoreFuriganaNameMatch(surface, match);
    if (!best || score > bestScore) {
      best = match;
      bestScore = score;
      continue;
    }
    const sameSpelling = score === bestScore && match.kanjiForm === best.kanjiForm;
    if (sameSpelling && (match.freq ?? 0) > (best.freq ?? 0)) best = match;
  }
  return best;
}

/**
 * The winning reading's share of everything observed for its own spelling,
 * with how much was observed.
 *
 * `share` is what says a spelling has settled on one reading — 杏子 is
 * きょうこ in 26 of 33 sightings — and `total` is what says there was enough
 * of it to mean anything. Null when no reading of this spelling was ever
 * observed, which is most of them.
 */
export function nameReadingDominance(
  best: NameMatch,
  matches: NameMatch[],
): { share: number; total: number } | null {
  let total = 0;
  for (const match of matches) {
    if (match.kanjiForm === best.kanjiForm) total += match.freq ?? 0;
  }
  if (total === 0) return null;
  return { share: (best.freq ?? 0) / total, total };
}

/** Whether people were seen with one of `matches` as a given name, more than once or twice. */
const isGivenNameSeen = (matches: NameMatch[]) =>
  matches.some(({ freq, nameType }) => (freq ?? 0) > 2 && /given|fem|masc/.test(nameType ?? ""));

/** How people are called who have the kanji of the word `surface`, 大作 だいさく, if that is clear. For `isPersonHere`. */
function personWithWord(
  surface: string,
  matches: NameMatch[],
  isCommon: boolean,
): string | undefined {
  const person = personOverWord(surface);
  if (person && matches.some(({ kanaForm }) => kanaForm === person)) return person;
  if (!mayBePersonWithTitle(surface, isCommon)) return undefined;
  // 一宮 is a city, いちのみや, and 一宮さん mostly いちみや.
  const people = matches.map((match) => ({ ...match, isPlace: false }));
  const best = pickBestNameMatch(surface, people);
  const isSettled = !!best && isDominantNameReading(nameReadingDominance(best, people));
  return isSettled ? best.kanaForm : undefined;
}

/**
 * The single-kana particles, the only kana a name's tail is mistaken for.
 * ね, よ and さ earn their place: they take 17 more junk name readings off
 * kanji (多ね, 晴さ, 嘉よ) and lose none. で is a no-op — no name spelling
 * ends in kanji + で.
 */
const PARTICLE_KANA = new Set([
  "の",
  "が",
  "を",
  "に",
  "は",
  "へ",
  "と",
  "も",
  "や",
  "か",
  "ね",
  "よ",
  "さ",
]);

function shouldConsiderNameFuriganaSurface(surface: string): boolean {
  // 四十三 and 五十八 are given names in JMnedict and numbers everywhere else.
  // A run written only in numerals is a number.
  if (!hasKanjiText(surface) || isKanjiNumeralRun(surface)) return false;
  // と美 of と美咲 is a name in the table too. It has 14 of this kind, and nobody was seen with one.
  if (/^[とにので]\p{Script=Han}/u.test(surface)) return false;
  // A kanji followed by a particle is the particle: 花の is the surname Ayano
  // and 水の is Nizuno, but in prose they are 花 and 水 and the の, and the ruby
  // that came out claimed a reading over the kanji that only the name has.
  // Only a particle — the り of 三条通り and the み of 晴み are the name.
  const chars = [...surface];
  const last = chars[chars.length - 1];
  return !(PARTICLE_KANA.has(last) && chars.length > 1 && isKanji(chars[chars.length - 2]));
}

/** What a word of no level has its level from: its part from the first kanji, 共に in と共に, and 嫌 in 嫌に. */
function partsWithLevel(surface: string): string[] {
  const kanjiStart = firstKanjiIndex(surface);
  if (kanjiStart < 0) return [];
  const suffix = [...surface].slice(kanjiStart);
  let end = suffix.length;
  while (end > 0 && isKana(suffix[end - 1])) end--;
  const core = suffix.slice(0, end);
  const hasCore = end < suffix.length && core.every((ch) => isKanji(ch) || isDigit(ch));
  return hasCore ? [suffix.join(""), core.join("")] : [suffix.join("")];
}

// ─── Public API ───

interface SearchWord {
  word: string;
  guessed: boolean;
  reasons: string[];
  entryMask: number;
}

/** The hour and the month in digits, and the hour in kanji: the dictionary has にじ as ２時, and 二時 is also ふたとき. */
const CLOCK = /^([0-9０-９]{1,2}[時月]|[一二三四五六七八九]時)$/;

/** よじ, しちじ and くじ, しがつ, しちがつ and くがつ: １時 is not いちどき, nor １月 ひとつき. */
function readingOnTheClock(surface: string): string | null {
  const number = numberInKanji(surface.slice(0, -1));
  const isHour = surface.endsWith("時");
  if (!number || !CLOCK.test(surface)) return null;
  const last: Record<string, string> = { 四: isHour ? "よ" : "し", 七: "しち", 九: "く" };
  const front = last[number.slice(-1)] ? number.slice(0, -1) : number;
  const reading = (front && kanjiNumeralReading(front)) + (last[number.slice(-1)] ?? "");
  return reading + (isHour ? "じ" : "がつ");
}

/** A count as the dictionary may spell it: 20歳 as ２０歳, 2本 as 二本 and 二週間 as ２週間. */
function spellingsOfCount(surface: string): string[] {
  const fullWidth = surface.replace(/[0-9]/g, (digit) =>
    String.fromCharCode(digit.charCodeAt(0) + 0xfee0),
  );
  const single = /^([0-9０-９]|[一二三四五六七八九])(?![0-9０-９〇一二三四五六七八九十百千万億])/;
  if (!single.test(surface)) return [fullWidth];
  const inKanji = normalizeDigitsToKanji(surface);
  const digit = "一二三四五六七八九".indexOf(inKanji[0]);
  const inDigits = digit < 0 ? [] : ["１２３４５６７８９"[digit] + inKanji.slice(1)];
  return CLOCK.test(surface) ? [...inDigits, inKanji] : [surface, inKanji, ...inDigits];
}

type ReadingsToTen = Map<string, Promise<string[] | null>>;
/** By both databases, as either can be replaced: ten lookups for 分 are too many for every slice. */
const readingsByCounter = new WeakMap<ReaderSqlDb, WeakMap<ReaderSqlDb, ReadingsToTen>>();

/** A book opens without the readings of its counts if the table cannot be read. */
function withoutReadings<T>(what: string, error: unknown, nothing: T): T {
  console.warn(`[japanese-reader] no readings for ${what}:`, error);
  return nothing;
}

/** The reading of each count, where there is one. */
async function readCounts(
  counts: Map<string, CountOnPage>,
  dictDb: ReaderSqlDb,
  extDb: ReaderSqlDb | null | undefined,
): Promise<Map<string, string>> {
  const readings = new Map<string, string>();
  if (!extDb) return readings;
  const byExtended = readingsByCounter.get(dictDb) ?? new WeakMap<ReaderSqlDb, ReadingsToTen>();
  readingsByCounter.set(dictDb, byExtended);
  const known: ReadingsToTen = byExtended.get(extDb) ?? new Map();
  byExtended.set(extDb, known);

  const asked = new Map<string, Promise<string[] | null>>();
  for (const count of counts.values()) {
    const { counter } = count;
    if (asked.has(counter)) continue;
    const toTen =
      known.get(counter) ??
      readingsToTen(count, extDb, (word) => lookupExactJapanese(dictDb, word));
    known.set(counter, toTen);
    asked.set(
      counter,
      toTen.catch((error) => {
        known.delete(counter);
        return withoutReadings(`counts with ${counter}`, error, null);
      }),
    );
  }
  for (const [surface, { number, counter }] of counts) {
    const toTen = await asked.get(counter);
    const reading = toTen && readingOfCount(number, counter, toTen);
    if (reading) readings.set(surface, reading);
  }
  return readings;
}

/**
 * Resolve a batch of surface substrings to furigana readings.
 * Called by the RN query handler when the WebView requests lookups.
 */
export async function resolveFuriganaBatch(
  surfaces: string[],
  dictDb: ReaderSqlDb,
  extendedDb?: ReaderSqlDb | null,
  options: ResolveFuriganaBatchOptions = {},
): Promise<Record<string, FuriganaEntry>> {
  const { includeNames = true, includeCounters = true } = options;
  // Deinflect all surfaces, collect unique search words
  const surfaceToDeinflected = new Map<string, SearchWord[]>();
  const allSearchWords = new Set<string>();
  const counts = new Map<string, CountOnPage>();
  const known = new Map<string, ReturnType<typeof deinflect>>();
  const formsOf = (text: string) => {
    const forms = known.get(text) ?? deinflect(text);
    known.set(text, forms);
    return forms;
  };

  for (const surface of surfaces) {
    const words: SearchWord[] = [];
    const at = new Map<string, number>();
    // A word reachable both ways is not a guess, so the flag is merged rather
    // than taken from whichever path was seen first.
    const add = ({ word, guessed, reasons, entryMask }: SearchWord) => {
      const seen = at.get(word);
      if (seen === undefined) {
        at.set(word, words.length);
        words.push({ word, guessed, reasons, entryMask });
      } else {
        words[seen].entryMask |= entryMask;
        if (!guessed) words[seen].guessed = false;
      }
    };
    for (const c of formsOf(surface)) add(c);
    // Also try digit→kanji normalized forms (e.g. １人 → 一人)
    const normalized = normalizeDigitsToKanji(surface);
    if (normalized !== surface) {
      for (const c of formsOf(normalized)) add(c);
    }
    surfaceToDeinflected.set(surface, words);
    for (const w of words) allSearchWords.add(w.word);
    const count = countOf(surface);
    if (count) {
      counts.set(surface, count);
      // For the level of the count: on a later page the counter itself is not asked for again.
      allSearchWords.add(count.counter);
    }
    if (count || CLOCK.test(surface)) {
      for (const word of spellingsOfCount(surface)) allSearchWords.add(word);
    }
  }

  const levelWordsOf = (part: string) =>
    formsOf(part)
      .filter(({ guessed }) => !guessed)
      .map(({ word }) => word);
  // What is looked up below has to be asked for here, or a word is read by what else is on its page. One of these
  // parts is the noun before する as well, 脱出 in 脱出す.
  for (const surface of surfaceToDeinflected.keys())
    for (const part of partsWithLevel(surface))
      for (const word of levelWordsOf(part)) allSearchWords.add(word);

  // Batch lookup
  const [lookupMap, counterLookupMap, nameLookupMap, countReadings] = await Promise.all([
    batchLookup(dictDb, [...allSearchWords]),
    includeCounters ? batchLookupCounters(extendedDb, surfaces) : Promise.resolve(new Map()),
    includeNames
      ? batchLookupNames(extendedDb, surfaces)
      : Promise.resolve(new Map<string, NameMatch[]>()),
    readCounts(counts, dictDb, extendedDb),
  ]);

  const ownNames = [...nameLookupMap].map(([surface, matches]) => {
    const own = matches.filter(({ kanjiForm }) => kanjiForm === surface);
    return [surface, own.map((match) => ({ ...match, kana: match.kanaForm }))] as const;
  });
  // Where the data has one entry only, there is nothing to choose.
  const several = new Map(ownNames.filter(([, own]) => own.length > 1));
  const persons = await personsReadOn(dictDb, several).catch((error) =>
    withoutReadings("persons", error, new Map<string, NameMatch>()),
  );

  const possibleCounts = [...nameLookupMap.keys()].flatMap((name) => countLikeName(name) ?? []);
  const namesAsCounts = await batchLookupCounters(extendedDb, possibleCounts).catch((error) =>
    withoutReadings("names that can be counts", error, new Map<string, CounterMatch>()),
  );

  const spelled = ({ kanaForm, common, commonForm, headsEntry }: DictMatch) => ({
    kana: kanaForm,
    common,
    isUsual: commonForm || headsEntry,
  });
  const levelOfPart = (surface: string) => {
    for (const word of partsWithLevel(surface).flatMap(levelWordsOf)) {
      const level = lookupMap.get(word)?.jlptLevel;
      if (level != null) return level;
    }
    return null;
  };
  const isNounWithSuru = (verb: string, onPage: string, found: DictMatch) => {
    const noun = lookupMap.get(nounBeforeSuru(verb, onPage) ?? "")?.withSuru();
    return !!noun && isNounBeforeSuru(spelled(found), spelled(noun));
  };

  // Resolve each surface
  const result: Record<string, FuriganaEntry> = {};
  const resolved = new Map<string, FuriganaEntry>();

  for (const surface of surfaces) {
    const candidates = surfaceToDeinflected.get(surface)!.flatMap((candidate) => {
      const listed = lookupMap.get(candidate.word);
      if (!listed || isNounWithSuru(candidate.word, surface, listed)) return [];
      // As it is written, or a form of 来る that no rule has but that can be read, 来れてない.
      if (candidate.entryMask === ANY_TYPE_MASK || readingInSurface(surface, listed) !== null) {
        return [{ ...candidate, found: listed, isForm: true }];
      }
      const found = listed.withEnding(candidate) ?? listed;
      const isForm = takesEnding(found.typeMask, candidate);
      // 消すた of 消すため and 消すよう are of 消す and not of 消する, which goes on with る, れ or りゃ, 関すりゃ.
      const isOfSu =
        candidate.word.endsWith("する") &&
        surface.startsWith(candidate.word.slice(0, -1)) &&
        !/^[るれり]/.test(surface.slice(candidate.word.length - 1));
      // 通 in 通過ぎる is not the noun 通い.
      if (!isForm && (isOfSu || candidate.reasons.includes("excess"))) return [];
      // 重た of 重たい is no form of 重る, 重なる, and 始て none of 始る.
      if (!isForm && listed.asListed !== undefined) {
        return listed.asListed ? [{ ...candidate, found: listed.asListed, isForm }] : [];
      }
      return [{ ...candidate, found, isForm }];
    });
    const ofWords = withoutShortRivals(
      candidates,
      ({ reasons, found, isForm }) => reasons.length === 0 || (isForm && found.typeMask !== 0),
    );
    const possible = withoutImpossibleForms(ofWords, ({ found, isForm, reasons, guessed }) => ({
      takesEnding: isForm,
      inflects: found.typeMask !== 0,
      steps: reasons.length,
      guessed,
    }));
    const deinflected = commonerFirst(possible, ({ found, entryMask }) =>
      (found.typeMask & entryMask) !== 0 ? found.formUsage : null,
    );
    // 降って is of 降る, and not くだって. 下って is read alike as both, and stays the entry.
    const listedSo = deinflected.find(({ reasons }) => reasons.length === 0)?.found;
    const ofCommonWord = listedSo?.givesWay
      ? deinflected.filter(
          ({ reasons, found, isForm, guessed }) =>
            reasons.length > 0 &&
            !reasons.includes("imperative") &&
            !guessed &&
            isForm &&
            found.typeMask !== 0 &&
            found.common &&
            found.commonForm,
        )
      : [];
    const gaveWay =
      ofCommonWord.length > 0 &&
      !ofCommonWord.some(({ found }) => mayBeReadAlike(surface, listedSo!, found))
        ? listedSo
        : undefined;
    const meantHere = gaveWay
      ? deinflected.filter(({ reasons }) => reasons.length > 0)
      : deinflected;
    let bestWordMatch: {
      match: DictMatch;
      score: number;
      deinflectedWord: string;
    } | null = null;

    // Two passes, not one score: a guess is only allowed to speak when
    // reading the surface as written found nothing. 弛まなく is 弛まない, an
    // entry, and must not be answered with 弛む because 弛む is commoner.
    for (const pass of [false, true]) {
      if (bestWordMatch) break;
      for (const { word, guessed, found } of meantHere) {
        if (guessed !== pass) continue;
        // 空でき is mostly 空で and きらきら, not the stem of 空できる.
        const isAsWritten = surface === word || surface === `${word}でき`;
        const match = (isAsWritten && found.asWritten) || found;
        if (!match.kanaForm) continue;
        const score = scoreFuriganaWordMatch(surface, match, word);
        if (!bestWordMatch || score > bestWordMatch.score) {
          bestWordMatch = { match, score, deinflectedWord: word };
        }
      }
    }

    // 明す, 明かす, cuts neither a phrase nor the name 千明 in 千明すごい, but 重る is おもる too.
    const isListedCommon = (word: string, match: DictMatch) =>
      fullSpelling(word) ? !!lookupMap.get(word)?.asListed?.common : match.common;
    const isCommonWord =
      bestWordMatch?.deinflectedWord === surface && isListedCommon(surface, bestWordMatch.match)
        ? true
        : undefined;
    const count = counts.get(surface);
    // 十分 is じゅうぶん, and 四分 in kanji a quarter as often as four minutes.
    const isOtherWord =
      !/[0-9０-９]/.test(surface) &&
      bestWordMatch?.deinflectedWord === surface &&
      bestWordMatch.match.kanaForm !== countReadings.get(surface) &&
      (bestWordMatch.match.common || count?.counter === "分");
    if (CLOCK.test(surface) || (count && !isOtherWord)) {
      const listed = spellingsOfCount(surface).flatMap((word) => lookupMap.get(word) ?? []);
      const counted = countReadings.get(surface) ?? readingOnTheClock(surface);
      const asCounted = listed.flatMap((match) => (counted && match.readAs(counted)) || []);
      // ８頭 is no 八頭 はちがしら, ８巻 no はちまち and ４足 no しそく.
      const isOnlyCount = !!count && isAlsoAWord(count.counter) && /[0-9０-９]/.test(surface);
      const word = asCounted[0] ?? (isOnlyCount ? undefined : listed[0]);
      const changesSound =
        !!count && !!counted && isSaidAsCounted(counted, word?.kanaForm ?? "", count);
      const isAsCounted =
        asCounted.length > 0 && (changesSound || isOnlyCount || CLOCK.test(surface));
      const reading = isAsCounted ? counted : (word?.kanaForm ?? counted);
      // 八代 is mostly やしろ, but nobody was seen with 五十人, いとひと.
      const sightings = (nameLookupMap.get(surface) ?? []).map(({ freq }) => freq ?? 0);
      const isName =
        !word &&
        sightings.length > 0 &&
        nameMayOverrideShorterWord(surface, Math.max(...sightings));
      // 七種 is ななくさ with counters off, and the table has ななしゅ.
      const isLeftToTable =
        !!count &&
        isAlsoAWord(count.counter) &&
        !!word &&
        !word.common &&
        !isAsCounted &&
        counterLookupMap.has(surface);
      if (reading && !isName && !isLeftToTable) {
        resolved.set(surface, {
          kanjiPart: surface,
          reading,
          kanjiPartLen: [...surface].length,
          isCounter: true,
          isCountedWord: !!word || undefined,
          isCommonWord,
          // 八巻 is a hat, and 八巻さん やまき.
          asPersonHere: word
            ? personWithWord(surface, nameLookupMap.get(surface) ?? [], !!isCommonWord)
            : undefined,
          wordJlpt: word?.jlptLevel ?? lookupMap.get(count?.counter ?? "")?.jlptLevel ?? undefined,
          fullKanjiForm: word || !count ? surface : count.counter,
          fullKanaForm: word || !count ? reading : count.counterReading,
        });
        continue;
      }
    }

    const counterMatch = counterContradictedByCommonWord(surface, counterLookupMap, bestWordMatch)
      ? undefined
      : counterLookupMap.get(surface);
    if (counterMatch) {
      const { kanjiPart, reading, kanjiPartLen } = stripOkurigana(
        counterMatch.kanjiForm,
        readingOfHowMany(surface) ?? counterMatch.kanaForm,
      );
      if (reading) {
        resolved.set(surface, {
          kanjiPart,
          reading,
          kanjiPartLen,
          isCounter: true,
          fullKanjiForm: counterMatch.kanjiForm,
          fullKanaForm: counterMatch.kanaForm,
        });
        continue;
      }
    }

    // JMdict stops carrying numbers long before prose does: 四十 is an entry and
    // 四十三 is not. Compose what no dictionary holds, but leave the ones that
    // are entries to their entry.
    // Digits are always composed: 12 is no 一二, いちに. In kanji a word can be one, 三三五五 さんさんごご.
    const number = /^[0-9０-９,，〇一二三四五六七八九十百千万億]+$/.test(surface)
      ? numberInKanji(surface)
      : null;
    const isWord =
      bestWordMatch &&
      (number === surface ||
        (bestWordMatch.deinflectedWord === surface && !/[0-9０-９]/.test(surface)));
    if (number && !isWord && [...surface].length > 1) {
      const numeralReading = kanjiNumeralReading(number);
      if (numeralReading) {
        resolved.set(surface, {
          kanjiPart: surface,
          reading: numeralReading,
          kanjiPartLen: [...surface].length,
          fullKanjiForm: surface,
          fullKanaForm: numeralReading,
        });
        continue;
      }
    }

    // Its reading is set where it is painted, with what stands behind it.
    const isPlaceOverWord = !!bestWordMatch && placeOverWord(surface, "") !== null;
    const nameMatches =
      shouldConsiderNameFuriganaSurface(surface) && !isPlaceOverWord
        ? (nameLookupMap.get(surface) ?? [])
        : [];
    const bestNameMatch = pickBestNameMatch(surface, nameMatches);
    const bestNameScore = bestNameMatch ? scoreFuriganaNameMatch(surface, bestNameMatch) : null;
    const nameConfidence =
      bestNameMatch && bestWordMatch
        ? computeAutoNameConfidence(
            {
              matchedText: surface,
              exactSurface:
                bestNameMatch.kanjiForm === surface || bestNameMatch.kanaForm === surface,
              candidateCount: nameMatches.length,
              nameType: bestNameMatch.nameType,
              hasTranslation: nameMatches.some((name) => !!name.translation),
              dominance: nameReadingDominance(bestNameMatch, nameMatches),
            } satisfies AutoNameNameCandidate,
            {
              matchedText: surface,
              exactSurface:
                bestWordMatch.match.kanjiForm === surface ||
                bestWordMatch.match.kanaForm === surface,
              exactCommonWord:
                bestWordMatch.match.common &&
                (bestWordMatch.match.kanjiForm === surface ||
                  bestWordMatch.match.kanaForm === surface),
              exactRareForm: isExactRareForm(bestWordMatch.match, surface),
              commonWord: bestWordMatch.match.common,
              deinflected: bestWordMatch.deinflectedWord !== surface,
            } satisfies AutoNameWordCandidate,
          )
        : null;
    const useName =
      !!bestNameMatch &&
      (!bestWordMatch
        ? true
        : (bestNameScore ?? Number.NEGATIVE_INFINITY) > bestWordMatch.score &&
          (nameConfidence ?? 0) >= AUTO_NAME_ONLY_CONFIDENCE);
    const countOfName = useName ? namesAsCounts.get(countLikeName(surface) ?? "") : undefined;
    const nameShown = persons.get(surface) ?? bestNameMatch;
    const chosen = useName ? nameShown : bestWordMatch?.match;
    if (!chosen) continue;

    const { kanjiPart, reading, kanjiPartLen } = stripOkurigana(chosen.kanjiForm, chosen.kanaForm);
    if (!reading) continue;
    const inflected =
      useName || !bestWordMatch ? null : readingInSurface(surface, bestWordMatch.match);

    const entry: FuriganaEntry = {
      kanjiPart,
      reading: inflected ?? reading,
      kanjiPartLen,
      fullKanjiForm: chosen.kanjiForm,
      fullKanaForm: chosen.kanaForm,
    };
    // 清水 and 小野 are words to the page, and surnames as well.
    if (/surname/.test(nameShown?.nameType ?? "")) entry.isSurname = true;
    if (useName) {
      entry.isName = true;
      if (countOfName) {
        if (!beginsWithVagueNumber(surface)) entry.asCount = countOfName.kanaForm;
        const sightings = nameMatches.map(({ freq }) => freq ?? 0);
        if (!nameMayOverrideCount(Math.max(...sightings))) entry.isRatherCount = true;
      }
      if (bestNameMatch.isPlace) {
        const people = nameMatches.map((match) => ({ ...match, isPlace: false }));
        const person = pickBestNameMatch(surface, people);
        if (isOtherwiseAPerson(person?.freq ?? 0, bestNameMatch.freq ?? 0))
          entry.asPerson = person?.kanaForm;
      }
      // 舞台 cuts 愛舞 in 愛舞台, as nobody was really seen with it.
      const counted = nameMatches.map((match) => ({
        ...match,
        freq: match.reallySeen === undefined ? match.freq : match.reallySeen,
      }));
      const seen = nameReadingDominance(bestNameMatch, counted)?.total ?? 0;
      if (seen >= NAME_SEEN_OFTEN) entry.isNameSeenOften = true;
      if (seen === 0 && !bestNameMatch.isPlace) entry.isNameNeverSeen = true;
      // Many given names of today are listed without a class, 颯太.
      if (/given|fem|masc|person|unclass/.test(nameShown?.nameType ?? "")) entry.isGivenName = true;
    } else if (bestWordMatch) {
      // It stays the word, which 石油 cuts in 大石油会社. Only its reading is the person's.
      entry.asPersonHere = personWithWord(surface, nameMatches, !!isCommonWord);
      if (isGivenNameSeen(nameMatches)) entry.isGivenNameToo = true;
      entry.wordJlpt = bestWordMatch.match.jlptLevel ?? levelOfPart(surface) ?? undefined;
    }
    if (isCommonWord) entry.isCommonWord = true;
    if (gaveWay?.mayBeMeant) {
      const { kanjiPart, reading } = stripOkurigana(gaveWay.kanjiForm, gaveWay.kanaForm);
      if (kanjiPart === entry.kanjiPart) entry.rareReading = reading;
    }
    const verbInSu = surface.replace(/せ$/, "す");
    const spelledSo = lookupMap.get(verbInSu);
    if (spelledSo && isNounWithSuru(verbInSu, `${verbInSu}べ`, spelledSo))
      entry.verbLikeNoun = verbInSu;
    if (!useName && bestWordMatch && fullSpelling(bestWordMatch.deinflectedWord)) {
      entry.shortSpelling = bestWordMatch.deinflectedWord;
    }
    const best = !useName && possible.find(({ word }) => word === bestWordMatch?.deinflectedWord);
    if (best && dependsOnPlace(best)) entry.formInPlace = best.reasons[0];
    // 痛く is read as the adverb, but is a form of 痛い as well.
    const isVerbForm = possible.some(
      ({ word, reasons, found, isForm }) =>
        isForm &&
        // Or 武蔵 before ひとり is cut by 蔵ひ, and 勉強 before して by 強し.
        !dependsOnPlace({ reasons }) &&
        isListedCommon(word, found) &&
        found.typeMask !== 0 &&
        isClearlyVerbForm(word, reasons),
    );
    if (isVerbForm) entry.isVerbForm = true;
    resolved.set(surface, entry);
  }

  // Not each old kanji has its readings in the dictionary, 說.
  const inUse = (kanjiForm = "") => wordInNewForms(kanjiForm) ?? kanjiForm;
  const missingLiterals = new Set<string>();
  for (const entry of resolved.values()) {
    for (const ch of inUse(entry.fullKanjiForm)) {
      if (isKanji(ch) && !kanjiInfoCache.has(ch)) missingLiterals.add(ch);
    }
  }
  if (missingLiterals.size > 0) {
    const fetchedKanji = await getKanjiBatchAsync(dictDb, [...missingLiterals]);
    for (const kanji of fetchedKanji) {
      kanjiInfoCache.set(kanji.literal, kanji);
    }
  }

  const kanjiByLiteral = new Map<string, KanjiInfo>();
  for (const entry of resolved.values()) {
    for (const ch of inUse(entry.fullKanjiForm)) {
      const kanji = kanjiInfoCache.get(ch);
      if (kanji) kanjiByLiteral.set(ch, kanji);
    }
  }

  for (const [surface, entry] of resolved) {
    if (entry.fullKanjiForm && entry.fullKanaForm) {
      entry.readingPattern = classifyReaderReadingPattern({
        kanjiForm: inUse(entry.fullKanjiForm),
        kanaForm: entry.fullKanaForm,
        kanjiByLiteral,
      });
    }
    if (lookupMap.get(surface)?.endsCount) entry.endsCount = true;
    const asCount = countReadings.get(surface);
    if (asCount && asCount !== entry.reading) entry.asCount = asCount;
    const { asSuffix, frontKind } = lookupMap.get(surface) ?? {};
    if (asSuffix) entry.asSuffix = asSuffix;
    if (frontKind) entry.frontKind = frontKind;
    result[surface] = entry;
  }

  return result;
}

// ─── HTML string furigana injection (RN-side) ───

/**
 * Test if a kanji character should get furigana, given the kanji set.
 */
function kanjiMatches(ch: string, kanjiSet: FuriganaKanjiSet): boolean {
  if (!isKanji(ch)) return false;
  if (kanjiSet.all) return true;
  return kanjiSet.chars.has(ch);
}

/**
 * Extract unique kanji substrings from HTML text content for batch lookup.
 * Scans visible text (skips tags and <rt> content), finds all substrings
 * starting with a matching kanji (up to length 10), and returns unique surfaces.
 *
 * Also scans backward from kanji through preceding kana (up to 4 chars) to
 * capture mixed kana-kanji words like しょう油, お寺, ご飯 where the dictionary
 * entry's kanji form uses full kanji (醤油) but the text uses mixed writing.
 */
export function extractSurfacesFromHtml(html: string, kanjiSet: FuriganaKanjiSet): string[] {
  const visibleText = extractVisibleText(html);
  const chars = [...visibleText];
  const seen = new Set<string>();
  const surfaces: string[] = [];

  const addSurfacesFrom = (start: number) => {
    const maxLen = Math.min(chars.length - start, 10);
    for (let len = maxLen; len >= 1; len--) {
      const surface = chars.slice(start, start + len).join("");
      if (seen.has(surface)) continue;
      seen.add(surface);
      surfaces.push(surface);
    }
  };

  for (let i = 0; i < chars.length; i++) {
    if (!isKanji(chars[i]) && !isDigit(chars[i])) continue;

    // For digits, only extract if followed by kanji (counter pattern: １人, ３日, 1,500円)
    if (isDigit(chars[i])) {
      // ９０年 in １９９０年 is never shown.
      if (i > 0 && isDigit(chars[i - 1])) continue;
      let j = i;
      while (j < chars.length && (isDigit(chars[j]) || /[,，]/.test(chars[j]))) j++;
      const isMonths = /^[ヶヵカケか]$/.test(chars[j]) && chars[j + 1] === "月";
      if (j >= chars.length || (!isKanji(chars[j]) && !isMonths)) continue;
    }

    // Generate surfaces starting from this position.
    // A word like 反省会 needs to be extracted even if only 省 matches the filter,
    // so the dictionary lookup returns the correct whole-word reading.
    addSurfacesFrom(i);

    // Scan backward through preceding kana (up to 4 chars) to capture
    // mixed kana-kanji words like しょう油, お寺, ご飯.
    let back = i - 1;
    while (back >= 0 && isKana(chars[back]) && i - back <= 4) {
      addSurfacesFrom(back);
      back--;
    }
  }

  return surfaces;
}

/**
 * Extract visible text from HTML, skipping tags and <rt> content.
 */
function extractVisibleText(html: string): string {
  let result = "";
  let inTag = false;
  let rtDepth = 0;
  let i = 0;

  while (i < html.length) {
    const ch = html[i];

    if (ch === "<") {
      if (html.startsWith("<rt>", i) || html.startsWith("<rt ", i)) {
        rtDepth++;
        const close = html.indexOf(">", i);
        i = close >= 0 ? close + 1 : i + 1;
        continue;
      }
      if (html.startsWith("</rt>", i)) {
        rtDepth = Math.max(0, rtDepth - 1);
        i += 5;
        continue;
      }
      inTag = true;
      i++;
      continue;
    }

    if (ch === ">") {
      inTag = false;
      i++;
      continue;
    }

    if (!inTag && rtDepth === 0) {
      if (ch === "&") {
        const semi = html.indexOf(";", i);
        if (semi >= 0 && semi - i <= 8) {
          result += decodeHtmlEntities(html.slice(i, semi + 1));
          i = semi + 1;
          continue;
        }
      }
      result += ch;
    }

    i++;
  }

  return result;
}

/**
 * Check if a kana character at position `start` is followed by a kanji
 * within the next 4 visible characters. Used to detect mixed kana-kanji
 * words like しょう油 where matching should start at the kana.
 */
function kanaBeforeKanji(html: string, start: number): boolean {
  const chars = getVisibleCharsFrom(html, start);
  // chars[0] is the kana at `start` — check if any of the next 4 chars is kanji
  for (let j = 1; j < Math.min(chars.length, 5); j++) {
    if (isKanji(chars[j])) return true;
    if (!isKana(chars[j])) return false; // hit non-Japanese, stop
  }
  return false;
}

function buildEnabledWordLevels(levels: Record<FuriganaMatchLevel, boolean>): Set<number | null> {
  const enabled = new Set<number | null>();
  for (const [key, isEnabled] of Object.entries(levels) as [FuriganaMatchLevel, boolean][]) {
    if (!isEnabled) continue;
    enabled.add(LEVEL_MAP[key]);
  }
  return enabled;
}

function ruleHasEnabledLevels(levels: Record<FuriganaMatchLevel, boolean>): boolean {
  return Object.values(levels).some(Boolean);
}

function matchesSelectedWordLevel(
  entry: FuriganaEntry,
  enabledLevels: Set<number | null>,
): boolean {
  if (entry.wordJlpt == null) {
    return enabledLevels.has(null);
  }
  return enabledLevels.has(entry.wordJlpt);
}

function shouldShowFuriganaForSurface(
  surfaceChars: string[],
  entry: FuriganaEntry,
  kanjiSet: FuriganaKanjiSet,
  settings: ReaderFuriganaSettings,
): boolean {
  if (entry.isName && !settings.showNames) return false;

  const surfaceKanji = surfaceChars.filter(isKanji);
  const hasSelectedKanji = kanjiSet.all
    ? surfaceKanji.length > 0
    : surfaceKanji.some((c) => kanjiSet.chars.has(c));
  const anyKanjiLevels = settings.ruleLevels.matchAnyKanji;
  const wordLevelSet = buildEnabledWordLevels(settings.ruleLevels.matchWordLevel);
  const irregularLevelSet = buildEnabledWordLevels(settings.ruleLevels.matchIrregularReading);
  const mostlyKunLevelSet = buildEnabledWordLevels(settings.ruleLevels.matchMostlyKunyomi);
  const mostlyOnLevelSet = buildEnabledWordLevels(settings.ruleLevels.matchMostlyOnyomi);
  const mixedLevelSet = buildEnabledWordLevels(settings.ruleLevels.matchMixedOnKun);
  const wordLevelMatches = matchesSelectedWordLevel(entry, wordLevelSet);
  const irregularMatches =
    entry.readingPattern === "irregular" && matchesSelectedWordLevel(entry, irregularLevelSet);
  const mostlyKunMatches =
    matchesSelectedWordLevel(entry, mostlyKunLevelSet) && entry.readingPattern === "mostly_kunyomi";
  const mostlyOnMatches =
    matchesSelectedWordLevel(entry, mostlyOnLevelSet) && entry.readingPattern === "mostly_onyomi";
  const mixedMatches =
    matchesSelectedWordLevel(entry, mixedLevelSet) && entry.readingPattern === "mixed_on_kun";

  return (
    entry.isName ||
    (entry.isCounter && settings.showCounters) ||
    (ruleHasEnabledLevels(anyKanjiLevels) && hasSelectedKanji) ||
    wordLevelMatches ||
    irregularMatches ||
    mostlyKunMatches ||
    mostlyOnMatches ||
    mixedMatches
  );
}

function isPrefixOfRejectedLongerSurface(
  surfaceChars: string[],
  rejectedSurfaceChars: string[] | null,
): boolean {
  if (!rejectedSurfaceChars || surfaceChars.length >= rejectedSurfaceChars.length) return false;
  const rejectedPrefix = rejectedSurfaceChars.slice(0, surfaceChars.length);
  const removedSuffix = rejectedSurfaceChars.slice(surfaceChars.length);
  return rejectedPrefix.join("") === surfaceChars.join("") && removedSuffix.length > 0;
}

/**
 * The pinned run that starts here, longest first, or null.
 *
 * Pins are tried before anything else at a position — before the dictionary
 * surfaces, and before the shadow a rejected longer surface casts — because a
 * pin is the user overruling all of that.
 */
function pinAt(html: string, i: number, pinsByLength: string[], longest: number): string | null {
  const remaining = getVisibleCharsFrom(html, i, longest);
  for (const run of pinsByLength) {
    const runChars = [...run];
    if (runChars.length > remaining.length) continue;
    let isMatch = true;
    for (let at = 0; at < runChars.length; at++) {
      if (remaining[at] !== runChars[at]) {
        isMatch = false;
        break;
      }
    }
    if (!isMatch) continue;
    // Same refusal a dictionary surface gets: wrapping a span that opens or
    // closes the book's own markup orphans whatever followed.
    if (spanCrossesMarkup(html, i, runChars.length)) continue;
    return run;
  }
  return null;
}

const EMPTY_PINS: ReaderFuriganaPinMap = new Map();

/** Everything a ruby shows as its base: not the reading, not the fallback. */
function rubyBaseText(inner: string): string {
  return decodeHtmlEntities(
    inner
      .replace(/<rt\b[^>]*>[\s\S]*?<\/rt>/gi, "")
      .replace(/<rp\b[^>]*>[\s\S]*?<\/rp>/gi, "")
      .replace(/<[^>]*>/g, ""),
  ).trim();
}

/**
 * Re-read the ruby a book supplied, where that run is pinned.
 *
 * A book that ships its own ruby never reaches the text branch of
 * `applyFuriganaToHtml` — the whole element passes through — so a pin on one
 * of its words has to be applied here. Aozora's own ruby, which this repo
 * generates, goes through the same pass before the text branch runs.
 *
 * The shapes are real ones: Aozora Bunko's XHTML writes
 * `<ruby><rb>親方</rb><rp>（</rp><rt>おやかた</rt><rp>）</rp></ruby>`, and
 * `<ruby class="...">` appears too. So the base is everything that is not an
 * rt or an rp, rather than "the text before the first tag".
 *
 * With `showUnpinned` off, the pinned readings are the only ones left.
 */
export function applyFuriganaPinsToSourceRuby(
  html: string,
  pins: ReaderFuriganaPinMap,
  showUnpinned = true,
): string {
  if (pins.size === 0) return showUnpinned ? html : stripRubyTags(html);
  // Non-greedy, so a nested ruby would be cut at the inner close. Nothing this
  // repo renders produces one, and the result is escaped either way.
  return html.replace(/<ruby\b[^>]*>([\s\S]*?)<\/ruby>/gi, (whole, inner: string) => {
    const base = rubyBaseText(inner);
    const reading = pins.get(base);
    if (reading === undefined) return showUnpinned ? whole : stripRubyTags(whole);
    // Only the reading is replaced; whatever markup the book put around the
    // base — <b>, <a> — is kept as it was.
    const keptBase = stripRubyTags(inner);
    if (reading.length === 0) return keptBase;
    return `<ruby>${keptBase}<rt>${escapeHtmlText(reading)}</rt></ruby>`;
  });
}

/** What a part of a ruby holds, up to its end tag or, where that is left out, the next part. */
const RUBY_PART = String.raw`[^<]*(?:<(?!\/?(?:rt|rp|rb|ruby)\b)[^<]*)*`;
const RUBY_READING = new RegExp(String.raw`<rt\b[^<>]*>${RUBY_PART}(?:<\/rt\s*>)?`, "gi");
const RUBY_BRACKET = new RegExp(String.raw`(<rp\b[^<>]*>${RUBY_PART})(?:<\/rp\s*>)?`, "gi");

/**
 * The text without its readings. The `<rp>` brackets stay, hidden, where they
 * were: a place saved in the book counts them, whatever furigana is shown.
 */
export function stripRubyTags(html: string): string {
  return (
    html
      .replace(RUBY_READING, "")
      // One left open would hide what follows, with no ruby there to end it.
      .replace(RUBY_BRACKET, "$1</rp>")
      .replace(/<\/?(?:ruby|rb)\b[^<>]*>/gi, "")
  );
}

const WORD_BEFORE = /[\p{L}\p{N}」』）)】〕”]$/u;

/**
 * What goes on from 行 where は行 is no row of the kana table, はぎょう: 私は行かない, した行動. か行から, か行なら,
 * か行変格 and か行以外 are one.
 */
const NO_KANA_ROW =
  /^(?:か(?!ら)|[きくけこいうわえおっん]|な[いうわえおっ]|(?!変格|[上下]?[一二三四五]段|活用|音|転呼|[以全同等])\p{Script=Han})/u;

/**
 * Apply furigana map to an HTML string.
 *
 * Wraps matched kanji substrings in <ruby>base<rt>reading</rt></ruby>, without the kana around them.
 * HTML-aware: skips content inside tags, <ruby>, and <rt> elements.
 * Uses longest-first matching (same logic as the WebView processTextNode).
 *
 * Single-pass state machine:
 * 1. Track state: inTag, rubyDepth, rtDepth
 * 2. In text content: try longest-first kanji match against map
 * 3. Match -> emit ruby element + trailing okurigana
 * 4. No match -> emit character as-is
 * 5. Inside tags/ruby/rt -> emit as-is
 */
export function applyFuriganaToHtml(
  html: string,
  furiganaMap: Map<string, FuriganaEntry>,
  kanjiSet: FuriganaKanjiSet,
  settings: ReaderFuriganaSettings = defaultReaderFuriganaSettings,
): string {
  const pins = settings.pins ?? EMPTY_PINS;
  if (furiganaMap.size === 0 && pins.size === 0) return html;

  // Pre-sort map keys by length descending for longest-first matching
  const sortedSurfaces = [...furiganaMap.keys()].sort((a, b) => [...b].length - [...a].length);
  const pinsByLength = [...pins.keys()].sort((a, b) => [...b].length - [...a].length);
  const longestPin = pinsByLength.length > 0 ? Math.max(10, [...pinsByLength[0]].length) : 10;

  const isCommonWord = (word: string) => furiganaMap.get(word)?.isCommonWord === true;
  const isVerbForm = (form: string) => furiganaMap.get(form)?.isVerbForm === true;

  let out = "";
  let i = 0;
  let rubyDepth = 0;
  let rtDepth = 0;
  let blockedVisibleChars = 0;
  /** The count that ends just before this place. */
  let counted: { count: CountOnPage; end: number } | null = null;
  /** The kanji just before this place, if nothing is known of how it is read. */
  let unread = "";
  /** The reading just before this place, if it is over one kanji alone and that of a name. */
  let lone: { base: string; start: number; end: number } | null = null;
  // Beside an old form that is not known, 寫樂, the reading of a name, うた, is of no use. That of a
  // word can be right, as in 百兩.
  const isOldPair = (left: string, right: string) => inNewForms(left + right) !== left + right;

  while (i < html.length) {
    const ch = characterAt(html, i);
    const [unreadBefore, loneBefore] = [unread, lone];
    unread = "";
    lone = null;

    // ── Tag detection ──
    if (ch === "<") {
      if (html.startsWith("<ruby", i)) {
        const close = html.indexOf(">", i);
        if (close >= 0) {
          out += html.slice(i, close + 1);
          i = close + 1;
          rubyDepth++;
          continue;
        }
      }
      if (html.startsWith("</ruby>", i)) {
        out += "</ruby>";
        i += 7;
        rubyDepth = Math.max(0, rubyDepth - 1);
        continue;
      }
      if (html.startsWith("<rt>", i) || html.startsWith("<rt ", i)) {
        const close = html.indexOf(">", i);
        if (close >= 0) {
          out += html.slice(i, close + 1);
          i = close + 1;
          rtDepth++;
          continue;
        }
      }
      if (html.startsWith("</rt>", i)) {
        out += "</rt>";
        i += 5;
        rtDepth = Math.max(0, rtDepth - 1);
        continue;
      }

      // Generic tag: copy everything up to and including >
      const close = html.indexOf(">", i);
      if (close >= 0) {
        out += html.slice(i, close + 1);
        i = close + 1;
      } else {
        out += ch;
        i += ch.length;
      }
      continue;
    }

    // ── Inside <rt> or source <ruby> — pass through ──
    if (rtDepth > 0 || rubyDepth > 0) {
      out += ch;
      i += ch.length;
      continue;
    }

    // ── Text content — try kanji matching ──

    // Before `blockedVisibleChars`, which would otherwise swallow a pin that
    // begins inside the shadow of a rejected longer surface, and before the
    // `tryMatch` gate, which a run like お父さん does not pass.
    if (pinsByLength.length > 0) {
      const pinned = pinAt(html, i, pinsByLength, longestPin);
      if (pinned !== null) {
        const reading = pins.get(pinned)!;
        // The empty reading is a pin meaning "nothing here". It still
        // consumes the run, so no shorter surface annotates inside it.
        out += reading.length > 0 ? withReading(pinned, reading) : escapeHtmlText(pinned);
        i = advanceHtmlPastChars(html, i, [...pinned].length);
        blockedVisibleChars = 0;
        continue;
      }
    }

    // HTML entity — emit as-is
    if (ch === "&") {
      const semi = html.indexOf(";", i);
      if (semi >= 0 && semi - i <= 8) {
        out += html.slice(i, semi + 1);
        i = semi + 1;
        if (blockedVisibleChars > 0) blockedVisibleChars--;
        continue;
      }
    }

    if (blockedVisibleChars > 0) {
      out += ch;
      i += ch.length;
      blockedVisibleChars--;
      continue;
    }

    // Try longest-first match if this char is a kanji, OR if it's kana
    // followed by kanji within 4 chars (mixed kana-kanji words like しょう油).
    // We match at any position, but only emit ruby if the matched word
    // contains at least one kanji from the filter set. This ensures whole-word
    // context-aware readings (e.g. 反省会 gets はんせいかい, not 省=しょう alone).
    const tryMatch = isKanji(ch) || isDigit(ch) || (isKana(ch) && kanaBeforeKanji(html, i));
    if (tryMatch) {
      let matched = false;
      const remaining = getVisibleCharsFrom(html, i, LONGEST_SURFACE + LONGEST_BEHIND_COUNT);
      const at = i;
      let textBefore: string | null = null;
      if (/[後間頃末付]/.test(ch)) textBefore = visibleTextBefore(html, i);
      const tail =
        (counted?.end === i ? tailOfCount(counted.count, remaining, furiganaMap) : null) ??
        (textBefore === null ? null : tailOfTime(textBefore, ch, furiganaMap)) ??
        (furiganaMap.get(ch)?.asSuffix
          ? tailOfNoun(textOfLineBefore(html, i), remaining, furiganaMap)
          : null);
      let longestRejectedSurfaceChars: string[] | null = null;

      for (const surface of sortedSurfaces) {
        const surfaceChars = [...surface];
        if (surfaceChars.length > remaining.length) continue;

        let isMatch = true;
        for (let s = 0; s < surfaceChars.length; s++) {
          if (remaining[s] !== surfaceChars[s]) {
            isMatch = false;
            break;
          }
        }

        if (!isMatch) continue;
        // 後に, のちに, is ご and に behind 四年. But 生まれ behind 1995年 is longer than 生.
        if (tail && goesBefore(tail, surfaceChars, remaining)) break;
        // 後日 is no word in 5年後日本.
        if (tail && /[後間]/.test(ch) && isCutByWord(surface, remaining.join(""), furiganaMap))
          continue;

        const entry = furiganaMap.get(surface)!;
        if (
          surface.endsWith("君") &&
          isNameAndKun(textOfLineBefore(html, at), surface, entry.isName)
        )
          continue;
        const textBehind = remaining.slice(surfaceChars.length).join("");
        if (endsInsideChan(surface, textBehind) || cutsNumberedWord(surface, textBehind)) continue;
        if (goesPastNoun(surface, textBehind, () => textOfLineBefore(html, at))) continue;
        // Looked up only where it matters, as most of a page is no count.
        const isConcerned = concernsCount(surface);
        const before = isConcerned ? (textBefore ??= visibleTextBefore(html, at)) : "";
        if (isConcerned && !standsBetween(before, surface, textBehind, entry, furiganaMap))
          continue;

        if (entry.shortSpelling) {
          const word = entry.shortSpelling;
          const form = { word, reasons: word === surface ? [] : ["inflected"] };
          if (isNounInstead(form, textOfLineBefore(html, at), textOfLineFrom(html, at))) continue;
        }

        if (entry.formInPlace) {
          const form = { reasons: [entry.formInPlace] };
          const [inFront, onPage] = [textOfLineBefore(html, at), textOfLineFrom(html, at)];
          if (isNoFormHere(form, surface, inFront, onPage)) continue;
        }

        if (isPrefixOfRejectedLongerSurface(surfaceChars, longestRejectedSurfaceChars)) {
          continue;
        }

        // Checked before the settings filter: a span we will never annotate
        // must not mark shorter ones blocked on its way past.
        if (spanCrossesMarkup(html, i, surfaceChars.length)) continue;
        // その事 is no word in その事故.
        const following = remaining.slice(0, LONGEST_SURFACE).join("");
        if (cutsKanjiWord(following, 0, surface.length, isCommonWord, isVerbForm)) continue;
        const behind = (length: number) =>
          characterBehind(html, advanceHtmlPastChars(html, i, length));
        if (cutsFormOfEat(surface, textBehind)) continue;
        const verbInSu = entry.verbLikeNoun;
        if (verbInSu && nounBeforeSuru(verbInSu, surface + textBehind)) continue;
        const isKanaRow = /^[ぁ-ん]行$/.test(surface);
        if (isKanaRow && !/^ ?\n/.test(behind(2)) && NO_KANA_ROW.test(following.slice(2))) continue;
        // この設定は行全体に is a whole line, and so are た行以外 and ら行以降 behind another word.
        const isLine =
          /^[はらたやな]行$/.test(surface) && /^(?:[以全同等]|音(?!便))/.test(following.slice(2));
        if (isLine && WORD_BEFORE.test(textOfLineBefore(html, i))) continue;
        // 今日はする is found as the greeting with する.
        const front = surface.slice(0, 3);
        if (isGreeting(front) && isSeveralWordsHere(front, "", behind(3))) continue;
        // Of 何時から only the 何時, and no 何時か.
        if (surface.length > 2 && surface.startsWith("何時") && !surface.startsWith("何時間")) {
          if (asksTheHour(surface + textBehind, textOfLineBefore(html, i))) continue;
        }
        const mata = mataAndWord(surface);
        if (mata && isSeveralWordsHere(mata, "", textOfLineFrom(html, i).slice(mata.length)))
          continue;

        // No word goes on over markup, so none cuts a name or a word there. What stands behind is seen past it.
        const plain = remaining.slice(0, LONGEST_SURFACE);
        while (spanCrossesMarkup(html, i, plain.length)) plain.pop();
        const text = plain.join("");
        const line = text === following ? text : textOfLineFrom(html, i);
        if (!entry.isName && isWordCutByNext(surface, text, furiganaMap, line)) continue;

        const asPerson =
          settings.showNames &&
          entry.asPersonHere &&
          isPersonHere(surface, textOfLineBefore(html, at), textBehind, !!entry.isCommonWord)
            ? entry.asPersonHere
            : null;
        // It is shown as a name is, whatever words are.
        const shown = asPerson ? { ...entry, isName: true } : entry;
        if (!shouldShowFuriganaForSurface(surfaceChars, shown, kanjiSet, settings)) {
          if (!longestRejectedSurfaceChars) {
            longestRejectedSurfaceChars = surfaceChars;
          }
          continue;
        }
        const isCount =
          (!!entry.asCount || !!entry.isRatherCount) &&
          isCountHere(
            textOfLineBefore(html, at),
            surface,
            textOfLineFrom(html, at).slice(surface.length),
            entry,
          );
        // 数本 is read as 数 and 本 are.
        if (isCount && !entry.asCount) continue;
        if (entry.isName) {
          const isShown = (word: string, found: FuriganaEntry) =>
            shouldShowFuriganaForSurface([...word], found, kanjiSet, settings);
          if (isNameCutByWord(surface, text, entry, furiganaMap, isShown, line)) continue;
        }

        const baseText = surfaceChars.slice(0, entry.kanjiPartLen).join("");
        const isLone = !!entry.isName && entry.kanjiPartLen === 1 && isKanji(baseText);
        if (isLone && unreadBefore && isOldPair(unreadBefore, baseText)) out += baseText;
        else {
          const start = out.length;
          const reading =
            (isCount ? entry.asCount : null) ??
            (standsAfterBreak(html, at) ? null : counterOnPage(before, surface, textBehind)) ??
            (surface === "何" ? readingOfWhat(before, textBehind, furiganaMap) : null) ??
            numberBeforeCounter(surface, textBehind) ??
            countInPlace(surface, before, textBehind) ??
            readingOfThis(surface, textBehind) ??
            placeOverWord(surface, textBehind) ??
            (entry.asPerson && isPersonBefore(textBehind) ? entry.asPerson : null) ??
            asPerson ??
            (surface.endsWith("方")
              ? readingOfHou(
                  surface,
                  textOfLineBefore(html, at),
                  textOfLineFrom(html, at).slice(surface.length),
                )
              : null) ??
            readingBehindNoun(surface, () => textOfLineBefore(html, at), textBehind)?.slice(
              0,
              -1,
            ) ??
            (mayBeReadByPlace(surface)
              ? readingInPlace(
                  surface,
                  textOfLineBefore(html, at),
                  textOfLineFrom(html, at).slice(surface.length),
                )
              : null) ??
            (entry.rareReading
              ? readingOfRareWordHere(
                  surface,
                  entry.rareReading,
                  textOfLineBefore(html, at),
                  textBehind,
                )
              : null) ??
            entry.reading;
          out += withReading(baseText, reading);
          if (isLone && surfaceChars.length === 1)
            lone = { base: baseText, start, end: out.length };
        }

        // Emit trailing okurigana (chars after kanjiPart within the matched surface)
        // 過ぎる behind 狭 has a reading of its own.
        const inKana = surfaceChars.indexOf("過", entry.kanjiPartLen);
        const end = inKana < 0 ? surfaceChars.length : inKana;
        out += escapeHtmlText(surfaceChars.slice(entry.kanjiPartLen, end).join(""));

        // Advance past the matched characters in the raw HTML
        i = advanceHtmlPastChars(html, i, end);
        const count = countOf(surface);
        counted = count && { count, end: i };
        matched = true;
        break;
      }

      const tailChars = remaining.slice(0, tail?.length);
      // If the settings hide 生まれ, its 生 is no せい behind 1995年.
      const isOfHiddenWord = (longestRejectedSurfaceChars?.length ?? 0) > tailChars.length;
      if (
        !matched &&
        tail &&
        !isOfHiddenWord &&
        !spanCrossesMarkup(html, i, tail.length) &&
        shouldShowFuriganaForSurface(tailChars, tail.entry, kanjiSet, settings)
      ) {
        const kana = tailChars.slice(tail.kanjiLength).join("");
        const kanji = tailChars.slice(0, tail.kanjiLength).join("");
        out += withReading(kanji, tail.reading) + escapeHtmlText(kana);
        i = advanceHtmlPastChars(html, i, tail.length);
        matched = true;
      }

      if (!matched) {
        if (longestRejectedSurfaceChars && longestRejectedSurfaceChars.length > 1) {
          blockedVisibleChars = longestRejectedSurfaceChars.length - 1;
        }
        if (!longestRejectedSurfaceChars && isKanji(ch)) {
          unread = ch;
          if (loneBefore && isOldPair(loneBefore.base, ch))
            out = out.slice(0, loneBefore.start) + loneBefore.base + out.slice(loneBefore.end);
        }
        out += ch;
        i += ch.length;
      }
      continue;
    }

    // Default: emit character as-is
    out += ch;
    i += ch.length;
  }

  return out;
}

/** As far as `extractSurfacesFromHtml` goes. */
const LONGEST_SURFACE = 10;
/** Behind a count a word that begins in the counter has at most so many more, 番組表. */
const LONGEST_BEHIND_COUNT = 3;

/** With what it is a range of, 一万二千、三千円, a number has at most so many characters. */
const LONGEST_NUMBER = 30;

/** What the paragraph shows before `at`, as far back as a number can reach. */
function visibleTextBefore(html: string, at: number): string {
  const near = html.slice(Math.max(0, at - 200), at);
  return near
    .slice(Math.max(0, near.search(/<(p|div)[ >](?!.*<(p|div)[ >])/s)))
    .replace(/<rt.*?<\/rt>|<rp.*?<\/rp>|<[^>]*>|^[^<]*>/g, "")
    .slice(-LONGEST_NUMBER);
}

/** Whether the number in front is in another line, cell or item, or a note: 二<br>話は, <td>1</td><td>頭</td>. */
function standsAfterBreak(html: string, at: number): boolean {
  const [tags = ""] = /(?:<[^>]*>|\s)*$/.exec(html.slice(Math.max(0, at - 200), at)) ?? [];
  return [...tags.matchAll(/<\/?([a-z][a-z0-9]*)/gi)].some(
    ([, name]) => BREAKS_LINE.test(name) || /^sup$/i.test(name),
  );
}

/** The start of the text from `at` on its line. */
function textOfLineFrom(html: string, at: number): string {
  const near = html.slice(at, at + 200);
  const tags = [...near.matchAll(/<\/?([a-z][a-z0-9]*)/gi)];
  const end = tags.find(([, name]) => BREAKS_LINE.test(name))?.index;
  return decodeHtmlEntities(
    near.slice(0, end).replace(/<(r[tp])\b[^>]*>[\s\S]*?<\/\1\s*>|<[^>]*>?/gi, ""),
  );
}

/** What stands behind a count and is read by it, 生 せい in 6年生. */
interface TailOfCount {
  length: number;
  kanjiLength: number;
  reading: string;
  entry: FuriganaEntry;
  /** Whether no kana behind it is of its word, 中には and 中ず in 休暇中には and 旅行中ずっと. But 中ごろ is one. */
  isWithoutKana?: boolean;
  /** Whether it is the suffix of a noun, which goes before 中の人 in 江戸中の人 too. */
  isBehindNoun?: boolean;
}

/** What goes on from the counter behind a count, 生 of 年生 in 6年生 and 間 of 年間: せい and かん. */
function tailOfCount(
  { counter, counterReading }: CountOnPage,
  remaining: string[],
  furiganaMap: ReadonlyMap<string, FuriganaEntry>,
): TailOfCount | null {
  for (let length = LONGEST_BEHIND_COUNT; length > 0; length--) {
    const entry = furiganaMap.get(counter + remaining.slice(0, length).join(""));
    const kanjiLength = (entry?.kanjiPartLen ?? 0) - counter.length;
    if (!entry || entry.isName || kanjiLength <= 0) continue;
    if (!entry.reading.startsWith(counterReading)) continue;
    return { length, kanjiLength, reading: entry.reading.slice(counterReading.length), entry };
  }
  return null;
}

/** 後 ご and 間 かん behind a length of time, where no word such as 年後 tells it. */
function tailOfTime(
  before: string,
  char: string,
  furiganaMap: ReadonlyMap<string, FuriganaEntry>,
): TailOfCount | null {
  const reading = readingBehindTime(before, char);
  const entry = furiganaMap.get(char);
  return reading && entry ? { length: 1, kanjiLength: 1, reading, entry } : null;
}

/** The suffix that a kanji is behind a noun: 中 ちゅう in 会議中に and 君 くん in トム君が. */
function tailOfNoun(
  before: string,
  [char, next, afterNext]: string[],
  furiganaMap: ReadonlyMap<string, FuriganaEntry>,
): TailOfCount | null {
  const entry = furiganaMap.get(char);
  // 荷物後で is 後で, あとで, with a particle dropped in front. But 結婚後でも is ご.
  if (!entry?.asSuffix || (char === "後" && next === "で" && afterNext !== "も")) return null;
  const kindOf = (word: string) => furiganaMap.get(word)?.frontKind ?? null;
  const reading = readingAsSuffix(before, char, frontOfKanji(before, char, kindOf), entry.asSuffix);
  if (!reading) return null;
  return {
    length: 1,
    kanjiLength: 1,
    reading,
    entry,
    isBehindNoun: true,
    isWithoutKana: char === "中",
  };
}

/** Whether the tail goes before the word `chars`: 後 before 後に, のちに, but not before 後半. */
function goesBefore(
  { length, isWithoutKana, isBehindNoun }: TailOfCount,
  chars: string[],
  remaining: string[],
): boolean {
  const behind = remaining.slice(chars.length).join("");
  if (isBehindNoun && mayBeSuffixAndMore(chars.join(""), behind)) return true;
  const kana = chars.slice(length).join("");
  if (isWithoutKana && /^(?!ごろ|ほど|だるみ)[ぁ-ん]+$/.test(kana)) return true;
  return chars.length <= length || isParticleBehindSuffix(kana);
}

/**
 * Whether a common word begins inside `word`, the start of `text`, and runs on past its end: 生徒 in 人生 of
 * 人生徒, and 長い in 年長 of 年長い. Not over a particle, 度に in 年度 of 年度に.
 */
function isCutByWord(
  word: string,
  text: string,
  furiganaMap: ReadonlyMap<string, FuriganaEntry>,
): boolean {
  for (let from = 1; from < word.length; from++)
    if (isCutFrom(from, word, text, furiganaMap)) return true;
  return false;
}

function isCutFrom(
  from: number,
  word: string,
  text: string,
  furiganaMap: ReadonlyMap<string, FuriganaEntry>,
  mayEndAt: (to: number) => boolean = () => true,
): boolean {
  for (let to = word.length + 1; to <= Math.min(text.length, word.length + 3); to++) {
    const entry = furiganaMap.get(text.slice(from, to));
    if (!entry?.isCommonWord && !entry?.isVerbForm) continue;
    const behind = text.slice(word.length, to);
    // 発する does not cut 出発 in 出発する.
    if (isParticleBehindSuffix(behind) || behind === "する" || !mayEndAt(to)) continue;
    // 期日 cuts no 後期 in 後期日程, where 日程 cuts it.
    if (!isCutByWord(text.slice(from, to), text.slice(from), furiganaMap)) return true;
  }
  return false;
}

/** する, すぎる, たち, そう and って behind a noun, which make no word of its last kanji: 産出しやすい, 級友たち, 門限って. */
const GOES_ON_BEHIND_NOUN =
  /^(?:し|する|すれ|すべ|すぎ|すん|せ[ずぬよ]|達|たち|そう|って(?![るたてきも来行]|な[いか]|い[るたてまな]|ほし))/;

/**
 * What stands right behind a noun in speech and looks like a verb with its last kanji, which has to reach further:
 * 磨いた in 歯磨いた does, but not 病みたい in 仮病みたい nor 生まず in 学生まずい.
 */
const WORD_BEHIND_NOUN = new RegExp(
  "^(?:くん(?![だで])|くわし|くよくよ|くっ?そ|くさ[いくか]|くもり|い(?:な[いかく]|ただ|わく|よいよ|かにも|ろいろ)|みたい|みんな|よい|よく|まず|" +
    "やすい|ついて|たくさん|たっぷり|たかが|きっと|ちが|すっかり|むしろ|むかつ|か)",
);
/**
 * What goes on behind a verb or adjective of one kana: 書く in 字書くの, 降る in 雨降るらしい and 長い in 気長い話, but not
 * 書く in 申請書ください, 長い in 番長いる nor 住む in 居住むり.
 */
const BEHIND_PLAIN_FORM = new RegExp(
  "^(?:[^ぁ-ゖ]|$|[のがをにはへともでかなやよねさわぞぜしん]|っ(?!ぱい|つい)|けど|けれ|だけ|だろ|まで|まえ|まま|より|ほど|ほう|" +
    "くらい|ぐらい|ころ|ごろ|ため|たび|つもり|よう|そう|べき|べし|らし|みた|じゃ|わけ)",
);

/** What a verb goes on with behind markup, where 生きて is not looked up: 生き<b>て</b>, but not 書く<b>ださい</b>. */
const GOES_ON_BEHIND_MARKUP = /^(?:[てたばずぬ]|ま[すしせ]|[らさ][れせ]|ちゃ)/;

/** Whether a word can be cut by the next one at all: not a count, 二時 in 二時間, which has rules of its own. */
function mayBeCutByWord(word: string, text: string): boolean {
  const behind = text.slice(word.length);
  return (
    /^\p{Script=Han}{2,}$/u.test(word) &&
    /^[\p{Script=Han}ぁ-ゖ]/u.test(behind) &&
    ![...word].some(isOfNumber) &&
    !GOES_ON_BEHIND_NOUN.test(behind) &&
    !AFTER_NOUN.test(behind)
  );
}

/** Whether a verb or adjective that begins in `word` and ends at `to` does so in `line`, and is no chance. */
function wordMayEndAt(to: number, word: string, text: string, line: string): boolean {
  const behind = line.slice(word.length);
  const ofNoun = WORD_BEHIND_NOUN.exec(behind)?.[0].length ?? 0;
  if (to <= word.length + ofNoun) return false;
  const isOneKana = to === word.length + 1 && /^[ぁ-ゖ]/.test(behind);
  return (
    !isOneKana ||
    BEHIND_PLAIN_FORM.test(line.slice(to)) ||
    (to === text.length && GOES_ON_BEHIND_MARKUP.test(line.slice(to)))
  );
}

/**
 * Common words that are a noun and a verb in speech, 朝|食べた and 頭|痛い. They are named, as the same rule for every
 * common word takes 以来|ずっと and 反対|って for verbs. The words that can be meant are in reader-lookup-decisions.md.
 */
const NOUN_AND_VERB = new RegExp(
  "^(?:[朝昼夕夜肉草外]食|[頭腹腰]痛|外[出見遊]|私[見大]|[先夜]行|中立|夜空|体[重温]|肉薄|[前先]進|[本文図]書|" +
    "頭上|手[動足]|声明|首長|水洗|川下|歯磨|お?金持|[面子]持|爪切|手洗|缶切|魚釣|物置|中入|奥行|値引)$",
);
/**
 * What makes a verb of them that is no clear form by itself, 朝|食べに, 手|動かして and 頭|上がらない, and って where
 * it quotes no word, 先|行って待つ and 爪|切って. It may in 外食って高い.
 */
const VERB_AT_ONCE = new RegExp(
  "^(?:.食べ|頭上が[らっ]|手動か[さしすせそ]|[爪缶]切[らろ]|手洗[わお]|" +
    "(?:.持|先行|水洗|川下|爪切|手洗|缶切|魚釣|中入|奥行)っ[てた])",
);

const mayStandBeforeVerb = (word: string) => /年生$|^元来$/.test(word) || NOUN_AND_VERB.test(word);

function isNounBeforeVerb(
  word: string,
  text: string,
  furiganaMap: ReadonlyMap<string, FuriganaEntry>,
  line: string,
): boolean {
  const behind = line.slice(word.length);
  if (/年生$/.test(word) && behind.startsWith("まれ")) return true;
  // 元|来た道, but 元来|たいへん and 元来|ただの石.
  if (word === "元来" && /^た\p{Script=Han}/u.test(behind)) return true;
  if (!NOUN_AND_VERB.test(word)) return false;
  if (VERB_AT_ONCE.test(word.slice(-2) + behind)) return true;
  // No kana in 朝食|用 and 外出|前.
  if (!/^[ぁ-ゖ]/.test(behind) || GOES_ON_BEHIND_NOUN.test(behind) || AFTER_NOUN.test(behind))
    return false;
  return isCutFrom(word.length - 1, word, text, furiganaMap, (to) =>
    wordMayEndAt(to, word, text, line),
  );
}

/**
 * Whether a word, the start of `text`, is there only by chance: 今彼 in 今彼女, where 彼女 is the word. What is left
 * in front of that has to be a word too. 瀕 of 瀕死者 is none, so 死者 does not cut 瀕死. A common word is only cut
 * if it is named. `line` goes on where `text` ends at markup.
 */
function isWordCutByNext(
  word: string,
  text: string,
  furiganaMap: ReadonlyMap<string, FuriganaEntry>,
  line = text,
): boolean {
  const entry = furiganaMap.get(word);
  if (!entry) return false;
  if (isNounBeforeVerb(word, text, furiganaMap, line)) return true;
  if (entry.isCommonWord || !mayBeCutByWord(word, line)) return false;
  if (isPlaceOnlyWhole(word, entry, furiganaMap)) return false;
  // Where the longest word in front ends: 高齢者 cuts no 最高齢 in 最高齢者, as 最高 would be read there first.
  // A name is no such word, 元総 in 元総理大臣, or the page would differ with names shown.
  const isFront = (length: number) => {
    const front = furiganaMap.get(word.slice(0, length));
    return !!front && (length === 1 || !front.isName);
  };
  let from = word.length - 1;
  while (from > 0 && !isFront(from)) from--;
  const mayEndAt = (to: number) => wordMayEndAt(to, word, text, line);
  return from > 0 && isCutFrom(from, word, text, furiganaMap, mayEndAt);
}

/** The end of a name and what shows that it is one: 吉さ in 純吉さん is no form of 吉い, nor 市中 a word in 横浜市中区. */
const END_OF_NAME =
  /^(?:.(?:さん|さま|ちゃん|くん|たち|くらい|ぐらい|さえ)|人[達様]|平らし|市中区|川(?:[上下]流|沿|岸))/u;
/** 太って in 颯太って言う is no form of 太る. 飼って in 犬飼ってる is one of 飼う, but 犬飼 is a surname. */
const BEHIND_GIVEN_NAME = /^(?:ったら|って(?![るたてき来行]|な[いか]|い[るたてま]))/;
const PLACE = /^(?:.{2,}(?=[市区町村県駅川山]$)|.(?=[市区駅]$))/u;

/** 様 as a title, and not in 何本様々 and 二品さまざま. Guests are counted with it too: 三社様 and 四軒様 are no people, as 七世様 is. */
const PERSON_WITH_SAMA = /^[^名組社人軒校店席室件](?:様(?![々子式相態変])|さま(?![ざよた]))/;

/**
 * Whether what is listed as a word or name is a count here: 三間 in 二、三間 is not みま, nor is 何本 ever なにもと, as nobody
 * was seen with it. But 数枝さん and 七世ちゃん are people.
 */
function isCountHere(
  before: string,
  surface: string,
  behind: string,
  entry: FuriganaEntry,
): boolean {
  if (before.endsWith("第")) return !!entry.asCount;
  const isPerson =
    TITLE_BEHIND_NAME.test(surface.slice(-1) + behind) ||
    PROFESSION.test(behind) ||
    PERSON_WITH_SAMA.test(surface.slice(-1) + behind);
  if (!entry.isName || isPerson) return false;
  return !!entry.isRatherCount || (!!entry.asCount && goesOnFromNumber(before, surface));
}

/**
 * Whether a name, the start of `text`, is there only by chance: 今出 in 今出発, where 出発 is the word. `line` goes
 * on where `text` ends at markup.
 */
function isNameCutByWord(
  name: string,
  text: string,
  entry: FuriganaEntry,
  furiganaMap: ReadonlyMap<string, FuriganaEntry>,
  isShown: (word: string, entry: FuriganaEntry) => boolean,
  line = text,
): boolean {
  if (entry.isNameSeenOften || END_OF_NAME.test(line.slice(name.length - 1))) return false;
  if (entry.isGivenName && BEHIND_GIVEN_NAME.test(line.slice(name.length))) return false;
  // Polite for 伝える and 伝わる, and not the name お伝.
  if (/^お伝(?:え|わり)/.test(text)) return true;
  // 日本 and 山岳会 in 日本山岳会. But 梶山岳志 is a person.
  const isBeforeGaku = /^岳[\p{Script=Han}\p{Script=Katakana}]/u.test(line.slice(name.length));
  if (isBeforeGaku && name.endsWith("山") && !entry.isSurname) return true;
  if (isPlaceOnlyWhole(name, entry, furiganaMap, isShown)) return false;
  return (
    isCutByWord(name, text, furiganaMap) ||
    isCutByAnyWord(name, text, entry, furiganaMap, line) ||
    endsInOthersNumeral(name, line, entry, furiganaMap)
  );
}

/** What stands before a noun and is no part of it: 大|遠忌, 二|町歩 and 今|金欠. */
const BEFORE_NOUN = /^[大小新古本今又尚唯皆其是御総各元一二三四五六七八九十]/;

/** What goes with any name, though 平家 is a word in 七平家, 義兄弟 in 三義兄弟, 土橋 in 三土橋 and 町着 in 大町着. */
const BEHIND_ANY_NAME =
  /^(?:[家着発行産線城橋町村館寺駅港組]|兄弟|姉妹|夫[妻婦人]|一家|博士|投手|議員|知事|大臣|将軍|上人|法師|方面|工場|銀行|大学)/;

/**
 * Whether a word in kanji that is not common begins in the name and runs on, behind the longest word in front. One of three
 * kanji or more always cuts it, 太平記 in 本|太平記, but 太郎 and 三郎 end names. One of two only behind `BEFORE_NOUN`, as 良家
 * is no word in 深良家, or where it is a count and nobody was seen with the name: 米|一升 and 縦|一列.
 */
function isCutByAnyWord(
  name: string,
  text: string,
  entry: FuriganaEntry,
  furiganaMap: ReadonlyMap<string, FuriganaEntry>,
  line: string,
): boolean {
  const behind = line.slice(name.length);
  if (BEHIND_ANY_NAME.test(behind) || isPersonBefore(behind)) return false;
  // 邦雄 is somebody in 今本邦雄, and 本邦 no word there.
  const isGivenName = (length: number) => {
    const given = furiganaMap.get(behind.slice(0, length));
    if (given?.isGivenNameToo) return true;
    return !!given?.isName && !!given.isGivenName && !given.isNameNeverSeen;
  };
  // 正 in 今中正さん as well, where a title tells it from 歩 in 二町歩.
  const isOneKanji = /^\p{Script=Han}/u.test(behind) && TITLE.test(behind.slice(1));
  if (isGivenName(3) || isGivenName(2) || isOneKanji) return false;
  const kanji = /^\p{Script=Han}+/u.exec(text)?.[0] ?? "";
  let from = name.length - 1;
  while (from > 1 && !furiganaMap.has(name.slice(0, from))) from--;
  const isOfCount = name.length === 2 && !!entry.isNameNeverSeen && ENDS_IN_ONE_NUMERAL.test(name);
  for (let to = name.length + 1; to <= kanji.length; to++) {
    const word = kanji.slice(from, to);
    const found = furiganaMap.get(word);
    if (!found || found.isName || found.fullKanjiForm !== word) continue;
    // 北大 and 関大 are universities, and not in 大北大樹 and 一関大町.
    if (word.length === 2 && word.endsWith("大")) continue;
    // 三万一 in 憲三万一 is a number, and 三一 in 憲三一行 none.
    if ([...word].every(isOfNumber)) continue;
    const isBehindPrefix = from === 1 && BEFORE_NOUN.test(name);
    // 球場 is the word in 嬉野球場 and 隊長 in 谷田部隊長, and not 野球場 and 部隊長.
    const isLong =
      word.length > 2 &&
      !word.endsWith("郎") &&
      !furiganaMap.get(text.slice(name.length, to))?.isCommonWord;
    const mayCut = isLong || isOfCount || isBehindPrefix;
    if (mayCut && !isCutByWord(word, text.slice(from), furiganaMap)) return true;
  }
  return false;
}

/** A numeral that a name ends in, and no number, 百八. */
const ENDS_IN_ONE_NUMERAL = /[^〇一二三四五六七八九十百千万][一二三四五六七八九十百千万]$/u;

const DIGITS = "一二三四五六七八九";
const NEIGHBOURS = "一二|二三|三四|四五|五六|六七|七八|八九";
/** 二十, 一五〇, 二三百, 三丁目 and 二月, 春|二月. But 憲三 stands in 憲三二十五歳, 憲三四十歳 and 憲三月見. */
const NUMBER_BEHIND = new RegExp(
  `^(?:[二三四五六七八九]十|[${DIGITS}][百千万]|[${DIGITS}]{2}〇|` +
    `(?:${NEIGHBOURS})[十百千万](?![${DIGITS}歳才代])|[${DIGITS}]丁目|` +
    `[${DIGITS}十]月(?![見光夜明影給世謝刊報]))`,
);
/** What begins in a numeral and is no number: 千葉 in 憲三千葉県. But 国 stands before 二万一千. */
const WORD_LIKE_NUMBER = new RegExp(
  `^(?:十(?:[一二]?月|字[架路])|百[姓貨合科]|千(?:[葉鶴島鳥切]|秋楽)|` +
    `万(?:[引能全事国葉博華病物民屋]|里(?:子|の長城)|一(?![〇十百千万${DIGITS}])))`,
);
/** Taken as never counted behind a name, though 一又 is a name and 三両 a count, and 三両人 may be one too. */
const NEVER_COUNTED = /^(?:又は|共に|両[人名])/;
/** 一十 and 三一 in 憲三一行 are no words, as 二三 in 二三巻 is. */
const NO_WORD_OF_DIGITS = new RegExp(`^(?:一十|(?!${NEIGHBOURS})[${DIGITS}]{2})`);
/** 三とい in 憲三という人 would be read as a form of 三つ. */
const PARTICLE_BEHIND = /^.\p{Script=Hiragana}/u;

/**
 * Whether the numeral that a name ends in begins what stands behind: 井上|一郎, 鈴木|一行 and 国|二十二, but not in 鈴木一氏,
 * 鈴木一|博士 and 順二|夫人. 金田一 is a surname itself. Alone 保己 is another name than in 保己一, and 伝 of 伝七|郎 つて.
 */
function endsInOthersNumeral(
  name: string,
  line: string,
  entry: FuriganaEntry,
  furiganaMap: ReadonlyMap<string, FuriganaEntry>,
): boolean {
  const front = furiganaMap.get(name.slice(0, -1));
  if (!front || !ENDS_IN_ONE_NUMERAL.test(name)) return false;
  if (name.length > 2 && entry.isSurname) return false;
  const next = line.slice(name.length);
  if ([TITLE, WORD_LIKE_NUMBER, NEVER_COUNTED].some((kept) => kept.test(next))) return false;
  const behind = line.slice(name.length - 1);
  if (NUMBER_BEHIND.test(behind)) return true;
  if (NO_WORD_OF_DIGITS.test(behind) || PARTICLE_BEHIND.test(behind)) return false;
  if (name.length === 2 && front.readingPattern !== "mostly_onyomi") return false;
  if (name.length > 2 && !front.isSurname && !entry.reading.startsWith(front.reading)) return false;
  // 大事 does not cut 一大事, which is a word itself, but 大佐 cuts 三大 in 三大佐.
  return [3, 2].some((length) => {
    const word = behind.slice(0, length);
    return (
      word.length === length && furiganaMap.has(word) && !isCutByWord(word, behind, furiganaMap)
    );
  });
}

/** 大分 in 大分市 is だいぶ without its 市, and 宮城 in 宮城県 きゅうじょう. But 仙台市内 is 仙台 and 市内. */
function isPlaceOnlyWhole(
  word: string,
  entry: FuriganaEntry,
  furiganaMap: ReadonlyMap<string, FuriganaEntry>,
  isShown: (word: string, entry: FuriganaEntry) => boolean = () => true,
): boolean {
  const stem = PLACE.exec(word)?.[0] ?? "";
  // 一市 in 一市民 is a given name in the table, and no place as 呉市 is.
  if (stem === "" || (stem.length === 1 && entry.isGivenName)) return false;
  const alone = furiganaMap.get(stem);
  return !alone || !entry.reading.startsWith(alone.reading) || !isShown(stem, alone);
}

/** Whether a common word begins in the counter and runs on, 番組 in 3番組, but not 人生 in 45人生徒. */
function isWordOutOfCounter(
  counter: string,
  behind: string,
  furiganaMap: ReadonlyMap<string, FuriganaEntry>,
): boolean {
  return wordsOutOfCounter(counter, behind).some(
    (word) => furiganaMap.get(word)?.endsCount && !isCutByWord(word, counter + behind, furiganaMap),
  );
}

/** Not 万引き, 万歳, 万能, 万全, 万事, 億劫, 億万長者 and 兆候. */
const POWER_OF_TEN = /^(?:[十百千]|[万萬](?![引歳能全事])|億(?![劫万])|兆(?!候))/;
/** 円高 and 世紀末 are said of the count in 何円高, and 倍増 is no word in 何倍増えた and 何倍増やす. */
const COUNT_GOES_ON = /^(?:円[高安]|世紀末|\p{Script=Han}{2}(?:[えけげせてべめれ]|や[しすさせ]))/u;

/** 何足止めてるの, 何位牌 and 何段々, but not 何問答えた and 何段目. No count of these counters was checked, so any word will do. */
function beginsLongerWord(text: string, furiganaMap: ReadonlyMap<string, FuriganaEntry>): boolean {
  if (!/^(?!問答え).(?![目中頃敷建分以前後差])[々\u4e00-\u9fff]/.test(text)) return false;
  return [2, 3, 4, 5].some((length) => {
    const word = furiganaMap.get(text.slice(0, length));
    return text.length >= length && !!word && !word.isName;
  });
}

/** なん where 何 stands for a number: 何冊, 何万 and 十何年来, but not 何本気になってるの, where 本気 is the word. */
function readingOfWhat(
  before: string,
  behind: string,
  furiganaMap: ReadonlyMap<string, FuriganaEntry>,
): string | null {
  if (POWER_OF_TEN.test(behind) || countsWithWhat(behind)) return "なん";
  const counter = counterBehindWhat(behind);
  if (!counter) return null;
  const isSure = !!counterAtStart(behind) && !isAlsoAWord(counter);
  if (!isSure && beginsLongerWord(behind, furiganaMap)) return null;
  const isCount = isOfNumber(before.slice(-1)) || COUNT_GOES_ON.test(behind);
  return !isCount && isWordOutOfCounter(counter, behind.slice(counter.length), furiganaMap)
    ? null
    : "なん";
}

/** What a page would have for each word in the first characters of `text`. */
async function wordsOnPage(
  text: string,
  dictDb: ReaderSqlDb,
  extendedDb: ReaderSqlDb | null,
): Promise<Map<string, FuriganaEntry>> {
  const near = text.slice(0, LONGEST_SURFACE);
  const surfaces: string[] = [];
  for (let from = 0; from < near.length; from++)
    for (let to = from + 1; to <= near.length; to++) surfaces.push(near.slice(from, to));
  const options = { includeNames: extendedDb !== null, includeCounters: false };
  return new Map(Object.entries(await resolveFuriganaBatch(surfaces, dictDb, extendedDb, options)));
}

const EVERY_LEVEL = { n5: true, n4: true, n3: true, n2: true, n1: true, nonJouyou: true };
const EVERY_WORD: ReaderFuriganaSettings = {
  ...defaultReaderFuriganaSettings,
  ruleLevels: { ...defaultReaderFuriganaSettings.ruleLevels, matchAnyKanji: EVERY_LEVEL },
};

/** A part of a page with the reading over every word and name that has a kanji, whatever the settings are. */
export async function withEveryReading(
  html: string,
  dictDb: ReaderSqlDb,
  extendedDb: ReaderSqlDb | null,
): Promise<string> {
  const every = { all: true, chars: new Set<string>() };
  const surfaces = extractSurfacesFromHtml(html, every);
  const words = await resolveFuriganaBatch(surfaces, dictDb, extendedDb);
  const settings = { ...EVERY_WORD, showNames: true, showCounters: true };
  return applyFuriganaToHtml(html, new Map(Object.entries(words)), every, settings);
}

/** For a tap, which has no page: where the word that a page has around `at` begins, and ends with its last kanji. */
export async function wordOnPageAround(
  text: string,
  at: number,
  dictDb: ReaderSqlDb,
): Promise<{ start: number; end: number } | null> {
  let start = Math.max(0, at - LONGEST_SURFACE);
  const html = escapeHtmlText(text.slice(start, at + LONGEST_SURFACE));
  const every = { all: true, chars: new Set<string>() };
  const options = { includeNames: false, includeCounters: false };
  const surfaces = extractSurfacesFromHtml(html, every);
  const words = await resolveFuriganaBatch(surfaces, dictDb, null, options);
  const page = applyFuriganaToHtml(html, new Map(Object.entries(words)), every, EVERY_WORD);
  const parts = /<ruby(?: data-front="(.*?)")?>(.*?)<rt>.*?<\/rt><\/ruby>|&[a-z#0-9]+;|[^]/gu;
  for (const [part, front = "", base] of page.matchAll(parts)) {
    const end = start + (base ?? decodeHtmlEntities(part)).length;
    if (base && start - front.length < at && at < end) return { start: start - front.length, end };
    if (start > at) return null;
    start = end;
  }
  return null;
}

/** `readingOfWhat` for a tap, which has no page. */
export async function readingOfWhatOnPage(
  before: string,
  behind: string,
  dictDb: ReaderSqlDb,
): Promise<string | null> {
  if (!readingOfWhat(before, behind, new Map())) return null;
  return readingOfWhat(before, behind, await wordsOnPage(behind, dictDb, null));
}

/** `isWordCutByNext` for a tap, which asks nothing for most words. */
export async function isWordCutOnPage(
  word: string,
  isCommonWord: boolean,
  text: string,
  dictDb: ReaderSqlDb,
): Promise<boolean> {
  if (!mayStandBeforeVerb(word) && (isCommonWord || !mayBeCutByWord(word, text))) return false;
  return isWordCutByNext(
    word,
    text.slice(0, LONGEST_SURFACE),
    await wordsOnPage(text, dictDb, null),
  );
}

/** `isNameCutByWord` and `isCountHere` for a tap: 今出 in 今出たところ. `text` begins with the name. */
export async function isNameCutOnPage(
  before: string,
  name: string,
  text: string,
  dictDb: ReaderSqlDb,
  extendedDb: ReaderSqlDb,
): Promise<boolean> {
  if (isNameAndKun("", name, true)) return true;
  const mayBeCount = countLikeName(name) !== null;
  const mayBeCut = /^[\p{Script=Han}ぁ-ゖ]/u.test(text.slice(name.length));
  if (!/^\p{Script=Han}{2,}$/u.test(name) || !(mayBeCount || mayBeCut)) return false;
  const words = await wordsOnPage(text, dictDb, extendedDb);
  const entry = words.get(name);
  const near = text.slice(0, LONGEST_SURFACE);
  if (!entry) return false;
  // 日本国 of 日本国内 is a word to the page, and no name because it is cut.
  if (!entry.isName) return isWordCutByNext(name, near, words);
  return (
    isCountHere(before, name, text.slice(name.length), entry) ||
    isNameCutByWord(name, near, entry, words, () => true)
  );
}

/** Whether a number, a count or a counter can be read so where it stands. Any other word can. */
function standsBetween(
  before: string,
  surface: string,
  behind: string,
  entry: FuriganaEntry,
  furiganaMap: ReadonlyMap<string, FuriganaEntry>,
): boolean {
  if (/^[0-9０-９,，]+$/.test(surface)) {
    return !/[0-9０-９][,，.．]?$/.test(before) && !/^[,，.．]?[0-9０-９]/.test(behind);
  }
  const text = before + surface + behind;
  const [start, end] = [before.length, before.length + surface.length];
  if (endsInsideNumber(surface, behind) || endsInsideDivision(surface, behind)) return false;
  // 第二 in 第二回, but not in 第二本部 and 日本一 not in 日本一人気. In 同一種類 一 is of the word anyway.
  if (endsInsideCount(text, start, end) && !/^[同統均単]一$/.test(surface)) {
    const inside = countAt(text, end - 1)!;
    // 第二 is no word in 第二十年度, nor 今一 in 今一人前.
    const hasAllOfNumber = inside.end - inside.counter.length === end;
    const isWord = [1, 2, 3].some((more) => {
      const word = furiganaMap.get(text.slice(inside.start, inside.end + more));
      return inside.end + more <= text.length && word?.isCommonWord;
    });
    if (!hasAllOfNumber || isWord) return false;
    const words = wordsOutOfCounter(inside.counter, text.slice(inside.end));
    return words.some((word) => furiganaMap.get(word)?.endsCount);
  }
  // １時に is the hour, and not 一時に, いちどきに, all at once.
  if (/^[0-9０-９]+[時月][ぁ-ん]/.test(surface)) return false;
  // 年頃, of age, in 2005年頃. But 夜中 is a word in 万一夜中に, and 種目 in 三種目.
  const isOfCount = isOfNumber(before.slice(-1)) && !!counterAtStart(surface[0]);
  if (/^(?!夜中|種目).[目中頃]/.test(surface) && isOfCount) return false;
  const count = countAt(text, start);
  const own = countOf(surface);
  // 3時 in 3時間 and in 二三時間, and 二世 in 二世紀末, where 世紀末 is a word.
  const isNumber = [...surface].every(isOfNumber);
  if (!isNumber && (countAt(surface + behind, 0)?.end ?? 0) > surface.length) return false;
  if (!own) return true;
  if (beginsAnotherWord(own.counter, behind)) return false;
  // The end of a number is read as it is alone, 六匹 in 五六匹, but it is ににん in 十一、二人 and 一二人.
  const isEnd = beginsInsideNumber(before, surface);
  const isOnlyAlone = own.counter === "人" && /^[一二]$/.test(own.number);
  if ((isEnd || count?.isRestOfRange) && isOnlyAlone) return false;
  if (count?.isRestOfRange) return true;
  if (own.counter === "分" && !count && /^[のノ]/.test(behind)) return false;
  if (!entry.isCounter) return !isEnd;
  if (entry.isCountedWord) return true;
  // With no count here, as in 1、500円, only 分 can be something else: 四分 in 四分一.
  const isOther = count ? count.start !== start || count.end !== end : own.counter === "分";
  if (!isEnd && isOther) return false;
  return !isWordOutOfCounter(own.counter, behind, furiganaMap);
}

/**
 * Get an array of visible characters starting from position `start` in the HTML.
 * Skips tags and returns up to `limit` chars — 10, the longest surface, unless
 * a caller needs more: a pinned run can be longer than any surface, and one
 * that could not be read this far would silently never match.
 */
function getVisibleCharsFrom(html: string, start: number, limit = 10): string[] {
  const chars: string[] = [];
  let i = start;
  while (i < html.length && chars.length < limit) {
    const ch = characterAt(html, i);
    if (ch === "<") {
      // Stop at closing block tags (</p>, </div>) to avoid crossing paragraph boundaries
      if (html.startsWith("</p>", i) || html.startsWith("</div>", i)) break;
      const close = html.indexOf(">", i);
      i = close >= 0 ? close + 1 : i + 1;
      continue;
    }
    if (ch === "&") {
      const semi = html.indexOf(";", i);
      if (semi >= 0 && semi - i <= 8) {
        chars.push(decodeHtmlEntities(html.slice(i, semi + 1)));
        i = semi + 1;
        continue;
      }
    }
    chars.push(ch);
    i += ch.length;
  }
  return chars;
}

/**
 * Advance position in HTML past `count` visible characters,
 * skipping over any tags encountered along the way.
 */
/**
 * True when the next `count` visible characters are not all plain text — any
 * tag the book supplied opens or closes inside them. advanceHtmlPastChars
 * skips tags while counting, so wrapping such a span consumes the markup and
 * orphans whatever followed: 拍手<ruby>喝采<rt>かっさい</rt></ruby> left a
 * dangling <rt>, and 拍手<b>喝采</b> leaves a dangling </b> the same way. An
 * EPUB puts <em>, <span> and <a> mid-sentence, so this refuses all of them
 * rather than naming ruby.
 */
function spanCrossesMarkup(html: string, start: number, count: number): boolean {
  let i = start;
  let consumed = 0;
  while (i < html.length && consumed < count) {
    const ch = characterAt(html, i);
    if (ch === "<") {
      // A block boundary ends the span rather than crossing it.
      if (html.startsWith("</p>", i) || html.startsWith("</div>", i)) return false;
      return true;
    }
    if (ch === "&") {
      const semi = html.indexOf(";", i);
      if (semi >= 0 && semi - i <= 8) {
        consumed++;
        i = semi + 1;
        continue;
      }
    }
    consumed++;
    i += ch.length;
  }
  return false;
}

function advanceHtmlPastChars(html: string, start: number, count: number): number {
  let i = start;
  let consumed = 0;
  while (i < html.length && consumed < count) {
    const ch = characterAt(html, i);
    if (ch === "<") {
      // Stop at closing block tags to avoid crossing paragraph boundaries
      if (html.startsWith("</p>", i) || html.startsWith("</div>", i)) break;
      const close = html.indexOf(">", i);
      i = close >= 0 ? close + 1 : i + 1;
      continue;
    }
    if (ch === "&") {
      const semi = html.indexOf(";", i);
      if (semi >= 0 && semi - i <= 8) {
        consumed++;
        i = semi + 1;
        continue;
      }
    }
    consumed++;
    i += ch.length;
  }
  return i;
}

/**
 * No-op: ruby spacers are no longer needed since alignment is done via scrollLeft.
 */
export function injectRubySpacers(html: string): string {
  return html;
}
