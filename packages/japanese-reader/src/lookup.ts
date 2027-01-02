import {
  classifyReaderReadingPattern,
  inNewForms,
  wordInNewForms,
  isKanjiAt,
} from "@tradersamwise/jiten-reader-core";
import { toHiragana } from "wanakana";
import {
  AUTO_DUAL_MIN_MATCH_LENGTH,
  AUTO_NAME_DUAL_CONFIDENCE,
  AUTO_NAME_ONLY_CONFIDENCE,
  AUTO_NAME_OVERRIDE_MIN_LENGTH,
  AUTO_NAME_ONLY_WITH_EXACT_WORD_CONFIDENCE,
  computeAutoNameConfidence,
  isDominantNameReading,
  isWordsWithNo,
  AUTO_NAME_IN_HIRAGANA_MIN_SEEN,
  nameMayOverrideShorterWord,
  shouldShowBothAutoResults,
  TITLE,
  TITLE_BEHIND_NAME,
  type AutoNameNameCandidate,
  type AutoNameWordCandidate,
} from "./auto-name";
import type { ReaderSqlDb } from "./backend";
import { countInPlace, isListedOtherwise } from "./count-in-place";
import {
  beginsInsideNumber,
  countAt,
  isAlsoAWord,
  counterBehindNumber,
  endsInsideCount,
  endsInsideNumber,
  isParticleBehindSuffix,
  readCount,
  readingBehindTime,
  startsWithCounter,
  stopsInsideDigits,
  wordsOutOfCounter,
  isSaidAsCounted,
  type CountOnPage,
  numberBeforeCounter,
} from "./counts";
import {
  ANY_TYPE_MASK,
  CONTRACTION_REASONS,
  SURU_NOUN_REASON,
  deinflect,
  generateSubstrings,
  kanaSpellings,
  particleVariants,
  posTagsToTypeMask,
} from "./deinflect";
import {
  cutsKanjiWord,
  isClearlyVerbForm,
  kanaToParticle,
  kanjiWordsAtEdges,
  verbFormsAtEdges,
} from "./kanji-word";
import {
  getKanjiAsync,
  lookupExactJapanese,
  lookupExactJapaneseMany,
  lookupExactName,
  namesSpelledAs,
  timesSeenAsName,
  inHiragana,
} from "./lookup-db";
import { isNameCutOnPage, isRareWordCutOnPage, readingOfWhatOnPage } from "./furigana";
import { isNounBeforeVerb } from "./noun-before-verb";
import { readingOfHou } from "./hou-or-kata";
import { readingInPlace } from "./reading-in-place";
import { tapInOldForms } from "./lookup-old-forms";
import { nameBeforeNumeral } from "./before-a-count";
import { meantFirst, wordOfForm } from "./meant-in-kana";
import { isOfNumber, NUMERAL } from "./numerals";
import { isPersonHere, personOverWord } from "./names-by-hand";
import { personInText, type TextNear } from "./person-names";
import {
  isOtherwiseAPerson,
  isPersonBefore,
  isPlaceOverWordWithKind,
  placeOverWord,
  SPELLED_LIKE_PLACE,
} from "./place-names";
import type { LookupResult, ReaderDictEntry } from "./types";
import {
  frontOfKanji,
  isNameAndKun,
  kindOfFront,
  mayBeSuffixAndMore,
  readingAsSuffix,
  readingBehindNoun,
  suffixOfKanji,
  wordsAskedInFront,
  type Front,
} from "./suffix-behind-noun";
import { startsInsideWordOfPage } from "./word-cut-by-tap";
import {
  bareKunReadings,
  commonerFirst,
  entryInflects,
  isCommonWordFor,
  isFunctionWord,
  isOnlyCounter,
  isPhraseAsWritten,
  isSuffix,
  isTail,
  isWrittenInKana,
  kanaFit,
  ownsKanji,
  scoreKanaSpelling,
  isRatherNoun,
  sortByScoreAndUse,
  type Usage,
  usageOfForm,
  USUAL_READING,
  withoutImpossibleForms,
  wordOfLoneKanji,
} from "./usage";
import {
  fullSpelling,
  isByFullSpelling,
  isNounInstead,
  isOnlyShort,
  nounBeforeSuru,
  nounsEndingIn,
  withoutShortRivals,
} from "./short-okurigana";
import { dependsOnPlace, isNoFormHere } from "./form-in-place";
import { nounsBeforeToru, TE_ORU_REASON } from "./te-oru";
import {
  beginsInsideSoreNi,
  beginsWithEnding,
  asksTheHour,
  beginsWithHourAndParticle,
  isCry,
  isReasonMono,
  isSeveralWordsHere,
  isSeveralWordsInKana,
  isSeveralWordsSomewhere,
  isParticleBehindNoun,
  maybeNounsBeforeParticle,
  BEFORE_TOO_MUCH,
  BEFORE_ZARU_WO_ENAI,
  runsAcrossWords,
  startOfKanaBeforeParticle,
  mayBeSeveralWords,
  mayCutWord,
  withoutWordAndParticle,
  wordBehindCutWord,
  wordsInFront,
  readingOfThis,
} from "./word-and-particle";
import { makeWordBoundaries } from "./word-boundaries";

export type { LookupKind, LookupResult, ReaderLookupMode } from "./types";

interface CounterHint {
  /** Every counted form the surface can spell: いっかい is both 一回 and 一階. */
  countedForms: ReadonlySet<string>;
}

interface EntrySortContext {
  matchedText: string;
  /** The dictionary form that was looked up. */
  word: string;
  /** What the page has right before and after the match. */
  before?: string;
  after: string;
  counterHint?: CounterHint | null;
}

type KanjiReadingRecord = Awaited<ReturnType<typeof getKanjiAsync>>;

/**
 * What a guess is allowed to land on. Undoing one of the literary negatives
 * claims the surface is an inflected word, so the entry has to be one: the
 * ～なく rules otherwise reach する, the suru-noun strip hands back whatever
 * stood in front of it, and 釣や猟をしなくっちゃ answers the particle を.
 *
 * Not for a particle swap, which is not an inflection and has its own guard —
 * 虫が好かない is `exp` and nothing else.
 */
function entriesAGuessMayLandOn(
  candidate: TapCandidate,
  entries: ReaderDictEntry[],
): ReaderDictEntry[] {
  if (!candidate.guessed || candidate.particleSwapped) return entries;
  return entries.filter((entry) => entryInflects(entry) || entryTakesSuru(entry));
}

/**
 * Undoing a contraction, swapping a particle and the literary negatives are
 * all guesses about what the page meant, and a reading that needs no guess
 * wins first — so a guess only speaks when the span found nothing else.
 */
function candidateIsGuess(candidate: {
  reasons: string[];
  particleSwapped?: boolean;
  guessed?: boolean;
}): boolean {
  return (
    !!candidate.particleSwapped ||
    !!candidate.guessed ||
    candidate.reasons.some((reason) => CONTRACTION_REASONS.has(reason))
  );
}

/** One spelling the tap walk will ask the dictionary about, and why. */
interface TapCandidate {
  word: string;
  reasons: string[];
  spelledKanji?: string;
  particleSwapped?: boolean;
  /** `word` is the span in the dictionary's digits, and is scored as spelled that way. */
  inDigits?: boolean;
  /** A rule on the way here was a guess — see `DeinflectRule.guess`. */
  guessed?: boolean;
  /** What an entry for `word` must be for the path that reached it to be real. */
  entryMask?: number;
}

/** でした, でして, でしたら and でしたり: the forms です has, and でございます too. */
const COPULA_REASONS = new Set(["past", "te-form", "conditional", "tari"]);

const ICHIDAN = posTagsToTypeMask(["v1"]);
const SURU_ITSELF = posTagsToTypeMask(["vs-i"]);
/** Tags that say where a word stands, 酷すぎる `adj-pn`, or a class that no rule undoes, 信ずる `vz`. */
const NO_KNOWN_CLASS = /^(adj-f|adj-pn|exp|vt|vi|vz|v2a-s)$/;

/**
 * 酷すぎた, なし得た and 信ずれば, by a verb that only follows a stem. Not そう言う and 間にある,
 * where the last verb is a word of its own: そう言って is そう and 言って.
 */
function inflectsAsItsLastVerb({ word, reasons }: TapCandidate, tags: string[]): boolean {
  if (!tags.every((tag) => NO_KNOWN_CLASS.test(tag))) return false;
  // The other forms of 信ずる are those of 信じる.
  if (/.ずる$/.test(word)) return reasons.every((reason) => reason === "conditional");
  return /.(すぎる|過ぎる|得る)$/.test(word);
}

/**
 * Whether the entry can be the part of speech the deinflection needed.
 *
 * 甲乙 is a noun, so けっこうおてんば cannot be こうおつ in its imperative, and
 * the span こうおて is not a reading of anything. The painter has asked this of
 * every match since `entryAdmitsInflection`; the tap only ever asked it of a
 * guess, through the much coarser "is this an inflecting word at all".
 */
function entryAdmitsTapInflection(candidate: TapCandidate, entry: ReaderDictEntry): boolean {
  const required = candidate.entryMask ?? ANY_TYPE_MASK;
  if (required === ANY_TYPE_MASK) return true;
  // The suru-noun strip is exempt, and it is the reason the obvious
  // generalisation was rejected before: it takes a verb off the end and hands
  // back whatever stood in front, which is legitimately a noun, an adverb or
  // an adverbial phrase that the rule's own mask does not describe. Asking it
  // of that path takes 正直にしていれば from 直に to nothing.
  if (candidate.reasons.includes(SURU_NOUN_REASON)) return true;
  const tags = entry.senses.flatMap((sense) => sense.partOfSpeech ?? []);
  const entryMask = posTagsToTypeMask(tags);
  if (entryMask === ANY_TYPE_MASK || (required & entryMask) !== 0) return true;
  if ((required & ICHIDAN) !== 0 && inflectsAsItsLastVerb(candidate, tags)) return true;
  // です has no verb class, yet でした is its past. Only its own forms: the rules read
  // it as a godan verb, and 英語でしましょう would be its polite volitional.
  const copula =
    candidate.word.endsWith("です") || (tags.includes("cop") && candidate.word.endsWith("ます"));
  return copula && candidate.reasons.every((reason) => COPULA_REASONS.has(reason));
}

/** Classes that do not inflect, `vs` aside, which the word class check knows. */
const UNINFLECTED_TAGS = new Set(
  "n n-pref n-suf suf pn num ctr adj-na adj-no adv adv-to vs vt vi".split(" "),
);

/** A noun, adverb, pronoun or suffix and nothing else: one unclear tag is enough to pass. */
function neverInflects(entry: ReaderDictEntry): boolean {
  return entry.senses.every((sense) =>
    sense.partOfSpeech?.every((tag) => UNINFLECTED_TAGS.has(tag)),
  );
}

/** The cry 「ほう、そうか」 where ほう stands as one, and else what the dictionary has for `word`. */
function entriesMeantHere(
  word: string,
  entries: ReaderDictEntry[],
  before: string,
  after: string,
): ReaderDictEntry[] {
  if (!isCry(word, before, after)) return entries;
  return entries.filter(({ senses }) =>
    senses.some((sense) => sense.partOfSpeech?.includes("int")),
  );
}

/**
 * The entries a drag may answer for a candidate. It refuses one thing, an inflection of
 * what never inflects: 球界 is no reading of きゅうかく. The tap's stricter question loses
 * words here whose tags do not say that they inflect, 酷すぎる and って言う.
 * `before` and `onPage`, the text from the candidate on, are for 今日は and ことに.
 */
function entriesADragMayAnswer(
  candidate: TapCandidate,
  entries: ReaderDictEntry[],
  before: string,
  onPage: string,
): ReaderDictEntry[] {
  const { word } = candidate;
  const after = onPage.slice(word.length);
  if (isSeveralWordsHere(word, before, after) || isNameAndKun(before, word)) return [];
  return entriesMeantHere(word, entries, before, after).filter(
    (entry) =>
      (!isOnlyShort(word) && !neverInflects(entry)) || entryAdmitsTapInflection(candidate, entry),
  );
}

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

function asWordLookupResult(result: LookupResult): LookupResult {
  return { ...result, lookupKind: "word" };
}

function asNameLookupResult(result: LookupResult): LookupResult {
  return { ...result, lookupKind: "name" };
}

/** `result` with the person first that the text speaks of again and again, or null. */
async function withPersonFirst(
  result: LookupResult | undefined,
  textNear: TextNear | undefined,
  dictDb: ReaderSqlDb,
): Promise<LookupResult | null> {
  const names = result?.nameMatches ?? [];
  const person = textNear && (await personInText(names, textNear, dictDb));
  if (!result || !person) return null;
  const others = names.filter((name) => name !== person);
  return { ...result, nameMatches: [{ ...person, isInText: true }, ...others] };
}

function asNoPlace(result: LookupResult): LookupResult {
  return {
    ...result,
    nameMatches: result.nameMatches?.map((name) => ({ ...name, isPlace: false })),
  };
}

/** `result` with the commonest name of people before that of a place, if they are called otherwise: 西宮さん is にしみや. */
function asPersonBeforeTitle(result: LookupResult, behind: string): LookupResult {
  if (!isPersonBefore(behind) || placeOverWord(result.matchedText, behind)) return result;
  const [place, ...others] = result.nameMatches ?? [];
  if (!place?.isPlace) return result;
  const person = others.reduce((a, b) => ((b.freq ?? 0) > (a.freq ?? 0) ? b : a), place);
  if (!isOtherwiseAPerson(person.freq ?? 0, place.freq ?? 0)) return result;
  const rest = [place, ...others].filter((name) => name !== person);
  return asNoPlace({ ...result, nameMatches: [person, ...rest] });
}

function normalizeDigitsToKanji(text: string): string {
  return text.replace(/[0-9\uff10-\uff19]/g, (ch) => DIGIT_TO_KANJI[ch] ?? ch);
}

/**
 * 20歳 as ２０歳, which is how the dictionary spells a number of two digits. Nothing where
 * it is the end of a longer number, 10年 in 2010年, or an ordinal, 10代 in 第10代.
 */
function inDictionaryDigits(span: string, before: string): string | null {
  if (!/^[1-9][0-9][^0-9]/.test(span) || /(第|[0-9０-９][.,．，]?)$/.test(before)) return null;
  return span.replace(/[0-9]/g, (digit) => String.fromCharCode(digit.charCodeAt(0) + 0xfee0));
}

// The kanji, never the kana: との is how 十幅 is read, and matching on the reading
// paid 殿 the counter bonus and answered it for 彼との約束.
function isCounterSurfaceMatch(entry: ReaderDictEntry, hint: CounterHint): boolean {
  return entry.kanji.some((kanji) => hint.countedForms.has(kanji.text));
}

function isCounterEntry(entry: ReaderDictEntry): boolean {
  return entry.senses.some((sense) => sense.partOfSpeech?.includes("ctr"));
}

function isFirstACounter({ senses }: ReaderDictEntry): boolean {
  return senses[0]?.partOfSpeech?.includes("ctr") ?? false;
}

function entryMatchesSearchSurface(entry: ReaderDictEntry, surface: string): boolean {
  const hiraganaSurface = inHiragana(surface);
  return (
    entry.kanji.some((kanji) => kanji.text === surface) ||
    entry.kana.some((kana) => kana.text === surface || kana.text === hiraganaSurface)
  );
}

function hasExactEntrySurface(entry: ReaderDictEntry, matchedText: string): boolean {
  return (
    entry.kanji.some((kanji) => kanji.text === matchedText) ||
    entry.kana.some((kana) => kana.text === matchedText)
  );
}

function isHeadwordEntrySurface(entry: ReaderDictEntry, matchedText: string): boolean {
  return entry.kanji[0]?.text === matchedText || entry.kana[0]?.text === matchedText;
}

/**
 * Whether the page writes a count that the dictionary spells with digits, as it does the
 * hour and minutes: ２時 for にじ. にぶん and ふたとき won as the headwords of 二分 and 二時.
 * In kanji only 時: 四分 is a quarter as well. Common entries get nothing, or 1分 goes back
 * to いちぶ, which is common and spelled １分 too. 3分 in 3分の1 is a fraction.
 */
function isClockCount(entry: ReaderDictEntry, { matchedText, after }: EntrySortContext): boolean {
  const isHour = matchedText.endsWith("時");
  if (!isHour && (entry.common || !/[0-9０-９]/.test(matchedText))) return false;
  if (matchedText.endsWith("分") && after[0] === "の" && NUMERAL.test(after[1] ?? "")) return false;
  const written = normalizeDigitsToKanji(matchedText);
  return entry.kanji.some(
    ({ text }) => /^[０-９]+[^０-９]/.test(text) && normalizeDigitsToKanji(text) === written,
  );
}

/**
 * No JLPT term in the score; `sortByScoreAndUse` asks it only between equals. A level says how hard a word is to learn, not which word the
 * sentence means, and paying 80 - level * 10 made the rarer reading win: 自ら
 * opened おのずから (N1) over みずから (N5), 止まらず gave とどまる (N2) over
 * とまる (N5). What is left is evidence about the text — commonness, whether
 * the spelling is the entry's headword, whether it matches exactly, counters,
 * and for a surface in kana whether the word is written so.
 */
function scoreEntryForMatchedSurface(entry: ReaderDictEntry, context: EntrySortContext): number {
  let score = 0;
  if (entry.common) score += 120;
  if (hasExactEntrySurface(entry, context.matchedText)) score += 120;
  // JMdict lists an entry's spellings most-prevalent first, so a surface that is
  // an entry's headword spelling is better evidence than the same surface listed
  // as someone else's variant: 自ら is the headword of みずから but only a second
  // spelling of 自ずから/おのずから.
  if (isHeadwordEntrySurface(entry, context.matchedText)) score += 60;
  if (isClockCount(entry, context)) score += 200;
  // ワン is spelled １ alone, and いち 一 first. But １ on a page is いち.
  if (context.matchedText === "１" && entry.kanji[0]?.text === "一") score += 100;
  // いつ is 何時 only as a rare spelling. The furigana has なんじ as well.
  const isHour =
    context.matchedText === "何時" ||
    (context.matchedText === "何時から" && beginsWithHourAndParticle("何時から" + context.after));
  if (isHour && entry.kana[0]?.text.startsWith("なんじ")) score += 10;
  if (entry.kana[0]?.text === USUAL_READING.get(context.matchedText)) score += 10;
  if (hasKana(context.matchedText) && !hasKanji(context.matchedText)) {
    score += scoreKanaSpelling(entry);
    // It is not marked as such, but each of 239 ほう in Tatoeba is 方, and none 報, 法 or 砲.
    if (context.matchedText === "ほう" && entry.kanji[0]?.text === "方") score += 10;
    // もの in kana is 物, as 2,411 times in Tatoeba's index, or else 者.
    const isReason = isReasonMono(context.matchedText, context.before ?? "", context.after);
    if (context.matchedText === "もの" && !isReason && entry.kanji[0]?.text === "物") score += 100;
  }

  // With no number ほん is first 本 a book, though it counts too, and so are 通り and 振り, unless that is all they do.
  // One kana, て of 持つて, is seldom 手.
  const mayBeNoCount =
    context.word.length > 1 &&
    !(hasKanji(context.matchedText) && [...context.matchedText].some(isOfNumber));
  const isFirstCounter = hasKanji(context.matchedText) ? isOnlyCounter : isFirstACounter;
  const isCounter =
    mayBeNoCount && !context.counterHint ? isFirstCounter(entry) : isCounterEntry(entry);
  if (isCounter) {
    score -= 240;
    if (context.counterHint && isCounterSurfaceMatch(entry, context.counterHint)) {
      score += 520;
    }
  } else if (context.counterHint) {
    score -= 20;
  }

  return score;
}

/**
 * する right behind a noun, in げんしょう|しつつ and a drag over げんしょう of げんしょうした. Its forms are named, as many
 * words begin like them: 仕事 in きのうしごと, 試験 in らいしゅうしけん. できた is left out for きのうできたパン.
 */
const SURU_BEHIND = new RegExp(
  "^(?:し(?:た(?!が[っい])|て|な[いかがくけさ]|ま[すしせく]|よう|ろ(?![いくかをのは])|ちゃ|と[くい]|つつ|はじめ|始め|つづけ|続け|" +
    "すぎ|過ぎ|やす|にく|そう|か[けね])|する(?!ど)|すれば|すべ[きくし]|さ[せれ]|せ(?:[ずぬよね]|ざる))",
);

function sortEntriesForMatchedSurface(
  entries: ReaderDictEntry[],
  matchedText: string,
  after: string,
  counterHint?: CounterHint | null,
  /** The dictionary form that was looked up, where `matchedText` is inflected. */
  word = matchedText,
  before = "",
): ReaderDictEntry[] {
  if (entries.length <= 1) return entries;
  const context: EntrySortContext = { matchedText, word, before, after, counterHint };
  const sorted = sortByScoreAndUse(
    entries,
    word,
    (entry) => scoreEntryForMatchedSurface(entry, context),
    word !== matchedText || SURU_BEHIND.test(after),
    isOfNumber(before.slice(-1)),
  );
  if (!hasKanji(matchedText)) return meantFirst(sorted, word, before, after);
  const asSuffix =
    readingBehindNoun(matchedText, () => before, after) ??
    readingOfHou(matchedText, before, after) ??
    placeOverWord(matchedText, after);
  const asCount = countInPlace(matchedText, before, after);
  const suffix =
    (asSuffix && sorted.find(({ kana }) => kana[0]?.text === asSuffix)) ||
    (asCount && sorted.find(({ kana }) => kana.some(({ text }) => text === asCount))) ||
    readSoInPlace(sorted, matchedText, before, after);
  return suffix ? [suffix, ...sorted.filter((entry) => entry !== suffix)] : sorted;
}

/** Whether the entry, spelled with the one kanji `first`, has `reading` for it. */
function readsKanjiSo({ kanji, kana }: ReaderDictEntry, first: string, reading: string): boolean {
  const spelled = kanji.find(({ text }) => text[0] === first && !isKanjiChar(text[1]));
  return !!spelled && kana[0]?.text === reading + spelled.text.slice(1);
}

/** The entry that `readingInPlace` has for the word, as on a page. */
function readSoInPlace(
  entries: ReaderDictEntry[],
  word: string,
  before: string,
  behind: string,
): ReaderDictEntry | undefined {
  const reading = readingInPlace(word, before, behind);
  return reading ? entries.find((entry) => readsKanjiSo(entry, word[0], reading)) : undefined;
}

function scoreSingleKanjiEntryForTap(
  entry: ReaderDictEntry,
  literal: string,
  kanjiRecord: NonNullable<KanjiReadingRecord>,
  context: "before_kana" | "before_kanji",
): number {
  const score = 0;
  if (!entry.kanji.some((kanji) => kanji.text === literal)) return score;

  const kanjiByLiteral = new Map([[literal, kanjiRecord]]);
  let bestPatternScore = Number.NEGATIVE_INFINITY;

  for (const kana of entry.kana) {
    const pattern = classifyReaderReadingPattern({
      kanjiForm: literal,
      kanaForm: kana.text,
      kanjiByLiteral,
    });
    let patternScore = 0;
    if (context === "before_kana") {
      if (pattern === "mostly_kunyomi") patternScore += 180;
      else if (pattern === "mostly_onyomi") patternScore -= 120;
    } else {
      if (pattern === "mostly_onyomi") patternScore += 180;
      else if (pattern === "mostly_kunyomi") patternScore -= 120;
    }
    if (pattern === "mixed_on_kun") patternScore += 20;
    else if (pattern === "irregular") patternScore -= 40;
    if (kana.text.length >= 3) patternScore += 20;
    bestPatternScore = Math.max(bestPatternScore, patternScore);
  }

  return Number.isFinite(bestPatternScore) ? bestPatternScore : score;
}

async function maybeSortSingleKanjiTapEntries(params: {
  dictDb: ReaderSqlDb;
  text: string;
  start: number;
  matchedText: string;
  entries: ReaderDictEntry[];
  kanjiCache: Map<string, KanjiReadingRecord>;
}): Promise<ReaderDictEntry[]> {
  const { dictDb, text, start, matchedText, entries, kanjiCache } = params;
  if (entries.length <= 1) return entries;
  const chars = [...matchedText];
  if (chars.length !== 1 || !isKanjiChar(chars[0])) return entries;
  const nextChar = text[start + matchedText.length];
  const isSuffixPlace = isKanjiChar(nextChar) && isBehindNoun(text.slice(0, start));
  const context = isKanaChar(nextChar) ? "before_kana" : isSuffixPlace ? "before_kanji" : null;
  if (!context) return entries;

  const literal = chars[0];
  if (!kanjiCache.has(literal)) {
    kanjiCache.set(literal, await getKanjiAsync(dictDb, literal));
  }
  const kanjiRecord = kanjiCache.get(literal);
  if (!kanjiRecord) return entries;

  // The reading pattern is a TIEBREAK, not a verdict: commonness, exact surface,
  // headword spelling and the counter penalty count as well.
  const after = text.slice(start + matchedText.length);
  const sortContext: EntrySortContext = { matchedText, word: matchedText, after };
  const score = (entry: ReaderDictEntry) =>
    scoreEntryForMatchedSurface(entry, sortContext) +
    scoreSingleKanjiEntryForTap(entry, literal, kanjiRecord, context);

  return [...entries].sort((a, b) => score(b) - score(a));
}

/** Mostly in kanji or katakana: し for 氏 in ブラウン氏は, but まと for 的 in この的を. */
const ENDS_A_NOUN = /[\u30a0-\u30ff\u3005\u4e00-\u9fff\u3400-\u4dbf]$/;

/** Not a number. A kanji alone behind a noun is mostly a suffix, 戦 in ブラジル戦先発. */
const isBehindNoun = (before: string) => ENDS_A_NOUN.test(before) && !isOfNumber(before.slice(-1));

/** A suffix needs a noun in front of it, and a counter a number: 歳 is さい in 5歳, but とし in いい歳. */
function standsAfter(entry: ReaderDictEntry, before: string): boolean {
  if (isSuffix(entry)) return ENDS_A_NOUN.test(before);
  return !isOnlyCounter(entry) || NUMERAL.test(before.slice(-1));
}

const isTagged = ({ senses }: ReaderDictEntry, tag: RegExp) =>
  senses.some(({ partOfSpeech }) => partOfSpeech?.some((own) => tag.test(own)));
const COUNTER_TAG = /^ctr$/;
const SUFFIX_TAG = /^(n-)?suf$/;

/** What a kanji can be behind a number and in no word with what follows. */
interface CountedKanji {
  kanji: string;
  common: ReaderDictEntry[];
  suffixes: ReaderDictEntry[];
  /** The kanji's own words that are read on: 条 is じょう, and only a rare spelling of すじ, 筋. */
  readOn: ReaderDictEntry[];
  isReadOn: (entry: ReaderDictEntry) => boolean;
  /** The usual word where it is a suffix as well, まえ in 二年前死んだ. */
  usualSuffix: ReaderDictEntry | null;
}

/** A counter, and else what is read on: 杯 はい, 字 じ and 島 とう. */
function wordBehindNumber(word: CountedKanji): ReaderDictEntry | null {
  const { kanji, common, suffixes, readOn, isReadOn, usualSuffix } = word;
  // 100元 is げん and 20種 しゅ, but their counters are もと, of plants, and くさ.
  const isCounter = (entry: ReaderDictEntry) =>
    !/[元種]/.test(kanji) && isTagged(entry, COUNTER_TAG);
  const counters = common.filter(isCounter);
  return (
    counters.find(isReadOn) ??
    counters[0] ??
    usualSuffix ??
    suffixes.find(isReadOn) ??
    common.find(isReadOn) ??
    readOn.find(isCounter) ??
    readOn[0] ??
    suffixes[0] ??
    common[0] ??
    null
  );
}

/**
 * The affix that a kanji is before another kanji and in no word with it, by the dictionary's tags: behind a
 * number a counter, behind a noun the usual word if it is a suffix as well, まえ in 二年前死んだ, and else a
 * prefix, 数 in 数羽飛ぶ. Of two prefixes it is the one read on, だい and not おお.
 */
function affixBeforeKanji(
  entries: ReaderDictEntry[],
  kanji: string,
  before: string,
  { readingsOn, readingsKun }: NonNullable<KanjiReadingRecord>,
): ReaderDictEntry | null {
  const onReadings = new Set(readingsOn.map((reading) => toHiragana(reading)));
  const isReadOn = ({ kana }: ReaderDictEntry) => onReadings.has(toHiragana(kana[0]?.text ?? ""));
  const common = entries.filter((entry) => isCommonWordFor(entry, kanji));
  const isBehindNumber = isOfNumber(before.slice(-1));
  if (!isBehindNumber && !isBehindNoun(before)) {
    const isPrefix = ({ senses }: ReaderDictEntry) =>
      /^(n-)?pref$/.test(senses[0]?.partOfSpeech?.[0] ?? "");
    const prefixes = common.filter(isPrefix);
    return prefixes.find(isReadOn) ?? prefixes[0] ?? null;
  }
  const suffixes = common.filter((entry) => isTagged(entry, SUFFIX_TAG));
  const usual = wordOfLoneKanji(entries, kanji, bareKunReadings(readingsKun));
  const isUsualSuffix = usual && suffixes.includes(usual) && !suffixes.some(isSuffix);
  const usualSuffix = isUsualSuffix ? usual : null;
  const readOn = entries.filter((entry) => entry.kanji[0]?.text === kanji && isReadOn(entry));
  if (!isBehindNumber) {
    // さま in 鈴木様到着, and あじ in チョコ味食べたい.
    const isMeant = usual && (kanji === "味" || (isSuffix(usual) && suffixes.includes(usual)));
    if (isMeant) return usual;
    // こう in 開成高 is a suffix too, though not a common one.
    const mayBeRare = readOn.some(
      (entry) => isTagged(entry, SUFFIX_TAG) && !common.includes(entry),
    );
    const isPlain = usualSuffix && !isTagged(usualSuffix, COUNTER_TAG) && !mayBeRare;
    return isPlain ? usualSuffix : null;
  }
  return wordBehindNumber({ kanji, common, suffixes, readOn, isReadOn, usualSuffix });
}

/** Whether a common verb or adjective begins with the first kanji of `text`, in a form of two to five characters. */
async function beginsInflected(
  text: string,
  lookupMany: (words: string[]) => Promise<Map<string, ReaderDictEntry[]>>,
): Promise<boolean> {
  const forms = [2, 3, 4, 5]
    .filter((length) => length <= text.length)
    .flatMap((length) => deinflect(text.slice(0, length)))
    // 近し in 接近しそう begins none.
    .filter((form) => !dependsOnPlace(form))
    .filter(({ reasons }) => reasons.length > 0 && !reasons.includes(SURU_NOUN_REASON));
  const found = await lookupMany([...new Set(forms.map(({ word }) => word))]);
  return forms.some((form) =>
    found.get(form.word)?.some((entry) => entry.common && entryAdmitsTapInflection(form, entry)),
  );
}

/** The word that a name begins with where one stands, 平 へい in 平次 and 木 き in 木下. 星一 is none in 星一つ. */
async function wordInName(
  entries: ReaderDictEntry[],
  kanji: string,
  after: string,
  dictDb: ReaderSqlDb,
  extDb: ReaderSqlDb,
): Promise<ReaderDictEntry | null> {
  const [run = ""] = /^[\u4e00-\u9fff\u3400-\u4dbf々]{1,3}/.exec(after) ?? [];
  const spans = [...run].map((_, i) => kanji + run.slice(0, i + 1));
  const names = await namesSpelledAs(extDb, spans);
  const lookupMany = (words: string[]) => lookupExactJapaneseMany(dictDb, words);
  const cuts = new Map<string, boolean>();
  for (const name of names) {
    const [word] = entries
      .filter(
        ({ kana: [first] }) =>
          first && first.text !== name.kana && name.kana.startsWith(first.text),
      )
      .sort((a, b) => b.kana[0].text.length - a.kana[0].text.length);
    if (!word) continue;
    if (!cuts.has(name.kanji)) {
      const behind = after.slice(name.kanji.length - 2);
      const isCut =
        (await spanCutsAWord(kanji + after, 0, name.kanji.length, lookupMany)) ||
        (await beginsInflected(behind, lookupMany));
      cuts.set(name.kanji, isCut);
    }
    if (!cuts.get(name.kanji)) return word;
  }
  return null;
}

/** What stands in front of a kanji alone, by the dictionary. */
async function frontOnPage(written: string, kanji: string, dictDb: ReaderSqlDb): Promise<Front> {
  // 會議 in 會議中 is 会議, as on a page.
  const before = inNewForms(written);
  const words = await lookupExactJapaneseMany(dictDb, wordsAskedInFront(before, kanji));
  const kindOf = (word: string) => {
    const spelledSo = words.get(word) ?? [];
    return spelledSo.length > 0 ? kindOfFront(spelledSo) : null;
  };
  return frontOfKanji(before, kanji, kindOf);
}

/** The entry that a kanji is as the suffix of `front`, ちゅう for 中 in 会議中に. The page asks `readingAsSuffix` too. */
function suffixBehindFront(
  before: string,
  kanji: string,
  front: Front,
  entries: ReaderDictEntry[],
  suffix: ReaderDictEntry | null,
): ReaderDictEntry | null {
  const own = suffix?.kana[0]?.text;
  const reading = readingAsSuffix(before, kanji, front, own);
  if (!reading || reading === own) return reading ? suffix : null;
  return entries.find(({ kana }) => kana[0]?.text === reading) ?? null;
}

/** Whether a span is an expression that begins with the suffix of the word in front, 中の人 in 江戸中の人. */
async function beginsWithSuffix(
  text: string,
  start: number,
  span: string,
  dictDb: ReaderSqlDb,
  lookupOnce: LookupWord,
): Promise<boolean> {
  const before = text.slice(0, start);
  if (!mayBeSuffixAndMore(span, text.slice(start + span.length)) || !ENDS_A_NOUN.test(before))
    return false;
  const [entries, record] = [await lookupOnce(span[0]), await getKanjiAsync(dictDb, span[0])];
  const suffix = record && suffixOfKanji(entries, span[0], record);
  if (!suffix) return false;
  const front = await frontOnPage(before, span[0], dictDb);
  return suffixBehindFront(before, span[0], front, entries, suffix) !== null;
}

/**
 * The word that a kanji alone most likely is, before the rest: its suffix behind a noun, and else the usual one,
 * as the furigana has it, unless another kanji follows and it is an affix there or begins a name.
 */
async function usualWordOfLoneKanjiFirst(params: {
  dictDb: ReaderSqlDb;
  extDb: ReaderSqlDb | null | undefined;
  before: string;
  matchedText: string;
  after: string;
  entries: ReaderDictEntry[];
  kanjiCache?: Map<string, KanjiReadingRecord>;
}): Promise<ReaderDictEntry[]> {
  const { dictDb, extDb, matchedText, after, entries, kanjiCache } = params;
  if (entries.length <= 1 || [...matchedText].length !== 1 || !isKanjiChar(matchedText)) {
    return entries;
  }
  const record = kanjiCache?.get(matchedText) ?? (await getKanjiAsync(dictDb, matchedText));
  if (!record) return entries;
  kanjiCache?.set(matchedText, record);
  const kunReadings = bareKunReadings(record.readingsKun);
  const asCounter = counterBehindNumber(params.before, matchedText, after);
  const readSo = asCounter ? entries.filter(({ kana }) => kana[0]?.text === asCounter) : [];
  const counter = readSo.find((entry) => isTagged(entry, COUNTER_TAG)) ?? readSo[0];
  if (counter) return [counter, ...entries.filter((entry) => entry !== counter)];
  const asHou = readingOfHou(matchedText, params.before, after);
  const hou = asHou && entries.find(({ kana }) => kana[0]?.text === asHou);
  if (hou) return [hou, ...entries.filter((entry) => entry !== hou)];
  const isBeforeKanji = isKanjiChar(after[0]) && !NUMERAL.test(matchedText);
  const possible = suffixOfKanji(entries, matchedText, record);
  const front =
    possible || isBeforeKanji ? await frontOnPage(params.before, matchedText, dictDb) : null;
  const suffix = suffixBehindFront(params.before, matchedText, front, entries, possible);
  if (suffix) return [suffix, ...entries.filter((entry) => entry !== suffix)];
  const inPlace = readSoInPlace(entries, matchedText, params.before, after);
  if (inPlace) return [inPlace, ...entries.filter((entry) => entry !== inPlace)];
  // 何マイル and 数ブロック, as a counter in kanji.
  const isWhat = matchedText === "何" && !isBeforeKanji;
  const asNumber =
    (isWhat && (await readingOfWhatOnPage(params.before, after, dictDb))) ||
    (/[数數]/.test(matchedText) && numberBeforeCounter(matchedText, after));
  const number = asNumber && entries.find(({ kana }) => kana[0]?.text === asNumber);
  if (number) return [number, ...entries.filter((entry) => entry !== number)];
  // Behind 昨日 and 彼女 the next word begins, 君 in 昨日君言った, as behind nothing. But 実際上 is じょう, 今週中
  // ちゅう and 比較的小範囲 しょう.
  const standsAlone = front === "adverb" || front === "pronoun";
  const beginsNextWord = isBeforeKanji && standsAlone && !/[上中小]/.test(matchedText);
  const before = beginsNextWord ? "" : params.before;
  if (isBeforeKanji) {
    const readHere =
      matchedText === "何"
        ? await readingOfWhatOnPage(params.before, after, dictDb)
        : readingOfThis(matchedText, after);
    const rather =
      (readHere && entries.find(({ kana }) => kana[0]?.text === readHere)) ||
      affixBeforeKanji(entries, matchedText, before, record) ||
      (extDb &&
        !isBehindNoun(before) &&
        (await wordInName(entries, matchedText, after, dictDb, extDb)));
    if (rather) return [rather, ...entries.filter((entry) => entry !== rather)];
    // What is read on goes first there, by the pattern of its reading.
    if (isBehindNoun(before)) return entries;
  }
  const usual = wordOfLoneKanji(entries, matchedText, kunReadings);
  if (!usual?.common || !standsAfter(usual, before)) return entries;
  if (beginsNextWord) return [usual, ...entries.filter((entry) => entry !== usual)];
  const [top] = entries;
  // ども for 共 in バカ共は.
  if (isSuffix(top) && isCommonWordFor(top, matchedText) && standsAfter(top, before))
    return entries;
  // A rare word stays before a common one that is mostly spelled otherwise: 骸 is むくろ, not から.
  if (!top.common && !isCommonWordFor(usual, matchedText)) return entries;
  // Nothing tells two words apart that both own the kanji on one level: 綿 めん and わた.
  const isTie = [top, usual].every((entry) => ownsKanji(entry, matchedText));
  if (isTie && top.jlptLevel === usual.jlptLevel) return entries;
  return [usual, ...entries.filter((entry) => entry !== usual)];
}

/** `beginsInsideNumber`, but not for a word that is no count, 百貨店 in 4百貨店. */
async function cutsNumber(before: string, span: string, lookupOnce: LookupWord): Promise<boolean> {
  if (!beginsInsideNumber(before, span)) return false;
  const [, rest] = /^[十百千万億]+(.+)$/.exec(span) ?? [];
  return !rest || isOfNumber(rest[0]) || (await startsWithCounter(rest, lookupOnce));
}

/** Whether the count is the front of a longer one, as 二時 is of 二時間. */
function isFrontOfLongerCount(
  text: string,
  start: number,
  end: number,
  hints: ReadonlyMap<string, CounterHint>,
): boolean {
  if (!isOfNumber(text[start])) return false;
  for (let to = end + 1; to <= text.length; to++) {
    if (hints.has(text.slice(start, to))) return true;
  }
  return false;
}

function scoreCounterHint(result: LookupResult, hint: CounterHint | null | undefined): number {
  // Two kana are too little to tell a count by: くじ, nine o'clock, is in くじら.
  if (!hint || /^[ぁ-ヿ]{1,2}$/.test(result.matchedText)) return 0;
  return result.entries.some((entry) => isCounterSurfaceMatch(entry, hint)) ? 420 : 0;
}

// Everyday kana runs into these counts: おとうさんがつくった, このひとはこない, うちにしゅじんがいる.
const NOT_COUNTED_FROM_KANA = /(がつ|[^ま]わり|もじ)$|^(さんがい|ひとはこ|にしゅ|さんしゅ)$/;

async function buildCounterHintMap(
  surfaces: string[],
  extDb?: ReaderSqlDb | null,
): Promise<Map<string, CounterHint>> {
  const hints = new Map<string, CounterHint>();
  if (!extDb || typeof extDb.getAllAsync !== "function" || surfaces.length === 0) return hints;

  const normalizedSurfaces = [...new Set(surfaces.map(normalizeDigitsToKanji))];
  const hiraganaSurfaces = [...new Set(surfaces.map(inHiragana))];
  if (normalizedSurfaces.length === 0 || hiraganaSurfaces.length === 0) return hints;

  const placeholdersKanji = normalizedSurfaces.map(() => "?").join(",");
  const placeholdersReading = hiraganaSurfaces.map(() => "?").join(",");
  type CounterHintRow = { combined_kanji: string; reading: string };
  const rows = await extDb.getAllAsync<CounterHintRow>(
    `SELECT DISTINCT combined_kanji, reading
       FROM counter_readings
      WHERE combined_kanji IN (${placeholdersKanji})
         OR reading IN (${placeholdersReading})`,
    [...normalizedSurfaces, ...hiraganaSurfaces],
  );

  for (const surface of surfaces) {
    const normalized = normalizeDigitsToKanji(surface);
    const hiragana = inHiragana(surface);
    const written = rows.filter((row) => row.combined_kanji === normalized);
    const heard = NOT_COUNTED_FROM_KANA.test(hiragana)
      ? []
      : rows.filter((row) => row.reading === hiragana);
    const spelled = written.length > 0 ? written : heard;
    if (spelled.length === 0) continue;
    hints.set(surface, { countedForms: new Set(spelled.map((row) => row.combined_kanji)) });
  }

  return hints;
}

/** The most characters of a word that a tap looks for. */
const LONGEST_TAP = 15;
/** Few enough that the first word of a long drag does not wait for the rest. */
const PLACES_ASKED_AT_ONCE = 40;

/** What one tap has asked the dictionary, for a drag that asks a tap at every place. */
interface TapCaches {
  entries: ReturnType<typeof makeEntryCache>;
  kanji: Map<string, KanjiReadingRecord>;
  hints: Map<string, CounterHint | null>;
  readings: Map<string, SpanReadings>;
  boundaries: Map<string, ReturnType<typeof makeWordBoundaries>>;
}

/** What a span can be before the dictionary is asked. A number in digits goes between the two. */
interface SpanReadings {
  inflected: TapCandidate[];
  respelled: TapCandidate[];
}

function makeTapCaches(dictDb: ReaderSqlDb): TapCaches {
  return {
    entries: makeEntryCache(dictDb),
    kanji: new Map(),
    hints: new Map(),
    readings: new Map(),
    boundaries: new Map(),
  };
}

async function readingsOfSpan(
  span: string,
  dictDb: ReaderSqlDb,
  caches: TapCaches,
): Promise<SpanReadings> {
  const known = caches.readings.get(span);
  if (known) return known;
  const respelled: TapCandidate[] = particleVariants(span).map((word) => ({
    word,
    reasons: [],
    particleSwapped: true,
  }));
  // Its one kanji written as a reading instead: the same surface written another way and not an
  // inflection, so it has no reason and must not collect the bonus of inflected matches.
  // kanaSpellings owns the "exactly one kanji" test.
  const { literal } = kanaSpellings(span, []);
  if (literal) {
    if (!caches.kanji.has(literal)) {
      caches.kanji.set(literal, await getKanjiAsync(dictDb, literal));
    }
    const record = caches.kanji.get(literal);
    const readings = record ? [...record.readingsOn, ...record.readingsKun] : [];
    for (const word of record ? kanaSpellings(span, readings).spellings : []) {
      respelled.push({ word, reasons: [], spelledKanji: literal });
    }
  }
  const readingsOfIt = { inflected: deinflect(span), respelled };
  caches.readings.set(span, readingsOfIt);
  return readingsOfIt;
}

/** Asks at once for all that taps from `start` to `end` ask one after another. */
async function prefetchTaps(
  text: string,
  start: number,
  end: number,
  dictDb: ReaderSqlDb,
  extDb: ReaderSqlDb | null | undefined,
  caches: TapCaches,
): Promise<void> {
  const spans = new Set<string>();
  for (let from = Math.max(0, start - LONGEST_TAP + 1); from < Math.min(end, text.length); from++) {
    for (let length = 1; length <= LONGEST_TAP && from + length <= text.length; length++) {
      if (from + length > start) spans.add(text.slice(from, from + length));
    }
  }
  const words: string[] = [];
  for (const span of spans) {
    const { inflected, respelled } = await readingsOfSpan(span, dictDb, caches);
    for (const { word } of inflected) words.push(word);
    for (const { word } of respelled) words.push(word);
  }
  await counterHintsOf([...spans], extDb, caches.hints);
  await caches.entries.prefetch(words);
}

/** `buildCounterHintMap` for `surfaces` alone, which asks only for those not in `known`. */
async function counterHintsOf(
  surfaces: string[],
  extDb: ReaderSqlDb | null | undefined,
  known: TapCaches["hints"],
): Promise<Map<string, CounterHint>> {
  const missing = surfaces.filter((surface) => !known.has(surface));
  const found = await buildCounterHintMap(missing, extDb);
  for (const surface of missing) known.set(surface, found.get(surface) ?? null);
  const hints = new Map<string, CounterHint>();
  for (const surface of surfaces) {
    const hint = known.get(surface);
    if (hint) hints.set(surface, hint);
  }
  return hints;
}

function hasKana(text: string): boolean {
  for (const ch of text) {
    const c = ch.codePointAt(0)!;
    if ((c >= 0x3040 && c <= 0x309f) || (c >= 0x30a0 && c <= 0x30ff)) return true;
  }
  return false;
}

function hasKanji(text: string): boolean {
  for (const ch of text) {
    const c = ch.codePointAt(0)!;
    if (
      (c >= 0x4e00 && c <= 0x9fff) ||
      (c >= 0x3400 && c <= 0x4dbf) ||
      (c >= 0xf900 && c <= 0xfaff)
    ) {
      return true;
    }
  }
  return false;
}

function isKanaChar(ch?: string): boolean {
  if (!ch) return false;
  const c = ch.codePointAt(0)!;
  return (c >= 0x3040 && c <= 0x309f) || (c >= 0x30a0 && c <= 0x30ff);
}

/**
 * A span may not begin in hiragana and run on into katakana.
 *
 * The change of script is a word boundary the walk cannot otherwise see, so
 * その下にキリムが was read as にキ (二期) and にキリ (煮切り) — the particle
 * fused to the front of a loanword. Katakana into hiragana is left open,
 * because that is how ググる, サボる and ノックする are built, and the long
 * vowel mark and the iteration marks are not treated as katakana here: they
 * attach to kana of either script (ねー, そうねー). Nor is a vowel, a small kana
 * or ン that stands alone, as books write へエ, まア, ちょッと and あかン坊.
 * `next` is the two characters behind the span: は|イ is the front of はイエス and はイ・ビョンホン, not of はイ・・・.
 */
function startsInHiraganaAndReachesKatakana(substr: string, next = ""): boolean {
  if (!/^[ぁ-ゟ]/.test(substr)) return false;
  const run = /[ァ-ヺ]([ァ-ヺー]|・(?!・))/.exec(substr + next);
  return (!!run && run.index < substr.length) || /[カ-ヂツ-モヤユヨ-ヲヴ-ヺ]/.test(substr);
}

function isKanjiChar(ch?: string): boolean {
  if (!ch) return false;
  const c = ch.codePointAt(0)!;
  return (
    (c >= 0x4e00 && c <= 0x9fff) || (c >= 0x3400 && c <= 0x4dbf) || (c >= 0xf900 && c <= 0xfaff)
  );
}

/**
 * The winning name reading's share of everything observed for its spelling.
 *
 * The same measure the furigana pass uses, so a tap and the furigana over the
 * same word reach the same answer instead of one saying きょうこ while the
 * other says あんず. Only readings of the SAME spelling are pooled: the counts
 * are undercounts and mean nothing across spellings.
 */
function nameReadingDominance(result: LookupResult): { share: number; total: number } | null {
  const matches = result.nameMatches ?? [];
  const best = matches[0];
  if (!best) return null;
  let total = 0;
  for (const match of matches) {
    if (match.kanji === best.kanji) total += match.freq ?? 0;
  }
  if (total === 0) return null;
  return { share: (best.freq ?? 0) / total, total };
}

/**
 * The surface is this word spelled a way JMdict does not mark common — 杏子
 * for あんず, which is written 杏.
 */
function wordExactButRarelySpelled(result: LookupResult): boolean {
  for (const entry of result.entries) {
    if (!entry.common) continue;
    for (const kanji of entry.kanji) {
      if (isSpelling(kanji.text, result.matchedText)) return !kanji.common;
    }
  }
  return false;
}

function topWordExactSurfaceMatch(result: LookupResult): boolean {
  return result.entries.some(
    (entry) =>
      entry.kanji.some((k) => isSpelling(k.text, result.matchedText)) ||
      entry.kana.some((k) => k.text === result.matchedText),
  );
}

/** 沢山 is how the dictionary spells 澤山. */
const isSpelling = (listed: string, onPage: string) =>
  listed === onPage || listed === wordInNewForms(onPage);

/**
 * The surface is how a name is WRITTEN, not merely how one is read. ためだった
 * holds the reading of 為田 and したから holds 多可良's, and a kana run that
 * spells out a name — ひろし, たけし — is a spelling in its own right.
 */
function nameSpellingIsSurface(result: LookupResult): boolean {
  return (
    result.nameMatches?.some((name) =>
      name.kanji ? name.kanji === result.matchedText : name.kana === result.matchedText,
    ) ?? false
  );
}

function topNameExactSurfaceMatch(result: LookupResult): boolean {
  return (
    result.nameMatches?.some(
      (name) => name.kanji === result.matchedText || name.kana === result.matchedText,
    ) ?? false
  );
}

function hasExactKanjiSurfaceMatch(result: LookupResult, sourceText: string): boolean {
  return result.entries.some((entry) => entry.kanji.some((k) => k.text === sourceText));
}

function hasExactKanaSurfaceMatch(result: LookupResult, sourceText: string): boolean {
  return result.entries.some((entry) => entry.kana.some((k) => k.text === sourceText));
}

function tapCandidateStartsAtKanaToKanjiBoundary(text: string, start: number): boolean {
  if (start <= 0 || start >= text.length) return false;
  return isKanaChar(text[start - 1]) && isKanjiChar(text[start]);
}

function tapCandidateStartsAtKanaRunStart(text: string, start: number): boolean {
  if (!isKanaChar(text[start])) return false;
  return start === 0 || !isKanaChar(text[start - 1]);
}

function tapCandidateStartsMidKanaRun(text: string, start: number): boolean {
  if (!isKanaChar(text[start])) return false;
  return start > 0 && isKanaChar(text[start - 1]);
}

function tapCandidateStartsMidKanjiRun(text: string, start: number): boolean {
  if (!isKanjiChar(text[start])) return false;
  return start > 0 && isKanjiChar(text[start - 1]);
}

function tapCandidateEndsMidKanjiRun(text: string, start: number, matchedText: string): boolean {
  const end = start + matchedText.length - 1;
  if (end < 0 || end >= text.length) return false;
  if (!isKanjiChar(text[end])) return false;
  return end < text.length - 1 && isKanjiChar(text[end + 1]);
}

function tapCandidateEndsBeforeKanaContinuation(
  text: string,
  start: number,
  matchedText: string,
): boolean {
  const chars = [...matchedText];
  if (chars.length !== 1) return false;
  if (!isKanjiChar(chars[0])) return false;
  const end = start + matchedText.length - 1;
  return end < text.length - 1 && isKanaChar(text[end + 1]);
}

function tapCandidateEndsMidKanaRun(text: string, start: number, matchedText: string): boolean {
  const chars = [...matchedText];
  if (chars.length === 0 || !chars.every((ch) => isKanaChar(ch))) return false;
  const end = start + matchedText.length - 1;
  return end < text.length - 1 && isKanaChar(text[end + 1]);
}

function hasExactSurfaceMatch(result: LookupResult): boolean {
  return (
    hasExactKanjiSurfaceMatch(result, result.matchedText) ||
    hasExactKanaSurfaceMatch(result, result.matchedText)
  );
}

function strictlyContainsCandidate(
  outerStart: number,
  outerMatchedText: string,
  innerStart: number,
  innerMatchedText: string,
): boolean {
  const outerEnd = outerStart + outerMatchedText.length;
  const innerEnd = innerStart + innerMatchedText.length;
  return outerStart <= innerStart && outerEnd >= innerEnd && outerMatchedText !== innerMatchedText;
}

function shouldPreferContainingExactCandidate(
  outerResult: LookupResult,
  outerStart: number,
  innerResult: LookupResult,
  innerStart: number,
): boolean {
  if (!hasExactSurfaceMatch(outerResult) || !hasExactSurfaceMatch(innerResult)) return false;
  if (
    !strictlyContainsCandidate(
      outerStart,
      outerResult.matchedText,
      innerStart,
      innerResult.matchedText,
    )
  ) {
    return false;
  }

  // Kana-only run extensions remain ambiguous overlap cases and should
  // still be handled by the structural scorer rather than auto-winning.
  return hasKanji(outerResult.matchedText);
}

function shouldPreferLongerDeinflectedOkurigana(
  longerResult: LookupResult,
  longerStart: number,
  shorterResult: LookupResult,
  shorterStart: number,
): boolean {
  if (longerStart !== shorterStart) return false;
  if (longerResult.deinflectReasons.length === 0) return false;
  if ([...shorterResult.matchedText].length !== 1) return false;
  if (!hasExactSurfaceMatch(shorterResult)) return false;
  if (!isKanjiChar(shorterResult.matchedText[0])) return false;
  if (
    !strictlyContainsCandidate(
      longerStart,
      longerResult.matchedText,
      shorterStart,
      shorterResult.matchedText,
    )
  ) {
    return false;
  }
  const rest = [...longerResult.matchedText].slice(1);
  return rest.some((ch) => isKanaChar(ch));
}

function shouldPreferLongerKanaDeinflection(
  text: string,
  longerResult: LookupResult,
  longerStart: number,
  shorterResult: LookupResult,
  shorterStart: number,
): boolean {
  if (longerStart !== shorterStart) return false;
  if (longerResult.deinflectReasons.length === 0) return false;
  if (!hasExactSurfaceMatch(shorterResult)) return false;
  if (!hasKana(shorterResult.matchedText) || hasKanji(shorterResult.matchedText)) return false;
  if (
    !strictlyContainsCandidate(
      longerStart,
      longerResult.matchedText,
      shorterStart,
      shorterResult.matchedText,
    )
  ) {
    return false;
  }
  return tapCandidateEndsMidKanaRun(text, shorterStart, shorterResult.matchedText);
}

const NEGATIVE_SCOPE_PARTICLE_TAILS = ["なかった"] as const;
const MAX_NEGATIVE_SCOPE_PARTICLE_LENGTH = 4;

function isNegativeScopeParticleEntry(entry: ReaderDictEntry): boolean {
  return entry.senses.some(
    (sense) => sense.partOfSpeech.includes("prt") && (sense.info ?? "").includes("neg."),
  );
}

async function lookupNegativeScopeParticleAtTap(
  text: string,
  tapOffset: number,
  dictDb: ReaderSqlDb,
): Promise<LookupResult | null> {
  const minStart = Math.max(0, tapOffset - MAX_NEGATIVE_SCOPE_PARTICLE_LENGTH);
  for (let start = minStart; start <= tapOffset; start++) {
    for (
      let length = Math.min(MAX_NEGATIVE_SCOPE_PARTICLE_LENGTH, text.length - start);
      length >= 1;
      length--
    ) {
      const matchedText = text.slice(start, start + length);
      const tail = text.slice(start + length);
      const matchingTail = NEGATIVE_SCOPE_PARTICLE_TAILS.find((candidate) =>
        tail.startsWith(candidate),
      );
      if (!matchingTail) continue;
      if (runsAcrossWords(text, start, start + length)) continue;
      if (tapOffset >= start + length + matchingTail.length) continue;

      const entries = (await lookupExactJapanese(dictDb, matchedText)).filter(
        isNegativeScopeParticleEntry,
      );
      if (entries.length === 0) continue;

      return {
        matchedText,
        entries,
        deinflectReasons: [],
        matchStart: start,
      };
    }
  }
  return null;
}

/** The entries for `word`, see `withoutWordAndParticle`. */
async function lookupWord(dictDb: ReaderSqlDb, word: string): Promise<ReaderDictEntry[]> {
  const entries = await lookupExactJapanese(dictDb, word);
  if (entries.length === 0) return entries;
  const found = await lookupExactJapaneseMany(dictDb, wordsInFront(word));
  return withoutWordAndParticle(word, entries, (inFront) => found.get(inFront) ?? []);
}

/**
 * Scores a candidate span on its own merits and the text around it, never on
 * where inside it the reader happened to touch. Candidate generation already
 * tries every window containing the tap, so if the score also read the tap the
 * same span could win from one character and lose from the next — which is the
 * disagreement `yarn check:tap-consistency` measures.
 */
/**
 * One tap, one lookup per word. The walk asks for the same word from many
 * overlapping substrings, and the kana spellings multiply that again.
 */
function makeEntryCache(dictDb: ReaderSqlDb) {
  const entryCache = new Map<string, ReaderDictEntry[]>();
  const lookupOnce = async (word: string): Promise<ReaderDictEntry[]> => {
    const cached = entryCache.get(word);
    if (cached) return cached;
    const found = await lookupWord(dictDb, word);
    entryCache.set(word, found);
    return found;
  };
  /** Fill the cache for a whole length's candidates in one round trip. */
  const prefetch = async (words: string[]): Promise<void> => {
    const missing = [...new Set(words)].filter((word) => !entryCache.has(word));
    if (missing.length === 0) return;
    const found = await lookupExactJapaneseMany(dictDb, [
      ...missing,
      ...missing.flatMap(wordsInFront),
    ]);
    const entriesOf = (word: string) => found.get(word) ?? [];
    for (const word of missing) {
      entryCache.set(word, withoutWordAndParticle(word, entriesOf(word), entriesOf));
    }
  };
  return { lookupOnce, prefetch };
}

type LookupWord = (word: string) => Promise<ReaderDictEntry[]>;

/** Whether what looks like a form of a short spelling ends a noun: 宗教って is no form of 教る. */
async function isEndOfNoun(
  candidate: Pick<TapCandidate, "word" | "reasons">,
  before: string,
  onPage: string,
  lookupOnce: LookupWord,
): Promise<boolean> {
  if (isNounInstead(candidate, before, onPage)) return true;
  for (const noun of nounsEndingIn(candidate.word, before, onPage)) {
    if ((await lookupOnce(noun)).length > 0) return true;
  }
  return false;
}

/** Whether 指示す, a rare spelling of さししめす, is rather the common noun 指示 with する. */
async function isNounWithSuru(
  verb: string,
  onPage: string,
  lookupOnce: LookupWord,
): Promise<boolean> {
  const noun = nounBeforeSuru(verb, onPage);
  if (!noun) return false;
  const verbs = await lookupOnce(verb);
  return verbs.length > 0 && isRatherNoun(verb, verbs, noun, await lookupOnce(noun));
}

/** Whether とる is 取る behind a noun whose end looks like a verb: 値上げ|とった and 唐揚げ|とって, but 毎日食べとる. */
async function isNounBeforeToru(
  before: string,
  onPage: string,
  lookupOnce: LookupWord,
): Promise<boolean> {
  for (const noun of nounsBeforeToru(before, onPage)) {
    if ((await lookupOnce(noun)).length > 0) return true;
  }
  return false;
}

async function withoutNouns(
  candidates: TapCandidate[],
  before: string,
  onPage: string,
  lookupOnce: LookupWord,
): Promise<TapCandidate[]> {
  const kept: TapCandidate[] = [];
  for (const candidate of candidates) {
    if (isNoFormHere(candidate, candidates[0].word, before, onPage)) continue;
    if (
      candidate.reasons[0] === TE_ORU_REASON &&
      (await isNounBeforeToru(before, onPage, lookupOnce))
    )
      continue;
    if (await isNounWithSuru(candidate.word, onPage, lookupOnce)) continue;
    const isShort = fullSpelling(candidate.word) !== null;
    if (isShort && (await isEndOfNoun(candidate, before, onPage, lookupOnce))) continue;
    kept.push(candidate);
  }
  return kept;
}

/**
 * `deinflect` finds 行う at 行った before 行く, see `commonerFirst`. 話している is the common verb 話す, and
 * not 話 with する, which 話 is not listed with. こうしている stays 斯う, as 抗す is rare.
 */
async function inOrderOfUse(
  candidates: TapCandidate[],
  lookupOnce: LookupWord,
): Promise<TapCandidate[]> {
  const usage = new Map<TapCandidate, Usage>();
  const commonVerbs = new Set<TapCandidate>();
  const nounsWithSuru = new Set<TapCandidate>();
  for (const candidate of candidates) {
    if (candidate.reasons.length === 0) continue;
    const { word } = candidate;
    const entries = await lookupOnce(word);
    const viaSuru = candidate.reasons.includes(SURU_NOUN_REASON);
    // 落ちたりもしている is も and している and not 燃やす, and もうしている is もう and not 申す.
    const isNoNoun = isParticle(word, entries) || (!hasKanji(word) && entries.some(isAdverbInKana));
    if (viaSuru && !isNoNoun && !entries.some(entryTakesSuru)) nounsWithSuru.add(candidate);
    const verbs = entries.filter(
      (entry) => usageOfForm(entry, word) && entryAdmitsTapInflection(candidate, entry),
    );
    const [likeliest] = sortByScoreAndUse(verbs, word, () => 0);
    const used = likeliest && usageOfForm(likeliest, word);
    if (used) usage.set(candidate, used);
    if (used && likeliest.common && !viaSuru) commonVerbs.add(candidate);
  }
  const listed = new Set(usage.keys());
  if (candidates.some(({ word }) => fullSpelling(word))) {
    for (const candidate of candidates) {
      // Not しらない, 知らない, for 始らない with its kanji in kana.
      if (candidate.reasons.length > 0 || candidate.spelledKanji) continue;
      if ((await lookupOnce(candidate.word)).length > 0) listed.add(candidate);
    }
  }
  const kept = withoutImpossibleForms(
    candidates.filter((candidate) => commonVerbs.has(candidate) || nounsWithSuru.has(candidate)),
    (candidate) => ({
      takesEnding: commonVerbs.has(candidate),
      inflects: false,
      steps: candidate.reasons.length,
      guessed: candidateIsGuess(candidate),
    }),
  );
  return commonerFirst(
    withoutShortRivals(candidates, (candidate) => listed.has(candidate)).filter(
      (candidate) => !nounsWithSuru.has(candidate) || kept.includes(candidate),
    ),
    (candidate) => usage.get(candidate) ?? null,
  );
}

/** The verb that `readingInPlace` has for the form `written`, 通う for 通った. None where a noun is read so, 雨降り. */
async function verbReadSo(
  candidates: TapCandidate[],
  written: string,
  before: string,
  behind: string,
  lookupOnce: LookupWord,
): Promise<TapCandidate | null> {
  const reading = readingInPlace(written, before, behind);
  const isSo = (entry: ReaderDictEntry) => readsKanjiSo(entry, written[0], reading!);
  if (!reading || (await lookupOnce(written)).some(isSo)) return null;
  for (const candidate of candidates) {
    if (candidate.reasons.length === 0) continue;
    const entries = await lookupOnce(candidate.word);
    if (entries.some((entry) => entryAdmitsTapInflection(candidate, entry) && isSo(entry)))
      return candidate;
  }
  return null;
}

/** The candidates of a span as they are to be asked at its place: 行く before 行う for 行った, or as `verbReadSo` has it. */
async function candidatesHere(
  candidates: TapCandidate[],
  before: string,
  onPage: string,
  lookupOnce: LookupWord,
): Promise<TapCandidate[]> {
  const kept = await withoutNouns(candidates, before, onPage, lookupOnce);
  const ordered = await inOrderOfUse(kept, lookupOnce);
  const written = candidates[0]?.word ?? "";
  const meant = await verbReadSo(
    ordered,
    written,
    before,
    onPage.slice(written.length),
    lookupOnce,
  );
  if (!meant) return ordered;
  const others = ordered.filter((other) => other !== meant);
  const verb = others.findIndex(({ reasons }) => reasons.length > 0);
  const at = verb < 0 ? others.length : verb;
  return [...others.slice(0, at), meant, ...others.slice(at)];
}

/** する and what stands for it in a form: できる, される and させる are entries of their own. */
const SURU_WORDS = new Set(["する", "できる", "される", "させる"]);
/** What でも is besides a particle: a conjunction, and とも a phrase. ほど is a noun as well. */
const FUNCTION_TAGS = new Set(["conj", "exp", "int", "pref"]);

function isExpression({ senses }: ReaderDictEntry): boolean {
  return !!senses[0]?.partOfSpeech?.includes("exp");
}

function isConjunction({ senses }: ReaderDictEntry): boolean {
  return senses.some(({ partOfSpeech: tags }) => tags?.includes("conj"));
}

const PARTICLE_OF_ONE_KANA = /^[のがをにはへともやかで]/;

/** を and は, and what the dictionary has as a particle only, から and ばかり. Not the す of すする. */
function isParticle(word: string, entries: ReaderDictEntry[]): boolean {
  if (word.length === 1) return PARTICLE_OF_ONE_KANA.test(word);
  return entries.some(({ common, senses }) => {
    const tags = senses.map(({ partOfSpeech }) => partOfSpeech ?? []);
    const isParticleSense = (sense: string[]) => sense.includes("prt");
    return (
      common &&
      tags.some(isParticleSense) &&
      tags.every((sense) => isParticleSense(sense) || sense.every((tag) => FUNCTION_TAGS.has(tag)))
    );
  });
}

/** Behind these stands neither a particle nor the end of a word. */
const SENTENCE_START = /(^|[\s。．！？!?「『（(〔［【〈《“"])$/;
const isParticleOfOneKana = (word: string) => word.length === 1 && PARTICLE_OF_ONE_KANA.test(word);

interface FoundAt {
  result: LookupResult;
  start: number;
}

const isCommonNaAdjective = (entry: ReaderDictEntry) => entry.common && hasPos(entry, /^adj-na$/);

/**
 * あんなに, さては and なあに, which are more than a word and a particle. それは and それも are not, and over a plain
 * noun only a word usually in kana wins, しまいに and not なべに, or a cry that stands alone: ははは！ is no 母は.
 */
function isMoreThanItsFront(
  { matchedText: wordText, entries: [word] }: LookupResult,
  { matchedText: frontText, entries: fronts }: LookupResult,
  after: string,
): boolean {
  const [front] = fronts;
  const isMarked = (mark: RegExp) => word.senses.some(({ misc }) => mark.test(misc ?? ""));
  if (!hasPos(word, /^(adv|conj|int)$/) || hasPos(word, /^prt$/) || hasPos(front, /^pn$/))
    return false;
  const isInterjection = hasPos(word, /^int$/);
  const isAlone =
    /^(?:$|[（(]笑|[\s、。，．､｡！？!?…‥―—～〜・」』）♪☆★♡♥]|\p{Extended_Pictographic})/u.test(
      after,
    );
  if (isInterjection && hasPos(word, /^exp$/)) return isAlone;
  if (word.common || isMarked(/\buk\b/)) return true;
  if (hasPos(front, /^(adv|conj|int|exp|prt|adj-pn)$/) || fronts.some(isCommonNaAdjective))
    return true;
  // 昨夜 is not 咲く and や, but さくやさん is a name, and ゆくと 徐と "slowly" is of old books.
  if (entryInflects(front))
    return !isMarked(/\barch\b/) && !TITLE_BEHIND_NAME.test(wordText.slice(-1) + after);
  if (isInterjection && isAlone) return true;
  const isPlainNoun = ({ kana }: ReaderDictEntry) =>
    kana.some(({ text, common }) => common && inHiragana(text) === inHiragana(frontText));
  return !fronts.some(isPlainNoun);
}

/**
 * Whether the shorter of two answers is only the front of the longer, where a sentence begins: へ of へえ and
 * 芝 of しばし, which score more as they are common. それ of それは is not, as it leaves a particle, nor is もう
 * of もうこわくない, whose next word reaches further than もうこ 猛虎.
 */
async function cutsWordAtStart(
  text: string,
  { result: longer, start }: FoundAt,
  { result: shorter, start: shorterStart }: FoundAt,
  { lookupOnce, prefetch }: ReturnType<typeof makeEntryCache>,
): Promise<boolean> {
  const [word, front] = [longer.matchedText, shorter.matchedText];
  if (shorterStart !== start || !word.startsWith(front)) return false;
  // As one word ひどい風 is a bad cold, ひどい風邪.
  if (hasKanji(word) || longer.deinflectReasons.length > 0) return false;
  if (!SENTENCE_START.test(text.slice(0, start))) return false;
  // That of a quotation stands there too: 今日は！　とすぼめた is not 賭す.
  if (front === "と") return false;
  const left = word.slice(front.length);
  if (!isParticleOfOneKana(front) && isParticleOfOneKana(left)) {
    if (!isMoreThanItsFront(longer, shorter, text.slice(start + word.length))) return false;
  }
  // この子 and その木 in kana are not 海鼠子 and その気.
  if (/^[こそあど]の$/.test(front)) return false;

  const rest = text.slice(start + front.length);
  const reachesFurther: string[] = [];
  for (let len = left.length + 1; len <= Math.min(rest.length, 8); len++) {
    const next = rest.slice(0, len);
    // あ of やあジョン and what follows is not 味.
    if (startsInHiraganaAndReachesKatakana(next, rest.slice(len, len + 2))) break;
    // また|なのか is not またな.
    if (isSeveralWordsInKana(next)) return false;
    reachesFurther.push(next);
  }
  await prefetch(reachesFurther);
  for (const candidate of reachesFurther.flatMap(deinflect)) {
    const entries = await lookupOnce(candidate.word);
    if (entries.some((entry) => entry.common && entryAdmitsTapInflection(candidate, entry))) {
      return false;
    }
  }
  return true;
}

/** もう and また, which are usually in kana. なお and みな are 直す and 見なす in なおしている and みなしている. */
function isAdverbInKana(entry: ReaderDictEntry): boolean {
  return (
    kanaFit(entry) === 2 && entry.senses.some(({ partOfSpeech: tags }) => tags?.includes("adv"))
  );
}

interface WordAndSuru {
  word: LookupResult;
  suru: LookupResult;
  isParticle: boolean;
}

/**
 * The two words that `span` is, を and した for をした, or null. する may follow any noun, so the
 * rules take をした for one word, the noun を. No word of one kana takes する, and no particle.
 */
async function splitBeforeSuru(span: string, lookupOnce: LookupWord): Promise<WordAndSuru | null> {
  for (const { word, reasons } of deinflect(span)) {
    if (!reasons.includes(SURU_NOUN_REASON) || !span.startsWith(word)) continue;
    const entries = await lookupOnce(word);
    const particle = isParticle(word, entries);
    if (entries.length === 0 || !(particle || /^[ぁ-ヿ]$/.test(word))) continue;
    const rest = span.slice(word.length);
    const [form] = deinflect(rest)
      .filter((candidate) => SURU_WORDS.has(candidate.word))
      .sort((a, b) => a.reasons.length - b.reasons.length);
    if (!form) continue;
    const verbs = (await lookupOnce(form.word)).filter(
      (entry) => entryInflects(entry) && entryAdmitsTapInflection(form, entry),
    );
    if (verbs.length === 0) continue;
    return {
      word: asWordLookupResult({
        matchedText: word,
        entries: sortEntriesForMatchedSurface(entries, word, rest),
        deinflectReasons: [],
      }),
      suru: asWordLookupResult({
        matchedText: rest,
        entries: sortEntriesForMatchedSurface(verbs, rest, "", null, form.word),
        deinflectReasons: form.reasons,
      }),
      isParticle: particle,
    };
  }
  return null;
}

/**
 * What else `span` is: 枯らす for からした, 啜る for すする. A rare word is no reason against a
 * particle, がした is not 臥す, but it is one against 酢 and する, and so is しかしながら.
 */
async function otherThanSuru(
  span: string,
  { isParticle: rareIsNone }: WordAndSuru,
  lookupOnce: LookupWord,
): Promise<LookupResult | null> {
  for (const candidate of await inOrderOfUse(deinflect(span), lookupOnce)) {
    if (candidate.reasons.includes(SURU_NOUN_REASON)) continue;
    const entries = (await lookupOnce(candidate.word)).filter((entry) =>
      entryAdmitsTapInflection(candidate, entry),
    );
    const isConjunctionAsWritten = candidate.word === span && entries.some(isConjunction);
    if (!isConjunctionAsWritten && !entries.some(({ common }) => common || !rareIsNone)) continue;
    return asWordLookupResult({
      matchedText: span,
      entries: sortEntriesForMatchedSurface(entries, span, "", null, candidate.word),
      deinflectReasons: candidate.reasons,
    });
  }
  return null;
}

/** `splitBeforeSuru`, unless the span is another word. */
async function wordAndSuru(span: string, lookupOnce: LookupWord): Promise<WordAndSuru | null> {
  const split = await splitBeforeSuru(span, lookupOnce);
  return split && !(await otherThanSuru(span, split, lookupOnce)) ? split : null;
}

/**
 * 決まり, はめ and とき are nouns more often than the stem or the order that they also are, and
 * たいした is not たい and する. ～ず is of old prose, and みず is 水.
 */
const NO_PLAIN_INFLECTION = new Set([
  "masu-stem",
  "passive stem",
  "imperative",
  "polite imperative",
  SURU_NOUN_REASON,
  "without doing",
]);

function isInterjection({ senses }: ReaderDictEntry): boolean {
  return senses.every(({ partOfSpeech: tags }) => tags?.length && tags.every((t) => t === "int"));
}

/**
 * Whether kana that spell `written` are the inflected word all the same. 以内 would be in kanji
 * and いる is not, so いない is いる. むこう stays 向こう, an easier word than 剥く. しまった and やった
 * are cries where a sentence opens with them, and 仕舞う and 遣る after anything else.
 */
function isInflectedRather(
  written: ReaderDictEntry,
  inflected: ReaderDictEntry,
  candidate: TapCandidate,
  surface: string,
  before: string,
): boolean {
  if (entryInflects(written) || !entryInflects(inflected) || !inflected.common) return false;
  if (candidateIsGuess(candidate) || candidate.reasons.length === 0) return false;
  if (candidate.reasons.some((reason) => NO_PLAIN_INFLECTION.has(reason))) return false;
  if (surface.endsWith("ず")) return false;
  const isHarder = (inflected.jlptLevel ?? 0) < (written.jlptLevel ?? 0);
  if (!isHarder && kanaFit(written) < kanaFit(inflected)) return true;
  return isInterjection(written) && /[\p{L}\p{N}ー]$/u.test(before);
}

async function findInflectedRather(
  written: ReaderDictEntry,
  candidates: TapCandidate[],
  surface: string,
  before: string,
  lookupOnce: LookupWord,
): Promise<TapCandidate | null> {
  for (const candidate of candidates) {
    const entries = await lookupOnce(candidate.word);
    const inflected = entries.some(
      (entry) =>
        entryAdmitsTapInflection(candidate, entry) &&
        isInflectedRather(written, entry, candidate, surface, before),
    );
    if (inflected) return candidate;
  }
  return null;
}

/**
 * The positions a span may not begin at, for a tap the caller has not already
 * resolved. Auto mode runs the word walk and the name walk side by side and
 * both have to refuse the same starts, so it computes this once and hands it
 * to each.
 */
export async function okuriganaStartsForTap(
  text: string,
  tapOffset: number,
  dictDb: ReaderSqlDb,
): Promise<Set<number>> {
  const { lookupOnce, prefetch } = makeEntryCache(dictDb);
  return findOkuriganaStarts(text, tapOffset, prefetch, lookupOnce);
}

interface UndoneWord {
  word: string;
  reasons: string[];
  entryMask: number;
  viaSuru: boolean;
}

/**
 * Positions where a candidate would begin inside a word rather than at one.
 *
 * Kana straight after a kanji is usually that kanji's okurigana — the ぬ of
 * 死ぬ, the え of 消え — so a span starting there is cutting a word in half:
 * 死ぬまで answered as ぬま, 消えぬ as えぬ. Looking like a kana run's start is
 * not enough to tell those from a real particle after a kanji (手 に), so the
 * kanji and the kana are looked up together and the position only counts when
 * they spell an inflecting word that actually exists.
 */
async function findOkuriganaStarts(
  text: string,
  tapOffset: number,
  prefetch: (words: string[]) => Promise<void>,
  lookupOnce: (word: string) => Promise<ReaderDictEntry[]>,
): Promise<Set<number>> {
  const earliest = Math.max(1, tapOffset - 14 - MAX_OKURIGANA);
  const tails: {
    first: number;
    head: number;
    ends: { end: number; words: UndoneWord[] }[];
  }[] = [];
  for (let first = earliest; first <= tapOffset; first++) {
    if (!isKanaChar(text[first]) || !isKanjiChar(text[first - 1])) continue;
    let head = first - 1;
    while (head > 0 && isKanjiChar(text[head - 1])) head--;
    const ends: { end: number; words: UndoneWord[] }[] = [];
    for (let end = first; end < text.length && end < first + MAX_OKURIGANA; end++) {
      if (!isKanaChar(text[end])) break;
      // ねばならない is a phrase of its own behind 行か, as なければならない is.
      if (/ねば$/.test(text.slice(first, end + 1)) && /^な[らりる]/.test(text.slice(end + 1)))
        continue;
      ends.push({
        end,
        // One inflection step is the word conjugating itself. Two is a chain
        // through an auxiliary, which is a second word: 倒して is 倒す in its
        // te-form, but 倒してや reaches 倒す as well and would swallow やった.
        // Stripping する off a suru-verb noun is not a second word: 赴任した
        // reaches 赴任する, which no dictionary spells, and then 赴任, which
        // every dictionary does. That step does not count towards the bound.
        words: deinflect(text.slice(head, end + 1))
          .filter(
            (form) =>
              !isNoFormHere(form, text.slice(head, end + 1), text.slice(0, head), text.slice(head)),
          )
          .filter(
            (candidate) =>
              candidate.reasons.filter((reason) => reason !== SURU_NOUN_REASON).length <= 1,
          )
          .map((candidate) => ({
            word: candidate.word,
            reasons: candidate.reasons,
            entryMask: candidate.entryMask,
            viaSuru: candidate.reasons.includes(SURU_NOUN_REASON),
          })),
      });
    }
    if (ends.length > 0) tails.push({ first, head, ends });
  }
  if (tails.length === 0) return new Set();

  await prefetch(
    tails.flatMap((tail) => tail.ends.flatMap((option) => option.words.map((w) => w.word))),
  );
  const starts = new Set<number>();
  for (const { first, head, ends } of tails) {
    // Longest first: the word decides how far its own tail runs, and taking the
    // shortest would leave the rest of the tail open to a span that cuts in.
    for (const { end, words } of [...ends].reverse()) {
      if (runsAcrossWords(text, head, end + 1)) continue;
      let inflects = false;
      for (const candidate of words) {
        const { word, viaSuru } = candidate;
        const onPage = text.slice(head);
        if (await isEndOfNoun(candidate, text.slice(0, head), onPage, lookupOnce)) continue;
        if (await isNounWithSuru(word, onPage, lookupOnce)) continue;
        let entries = await lookupOnce(word);
        // 始て is no form of 始る, and its て a word of its own.
        if (isOnlyShort(word)) {
          entries = entries.filter((entry) => entryAdmitsTapInflection(candidate, entry));
        }
        if (entries.some((entry) => entryInflects(entry) || (viaSuru && entryTakesSuru(entry)))) {
          inflects = true;
          break;
        }
      }
      if (!inflects) continue;
      for (let inside = first; inside <= end; inside++) starts.add(inside);
      break;
    }
  }
  return starts;
}

/** How far past a kanji a single word's kana tail is allowed to reach. */
const MAX_OKURIGANA = 4;

/** A noun that takes する: its し, した, して are the verb, not a particle. */
function entryTakesSuru(entry: ReaderDictEntry): boolean {
  return entry.senses.some((sense) => sense.partOfSpeech?.some((pos) => pos.startsWith("vs")));
}

/**
 * なんぼ, なんの, なんて: 何 and what follows it, written in kana. なん on its own is
 * common, which is worth more than the characters it leaves behind.
 */
function spellsQuestionWord(entry: ReaderDictEntry, matchedText: string): boolean {
  return (
    matchedText.length > 2 &&
    matchedText.startsWith("なん") &&
    entry.kana.some((kana) => kana.text === matchedText) &&
    entry.kanji.some((kanji) => kanji.text.startsWith("何"))
  );
}

function scoreTapCandidate(
  text: string,
  result: LookupResult,
  start: number,
  hasCommon: boolean,
  isVerbBehindKanji: boolean,
): number {
  const length = [...result.matchedText].length;
  let score = length * 100;
  const isKanaOnly = hasKana(result.matchedText) && !hasKanji(result.matchedText);
  const isMixedKanjiKana = hasKanji(result.matchedText) && hasKana(result.matchedText);

  // A long kana-only span will happily swallow the word that was tapped —
  // 囃した as した, 熱く as くって. Charge it for its own length rather than for
  // how far it runs past the tap, which is the same brake without the finger.
  if (isKanaOnly) score -= (length - 1) * 30;

  if (hasExactKanjiSurfaceMatch(result, result.matchedText)) score += 160;
  else if (hasExactKanaSurfaceMatch(result, result.matchedText)) score += 45;
  if (result.entries.some((entry) => spellsQuestionWord(entry, result.matchedText))) score += 60;

  if (tapCandidateStartsAtKanaToKanjiBoundary(text, start)) score += 120;
  else if (tapCandidateStartsAtKanaRunStart(text, start)) score += 50;
  else if (tapCandidateStartsMidKanaRun(text, start)) score -= 65;

  if (tapCandidateStartsMidKanjiRun(text, start) && !isVerbBehindKanji) score -= 140;
  if (tapCandidateEndsMidKanjiRun(text, start, result.matchedText)) score -= 140;
  if (tapCandidateEndsBeforeKanaContinuation(text, start, result.matchedText)) score -= 120;
  if (hasCommon) score += 120;
  if (result.deinflectReasons.length > 0) {
    score -= 20;
    if (hasCommon && isMixedKanjiKana) score += 100;
  }

  return score;
}

/**
 * `answer` with its word first, if that is how the whole name in front of it is read: 一葉 いちよう of 樋口一葉, where a
 * person alone would rather be かずは.
 */
async function wordInFullName(
  front: string,
  answer: LookupResult | undefined,
  extDb: ReaderSqlDb,
): Promise<LookupResult | null> {
  const word = answer?.alternateResults?.find(({ lookupKind }) => lookupKind === "word");
  if (!word || answer?.lookupKind !== "name") return null;
  const kana = word.entries[0]?.kana[0]?.text ?? "";
  for (let length = 1; length <= 3 && isKanjiAt(front, front.length - length); length++) {
    const [whole] = await lookupExactName(extDb, front.slice(-length) + word.matchedText);
    if (whole?.kana.endsWith(kana)) {
      const others = (answer.alternateResults ?? []).filter((other) => other !== word);
      return { ...word, alternateResults: [word, ...others] };
    }
  }
  return null;
}

/** Whether the page reads `word` as the person `name`, who is called otherwise: 正子 まさこ and 大作君 だいさく. */
function isPersonOfPage(
  word: LookupResult,
  name: LookupResult,
  front: string,
  behind: string,
): boolean {
  const kana = name.nameMatches?.[0]?.kana;
  const [entry] = word.entries;
  return (
    !!kana &&
    entry?.kana[0]?.text !== kana &&
    (kana === personOverWord(word.matchedText) ||
      isDominantNameReading(nameReadingDominance(name))) &&
    isPersonHere(word.matchedText, front, behind, !!entry?.common)
  );
}

function chooseAutoLookupVariants(
  wordResult: LookupResult,
  nameResults: LookupResult[],
  nameCutsAWord = false,
  behind = "",
  front = "",
): LookupResult[] {
  const taggedWord = asWordLookupResult(wordResult);
  if (nameResults.length === 0) return [taggedWord];

  const taggedNames = nameResults.map(asNameLookupResult);
  const bestName = taggedNames[0];
  // No word of the dictionary, so a name has to show here what it shows against a shorter word:
  // 八代 is mostly やしろ, but nobody was seen with 五十人, いとひと.
  if (wordResult.countReading && bestName.matchedText.length <= wordResult.matchedText.length) {
    const { matchedText, nameMatches } = bestName;
    return matchedText === wordResult.matchedText &&
      nameMayOverrideShorterWord(matchedText, nameMatches?.[0]?.freq)
      ? [bestName, taggedWord]
      : [taggedWord];
  }
  const isSame = bestName.matchedText === taggedWord.matchedText;
  const nameKana = bestName.nameMatches?.[0]?.kana ?? "";
  const place = isSame && placeOverWord(bestName.matchedText, behind);
  if (place && nameKana === place)
    return taggedWord.entries[0]?.kana[0]?.text === place
      ? [taggedWord, bestName]
      : [bestName, taggedWord];
  if (isSame && !place && isPersonOfPage(taggedWord, bestName, front, behind))
    return [bestName, taggedWord];
  const wordExactSurface = topWordExactSurfaceMatch(taggedWord);
  const wordHasCommon = taggedWord.entries.some((entry) => entry.common);
  const nameConfidence = computeAutoNameConfidence(
    {
      matchedText: bestName.matchedText,
      exactSurface: topNameExactSurfaceMatch(bestName),
      candidateCount: bestName.nameMatches?.length ?? 0,
      nameType: bestName.nameMatches?.[0]?.nameType ?? null,
      hasTranslation: bestName.nameMatches?.some((name) => !!name.translation) ?? false,
      dominance: nameReadingDominance(bestName),
    } satisfies AutoNameNameCandidate,
    {
      matchedText: taggedWord.matchedText,
      exactSurface: wordExactSurface,
      exactCommonWord: wordExactSurface && wordHasCommon,
      commonWord: wordHasCommon,
      deinflected: taggedWord.deinflectReasons.length > 0,
      exactRareForm: wordExactButRarelySpelled(taggedWord),
    } satisfies AutoNameWordCandidate,
  );
  const nameOnlyConfidence =
    wordExactSurface && bestName.matchedText === taggedWord.matchedText
      ? AUTO_NAME_ONLY_WITH_EXACT_WORD_CONFIDENCE
      : AUTO_NAME_ONLY_CONFIDENCE;

  const nameIsLonger = bestName.matchedText.length > taggedWord.matchedText.length;
  // The cut test is for the counted two-kanji override only. A longer name
  // overlaps an ordinary word all the time — フランクリン contains フランク,
  // ゴルキ contains ゴ — and asking it there costs real names.
  const cutsAWord =
    nameCutsAWord && [...bestName.matchedText].length < AUTO_NAME_OVERRIDE_MIN_LENGTH;
  if (
    nameIsLonger &&
    (nameConfidence >= nameOnlyConfidence ||
      (!cutsAWord &&
        nameSpellingIsSurface(bestName) &&
        (isPlaceOverWordWithKind(bestName.matchedText) ||
          nameMayOverrideShorterWord(
            bestName.matchedText,
            bestName.nameMatches?.[0]?.freq,
            bestName.nameMatches?.[0]?.isPlace || bestName.nameMatches?.[0]?.isInText,
          ))))
  ) {
    return taggedNames;
  }
  if (bestName.matchedText.length < taggedWord.matchedText.length) return [taggedWord];

  if (nameConfidence >= nameOnlyConfidence) {
    return [bestName];
  }

  const wordCandidate = {
    matchedText: taggedWord.matchedText,
    exactSurface: wordExactSurface,
    exactCommonWord: wordExactSurface && wordHasCommon,
    commonWord: wordHasCommon,
    deinflected: taggedWord.deinflectReasons.length > 0,
    exactRareForm: wordExactButRarelySpelled(taggedWord),
  } satisfies AutoNameWordCandidate;
  const nameCandidate = {
    matchedText: bestName.matchedText,
    exactSurface: topNameExactSurfaceMatch(bestName),
    candidateCount: bestName.nameMatches?.length ?? 0,
    nameType: bestName.nameMatches?.[0]?.nameType ?? null,
    hasTranslation: bestName.nameMatches?.some((name) => !!name.translation) ?? false,
    dominance: nameReadingDominance(bestName),
  } satisfies AutoNameNameCandidate;

  const exactWordNameAmbiguity =
    wordExactSurface &&
    nameCandidate.exactSurface &&
    taggedWord.matchedText === bestName.matchedText &&
    taggedWord.matchedText.length >= AUTO_DUAL_MIN_MATCH_LENGTH &&
    nameConfidence >= AUTO_NAME_DUAL_CONFIDENCE &&
    nameConfidence < nameOnlyConfidence;

  if (
    exactWordNameAmbiguity ||
    shouldShowBothAutoResults(wordCandidate, nameCandidate, nameConfidence)
  ) {
    return [taggedWord, bestName];
  }

  return [taggedWord];
}

function attachAutoSelectionAlternates(
  wordResults: LookupResult[],
  nameMatchesByText: Map<string, LookupResult[]>,
  aroundOf: (word: string) => { front: string; behind: string },
): LookupResult[] {
  return wordResults.map((result) => {
    const { front, behind } = aroundOf(result.matchedText);
    const variants = chooseAutoLookupVariants(
      result,
      nameMatchesByText.get(result.matchedText) ?? [],
      false,
      behind,
      front,
    );
    if (variants.length <= 1) return variants[0];
    return {
      ...variants[0],
      alternateResults: variants,
    };
  });
}

/**
 * Whether a span cuts a word at either end — 東京|市 for 京市, 外来|音 for 来音.
 *
 * The counts cannot tell a straddle from a surname: 京市 and 定家 are both one
 * sighting and only one of them is a name. The text can. This is the question
 * `findOkuriganaStarts` asks of kana, asked of kanji, and only common entries
 * answer it, because a rare one vouching for a boundary is how 滝山 would lose
 * to 山城.
 */
async function spanCutsAWord(
  text: string,
  start: number,
  length: number,
  lookupMany: (words: string[]) => Promise<Map<string, ReaderDictEntry[]>>,
): Promise<boolean> {
  const end = start + length;
  const words: string[] = [];
  for (let reach = 1; reach <= 3; reach++) {
    for (let into = 1; into <= 3; into++) {
      if (start - reach >= 0 && start + into <= text.length) {
        words.push(text.slice(start - reach, start + into));
      }
      if (end + reach <= text.length && end - into >= 0) {
        words.push(text.slice(end - into, end + reach));
      }
    }
  }
  if (words.length === 0) return false;
  const found = await lookupMany([...new Set(words)]);
  for (const [word, entries] of found) {
    // 明す, 明かす, does not cut the name 千明 in 千明すごい.
    if (entries.some(({ common, kanji }) => common && !isByFullSpelling(word, kanji))) return true;
  }
  return false;
}

export function chooseAutoLookupResults(
  wordResults: LookupResult[],
  nameResults: LookupResult[],
  nameCutsAWord = false,
  /** What stands behind the name, and in front of it. */
  behind = "",
  front = "",
): LookupResult[] {
  const taggedWordResults = wordResults.map(asWordLookupResult);
  const taggedNameResults = nameResults.map(asNameLookupResult);

  if (taggedWordResults.length === 0) return taggedNameResults;
  if (taggedNameResults.length === 0) return taggedWordResults;

  const variants = chooseAutoLookupVariants(
    taggedWordResults[0],
    taggedNameResults,
    nameCutsAWord,
    behind,
    front,
  );
  if (variants.length <= 1) {
    return variants[0]?.lookupKind === "name" ? taggedNameResults : taggedWordResults;
  }
  return [
    {
      ...variants[0],
      alternateResults: variants,
    },
  ];
}

/**
 * Lookup for user-selected text: walks through the entire selection,
 * finding each word and advancing past it. Calls onResult as each
 * word is found so the UI can update progressively.
 *
 * When prefix/suffix are provided, first tries expanding the selection
 * boundaries to find longer dictionary matches that span beyond the
 * user's selection (e.g., selecting 色い when 茶色い is the real word).
 *
 * Last come the words that only look like a word and a particle: a drag is the one way
 * left to ask for ちなみに at 因に.
 */
export async function selectionLookup(
  text: string,
  dictDb: ReaderSqlDb,
  onResult: (result: LookupResult) => void,
  options?: SelectionOptions,
): Promise<void> {
  const shown = new Set<number>();
  await lookupWordsOfSelection(
    text,
    dictDb,
    (result) => {
      for (const entry of result.entries) shown.add(entry.id);
      onResult(result);
    },
    options,
  );
  const trimmed = text.trim();
  if (!mayBeSeveralWords(trimmed)) return;
  const lookalikes = (await lookupExactJapanese(dictDb, trimmed)).filter(
    ({ id }) => !shown.has(id),
  );
  if (lookalikes.length === 0) return;
  onResult(
    asWordLookupResult({
      matchedText: trimmed,
      entries: sortEntriesForMatchedSurface(lookalikes, trimmed, options?.suffix ?? ""),
      deinflectReasons: [],
    }),
  );
}

interface SelectionOptions {
  prefix?: string;
  suffix?: string;
  extendedDb?: ReaderSqlDb | null;
}

/**
 * Where a tap on a drag over one kana is. Alone it says less than its sentence, so a drag answers what a tap has there:
 * に in 学校に and not ぬ, は in りんごは and not 語派.
 */
function oneKanaInItsLine(
  text: string,
  { prefix = "", suffix = "" }: { prefix?: string; suffix?: string } = {},
): { line: string; at: number } | null {
  const kana = text.trim();
  if (!/^[ぁ-ゖァ-ヺ]$/.test(kana)) return null;
  return { line: prefix + text + suffix, at: prefix.length + text.indexOf(kana) };
}

async function lookupWordsOfSelection(
  text: string,
  dictDb: ReaderSqlDb,
  onResult: (result: LookupResult) => void,
  options?: SelectionOptions,
): Promise<void> {
  const caches = makeTapCaches(dictDb);
  const { lookupOnce } = caches.entries;
  const trimmed = text.trim();
  if (!trimmed) return;
  // A line break that a drag takes with it still parts it from the text around.
  const [startsLine, endsLine] = [/^\s*[\r\n]/.test(text), /[\r\n]\s*$/.test(text)];
  const prefix = (options?.prefix ?? "") + (startsLine ? "\n" : "");
  const suffix = (endsLine ? "\n" : "") + (options?.suffix ?? "");
  const surroundings = prefix + trimmed + suffix;
  const kana = oneKanaInItsLine(text, options);
  if (kana) {
    const tapped = await smartLookupWithOffset(kana.line, kana.at, dictDb, options?.extendedDb);
    tapped.forEach(onResult);
    if (tapped.length > 0) return;
  }
  const counterHints = await buildCounterHintMap(
    generateSubstrings(surroundings, Math.min(surroundings.length, 20)),
    options?.extendedDb,
  );

  // A drag says where the word ends. チェーン展開 is the longer word, but a
  // selection of 展開 is a question about 展開, so what the selection itself
  // spells is answered first and the expansion below lands under it.
  //
  // Two characters, because one is not a boundary anybody drew on purpose —
  // the reader emits a selection for a single character, and 注|意 would then
  // answer 意 ahead of 注意, which is what the expansion is for.
  // 後に is ご and に behind 二日 and 帰国, though the drag spells のちに.
  const isSuffixOfTime =
    (readingBehindTime(prefix, trimmed[0]) && isParticleBehindSuffix(trimmed.slice(1))) ||
    (await beginsWithSuffix(prefix + trimmed + suffix, prefix.length, trimmed, dictDb, lookupOnce));
  const isOneWord =
    [...trimmed].length >= 2 && !isSuffixOfTime && !isSeveralWordsHere(trimmed, prefix, suffix);
  const asWritten = { word: trimmed, reasons: [] };
  const isPartOfNoun =
    fullSpelling(trimmed) !== null &&
    (await isEndOfNoun(asWritten, prefix, trimmed + suffix, lookupOnce));
  // 見とる is 見ている, though 看取る is spelled so too.
  const isForm = isNoFormHere(asWritten, trimmed, prefix, trimmed + suffix);
  const found = isOneWord && !isPartOfNoun && !isForm ? await lookupOnce(trimmed) : [];
  const exactSelection = entriesMeantHere(trimmed, found, prefix, suffix);
  if (exactSelection.length > 0) {
    const answer = (entries: ReaderDictEntry[], word: string, deinflectReasons: string[]) =>
      asWordLookupResult({
        matchedText: trimmed,
        entries: sortEntriesForMatchedSurface(
          entries,
          trimmed,
          suffix,
          counterHints.get(trimmed),
          word,
          prefix,
        ),
        deinflectReasons,
      });
    const written = answer(exactSelection, trimmed, []);
    const formOf = wordOfForm(trimmed, prefix, suffix);
    const forms = hasKanji(trimmed)
      ? []
      : await candidatesHere(deinflect(trimmed), prefix, trimmed + suffix, lookupOnce);
    const rather =
      formOf === null
        ? await findInflectedRather(written.entries[0], forms, trimmed, prefix, lookupOnce)
        : forms.find(({ word, reasons }) => word === formOf && reasons.length > 0);
    if (rather) {
      const inflected = (await lookupOnce(rather.word)).filter(
        (entry) =>
          entryAdmitsTapInflection(rather, entry) &&
          !written.entries.some(({ id }) => id === entry.id),
      );
      if (inflected.length > 0) onResult(answer(inflected, rather.word, rather.reasons));
    }
    onResult(written);
  }

  // Expansion step: try substrings of expanded text that fully contain the selection
  if (prefix.length > 0 || suffix.length > 0) {
    const expanded = prefix + trimmed + suffix;
    const selStart = prefix.length;
    const selEnd = prefix.length + trimmed.length;

    // Try substrings longest-first that fully contain the original selection
    for (let len = Math.min(expanded.length, 20); len > trimmed.length; len--) {
      // Valid starts: must include [selStart, selEnd), so start <= selStart and start+len >= selEnd
      const minStart = Math.max(0, selEnd - len);
      const maxStart = Math.min(selStart, expanded.length - len);
      for (let start = minStart; start <= maxStart; start++) {
        const substr = expanded.slice(start, start + len);
        if (await cutsNumber(expanded.slice(0, start), substr, lookupOnce)) continue;
        if (stopsInsideDigits(substr, expanded.slice(start + len))) continue;
        if (runsAcrossWords(expanded, start, start + len)) continue;
        // 頭 of 頭|痛い is not 頭痛.
        if (isNounBeforeVerb(substr, expanded.slice(start + len))) continue;
        const split = await wordAndSuru(substr, lookupOnce);
        if (split) {
          if (exactSelection.length > 0) return;
          const suruStart = start + split.word.matchedText.length;
          if (selStart < suruStart) onResult(split.word);
          if (selEnd > suruStart) onResult(split.suru);
          return;
        }
        const [front, onPage] = [expanded.slice(0, start), expanded.slice(start)];
        const candidates = await candidatesHere(deinflect(substr), front, onPage, lookupOnce);

        let best: LookupResult | null = null;
        let bestScore = Number.NEGATIVE_INFINITY;
        let literalMatched = false;

        for (const candidate of candidates) {
          const guessed = candidateIsGuess(candidate);
          if (guessed && literalMatched) continue;
          const entries = entriesADragMayAnswer(
            candidate,
            entriesAGuessMayLandOn(candidate, await lookupOnce(candidate.word)),
            expanded.slice(0, start),
            expanded.slice(start),
          );
          if (entries.length > 0) {
            if (!guessed) literalMatched = true;
            const sortedEntries = sortEntriesForMatchedSurface(
              entries,
              substr,
              expanded.slice(start + len),
              counterHints.get(substr),
              candidate.word,
              expanded.slice(0, start),
            );
            const hasCommon = entries.some((e) => e.common);
            const result: LookupResult = {
              matchedText: substr,
              entries: sortedEntries,
              deinflectReasons: candidate.reasons,
            };
            const score =
              (hasCommon ? 100 : 0) +
              scoreCounterHint(result, counterHints.get(substr)) -
              candidate.reasons.length * 5;
            if (!best || score > bestScore) {
              best = result;
              bestScore = score;
            }
          }
        }

        if (best) {
          onResult(asWordLookupResult(best));
          return;
        }
      }
    }
  }

  if (exactSelection.length > 0) return;

  const split = await wordAndSuru(trimmed, lookupOnce);
  if (split) {
    onResult(split.word);
    onResult(split.suru);
    return;
  }

  // Try deinflecting the full selected text
  const isCut = runsAcrossWords(surroundings, prefix.length, prefix.length + trimmed.length);
  const fullCandidates = !isCut
    ? await candidatesHere(deinflect(trimmed), prefix, trimmed + suffix, lookupOnce)
    : [];
  for (const candidate of fullCandidates) {
    if (candidate.word === trimmed) continue; // already tried exact
    const entries = entriesADragMayAnswer(
      candidate,
      await lookupOnce(candidate.word),
      prefix,
      trimmed + suffix,
    );
    if (entries.length > 0) {
      const sortedEntries = sortEntriesForMatchedSurface(
        entries,
        trimmed,
        suffix,
        counterHints.get(trimmed),
        candidate.word,
        prefix,
      );
      onResult(
        asWordLookupResult({
          matchedText: trimmed,
          entries: sortedEntries,
          deinflectReasons: candidate.reasons,
        }),
      );
      return;
    }
  }

  // Walk through the selection, finding each word and advancing
  const seenEntryIds = new Set<number>();
  let pos = 0;
  let askedUntil = 0;
  const taps = new Map<number, LookupResult | null>();
  const tapAt = async (place: number): Promise<LookupResult | null> => {
    const known = taps.get(place);
    if (known !== undefined) return known;
    if (place >= askedUntil) {
      askedUntil = place + PLACES_ASKED_AT_ONCE;
      // One more, as a tap can ask the next character.
      const end = Math.min(askedUntil, prefix.length + trimmed.length) + 1;
      await prefetchTaps(surroundings, place, end, dictDb, options?.extendedDb, caches);
    }
    // As much on either side as the reader sends with a tap.
    const from = Math.max(0, place - 15);
    const [result] = await smartLookupWithOffset(
      surroundings.slice(from, place + 20),
      place - from,
      dictDb,
      options?.extendedDb,
      undefined,
      caches,
    );
    const answer = result ? { ...result, matchStart: from + (result.matchStart ?? 0) } : null;
    taps.set(place, answer);
    return answer;
  };

  /** 年生 behind 6年, where 生 alone is なま. But 生まれ behind 1995年 is the longer word. */
  const tailOfCount = async (start: number, end: number): Promise<LookupResult | null> => {
    const selectionEnd = prefix.length + trimmed.length;
    const tail = end < selectionEnd ? await tapAt(end) : null;
    const from = tail?.matchStart ?? end;
    const to = from + (tail?.matchedText.length ?? 0);
    if (!tail || from <= start || from >= end || to > selectionEnd) return null;
    if (!isTail(tail.entries[0]) || !hasKanji(surroundings.slice(end, to))) return null;
    const next = await findFirstWord(
      dictDb,
      options?.extendedDb,
      surroundings.slice(0, end),
      surroundings.slice(end, end + LONGEST_TAP),
      lookupOnce,
      new Set(),
      counterHints,
    );
    return next && next.matchLength > to - end ? null : tail;
  };

  const seenCounts = new Set<string>();
  while (pos < trimmed.length) {
    // Skip punctuation and whitespace
    if (/[\s、。「」『』（）\u3000]/.test(trimmed[pos])) {
      pos++;
      continue;
    }

    // Longest first alone joins a particle to the next word: 私のこと had のこ 鋸 and と.
    const at = prefix.length + pos;
    const remaining = trimmed.slice(pos);
    // Extend with suffix so words at the end of the selection can be
    // found even when the selection cuts them short (e.g. 姿 → 姿勢)
    const textToSearch = suffix.length > 0 ? remaining + suffix.slice(0, 10) : remaining;
    const longestMatch = (longest?: number) =>
      findFirstWord(
        dictDb,
        options?.extendedDb,
        surroundings.slice(0, at),
        textToSearch,
        lookupOnce,
        seenEntryIds,
        counterHints,
        remaining.length,
        longest,
      );

    /** At the start, try expanding the first word into the prefix. */
    const expandsIntoPrefix = async () => {
      if (pos > 0 || prefix.length === 0) return false;
      const boundaryResult = await findBoundaryWord(
        dictDb,
        options?.extendedDb,
        prefix,
        trimmed.slice(0, 15),
        trimmed.slice(15) + suffix,
        lookupOnce,
        seenEntryIds,
        counterHints,
      );
      if (!boundaryResult) return false;
      for (const result of boundaryResult.results) {
        for (const e of result.entries) seenEntryIds.add(e.id);
        onResult(asWordLookupResult(result));
      }
      pos += boundaryResult.selectionCharsConsumed;
      return true;
    };

    if (readingBehindTime(surroundings.slice(0, at), surroundings[at])) {
      const tap = await tapAt(at);
      // 数年間 where the selection begins at 間, but 間 behind 三日: the tap knows 日間 from 年間.
      if (tap && (tap.matchStart ?? at) < at && (await expandsIntoPrefix())) continue;
      const answer = tap?.matchStart === at ? tap : (await longestMatch())?.results[0];
      const ofTime = await suffixBehindTime(surroundings, at, answer, lookupOnce);
      // に behind 後 is a word by itself: にど is no word in 後にどんな. But には and にも are.
      const withNi = /^後に(?![はも])/.exec(surroundings.slice(at))?.[0];
      const particle =
        ofTime && withNi && remaining.length > 1
          ? await suffixBehindTime(
              surroundings,
              at + 1,
              { ...ofTime, matchedText: withNi, matchStart: at },
              lookupOnce,
            )
          : null;
      for (const result of [ofTime, particle]) {
        const entries = result?.entries.filter(({ id }) => !seenEntryIds.has(id)) ?? [];
        for (const { id } of entries) seenEntryIds.add(id);
        if (result && entries.length > 0) onResult({ ...result, entries, matchStart: undefined });
        pos += result ? 1 : 0;
      }
      if (ofTime) continue;
    }

    const tapped = await wordByTapsAt(at, prefix.length + trimmed.length, tapAt);
    const length = tapped?.matchedText.length ?? 0;
    // A word that the end of the selection cuts is completed, but no further than without the tap.
    const isTapped =
      length <= remaining.length || length <= ((await longestMatch())?.matchLength ?? 0);
    if (tapped && isTapped) {
      // A kanji standing alone keeps the order that a drag gives its words.
      const count = countAt(surroundings, at);
      const isLoneKanji = length === 1 && isKanjiChar(tapped.matchedText) && !count?.isRestOfRange;
      const isNew = tapped.countReading
        ? !seenCounts.has(tapped.matchedText)
        : !seenEntryIds.has(tapped.entries[0].id);
      const ofKanji = isLoneKanji && (await longestMatch(1))?.results;
      const answers = ofKanji || (isNew ? [tapped] : []);
      const tail =
        count?.start === at && count.end === at + length
          ? await tailOfCount(at, at + length)
          : null;
      if (tail && !seenEntryIds.has(tail.entries[0].id)) answers.push(tail);
      for (const answer of answers) {
        // 18歳 and 19歳 are both the entry 歳.
        const entries = answer.countReading
          ? answer.entries
          : answer.entries.filter(({ id }) => !seenEntryIds.has(id));
        // Nor does ７時間 hide 時間 behind it.
        if (answer.countReading) seenCounts.add(answer.matchedText);
        else for (const { id } of entries) seenEntryIds.add(id);
        onResult(asWordLookupResult({ ...answer, entries, matchStart: undefined }));
      }
      pos += tail ? tail.matchStart! + tail.matchedText.length - at : length;
      continue;
    }

    if (await expandsIntoPrefix()) continue;

    const wordResult = await longestMatch();

    if (wordResult) {
      for (const result of wordResult.results) {
        for (const e of result.entries) seenEntryIds.add(e.id);
        onResult(asWordLookupResult(result));
      }
      pos += Math.min(wordResult.matchLength, remaining.length);
    } else {
      pos++;
    }
  }
}

/**
 * The word at `at` by the taps on it. A tap that answers a word from further in front is no answer
 * here: は in あなたは何を is たは to it. The tap behind the word is asked as well, whether the word
 * goes on: ま of まり is 間 to a tap, and り is まり. It does not where the next word begins inside
 * what it would be, as とき does in するとき, though と is すると to a tap.
 */
export async function wordByTapsAt(
  at: number,
  end: number,
  tapAt: (place: number) => Promise<LookupResult | null>,
): Promise<LookupResult | null> {
  let word: LookupResult | null = null;
  let shorter: LookupResult | null = null;
  for (let place = at; place < end; ) {
    const tapped = await tapAt(place);
    const start = tapped?.matchStart ?? at;
    if (start > at && start < place) return shorter ?? word;
    // A tap on な of しかなかった answers しか, which does not reach it. To go on from there would
    // be to ask the same place for ever.
    if (!tapped || start !== at || at + tapped.matchedText.length <= place) break;
    shorter = word;
    word = tapped;
    place = at + tapped.matchedText.length;
  }
  return word;
}

/**
 * Find the longest matching word at the start of text, or the two that it is with する. The verb
 * is no answer where it begins after the `selected` characters, した for 仕事を|した.
 */
async function findFirstWord(
  dictDb: ReaderSqlDb,
  extDb: ReaderSqlDb | null | undefined,
  before: string,
  text: string,
  lookupOnce: LookupWord,
  seenEntryIds: Set<number>,
  counterHints: Map<string, CounterHint>,
  selected = text.length,
  longest = 15,
): Promise<{ results: LookupResult[]; matchLength: number } | null> {
  const maxLen = Math.min(text.length, longest);
  const substrings = generateSubstrings(text, maxLen);

  for (const substr of substrings) {
    if (await cutsNumber(before, substr, lookupOnce)) continue;
    if (stopsInsideDigits(substr, text.slice(substr.length))) continue;
    if (runsAcrossWords(before + text, before.length, before.length + substr.length)) continue;
    if (isNounBeforeVerb(substr, text.slice(substr.length))) continue;
    if (endsInsideCount(before + text, before.length, before.length + substr.length)) continue;
    const split = await wordAndSuru(substr, lookupOnce);
    if (split) {
      const isNew = ({ entries }: LookupResult) => entries.some(({ id }) => !seenEntryIds.has(id));
      const parts =
        split.word.matchedText.length < selected ? [split.word, split.suru] : [split.word];
      return { results: parts.filter(isNew), matchLength: substr.length };
    }
    const candidates = await candidatesHere(deinflect(substr), before, text, lookupOnce);

    // Try all candidates for this substring length, prefer common entries
    let best: LookupResult | null = null;
    let bestScore = Number.NEGATIVE_INFINITY;
    let literalMatched = false;

    for (const candidate of candidates) {
      const guessed = candidateIsGuess(candidate);
      if (guessed && literalMatched) continue;
      const allEntries = entriesADragMayAnswer(
        candidate,
        entriesAGuessMayLandOn(candidate, await lookupOnce(candidate.word)),
        before,
        text,
      );
      // Raised by the literal itself, not by what is left after the entries
      // already shown are removed: a literal whose entries were all shown is
      // still a reading that needed no guess.
      if (!guessed && allEntries.length > 0) literalMatched = true;
      const newEntries = allEntries.filter((e) => !seenEntryIds.has(e.id));

      if (newEntries.length > 0) {
        const sortedEntries = await usualWordOfLoneKanjiFirst({
          dictDb,
          extDb,
          before,
          matchedText: substr,
          after: text.slice(substr.length),
          entries: sortEntriesForMatchedSurface(
            newEntries,
            substr,
            text.slice(substr.length),
            counterHints.get(substr),
            candidate.word,
          ),
        });
        const hasCommon = newEntries.some((e) => e.common);
        const match: LookupResult = {
          matchedText: substr,
          entries: sortedEntries,
          deinflectReasons: candidate.reasons,
        };
        const score =
          (hasCommon ? 100 : 0) +
          scoreCounterHint(match, counterHints.get(substr)) -
          candidate.reasons.length * 5;

        if (!best || score > bestScore) {
          best = match;
          bestScore = score;
        }
      }
    }

    if (best) return { results: [best], matchLength: substr.length };
  }

  return null;
}

/**
 * Find a word that spans the prefix→selection boundary.
 * Tries substrings that start in the prefix and extend into the selection,
 * longest first, preferring common entries.
 */
async function findBoundaryWord(
  dictDb: ReaderSqlDb,
  extDb: ReaderSqlDb | null | undefined,
  prefix: string,
  selectionStart: string,
  behind: string,
  lookupOnce: LookupWord,
  seenEntryIds: Set<number>,
  counterHints: Map<string, CounterHint>,
): Promise<{ results: LookupResult[]; selectionCharsConsumed: number } | null> {
  const before = prefix.slice(-10);
  const after = selectionStart.slice(0, 15);
  const combined = before + after;
  const boundary = before.length;

  // Also run the normal findFirstWord on just the selection to compare
  const normalResult = await findFirstWord(
    dictDb,
    extDb,
    prefix,
    selectionStart,
    lookupOnce,
    seenEntryIds,
    counterHints,
  );

  for (let len = Math.min(combined.length, 15); len >= 2; len--) {
    const minStart = Math.max(0, boundary - len + 1);
    const maxStart = Math.min(boundary - 1, combined.length - len);

    for (let start = maxStart; start >= minStart; start--) {
      // Must extend into the selection
      if (start + len <= boundary) continue;

      const substr = combined.slice(start, start + len);
      if (await cutsNumber(combined.slice(0, start), substr, lookupOnce)) continue;
      if (stopsInsideDigits(substr, combined.slice(start + len) + behind)) continue;
      if (runsAcrossWords(combined + behind, start, start + len)) continue;
      const split = await wordAndSuru(substr, lookupOnce);
      if (split) {
        const selectionCharsConsumed = start + len - boundary;
        // 親しい after を is the longer word and stays, but すると there is する and と.
        const isShorter = !!normalResult && normalResult.matchLength > selectionCharsConsumed;
        if (isShorter && normalResult.results[0]?.matchedText !== "すると") continue;
        const startsInWord = boundary < start + split.word.matchedText.length;
        const results = startsInWord ? [split.word, split.suru] : [split.suru];
        return { results, selectionCharsConsumed };
      }
      const [front, onPage] = [combined.slice(0, start), combined.slice(start) + behind];
      const candidates = await candidatesHere(deinflect(substr), front, onPage, lookupOnce);

      let best: LookupResult | null = null;
      let bestScore = Number.NEGATIVE_INFINITY;
      let literalMatched = false;

      for (const candidate of candidates) {
        const guessed = candidateIsGuess(candidate);
        if (guessed && literalMatched) continue;
        const allEntries = entriesADragMayAnswer(
          candidate,
          entriesAGuessMayLandOn(candidate, await lookupOnce(candidate.word)),
          combined.slice(0, start),
          combined.slice(start),
        );
        if (!guessed && allEntries.length > 0) literalMatched = true;
        const newEntries = allEntries.filter((e) => !seenEntryIds.has(e.id));

        if (newEntries.length > 0) {
          const sortedEntries = sortEntriesForMatchedSurface(
            newEntries,
            substr,
            combined.slice(start + len),
            counterHints.get(substr),
            candidate.word,
          );
          const hasCommon = newEntries.some((e) => e.common);
          const next: LookupResult = {
            matchedText: substr,
            entries: sortedEntries,
            deinflectReasons: candidate.reasons,
          };
          const score =
            (hasCommon ? 100 : 0) +
            scoreCounterHint(next, counterHints.get(substr)) -
            candidate.reasons.length * 5;
          if (!best || score > bestScore) {
            best = next;
            bestScore = score;
          }
        }
      }

      if (best) {
        const selChars = start + len - boundary;
        // Only use boundary match if it's at least as long overall as the normal match
        if (normalResult && normalResult.matchLength > selChars) continue;
        return { results: [best], selectionCharsConsumed: selChars };
      }
    }
  }

  return null;
}

/**
 * Tap lookup with backward context. Tries substrings that contain the
 * tap position, longest first, preferring starts at/near the tap offset.
 *
 * Returns results with `matchStart` indicating where the match begins
 * within the text window (used for highlight positioning).
 */
export async function smartLookupWithOffset(
  text: string,
  tapOffset: number,
  dictDb: ReaderSqlDb,
  extDb?: ReaderSqlDb | null,
  precomputedOkuriganaStarts?: ReadonlySet<number>,
  caches: TapCaches = makeTapCaches(dictDb),
): Promise<LookupResult[]> {
  return tapInOldForms(text, tapOffset, async (written, at) => {
    const starts = written === text ? precomputedOkuriganaStarts : undefined;
    let found = await tapOnce(written, at, dictDb, extDb, starts, caches);
    const closed = await startsInsideWordOfPage(written, found[0], dictDb, caches.entries);
    if (closed.length > 0) {
      const others = starts ?? (await okuriganaStartsForTap(written, at, dictDb));
      found = await tapOnce(written, at, dictDb, extDb, new Set([...others, ...closed]), caches);
    }
    const suffix = await suffixBehindTime(written, at, found[0], caches.entries.lookupOnce);
    if (suffix) return [suffix];
    const cut = await wordThatIsCut(written, at, found[0], dictDb, extDb, caches);
    if (cut) return [(await naOfAdjective(written, at, cut, dictDb, extDb, caches)) ?? cut];
    const particle =
      (await particleBeforeWord(written, at, found[0], dictDb, extDb, caches)) ??
      (await naOfAdjective(written, at, found[0], dictDb, extDb, caches));
    return particle ? [particle] : found;
  });
}

/**
 * 後 ご and 間 かん right behind a length of time, where the answer was のち, あいだ or 月間 for 六ヶ月間,
 * and the particle behind them, に for のちに. A longer word stays, 後半 and 間隔, and so do 二日間 and
 * 年間, which are read so.
 */
async function suffixBehindTime(
  text: string,
  at: number,
  answer: LookupResult | undefined,
  lookupOnce: LookupWord,
): Promise<LookupResult | null> {
  const { matchedText = text.charAt(at), matchStart = at, entries: [found] = [] } = answer ?? {};
  const answerWith = async (word: string, start: number, reading?: string) => {
    const entries = (await lookupOnce(word)).filter(
      ({ kana }) => !reading || kana.some(({ text }) => text === reading),
    );
    if (entries.length === 0) return null;
    return asWordLookupResult({
      matchedText: word,
      entries: sortEntriesForMatchedSurface(entries, word, text.slice(start + word.length)),
      deinflectReasons: [],
      matchStart: start,
    });
  };
  const behind = matchedText.slice(1);
  if (matchStart < at && isParticleBehindSuffix(behind)) {
    const isSuffix = readingBehindTime(text.slice(0, matchStart), matchedText[0]);
    return isSuffix ? answerWith(behind, matchStart + 1) : null;
  }
  const reading = readingBehindTime(text.slice(0, at), text.charAt(at));
  if (!reading) return null;
  if (matchStart === at && behind && !isParticleBehindSuffix(behind)) return null;
  if (matchStart < at) {
    const front = counterBehindNumber(
      text.slice(0, matchStart),
      text.slice(matchStart, at),
      text.slice(at),
    );
    const isReadSo = !!front && !!found?.kana[0]?.text.startsWith(front);
    if (isReadSo || [...matchedText].some(isOfNumber)) return null;
  }
  return answerWith(text[at], at, reading);
}

/**
 * あなた where the answer to a tap on た was たは 他派, and は where it is on は. The first letter of the answer is
 * tapped for the word it cuts, and the first of that word for whether it is one. `tapOnce` asks no
 * other, so that is three walks at the most, and as many again for a text in old forms.
 */
async function wordThatIsCut(
  text: string,
  tapOffset: number,
  answer: LookupResult | undefined,
  dictDb: ReaderSqlDb,
  extDb: ReaderSqlDb | null | undefined,
  caches: TapCaches,
): Promise<LookupResult | null> {
  const start = answer?.matchStart ?? tapOffset;
  if (!answer || start >= tapOffset) return null;
  if (!mayCutWord(text.slice(0, start), answer.matchedText)) return null;
  const end = start + answer.matchedText.length;

  const [word] = await tapOnce(text, start, dictDb, extDb, undefined, caches);
  const wordStart = word?.matchStart ?? start;
  if (wordStart >= start) return null;
  const wordEnd = wordStart + word.matchedText.length;
  if (wordEnd <= start || wordEnd >= end) return null;
  const left = text.slice(wordEnd, end);
  const behind = wordBehindCutWord(word.matchedText, start - wordStart, left, text.slice(end));
  if (!behind) return null;

  const [own] = await tapOnce(text, wordStart, dictDb, extDb, undefined, caches);
  if (own?.matchStart !== wordStart || own.matchedText !== word.matchedText) return null;
  if (tapOffset < wordEnd) return word;

  const found = await caches.entries.lookupOnce(behind);
  const particles = found.filter(isFunctionWord);
  const entries = particles.length > 0 || wordEnd + behind.length === end ? particles : found;
  if (entries.length === 0) return null;
  return asWordLookupResult({
    matchedText: behind,
    entries: sortEntriesForMatchedSurface(entries, behind, text.slice(wordEnd + behind.length)),
    deinflectReasons: [],
    matchStart: wordEnd,
  });
}

/**
 * The な of 静かな, 面白そうな話 and 予定なのか, which is a form of だ, and not "don't" as in 行くな. That one stands behind
 * a verb, so the word in front says it.
 */
async function naOfAdjective(
  text: string,
  tapOffset: number,
  answer: LookupResult | undefined,
  dictDb: ReaderSqlDb,
  extDb: ReaderSqlDb | null | undefined,
  caches: TapCaches,
): Promise<LookupResult | null> {
  if (answer?.matchedText !== "な" || tapOffset === 0) return null;
  const [front] = await tapOnce(text, tapOffset - 1, dictDb, extDb, undefined, caches);
  const start = front?.matchStart ?? tapOffset - 1;
  if (!front || start + front.matchedText.length !== tapOffset) return null;
  // が is also 我, which is an adjective.
  if (/^[ぁ-ゖ]$/.test(front.matchedText)) return null;
  const [word] = front.entries;
  if (!word) return null;
  const behind = text.slice(tapOffset + 1);
  // 高そうな and 降りそうな go on, and 今度話そうな。 does not: that one is "let us".
  const looksSo = front.matchedText.endsWith("そう");
  if (
    looksSo &&
    !/^(?!と(?![きこ])|[っよぁ])[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(
      behind,
    )
  )
    return null;
  // 心配するな is found under 心配.
  if (!looksSo && front.deinflectReasons.length > 0) return null;
  const isAdjective = looksSo || hasPos(word, /^adj-na$/);
  const isBeforeNoun =
    (hasFirstTag(word, /^(?:n|n-suf|suf|adj-no)$/) &&
      /^[のん\p{Script=Han}\p{Script=Katakana}]/u.test(behind)) ||
    (hasFirstTag(word, /^pn$/) && /^[のん]/.test(behind));
  if (!isAdjective && !isBeforeNoun) return null;
  const copula = (await caches.entries.lookupOnce("だ")).find((entry) => hasPos(entry, /^cop$/));
  return copula ? { ...answer, entries: [copula, ...answer.entries] } : null;
}

/**
 * The particle that a tap took for the front of a word: か of わからない is かわ 川 to it, and は of
 * とても はと 鳩. The next character knows better, if a word begins there that reaches further. It is
 * asked by `tapOnce`, which asks no other, so a row of particles costs one tap more and not a row.
 */
async function particleBeforeWord(
  text: string,
  tapOffset: number,
  answer: LookupResult | undefined,
  dictDb: ReaderSqlDb,
  extDb: ReaderSqlDb | null | undefined,
  caches: TapCaches,
): Promise<LookupResult | null> {
  if (!answer || answer.matchStart !== tapOffset || answer.matchedText.length < 2) return null;
  if (!PARTICLE_OF_ONE_KANA.test(answer.matchedText)) return null;
  // Only the と of a quotation stands behind a pause, so とても before 良い is とても there.
  if (/(^|[\s、。，．！？!?…―「『（(])$/.test(text.slice(0, tapOffset))) return null;
  const next = tapOffset + 1;
  const [word] = await tapOnce(text, next, dictDb, extDb, undefined, caches);
  if (word?.matchStart !== next) return null;
  if (word.matchedText.length < answer.matchedText.length) return null;
  const particle = text[tapOffset];
  const entries = await caches.entries.lookupOnce(particle);
  if (entries.length === 0) return null;
  return asWordLookupResult({
    matchedText: particle,
    entries: sortEntriesForMatchedSurface(entries, particle, text.slice(next)),
    deinflectReasons: [],
    matchStart: tapOffset,
  });
}

/** `answer` with the reading first that the count has on the page, さんぞく for 三足. Null if it stays. */
async function asCounted(
  answer: LookupResult,
  count: CountOnPage,
  read: () => Promise<string | null>,
): Promise<LookupResult | null> {
  const [entry, ...others] = answer.entries;
  if (!entry || entry.kana.length < 2) return null;
  const counted = await read();
  const said = entry.kana.find(({ text }) => text === counted);
  if (!said || said === entry.kana[0] || !isSaidAsCounted(said.text, entry.kana[0].text, count))
    return null;
  const kana = [said, ...entry.kana.filter((other) => other !== said)];
  return { ...answer, entries: [{ ...entry, kana }, ...others] };
}

/**
 * The count under the tap where the answer is only a piece of it: the word that it is, or its
 * counter with the reading of the whole, 18歳 as 歳.
 */
async function countUnderTap(params: {
  text: string;
  tapOffset: number;
  answer: { start: number; length: number; result: LookupResult } | null;
  extDb: ReaderSqlDb | null | undefined;
  lookupOnce: LookupWord;
  lookupCuttable: (words: string[]) => Promise<Map<string, ReaderDictEntry[]>>;
}): Promise<LookupResult | null> {
  const { text, tapOffset, answer, extDb, lookupOnce, lookupCuttable } = params;
  const count = extDb && countAt(text, tapOffset);
  if (!count) return null;
  const { start, end, counter, counterReading, isRestOfRange: isRest } = count;
  if (answer && answer.start < start) return null;
  const answerWith = (
    entries: ReaderDictEntry[],
    word: string,
    to = end,
    countReading?: string,
  ): LookupResult =>
    asWordLookupResult({
      matchedText: text.slice(start, to),
      entries: sortEntriesForMatchedSurface(entries, word, text.slice(to)),
      deinflectReasons: [],
      matchStart: start,
      countReading,
    });
  if (answer?.start === start && answer.length >= end - start) {
    // ８頭 is no 八頭 やつがしら, and ８巻 no はちまち. In kanji they may be.
    const mayBeOther = isAlsoAWord(counter) && /[0-9０-９]/.test(text.slice(start, end));
    if (!mayBeOther && answer.length === end - start)
      return asCounted(answer.result, count, () => readCount(count, extDb, lookupOnce));
    if (!mayBeOther || answer.length > end - start) return null;
    const counted = await readCount(count, extDb, lookupOnce);
    const readings = answer.result.entries.flatMap(({ kana }) => kana.map(({ text }) => text));
    if (!counted || readings.includes(counted)) return null;
    const entries = (await lookupOnce(counter)).filter(({ kana }) =>
      kana.some(({ text }) => text === counterReading),
    );
    return entries.length > 0 ? answerWith(entries, counter, end, counted) : null;
  }
  const wordTo = async (to: number): Promise<LookupResult | null> => {
    const written = text.slice(start, to);
    if (isListedOtherwise(written, text.slice(0, start), text.slice(to))) return null;
    if (isNounBeforeVerb(written, text.slice(to))) return null;
    for (const word of [inDictionaryDigits(written, text.slice(0, start)), written]) {
      const entries = word ? await lookupOnce(word) : [];
      if (word && entries.length > 0) return answerWith(entries, word, to);
    }
    return null;
  };
  const after = /^[\u4e00-\u9fff]{0,3}/.exec(text.slice(end))![0];
  // 2年生 on 年 too, where 年生 is found.
  for (let more = isRest ? 0 : after.length; more > 0; more--) {
    const longer = await wordTo(end + more);
    if (longer) return longer;
  }
  const found = await lookupCuttable(wordsOutOfCounter(counter, text.slice(end)));
  if ([...found.values()].some((entries) => entries.some(({ common }) => common))) return null;
  // 歳未満 hides 20歳 from a tap on 歳 in 20歳未満.
  const word = isRest ? null : await wordTo(end);
  if (word) return word;
  const entries = (await lookupOnce(counter)).filter(({ kana }) =>
    kana.some(({ text }) => text === counterReading),
  );
  if (isRest) {
    // 人 in 十二、三人 is にん still, and not ひと.
    const matchStart = end - counter.length;
    if (tapOffset < matchStart || entries.length === 0) return null;
    return { ...answerWith(entries, counter), matchedText: counter, matchStart };
  }
  const countReading = entries.length > 0 && (await readCount(count, extDb, lookupOnce));
  return countReading ? answerWith(entries, counter, end, countReading) : null;
}

/** 試食会って何？ and 健太って誰 quote a noun or a name. In 夕飯作って待つ and 今行って何する is a verb. */
const ASKS_WHAT_IT_IS =
  /^(?:誰|だれ|どんな|どういう|(?:何|なに|どこ|いつ)(?:[？?。！!」]|だ|で|な|$))/;

/**
 * Whether a common verb or adjective begins at `start` with other kanji in front: 聞いた in 名前聞いた. Not where
 * a longer one ends with it, 年老いた, or a noun with its kanji, 不安そう and 九死のうち, nor where a longer word
 * begins with it, 出てい of 出ていく, or a name does, 太く of 健太くん.
 */
async function isVerbBehindKanji(
  text: string,
  start: number,
  surface: string,
  candidates: TapCandidate[],
  lookupOnce: LookupWord,
): Promise<boolean> {
  if (!tapCandidateStartsMidKanjiRun(text, start)) return false;
  const after = text.slice(start + surface.length);
  if (/さ$/.test(surface) ? /^[んまえ]/.test(after) : /く$/.test(surface) && after[0] === "ん")
    return false;
  if (surface.endsWith("って") && ASKS_WHAT_IT_IS.test(after)) return false;
  const verbs: string[] = [];
  for (const candidate of candidates) {
    const { word, reasons } = candidate;
    if (candidateIsGuess(candidate) || reasons.length === 0) continue;
    if (!isClearlyVerbForm(word, reasons)) continue;
    const isCommonVerb = (await lookupOnce(word)).some(
      (entry) =>
        entry.common &&
        entryInflects(entry) &&
        !isExpression(entry) &&
        entryAdmitsTapInflection(candidate, entry),
    );
    if (isCommonVerb) verbs.push(word);
  }
  if (verbs.length === 0) return false;
  for (let more = 1; more <= Math.min(3, after.length); more++) {
    if ((await lookupOnce(surface + after.slice(0, more))).length > 0) return false;
  }

  let end = start;
  while (end < text.length && isKanjiChar(text[end])) end++;
  for (let from = start - 1; from >= Math.max(0, start - 6) && isKanjiChar(text[from]); from--) {
    const isWholeRun = from === 0 || !isKanjiChar(text[from - 1]);
    const nouns = await lookupOnce(text.slice(from, end));
    if (nouns.some(({ common }) => common || isWholeRun)) return false;
    for (const verb of verbs) {
      if ((await lookupOnce(text.slice(from, start) + verb)).some(entryInflects)) return false;
    }
  }
  return true;
}

const hasFirstTag = ({ senses }: ReaderDictEntry, tags: RegExp) =>
  !!senses[0]?.partOfSpeech?.some((tag) => tags.test(tag));
/** Verbs and adjectives of JLPT N5 and N4, which pages write in kana though they have kanji: よい, くる, つく. */
const isBasicVerb = (entry: ReaderDictEntry) => (entry.jlptLevel ?? 0) >= 4 && entryInflects(entry);

/** Behind these はいる is 入る without its に, 風呂はいる and カフェはいる, and not は and 居る. */
const PLACE_TO_ENTER = new RegExp(
  "(?:風呂|湯|温泉|海|部屋|家|学校|[大中]学|高校|会社|車|部活|布団|改札|玄関|寺|給料|[店館屋室所部園院]|店内|(?<![㐀-鿿])中|" +
    "プール|トイレ|ベッド|カフェ|コンビニ|スーパー|スタバ|マック|レストラン|サウナ|ホテル|ジム|サークル|シフト)$",
);
/** Behind these はいった is は and 言った, and not in 給料はいった and お客さんはいった. */
const PERSON =
  /(?:[彼僕俺私父母兄姉弟妹君者]|彼女|[彼女僕俺奴れ]ら|先生|(?<!客)(?:さん|様)|ちゃん|くん|さま)$/;

/** What one needs and does not enter, though it ends like a place: 全部はいらない and 入院はいりますか. Not 荷物が全部はいらない. */
const IS_NEEDED = /(?:(?:^|[^\p{L}]|(?<!に)[はも]|[うれ])[全一]部|[入退通]院)$/u;

/** Whether はいる in one of its forms is は and 居る, 要る or 言う where it stands, 猫はいる and 薬はいらない. */
function isHaAndIru(span: string, before: string): boolean {
  if (/^はいっ[たて]/.test(span)) return PERSON.test(before);
  if (/^はい(?:らな|りま[すせ])/.test(span) && IS_NEEDED.test(before)) return true;
  return /^はい(?:る|らな|り(?:ます|ません$))/.test(span) && !PLACE_TO_ENTER.test(before);
}

/**
 * The words that go before a common word as long as they and the particle, counted in reader-lookup-decisions.md: なる
 * before 担う in 医者になった, but not なす before 話す in 俺はなす, nor かい before でかい in 声でかい.
 */
const OFTEN_BEHIND_PARTICLE = new Set(
  (
    "ない なる ある いる いう いく くる くれる する できる される すぎる やめる つく あく かかる かける いい よい いや " +
    "いけない たいした そうした もう どう そう こう また まず たった どうして いくつ たいてい うち せい むしろ むだ"
  ).split(" "),
);

/** なれて is 慣れる and no form of なる, and あってる 合ってる, as ある has none in ている. */
const isOftenBehindParticle = ({ word, reasons }: TapCandidate) =>
  OFTEN_BEHIND_PARTICLE.has(word) &&
  !reasons.includes("potential") &&
  !(word === "ある" && reasons.some((reason) => reason.startsWith("te-iru")));

/** What a span may go on with behind a usual word: 波動 with する in は|どう|する, and は|どうして|いる. */
const SURU_OR_IRU = /^(?:する|し[てたよなま]|でき|い?[るた]|い[てなま])/;

/** Forms of する, which are too short and too many to be found as the word behind a particle. */
const NI_AND_SURU = /^にし[てたなま]/;

/**
 * Phrases with 気が behind と, いないと|きがついた, where とき could be 時. Not what is said of 時: ときがある, ときがくる,
 * ときがたつ, ときがすぎる and ときがつづく.
 */
const KI_GA_PHRASE = /^きが(?!あ[るっり]|き[たてま]|くる|た[つちっ]|すぎ|つづ|な[いか])/;

interface WordBehindParticle {
  end: number;
  /** Whether it goes before a common word too, 担う in になった. */
  isUsual: boolean;
  /** Where the word in front of the particle begins, if `startOfKanaBeforeParticle` or the dictionary has it, else the particle. */
  front: number;
}
const NO_WORD_BEHIND: WordBehindParticle = { end: 0, isUsual: false, front: Infinity };

/**
 * The longest common word that begins behind the particle at `start`, いつも in 彼女はいつも. It is
 * one that is written in kana, not 板 for いた, a basic verb or an adverb: この, まだ, いる in its forms, まったく.
 */
async function findWordBehindParticle(
  text: string,
  start: number,
  { lookupOnce, prefetch }: TapCaches["entries"],
): Promise<Omit<WordBehindParticle, "front">> {
  // No word begins with ん or っ: 癌 in からだの|がん|だ is not が and んだ. And 足もむだけ is 揉む, 酒のむだろう 飲む.
  const kana =
    /^(?![んっぁぃぅぇぉゃゅょー]|むだ(?:け(?!ど)|ろ))[ぁ-ゖー]{2,8}/.exec(
      text.slice(start + 1),
    )?.[0] ?? "";
  const words: { end: number; candidate: TapCandidate }[] = [];
  const [before, onPage] = [text.slice(0, start + 1), text.slice(start + 1)];
  for (let length = kana.length; length >= 2; length--) {
    for (const candidate of deinflect(kana.slice(0, length))) {
      const { word, reasons } = candidate;
      // とき|とった, and not と|きとった.
      const mayBeToru = reasons[0] === TE_ORU_REASON;
      if (mayBeToru && isNoFormHere(candidate, kana.slice(0, length), before, onPage)) continue;
      if (reasons.length > 0 && !isClearlyVerbForm(word, reasons)) continue;
      words.push({ end: start + 1 + length, candidate });
    }
  }
  await prefetch(words.map(({ candidate }) => candidate.word));
  const isThere = async (candidate: TapCandidate) =>
    (await lookupOnce(candidate.word)).some((entry) => {
      if (!entry.common || !entry.kana.some(({ text }) => text === candidate.word)) return false;
      if (candidate.reasons.length === 0)
        return (
          OFTEN_BEHIND_PARTICLE.has(candidate.word) ||
          isWrittenInKana(entry) ||
          hasFirstTag(entry, /^adv$/) ||
          isBasicVerb(entry)
        );
      return (
        (isWrittenInKana(entry) || isBasicVerb(entry)) &&
        entryInflects(entry) &&
        entryAdmitsTapInflection(candidate, entry)
      );
    });
  let end = 0;
  for (const { end: thisEnd, candidate } of words) {
    if (end > thisEnd) break;
    if (!(await isThere(candidate))) continue;
    if (isOftenBehindParticle(candidate)) return { end: thisEnd, isUsual: true };
    end = thisEnd;
  }
  return { end, isUsual: false };
}

interface Offer {
  word: string;
  result: LookupResult;
  score: number;
}

/** The offers for a span, or the one for the word `formOf`, with what was first behind its first entry. */
function offersOfForm(offers: Offer[], formOf: string | null): Offer[] {
  const meant = offers.find(({ word }) => word === formOf);
  if (!meant) return offers;
  const others = offers.filter((offer) => offer !== meant).sort((a, b) => b.score - a.score);
  const [first, ...rest] = meant.result.entries;
  const entries = new Map(
    [first, ...others.slice(0, 1).map(({ result }) => result.entries[0]), ...rest]
      .concat(others.flatMap(({ result }) => result.entries))
      .map((entry) => [entry.id, entry]),
  );
  const score = Math.max(...offers.map((offer) => offer.score));
  return [{ ...meant, score, result: { ...meant.result, entries: [...entries.values()] } }];
}

function boundariesOf(text: string, { boundaries }: TapCaches) {
  const known = boundaries.get(text) ?? makeWordBoundaries(text);
  boundaries.set(text, known);
  return known;
}

/** What a verb goes on with behind its stem: 書き留め|た, 駆け出し|ます, but not the plural of 落ちこぼれ|たち. */
const BEHIND_STEM = /^(?:た(?!ち)|[てろ]|な[いかくけ]|ま[すしせ]|よう|れば|られ|ちゃ|ず)/;
const STEM_ENDINGS = new Map(
  [..."いきぎしちにびみり"].map((i, at) => [i, "うくぐすつぬぶむる"[at]]),
);

/** Whether a noun is the stem of this verb: 駆け出し of 駆け出す, but 集い not of 集く. */
function isStemOf(noun: string, { kanji, kana }: ReaderDictEntry): boolean {
  const godan = noun.slice(0, -1) + STEM_ENDINGS.get(noun.slice(-1));
  return [...kanji, ...kana].some(({ text }) => text === `${noun}る` || text === godan);
}

/**
 * The longer word that an answer is only the beginning or the end of: いちいち for いちい 一位, or the verb 書き留めた for the
 * noun 書留. Not a word and its particle, どれ|も.
 */
async function longerWord(
  text: string,
  { matchStart = 0, matchedText, deinflectReasons, entries }: LookupResult,
  { isDearer, isPart, isUnsure, isWord, leavesWords }: ReturnType<typeof makeWordBoundaries>,
  refused: Set<string>,
  walk: () => Promise<LookupResult[]>,
): Promise<LookupResult[] | null> {
  const end = matchStart + matchedText.length;
  // さかさ leaves a scrap of さかさま. からい in おしおはからい does not, and is common enough to stand beside はからい.
  const isShort =
    /^[ぁ-ゖー]{2,}$/.test(matchedText) &&
    isPart(matchStart, end) &&
    !isUnsure(matchStart, end) &&
    (!leavesWords(matchStart, end) || isDearer(matchStart, end, false, !!entries[0]?.common));
  const isStem = deinflectReasons.length === 0 && BEHIND_STEM.test(text.slice(end));
  if (!isShort && !isStem) return null;
  refused.add(`${matchStart}:${matchedText.length}`);
  for (let tries = 0; tries < 3; tries++) {
    const found = await walk();
    if (found.length === 0) return null;
    const { matchStart: start = 0, matchedText: longer, deinflectReasons: reasons } = found[0];
    const longerEnd = start + longer.length;
    if (isStem && start === matchStart && longerEnd > end && reasons.length > 0)
      return isStemOf(matchedText, found[0].entries[0]) ? found : null;
    // できました gives way to another form of 出来る, and not to one of てく.
    const isFormOfOther = reasons.length > 0 && found[0].entries[0]?.id !== entries[0]?.id;
    // In いくらかんがえても and いくらかお the か begins the next word, and in いくらかの it does not.
    const rest = start === matchStart ? text.slice(end, longerEnd) : "";
    const behind = text.slice(longerEnd);
    const isWithParticle =
      /^[もはがを]$/.test(rest) ||
      (rest === "か" && /^[ぁ-ん]/.test(behind) && !/^[はがをのにもで]/.test(behind));
    // たまえ in たまえさん is 玉恵, and not 給え.
    const isNameHere = TITLE_BEHIND_NAME.test(text.slice(longerEnd - 1));
    // あのような is one word of the division, and あのよう leaves only its な, but あのよ あの世 a scrap.
    const isWhole =
      isWord(start, longerEnd) ||
      (isPart(start, longerEnd) && leavesWords(start, longerEnd) && !leavesWords(matchStart, end));
    if (isShort && isWhole && start <= matchStart && end <= longerEnd)
      return isFormOfOther || isWithParticle || isNameHere ? null : found;
    if (refused.has(`${start}:${longer.length}`)) return null;
    refused.add(`${start}:${longer.length}`);
  }
  return null;
}

/**
 * What `smartLookupWithOffset` finds before it asks the next character. An answer that is cut out of the words of the
 * page is refused and the next one taken, and kept only if there is no other.
 */
async function tapOnce(
  text: string,
  tapOffset: number,
  dictDb: ReaderSqlDb,
  extDb: ReaderSqlDb | null | undefined,
  precomputedOkuriganaStarts: ReadonlySet<number> | undefined,
  caches: TapCaches,
): Promise<LookupResult[]> {
  const boundaries = boundariesOf(text, caches);
  const refused = new Set<string>();
  const walk = () =>
    longestFromTap(text, tapOffset, dictDb, extDb, precomputedOkuriganaStarts, caches, refused);
  const first = await walk();
  let doubtful: LookupResult[] | undefined;
  for (let found = first; found.length > 0; found = await walk()) {
    const { matchStart = tapOffset, matchedText } = found[0];
    const end = matchStart + matchedText.length;
    if (found === first) {
      const { deinflectReasons, entries } = found[0];
      const isPhrase = isPhraseAsWritten(matchedText, deinflectReasons, entries, () =>
        boundaries.leavesWords(matchStart, end),
      );
      const isCommon = !!entries[0]?.common;
      if (!boundaries.isCut(matchStart, end, isPhrase, isCommon))
        return (await longerWord(text, found[0], boundaries, refused, walk)) ?? found;
    }
    if (found !== first && !boundaries.crosses(matchStart, end)) {
      // 風波 ふうは is seldom meant by ふう|は. ある of じゃ|あるまい is right, but おか of おかげ is found before おかげ.
      const isDoubtful =
        boundaries.isPart(matchStart, end) ||
        (boundaries.joins(matchStart, end) &&
          !found[0].entries.some((e) => e.common || isFunctionWord(e)));
      if (!isDoubtful) return found;
      if (matchedText.length > 1) doubtful ??= found;
    }
    if (refused.has(`${matchStart}:${matchedText.length}`)) break;
    refused.add(`${matchStart}:${matchedText.length}`);
  }
  return doubtful ?? first;
}

/** The best word around a tap, from the longest span to the shortest. */
async function longestFromTap(
  text: string,
  tapOffset: number,
  dictDb: ReaderSqlDb,
  extDb: ReaderSqlDb | null | undefined,
  precomputedOkuriganaStarts: ReadonlySet<number> | undefined,
  caches: TapCaches,
  refused: ReadonlySet<string>,
): Promise<LookupResult[]> {
  const negativeScopeParticle = await lookupNegativeScopeParticleAtTap(text, tapOffset, dictDb);
  if (negativeScopeParticle) return [asWordLookupResult(negativeScopeParticle)];

  const kanjiCache = caches.kanji;
  const { lookupOnce, prefetch } = caches.entries;
  // 10人 cuts 人気 in 10人気. A counter or suffix is not cut: 30分|間, 11時|半.
  const lookupCuttable = async (words: string[]) => {
    const found = await lookupExactJapaneseMany(dictDb, words);
    return new Map([...found].map(([word, entries]) => [word, entries.filter((e) => !isTail(e))]));
  };
  const cutsWordHere = async (start: number, end: number) => {
    // 深すぎる is cut out of 意味深すぎる, though that is no common word. 過ぎ is no kanji of it.
    const isTooMuch = BEFORE_TOO_MUCH.test(text.slice(start, end));
    const line = isTooMuch ? text.replaceAll("過ぎ", "すぎ") : text;
    const words = kanjiWordsAtEdges(line, start, end);
    if (words.length === 0) return false;
    // 事實 in その事實 is listed as 事実.
    const spellings = (word: string) => [word, wordInNewForms(word) ?? word];
    const found = await lookupCuttable([...new Set(words.flatMap(spellings))]);
    // 朝食 is no word in 朝|食べに行く.
    const isNoWord = (word: string) => {
      const at = line.lastIndexOf(word, end - 1);
      return at >= 0 && isNounBeforeVerb(word, line.slice(at + word.length));
    };
    const isWord = (word: string) =>
      !isNoWord(word) &&
      spellings(word).some((spelling) =>
        found.get(spelling)?.some((entry) => entry.common || isTooMuch),
      );
    if (!cutsKanjiWord(line, start, end, isWord, () => false)) return false;

    const verbForms = new Set<string>();
    for (const form of verbFormsAtEdges(line, start, end)) {
      for (const candidate of deinflect(form)) {
        if (dependsOnPlace(candidate) || !isClearlyVerbForm(candidate.word, candidate.reasons))
          continue;
        const verbs = (await lookupOnce(candidate.word)).filter(
          (entry) => entry.common && entryInflects(entry) && !isExpression(entry),
        );
        if (verbs.some((entry) => entryAdmitsTapInflection(candidate, entry))) verbForms.add(form);
      }
    }
    return cutsKanjiWord(line, start, end, isWord, (form) => verbForms.has(form));
  };
  // はい is no word in 彼女はいつも, nor はこ in 私はこの. には, でした, とか, もう and にとって are.
  const wordsBehind = new Map<number, WordBehindParticle>();
  /** Where a noun like 香り or 金持ち begins, whose last letters are kana, or -1. */
  const startOfNounWithKana = async (particle: number) => {
    const words = maybeNounsBeforeParticle(text, particle);
    await prefetch(words);
    const isNoun = (entry: ReaderDictEntry) =>
      hasFirstTag(entry, /^(?:n|n-suf|adj-na|adj-no|num|ctr|pn)$/);
    for (const word of words) {
      const entries = await lookupOnce(word);
      if (entries.some((entry) => entry.kanji.some((k) => k.text === word) && isNoun(entry)))
        return particle - word.length;
    }
    return -1;
  };
  const findBehindParticle = async (particle: number): Promise<WordBehindParticle> => {
    let front = startOfKanaBeforeParticle(text, particle);
    if (front < 0 && isParticleBehindNoun(text, particle)) front = particle;
    if (front < 0) front = await startOfNounWithKana(particle);
    if (front < 0) return NO_WORD_BEHIND;
    return { ...(await findWordBehindParticle(text, particle, caches.entries)), front };
  };
  const wordBehindParticle = async (particle: number) => {
    const word = wordsBehind.get(particle) ?? (await findBehindParticle(particle));
    wordsBehind.set(particle, word);
    return word;
  };
  // 死のう in 九死のうち. No other verb has a form in の.
  const isNounAndNo = async (start: number, end: number) =>
    text.slice(start, end) === "死のう" &&
    tapCandidateStartsMidKanjiRun(text, start) &&
    end < (await wordBehindParticle(start + 1)).end;
  const isPhraseOrParticle = (entry: ReaderDictEntry) =>
    hasFirstTag(entry, /^(?:prt|conj|cop|exp|adv|aux)/);
  /** Whether `span` is a form of a word that is meant. */
  const hasFormOf = async (
    span: string,
    isMeant: (entry: ReaderDictEntry, form: TapCandidate) => boolean,
  ) => {
    const forms = deinflect(span);
    await prefetch(forms.map(({ word }) => word));
    for (const form of forms) {
      const entries = await lookupOnce(form.word);
      if (entries.some((entry) => isMeant(entry, form) && entryAdmitsTapInflection(form, entry)))
        return true;
    }
    return false;
  };
  // As long as the word behind the particle: になった is に and なった, but である, となる and できた are one. にない is
  // no 煮ない, nor はこう 履こう where the sentence goes on.
  const isOneWord = async (start: number, span: string, isUsual: boolean) => {
    if (span === "にない") return false;
    if (span === "はこう" && /^(?![よかぜとねっ]|な(?!\p{L}))\p{L}/u.test(text.slice(start + 3)))
      return false;
    const isBasicHere = ({ word }: TapCandidate, entry: ReaderDictEntry) =>
      isBasicVerb(entry) && (word !== "はいる" || !isHaAndIru(span, text.slice(0, start)));
    return hasFormOf(
      span,
      (entry, form) =>
        isPhraseOrParticle(entry) ||
        (isUsual ? isBasicHere(form, entry) : entry.common || entry.jlptLevel !== null),
    );
  };
  const endsInsideWordBehindParticle = async (start: number, span: string) => {
    if (!/^[ぁ-ゖー]{2,}$/.test(span) || span.startsWith("でし")) return false;
    const { end, isUsual } = await wordBehindParticle(start);
    const rest = text.slice(end, start + span.length);
    if (end < start + span.length && !(isUsual && SURU_OR_IRU.test(rest))) return false;
    if (end <= start + span.length && (await isOneWord(start, span, isUsual))) return false;
    return !(await lookupOnce(span)).some(
      (entry) =>
        entry.common &&
        entry.kana[0]?.text === span &&
        (hasFirstTag(entry, /^(?:prt|conj|cop|exp)/) ||
          (hasFirstTag(entry, /^adv/) && isWrittenInKana(entry))),
    );
  };
  /**
   * Whether a span begins inside the word before a particle and ends in the word behind it: 気配 in とき|は|いつも, 犬 in
   * きれい|に|して, 野川 in する|の|が|わかった. くもり and のはら go on behind も and は with no word, and きもの behind と is one itself.
   */
  const beginsInsideWordInFront = async (start: number, span: string) => {
    if (!/^[ぁ-ゖー]{2,}$/.test(span)) return false;
    const end = start + span.length;
    // The one verb whose form looks like の and も: 早くのもうって, but するのもうまい.
    if (span === "のもう" && /^(?:っ[てた]|と|[よかぜねな])/.test(text.slice(end))) return false;
    for (let particle = start + 1; particle < end; particle++) {
      if (!/[はがもにでとの]/.test(text[particle])) continue;
      const word = await wordBehindParticle(particle);
      if (word.front > start || (word.end < end && !NI_AND_SURU.test(text.slice(particle))))
        continue;
      if (word.front === start && particle > start + 1 && end > particle + 1) continue;
      const isSureOfFront = hasKanji(text.slice(word.front, particle));
      return !(await hasFormOf(
        span,
        (entry, form) =>
          // 意に沿う is none in きれいにそうじする.
          (isPhraseOrParticle(entry) &&
            (word.front === start || isWrittenInKana(entry) || KI_GA_PHRASE.test(span))) ||
          (!isSureOfFront &&
            span.length > 2 &&
            form.word === span &&
            entry.common &&
            entry.kana[0]?.text === span),
      ));
    }
    return false;
  };
  const tapSurfaces = new Set<string>();
  for (let len = Math.min(text.length, 15); len >= 1; len--) {
    const minStart = Math.max(0, tapOffset - len + 1);
    const maxStart = Math.min(tapOffset, text.length - len);
    for (let start = Math.min(tapOffset, maxStart); start >= minStart; start--) {
      tapSurfaces.add(text.slice(start, start + len));
    }
  }
  const counterHints = await counterHintsOf([...tapSurfaces], extDb, caches.hints);
  const okuriganaStarts =
    precomputedOkuriganaStarts ??
    (await findOkuriganaStarts(text, tapOffset, prefetch, lookupOnce));
  let bestOverall: { result: LookupResult; score: number; length: number; start: number } | null =
    null;
  // Tap scope, not span scope. Per span, a guess is only ever compared with a
  // literal at the SAME characters, and a common guess one character in then
  // outscores a rare longer literal — commonness pays 120, the extra character
  // 100 — so 要求にこたえられなく answered 耐える off たえられなく. The walk is
  // longest-first, so the longer literal is always seen first.
  let literalMatched = false;
  // Starts where a longer word also reads as a count: いっぽう is 一方 and 一包, so
  // 一歩 is not paid for its front. A word that is no count, 一刻 in いっこください,
  // proves nothing against 一個.
  const longerCountStarts = new Set<number>();
  // The が of 天気がよい, known from 気がよい. No noun or verb begins there, as がよい 通い, but について may.
  const particleStarts = new Set<number>();

  for (let len = Math.min(text.length, 15); len >= 1; len--) {
    // Valid start positions: substring must contain the tap position
    const minStart = Math.max(0, tapOffset - len + 1);
    const maxStart = Math.min(tapOffset, text.length - len);
    let bestForLength: {
      result: LookupResult;
      score: number;
      length: number;
      start: number;
    } | null = null;

    // Left to right, so an equal score resolves to the leftmost span. Walking
    // outward from the tap instead made the winner depend on which character
    // was touched, since the comparison below only replaces on a strict win.
    const spans: { start: number; substr: string; candidates: TapCandidate[] }[] = [];
    for (let start = minStart; start <= maxStart; start++) {
      // A span that begins inside a word is not a worse answer, it is not an
      // answer: 死ぬまで has no span starting at its ぬ. Scoring it down is not
      // enough, because the walk stops at the first span two characters longer
      // than the best and a condemned span would still shield the rest.
      if (okuriganaStarts.has(start) || refused.has(`${start}:${len}`)) continue;
      const substr = text.slice(start, start + len);
      if (startsInHiraganaAndReachesKatakana(substr, text.slice(start + len, start + len + 2)))
        continue;
      if (endsInsideNumber(substr, text.slice(start + len))) continue;
      if (stopsInsideDigits(substr, text.slice(start + len))) continue;
      if (runsAcrossWords(text, start, start + len)) continue;
      if (await endsInsideWordBehindParticle(start, substr)) continue;
      if (await beginsWithSuffix(text, start, substr, dictDb, lookupOnce)) continue;
      if (await beginsInsideWordInFront(start, substr)) continue;
      if (await cutsNumber(text.slice(0, start), substr, lookupOnce)) continue;
      const { inflected, respelled } = await readingsOfSpan(substr, dictDb, caches);
      const candidates = [...inflected];
      const inDigits = inDictionaryDigits(substr, text.slice(0, start));
      if (inDigits && (await lookupOnce(inDigits)).length > 0) {
        // Only what follows: 今1 of 今10時 would count as 今一.
        if (!(await spanCutsAWord(text.slice(start), 0, len, lookupCuttable))) {
          candidates.push({ word: inDigits, reasons: [], inDigits: true });
        }
      }
      candidates.push(...respelled);
      if (BEFORE_ZARU_WO_ENAI.test(text.slice(start + len))) {
        // Not 延期せ: the せ is of the phrase せざるを得ない.
        const forms = deinflect(`${substr}ざる`).filter(({ reasons }) => reasons.length > 0);
        candidates.push(...forms.filter(({ reasons }) => !reasons.includes(SURU_NOUN_REASON)));
      }
      // No rule makes する of し, which is mostly the particle or a part of another word.
      if (substr === "し" && wordOfForm(substr, text.slice(0, start), "") === "する")
        candidates.push({ word: "する", reasons: ["masu-stem"], entryMask: SURU_ITSELF });
      spans.push({ start, substr, candidates });
    }
    await prefetch(spans.flatMap((span) => span.candidates.map((candidate) => candidate.word)));

    const countStarts: number[] = [];
    for (const { start, substr, candidates: unordered } of spans) {
      const candidates = await candidatesHere(
        unordered,
        text.slice(0, start),
        text.slice(start),
        lookupOnce,
      );
      // Candidates are ordered literal-first, so the span as written has always
      // been asked about by the time a deinflected reading of it is scored.
      let entriesAsWritten: ReaderDictEntry[] = [];
      let meant: { candidate: TapCandidate; score: number } | null = null;
      // Candidates are ordered literal-first. A particle swap is a guess about
      // what the book meant, so it is only allowed to speak when reading the
      // span as written found nothing — にしては is an entry in its own right
      // and must not be answered with にしても, which merely happens to be the
      // commoner of the two.
      let isCut: boolean | null = null;
      let isVerb: boolean | null = null;
      const offers: Offer[] = [];
      const formOf = wordOfForm(substr, text.slice(0, start), text.slice(start + len));
      const isVerbHere = async () =>
        (isVerb ??= await isVerbBehindKanji(text, start, substr, candidates, lookupOnce));
      for (const candidate of candidates) {
        const guessed = candidateIsGuess(candidate);
        if (guessed && literalMatched) continue;
        const [before, after] = [text.slice(0, start), text.slice(start + candidate.word.length)];
        if (isSeveralWordsHere(candidate.word, before, after)) continue;
        if (isNameAndKun(before, candidate.word)) continue;
        let entries = await lookupOnce(candidate.word);
        entries = entriesMeantHere(candidate.word, entries, before, after);
        // Rewriting a kanji as kana claims the entry is that word spelled
        // differently, so the entry has to contain the kanji. Without this the
        // rewrite lands on whatever else shares the reading — 出てき on 水滴,
        // 来るもの on 着る物, 死んだん on 診断.
        if (candidate.spelledKanji) {
          const literal = candidate.spelledKanji;
          entries = entries.filter((entry) =>
            entry.kanji.some((kanji) => kanji.text.includes(literal)),
          );
        }
        // Swapping a particle only makes sense inside a phrase, so the entry
        // has to be one. Without this the swap reaches ordinary nouns that
        // merely share the resulting sound — のか becomes 画家, はい becomes 害.
        if (candidate.particleSwapped) {
          entries = entries.filter((entry) =>
            entry.senses.some((sense) => sense.partOfSpeech?.includes("exp")),
          );
        }
        // A guess claims the surface is an inflected word, so what it lands on
        // has to be one. Without this the ～なく rules reach する and the
        // suru-noun strip hands back whatever was in front of it: 釣や猟を
        // しなくっちゃ answered the particle を, ものでなくっちゃ answered ので,
        // 何にもせぬ swallowed せぬ to answer the adverb 何にも.
        //
        // Asking this of every deinflected candidate — the obvious
        // generalisation — takes 正直にしていれば from 直に to nothing and
        // 出たりはいったりして from 入る to 配流, because an adverb reached by
        // stripping する is a perfectly good answer.
        entries = entriesAGuessMayLandOn(candidate, entries);
        entries = entries.filter((entry) => entryAdmitsTapInflection(candidate, entry));
        if (particleStarts.has(start)) entries = entries.filter(isFunctionWord);
        if (beginsWithEnding(before, substr)) entries = entries.filter(isExpression);
        if (entries.length > 0) {
          isCut ??=
            (await cutsWordHere(start, start + len)) ||
            (await isNounAndNo(start, start + len)) ||
            isNounBeforeVerb(substr, text.slice(start + len)) ||
            (candidate.reasons.length === 0 &&
              !entries.some((entry) => isCommonWordFor(entry, substr)) &&
              (await isRareWordCutOnPage(substr, text.slice(start), dictDb)));
          if (isCut) {
            // 支出|とった, where とった is no particle.
            if (candidate.reasons[0] === TE_ORU_REASON) break;
            const spellings = entries.flatMap((entry) => entry.kanji.map(({ text }) => text));
            for (const at of kanaToParticle(substr, spellings)) particleStarts.add(start + at);
            break;
          }
          const surface = candidate.inDigits ? candidate.word : substr;
          let sortedEntries = sortEntriesForMatchedSurface(
            entries,
            surface,
            text.slice(start + len),
            counterHints.get(substr),
            candidate.word,
            before,
          );
          sortedEntries = await maybeSortSingleKanjiTapEntries({
            dictDb,
            text,
            start,
            matchedText: substr,
            entries: sortedEntries,
            kanjiCache,
          });
          sortedEntries = await usualWordOfLoneKanjiFirst({
            dictDb,
            extDb,
            before: text.slice(0, start),
            matchedText: substr,
            after: text.slice(start + len),
            entries: sortedEntries,
            kanjiCache,
          });
          // The cry ほう is not listed as common, and ほ 帆 is.
          const hasCommon =
            isCry(candidate.word, before, after) ||
            entries.some(
              (entry) => entry.common && entryMatchesSearchSurface(entry, candidate.word),
            );
          const asWritten = !guessed && !candidate.spelledKanji && candidate.reasons.length === 0;
          if (!guessed && !candidate.spelledKanji) literalMatched = true;
          if (asWritten) {
            entriesAsWritten = sortedEntries;
            if (!hasKanji(substr) && counterHints.has(substr)) countStarts.push(start);
          }
          // A deinflected reading still owes the reader the word the page
          // actually spells, where the dictionary has one: 駆られる is entry
          // 1636460 in its own right as well as the passive of 駆る, and
          // offering only 駆る left the saved-word pill beside it reading
          // 駆られる too — two pills saying the same thing. Appended, never
          // promoted, so `entries[0]` and every tap answer stay where they are.
          const result: LookupResult = {
            matchedText: surface,
            entries: sortedEntries,
            deinflectReasons: candidate.reasons,
            matchStart: start,
          };
          // Scored on what the candidate itself found. The words appended
          // below are an extra offer, not evidence about which reading of the
          // span is right — scoring them moved 毎朝励み off the noun 励み and
          // onto 励む, which is a different answer, not a longer one.
          let score =
            scoreTapCandidate(text, result, start, hasCommon, await isVerbHere()) +
            (longerCountStarts.has(start) ||
            isFrontOfLongerCount(text, start, start + len, counterHints)
              ? 0
              : scoreCounterHint(result, counterHints.get(substr)));
          if (asWritten) {
            const before = text.slice(0, start);
            const rather = hasKanji(substr)
              ? await verbReadSo(candidates, substr, before, text.slice(start + len), lookupOnce)
              : formOf === null &&
                (await findInflectedRather(
                  sortedEntries[0],
                  candidates,
                  substr,
                  before,
                  lookupOnce,
                ));
            if (rather) {
              meant = { candidate: rather, score };
              continue;
            }
          }
          if (candidate === meant?.candidate) score = Math.max(score, meant.score);
          if (!asWritten && candidate.reasons.length > 0 && entriesAsWritten.length > 0) {
            result.entries = [
              ...sortedEntries,
              ...entriesAsWritten.filter(
                (entry) => !sortedEntries.some((chosen) => chosen.id === entry.id),
              ),
            ];
          }
          offers.push({ word: candidate.word, result, score });
        }
      }
      for (const { result, score } of offersOfForm(offers, formOf)) {
        if (!bestForLength || score > bestForLength.score) {
          bestForLength = { result, score, length: len, start };
        }
      }
    }

    for (const start of countStarts) longerCountStarts.add(start);

    if (!bestForLength) continue;
    if (!bestOverall) {
      bestOverall = bestForLength;
      continue;
    }

    const currentContainsBest = shouldPreferContainingExactCandidate(
      bestForLength.result,
      bestForLength.start,
      bestOverall.result,
      bestOverall.start,
    );
    if (currentContainsBest) {
      bestOverall = bestForLength;
      continue;
    }

    const bestContainsCurrent = shouldPreferContainingExactCandidate(
      bestOverall.result,
      bestOverall.start,
      bestForLength.result,
      bestForLength.start,
    );
    if (bestContainsCurrent) continue;

    const currentIsBetterLongerDeinflected = shouldPreferLongerDeinflectedOkurigana(
      bestForLength.result,
      bestForLength.start,
      bestOverall.result,
      bestOverall.start,
    );
    if (currentIsBetterLongerDeinflected) {
      bestOverall = bestForLength;
      continue;
    }

    const currentIsBetterLongerKanaDeinflection = shouldPreferLongerKanaDeinflection(
      text,
      bestForLength.result,
      bestForLength.start,
      bestOverall.result,
      bestOverall.start,
    );
    if (currentIsBetterLongerKanaDeinflection) {
      bestOverall = bestForLength;
      continue;
    }

    const lengthDiff = bestOverall.length - bestForLength.length;
    if (lengthDiff >= 2) break;
    if (lengthDiff <= -2) {
      bestOverall = bestForLength;
      continue;
    }

    if (await cutsWordAtStart(text, bestOverall, bestForLength, caches.entries)) continue;
    if (bestForLength.score > bestOverall.score) {
      bestOverall = bestForLength;
    }
  }

  const count = await countUnderTap({
    text,
    tapOffset,
    answer: bestOverall,
    extDb,
    lookupOnce,
    lookupCuttable,
  });
  if (count) return [count];
  if (!bestOverall) return [];
  const { result, start, length } = bestOverall;
  if (result.deinflectReasons.includes(SURU_NOUN_REASON)) {
    const span = text.slice(start, start + length);
    const split = await splitBeforeSuru(span, lookupOnce);
    const other = split && !split.isParticle && (await otherThanSuru(span, split, lookupOnce));
    if (other) return [{ ...other, matchStart: start }];
    const suruStart = start + (split?.word.matchedText.length ?? 0);
    if (split && tapOffset < suruStart) return [{ ...split.word, matchStart: start }];
    if (split) return [{ ...split.suru, matchStart: suruStart }];
  }
  return [asWordLookupResult({ ...result, matchedText: text.slice(start, start + length) })];
}

export async function autoLookupWithOffset(
  text: string,
  tapOffset: number,
  dictDb: ReaderSqlDb,
  extDb?: ReaderSqlDb | null,
): Promise<LookupResult[]> {
  return autoLookupInText(text, tapOffset, dictDb, extDb, undefined);
}

/** The same with the text around the tap at hand, which tells of whom a book speaks. */
export async function autoLookupInText(
  text: string,
  tapOffset: number,
  dictDb: ReaderSqlDb,
  extDb: ReaderSqlDb | null | undefined,
  textNear: TextNear | undefined,
): Promise<LookupResult[]> {
  return tapInOldForms(text, tapOffset, (written, at) =>
    autoTapOnce(written, at, dictDb, extDb, textNear),
  );
}

/**
 * Whether a name in hiragana that is longer than the word was hardly ever seen, ことは and あるの, and nothing says
 * that it is one. The counts are of people: えびの and other places, and names of four kana, みなとみらい, all stay.
 */
async function isSeldomName(
  text: string,
  name: LookupResult | undefined,
  word: LookupResult | undefined,
  extDb: ReaderSqlDb,
): Promise<boolean> {
  if (!name || !word || !/^[ぁ-ゖー]{1,3}$/.test(name.matchedText)) return false;
  if (name.matchedText.length <= word.matchedText.length) return false;
  if (
    name.nameMatches?.some(({ kanji, nameType }) => !kanji && /place|station/.test(nameType ?? ""))
  )
    return false;
  const last = (name.matchStart ?? 0) + name.matchedText.length - 1;
  if (TITLE_BEHIND_NAME.test(text.slice(last))) return false;
  const seen = await timesSeenAsName(extDb, name.matchedText);
  return seen !== null && seen < AUTO_NAME_IN_HIRAGANA_MIN_SEEN;
}

/** Letters that begin no particle and hardly a word, so that they belong to what is in front of them: ともこ|れは. */
const GOES_ON_BEHIND_NAME = /^(?:[れりるぶ]|っ(?!て)|ういう)/;

/**
 * Whether a name in hiragana that begins inside a run of letters is cut out of two words, もっ|ともこ|れは and ま|たかの. A
 * particle behind it proves nothing: 昨日|あやか|に会った and 友達|はるこ|と are names, though かに and こと cross their edge too.
 */
async function isNameAcrossWords(
  text: string,
  name: LookupResult,
  dictDb: ReaderSqlDb,
): Promise<boolean> {
  if (!/^[ぁ-ゖー]{2,4}$/.test(name.matchedText)) return false;
  const start = name.matchStart ?? 0;
  const end = start + name.matchedText.length;
  const [front, after] = [text.slice(0, start), text.slice(end)];
  if (!/[ぁ-ゖ一-龥]$/.test(front) || /[のはがとやもで]$/.test(front)) return false;
  if (TITLE.test(after)) return false;
  const goesOn = GOES_ON_BEHIND_NAME.test(after);
  const [intoBack, intoFront]: string[][] = [[], []];
  for (let inside = start + 1; inside < end; inside++) {
    for (let to = end + 1; goesOn && to <= Math.min(text.length, end + 3); to++)
      intoBack.push(text.slice(inside, to));
    for (let from = Math.max(0, start - 3); from < start; from++)
      intoFront.push(text.slice(from, inside));
  }
  const found = await lookupExactJapaneseMany(dictDb, [...intoBack, ...intoFront]);
  const isThere = (words: string[], isMeant: (entry: ReaderDictEntry) => boolean) =>
    words.some((word) => found.get(word)?.some((entry) => entry.common && isMeant(entry)));
  const isAdverb = (entry: ReaderDictEntry) => hasFirstTag(entry, /^(?:adv|conj|pn)/);
  return (
    isThere(intoFront, isAdverb) ||
    isThere(intoBack, (entry) => isWrittenInKana(entry) || isAdverb(entry) || isBasicVerb(entry))
  );
}

/** Whether `name` is a whole person whom nobody else was seen with, 鈴木一, and who hides the surname, 鈴木. */
async function hidesSurname(name: string, extDb: ReaderSqlDb): Promise<boolean> {
  if (!/^\p{Script=Han}{2,}[一二三四五六七八九十百千万]$/u.test(name)) return false;
  const [whole] = await lookupExactName(extDb, name);
  if (whole?.nameType !== "person") return false;
  const [surname] = await lookupExactName(extDb, name.slice(0, -1));
  return (surname?.freq ?? 0) > 0 && /surname/.test(surname.nameType ?? "");
}

/** The starts inside a name in front of a number that one of `answers` is cut out of: 中 of 田中一人, for 中一. */
async function startsInsideName(
  text: string,
  answers: (LookupResult | undefined)[],
  textNear: TextNear | undefined,
  dictDb: ReaderSqlDb,
  extDb: ReaderSqlDb,
): Promise<number[]> {
  for (const answer of answers) {
    const cut = nameBeforeNumeral(text, answer);
    if (!cut || !answer) continue;
    const [name] = await nameLookup(cut.name, extDb);
    if (name?.matchedText !== cut.name) continue;
    // The walk refuses 駒尺 in 駒尺八 too, and a tap on 尺 would be left without an answer.
    const behindName = text.slice(cut.start);
    if (await isNameCutOnPage(text.slice(0, cut.start), cut.name, behindName, dictDb, extDb))
      continue;
    const seen = name.nameMatches?.[0]?.freq ?? 0;
    const [other] = await lookupExactName(extDb, answer.matchedText);
    const isMeant =
      seen > (other?.freq ?? 0) ||
      // 子鉄 is in the text again and again, and is no person in 子|鉄三郎.
      (cut.endsInNumeral && (await withPersonFirst(name, textNear, dictDb)) !== null);
    if (isMeant) return [...cut.name].slice(1).map((_, i) => cut.start + 1 + i);
  }
  return [];
}

async function autoTapOnce(
  text: string,
  tapOffset: number,
  dictDb: ReaderSqlDb,
  extDb: ReaderSqlDb | null | undefined,
  textNear: TextNear | undefined,
  closedStarts: readonly number[] = [],
): Promise<LookupResult[]> {
  // Both walks have to refuse the same starts, or the name walk answers a span
  // the word walk just refused: 注文したから came back as the surname たから.
  const okuriganaStarts = new Set([
    ...(await okuriganaStartsForTap(text, tapOffset, dictDb)),
    ...closedStarts,
  ]);
  const caches = makeTapCaches(dictDb);
  const [wordResults, allNameResults] = await Promise.all([
    tapOnce(text, tapOffset, dictDb, extDb, okuriganaStarts, caches),
    extDb
      ? nameLookupWithOffset(
          text,
          tapOffset,
          extDb,
          okuriganaStarts,
          async (name, start) =>
            (await hidesSurname(name, extDb)) ||
            (await isNameCutOnPage(text.slice(0, start), name, text.slice(start), dictDb, extDb)),
        )
      : Promise.resolve([]),
  ]);
  // ことに and なのか are names as well, but no more on a page than 殊に and 七日.
  const possibleNames = allNameResults.filter(
    ({ matchedText, matchStart }) =>
      !isSeveralWordsSomewhere(matchedText) &&
      !asksTheHour(text.slice(matchStart), text.slice(0, matchStart)) &&
      !isSeveralWordsInKana(matchedText) &&
      !beginsInsideSoreNi(text, matchStart ?? 0) &&
      !boundariesOf(text, caches).isCut(
        matchStart ?? 0,
        (matchStart ?? 0) + matchedText.length,
        true,
      ) &&
      !beginsWithEnding(text.slice(0, matchStart ?? 0), matchedText),
  );
  const nameResults =
    extDb && (await isSeldomName(text, possibleNames[0], wordResults[0], extDb))
      ? []
      : possibleNames;
  // 東京|市 is not きょういち. Only asked where a name could override, which is
  // a minority of taps, and it is one batched lookup.
  const topName = nameResults[0];
  const cutsAWord =
    topName?.matchStart != null &&
    (await spanCutsAWord(text, topName.matchStart, topName.matchedText.length, (words) =>
      lookupExactJapaneseMany(dictDb, words),
    ));
  // 薬院 is a station, and no place in 施薬院. But 昨日 and 来月 stand alone in front of 新宿.
  const front = text.slice(0, topName?.matchStart ?? 0);
  const isCutFromNoun =
    !!topName?.nameMatches?.[0]?.isPlace &&
    isKanjiChar(front.slice(-1)) &&
    (await frontOnPage(front, topName.matchedText[0], dictDb)) !== "adverb";
  const behind = front.length + (topName?.matchedText.length ?? 0);
  // 鉄三郎 is the name in 子鉄三郎, and not 子鉄.
  const isCutBehind =
    isKanjiAt(text, behind) &&
    (!NUMERAL.test(text[behind]) ||
      (extDb && (await lookupExactName(extDb, text.slice(behind - 1, behind + 2))).length > 0));
  const person =
    !isKanjiAt(text, front.length - 1) && !isCutBehind
      ? await withPersonFirst(topName, textNear, dictDb)
      : null;
  const names = nameResults.map((name) => asPersonBeforeTitle(name, text.slice(behind)));
  const asScored = chooseAutoLookupResults(
    wordResults,
    person ? [person] : isCutFromNoun ? names.map(asNoPlace) : names,
    cutsAWord,
    text.slice(behind),
    front,
  );
  const givesWay =
    asScored[0]?.lookupKind === "name" &&
    wordResults.length > 0 &&
    (isWordsWithNo(
      topName.matchedText,
      text.slice((topName.matchStart ?? 0) + topName.matchedText.length),
    ) ||
      (await isNameAcrossWords(text, topName, dictDb)));
  const inFullName =
    !givesWay && extDb
      ? await wordInFullName(text.slice(0, asScored[0]?.matchStart ?? 0), asScored[0], extDb)
      : null;
  const chosen = givesWay
    ? wordResults.map(asWordLookupResult)
    : inFullName
      ? [inFullName]
      : asScored;
  // The name that gives way stays second on the card.
  const second = givesWay ? [asNameLookupResult(topName)] : [];
  if (closedStarts.length === 0) {
    const closed = [
      ...(await startsInsideWordOfPage(text, chosen[0], dictDb, caches.entries)),
      ...(extDb ? await startsInsideName(text, [chosen[0], topName], textNear, dictDb, extDb) : []),
    ];
    if (closed.length > 0) return autoTapOnce(text, tapOffset, dictDb, extDb, textNear, closed);
  }
  const suffix = await suffixBehindTime(text, tapOffset, chosen[0], caches.entries.lookupOnce);
  if (suffix) return [suffix, ...second];
  const cut = await wordThatIsCut(text, tapOffset, chosen[0], dictDb, extDb, caches);
  if (cut)
    return [(await naOfAdjective(text, tapOffset, cut, dictDb, extDb, caches)) ?? cut, ...second];
  if (chosen[0]?.lookupKind === "name") return chosen;
  // A tap on 田 of 本田家 finds the name 田家, and not that of its word.
  const [word] = chosen;
  if (extDb && word?.matchStart !== undefined && /^\p{Script=Han}{2,}$/u.test(word.matchedText)) {
    const [front, behind] = [word.matchStart, word.matchStart + word.matchedText.length];
    const around = [text.slice(0, front), text.slice(behind)] as const;
    if (isPersonHere(word.matchedText, ...around, !!word.entries[0]?.common)) {
      const [name] = await nameLookup(word.matchedText, extDb);
      if (name?.matchedText === word.matchedText && isPersonOfPage(word, name, ...around)) {
        const person = asNameLookupResult({ ...name, matchStart: front });
        const both = { ...person, alternateResults: [person, asWordLookupResult(word)] };
        return [(await wordInFullName(around[0], both, extDb)) ?? both];
      }
    }
  }
  // After the choice, or a name もなか would win over the も that is left of the word 最中.
  const particle =
    (await particleBeforeWord(text, tapOffset, wordResults[0], dictDb, extDb, caches)) ??
    (await naOfAdjective(text, tapOffset, chosen[0], dictDb, extDb, caches));
  return [...(particle ? [particle] : chosen), ...second];
}

export async function autoSelectionLookup(
  text: string,
  dictDb: ReaderSqlDb,
  extDb: ReaderSqlDb | null | undefined,
  options?: { prefix?: string; suffix?: string; textNear?: TextNear },
): Promise<LookupResult[]> {
  const kana = oneKanaInItsLine(text, options);
  const tapped = kana
    ? await autoLookupInText(kana.line, kana.at, dictDb, extDb, options?.textNear)
    : [];
  if (tapped.length > 0) return tapped;
  const wordResults: LookupResult[] = [];
  await selectionLookup(
    text,
    dictDb,
    (result) => {
      wordResults.push(result);
    },
    { ...options, extendedDb: extDb },
  );

  if (wordResults.length === 0) {
    return extDb ? nameLookup(text, extDb) : [];
  }

  if (!extDb) {
    return wordResults.map(asWordLookupResult);
  }

  // A drag over exactly 新宿 or 諸葛亮 says where the name ends, if no word is so long or goes on in kana, 明日|来る.
  const dragged = text.trim();
  // A drag over 野 of 上野 answers 上野, which begins in front of it.
  const before = options?.prefix ?? "";
  const line = before + text + (options?.suffix ?? "");
  const aroundOf = (word: string) => {
    const at = line.indexOf(word, Math.max(0, before.length - word.length + 1));
    return at < 0
      ? { front: "", behind: "" }
      : { front: line.slice(0, at), behind: line.slice(at + word.length) };
  };
  const namesOf = async (word: string) =>
    (await nameLookup(word, extDb)).map((name) => asPersonBeforeTitle(name, aroundOf(word).behind));
  const isOfWords = wordResults.some(
    ({ matchedText }) =>
      matchedText.length >= dragged.length ||
      (/[ぁ-ゖ]$/.test(matchedText) && !dragged.includes(matchedText)),
  );
  if (SPELLED_LIKE_PLACE.test(dragged) && !isOfWords) {
    const [found] = await namesOf(dragged);
    const name = (await withPersonFirst(found, options?.textNear, dictDb)) ?? found;
    const listed = name?.matchedText === dragged ? name.nameMatches?.[0] : undefined;
    // 家の前 is a name too, and 自由が丘 a place.
    const mayBeName = listed?.isPlace || !/[のが]/.test(dragged);
    const isProven = listed?.isPlace || listed?.isInText;
    if (listed && mayBeName && nameMayOverrideShorterWord(dragged, listed.freq, isProven))
      return [name, ...wordResults.map(asWordLookupResult)];
  }

  const uniqueTexts = [...new Set(wordResults.map((result) => result.matchedText))];
  const nameLookups = await Promise.all(uniqueTexts.map(namesOf));
  const nameMatchesByText = new Map<string, LookupResult[]>();
  uniqueTexts.forEach((matchedText, index) => {
    nameMatchesByText.set(matchedText, nameLookups[index]);
  });

  const answers = attachAutoSelectionAlternates(wordResults, nameMatchesByText, aroundOf);
  return Promise.all(
    answers.map(
      async (answer) =>
        (await wordInFullName(aroundOf(answer.matchedText).front, answer, extDb)) ?? answer,
    ),
  );
}

// ---------------------------------------------------------------------------
// Name-mode lookups (used when user toggles to "Names" mode in reader)
// Same greedy longest-first strategy, but exact name match only (no deinflection).
// ---------------------------------------------------------------------------

/** Tap-based name lookup: greedy longest-first match containing the tap position. */
export async function nameLookupWithOffset(
  text: string,
  tapOffset: number,
  extDb: ReaderSqlDb,
  okuriganaStarts?: ReadonlySet<number>,
  isRefused?: (name: string, start: number) => Promise<boolean>,
): Promise<LookupResult[]> {
  for (let len = Math.min(text.length, 15); len >= 1; len--) {
    const minStart = Math.max(0, tapOffset - len + 1);
    const maxStart = Math.min(tapOffset, text.length - len);

    for (let start = Math.min(tapOffset, maxStart); start >= minStart; start--) {
      if (okuriganaStarts?.has(start)) continue;
      const substr = text.slice(start, start + len);
      if (beginsInsideNumber(text.slice(0, start), substr)) continue;
      const names = await lookupExactName(extDb, substr);
      if (names.length > 0 && !(await isRefused?.(substr, start))) {
        return [
          asNameLookupResult({
            matchedText: substr,
            entries: [],
            deinflectReasons: [],
            matchStart: start,
            nameMatches: names,
          }),
        ];
      }
    }
  }
  return [];
}

const SURU_VERB_POS = /^vs-/;
const INFLECTED_POS = /^(v[1-5]|v[knrz]|vs-|adj-ix?$)/;
/** Endings that are words of their own: 男らしい, 安っぽい. */
const SUFFIX = /^(らしい|っぽい)$/;
const hasPos = (entry: ReaderDictEntry, wanted: RegExp) =>
  entry.senses.some((sense) => sense.partOfSpeech.some((pos) => wanted.test(pos)));

const asSpoken = (kana: string) => toHiragana(kana, { convertLongVowelMark: false });
const withoutVoicing = (kana: string) => kana.normalize("NFD").replace(/[\u3099\u309a]/g, "");

/** A reading of the dictionary form, as the part itself is read: 取り of とる is とり. */
function readingOfPart(part: string, dictForm: string, kana: string): string {
  let same = 0;
  while (same < part.length && part[same] === dictForm[same]) same++;
  const ending = dictForm.slice(same);
  if (!kana.endsWith(ending)) return asSpoken(kana);
  return asSpoken(kana.slice(0, kana.length - ending.length) + part.slice(same));
}

/**
 * How many sounds change when a part is read in the word from `at` on: ほん + ばこ (はこ),
 * にっ + か (にち). Infinity if that is not what the word says there.
 */
function soundChanges(reading: string, wordReading: string, at: number, isLast: boolean): number {
  let changes = 0;
  for (let i = 0; i < reading.length; i++) {
    const [own, heard] = [reading[i], wordReading[at + i]];
    if (own === heard) continue;
    const isVoiced = i === 0 && heard && withoutVoicing(own) === withoutVoicing(heard);
    const isDoubled =
      i === reading.length - 1 && !isLast && heard === "っ" && /[きくちつ]/.test(own);
    if (!isVoiced && !isDoubled) return Infinity;
    changes++;
  }
  return changes;
}

/** The choice of one reading per part that joins up to the word with the fewest changes. */
function joinReadings(partReadings: string[][], wordReading: string): number[] | null {
  const best = (part: number, at: number): { picks: number[]; changes: number } | null => {
    if (part === partReadings.length) {
      return at === wordReading.length ? { picks: [], changes: 0 } : null;
    }
    const isLast = part === partReadings.length - 1;
    let found: { picks: number[]; changes: number } | null = null;
    partReadings[part].forEach((reading, i) => {
      // Homophones would each search the rest of the word again.
      if (partReadings[part].indexOf(reading) !== i) return;
      const own = soundChanges(reading, wordReading, at, isLast);
      const rest = own < Infinity ? best(part + 1, at + reading.length) : null;
      if (rest && (!found || own + rest.changes < found.changes)) {
        found = { picks: [i, ...rest.picks], changes: own + rest.changes };
      }
    });
    return found;
  };
  return best(0, 0)?.picks ?? null;
}

/** The reading that fits best at the part's place, when the parts do not join up (七夕). */
function closestReading(
  readings: string[],
  wordReading: string,
  isFirst: boolean,
  isLast: boolean,
): number {
  const changes = readings.map((reading) => {
    const end = wordReading.length - reading.length;
    let least = Infinity;
    for (let at = isLast ? Math.max(end, 0) : 0; at <= (isFirst ? 0 : end); at++) {
      least = Math.min(least, soundChanges(reading, wordReading, at, isLast));
    }
    return least;
  });
  return changes.indexOf(Math.min(...changes));
}

/**
 * Decompose a compound word into sub-words, maximizing the number of common entries.
 * Uses DP over all valid partitions (word length is small, typically ≤10 chars).
 * Each part leads with the entry and the reading that it has in the word.
 * Returns [] if the word can't be split into 2+ parts.
 */
export async function decomposeWord(
  entry: ReaderDictEntry,
  dictDb: ReaderSqlDb,
): Promise<LookupResult[]> {
  const word = entry.kanji[0]?.text ?? entry.kana[0]?.text ?? "";
  if (word.length < 2 || word.length > 20) return [];
  const maxMatchLen = word.length - 1;
  const n = word.length;
  const wordReading = asSpoken(entry.kana[0]?.text ?? word);
  // A noun made from a verb has a kana ending too: 笑い.
  const baseForms = deinflect(word).filter((form) => form.word !== word);
  const baseEntries = await Promise.all(
    baseForms.map((form) => lookupExactJapanese(dictDb, form.word)),
  );
  const hasEnding = [entry, ...baseEntries.flat()].some((e) => hasPos(e, INFLECTED_POS));
  const isExpression = hasPos(entry, /^exp$/);
  const isSuruVerb = hasPos(entry, SURU_VERB_POS);
  const kanaTailStart = n - (word.match(/[ぁ-ゖー]*$/)?.[0].length ?? 0);

  type Hit = { len: number; result: LookupResult; dictForm: string; isCommon: boolean };

  const readingsOf = ({ result, dictForm }: Hit) =>
    result.entries.flatMap((e) =>
      e.kana.map((k) => readingOfPart(result.matchedText, dictForm, k.text)),
    );

  /** 食 before べる: whether what follows this part is only the word's kana ending. */
  function leavesKanaEnding(hit: Hit, pos: number): boolean {
    const end = pos + hit.len;
    if (end === n || end < kanaTailStart) return false;
    const rest = word.slice(end);
    if (rest === "する" && isSuruVerb) return false;
    if (hasEnding && !SUFFIX.test(rest) && !(isExpression && rest.length > 1)) return true;
    const before = wordReading.slice(0, wordReading.length - rest.length);
    // Also without the っ of みっつ, 三 + つ.
    const heard = [before, before.replace(/っ$/, "")];
    return !readingsOf(hit).some((reading) =>
      heard.some((sounds) => {
        const at = sounds.length - reading.length;
        return (
          (pos === 0 ? at === 0 : at > 0) && soundChanges(reading, sounds, at, false) < Infinity
        );
      }),
    );
  }

  // Precompute: for each position, find all possible sub-word matches starting there
  const matchesAt: Map<number, Hit[]> = new Map();

  for (let pos = 0; pos < n; pos++) {
    const remaining = word.slice(pos);
    const tryLen = Math.min(remaining.length, maxMatchLen, 15);
    const hits: Hit[] = [];

    for (let len = 1; len <= tryLen; len++) {
      const substr = remaining.slice(0, len);
      let best: Hit | null = null;

      for (const candidate of deinflect(substr)) {
        // 咲き of 咲き乱れる is no 咲い, わらい.
        if (candidate.word === word || dependsOnPlace(candidate)) continue;
        const entries = await lookupExactJapanese(dictDb, candidate.word);
        if (entries.length > 0) {
          const isCommon = entries.some((e) => e.common);
          if (!best || (isCommon && !best.isCommon)) {
            const result = { matchedText: substr, entries, deinflectReasons: candidate.reasons };
            best = { len, result, dictForm: candidate.word, isCommon };
          }
        }
      }

      if (best && !leavesKanaEnding(best, pos)) hits.push(best);
    }

    matchesAt.set(pos, hits);
  }

  // DP: dp[pos] = best partition of word[pos..n]
  // Score: fewest parts first, then most common words as tiebreaker
  const dp: (null | { partCount: number; commonCount: number; parts: Hit[] })[] = new Array(
    n + 1,
  ).fill(null);
  dp[n] = { partCount: 0, commonCount: 0, parts: [] };

  for (let pos = n - 1; pos >= 0; pos--) {
    const hits = matchesAt.get(pos) ?? [];
    for (const hit of hits) {
      const next = dp[pos + hit.len];
      if (!next) continue;
      const partCount = next.partCount + 1;
      const commonCount = next.commonCount + (hit.isCommon ? 1 : 0);
      const better =
        !dp[pos] ||
        partCount < dp[pos]!.partCount ||
        (partCount === dp[pos]!.partCount && commonCount > dp[pos]!.commonCount);
      if (better) {
        dp[pos] = { partCount, commonCount, parts: [hit, ...next.parts] };
      }
    }
  }

  const best = dp[0];
  if (!best || best.parts.length < 2) return [];

  const partReadings = best.parts.map(readingsOf);
  const picks = joinReadings(partReadings, wordReading);
  return best.parts.map(({ result }, i) => {
    const pick =
      picks?.[i] ??
      closestReading(partReadings[i], wordReading, i === 0, i === best.parts.length - 1);
    const pairs = result.entries.flatMap((e) => e.kana.map((kana) => ({ e, kana })));
    if (pairs.length === 0) return result;
    const { e, kana } = pairs[pick];
    const lead = { ...e, kana: [kana, ...e.kana.filter((other) => other !== kana)] };
    return { ...result, entries: [lead, ...result.entries.filter((other) => other !== e)] };
  });
}

/** Simple name lookup: greedy longest-first match from start of text. */
export async function nameLookup(text: string, extDb: ReaderSqlDb): Promise<LookupResult[]> {
  const substrings = generateSubstrings(text, Math.min(text.length, 15));
  for (const substr of substrings) {
    const names = await lookupExactName(extDb, substr);
    if (names.length > 0) {
      return [
        asNameLookupResult({
          matchedText: substr,
          entries: [],
          deinflectReasons: [],
          nameMatches: names,
        }),
      ];
    }
  }
  return [];
}
