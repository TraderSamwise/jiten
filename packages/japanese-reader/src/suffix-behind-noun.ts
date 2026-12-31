/**
 * Which word a kanji alone is right behind another word: ちゅう for 中 in 会議中に and くん for 君 in トム君が, but
 * みせ for 店 in 昨日店に. The furigana and a tap ask it. See reader-lookup-decisions.md.
 */
import { toHiragana } from "wanakana";

import { countOf } from "./counts";
import { isOfNumber } from "./numerals";
import {
  bareKunReadings,
  isCommonWordFor,
  isSuffix,
  wordOfLoneKanji,
  type ReadWord,
} from "./usage";

const SUFFIX = /^(n-)?suf$/;
const STANDS_ALONE = /^(adv|adv-to|conj)$/;
/** Mostly words of their own though tagged as suffixes, 料理場 ば. Each has its reason in the document. */
const NO_SUFFIX = /[味女男日場袋御表裏重]/;
/**
 * What 中 is じゅう all over, 部屋中 and 夏中. No tag of the dictionary marks a place, and behind the other nouns ちゅう is
 * meant, 休暇中 and 空気中, so these are the ones that the counted texts and a list of everyday sentences have. One
 * kanji has to stand alone: 開店中, 籠城中 and 越冬中 are ちゅう.
 */
const ALL_OVER = new RegExp(
  "(?:部屋|学校|会社|クラス|屋敷|長屋|公園|病院|台所|近所|家族|ビル|江戸|東京|大阪|京都|" +
    "アメリカ|ヨーロッパ|イギリス|ドイツ|パリ|ロンドン|(?<![々\\u4e00-\\u9fff])[村城店夏冬])$",
);
/** Words of time that 中 is ちゅう behind, though they stand by themselves: 近日中 and 来月中. Not 昨日, in 昨日中に入った. */
const WITHIN_TIME = /(?:近日|明日|[今来先翌][週月年]|昨年|期間)$/;
const LONGEST_FRONT = 8;

const isTagged = ({ senses }: ReadWord, tag: RegExp) =>
  senses.some(({ partOfSpeech }) => partOfSpeech?.some((own) => tag.test(own)));

/**
 * The suffix that `kanji` is behind a noun, if that is not its usual word anyway, as まえ and さま. A rare one, or one
 * read kun, only where the usual word is read kun: せん and not いくさ in ブラジル戦, but not け for 気 き.
 */
export function suffixOfKanji<T extends ReadWord>(
  entries: readonly T[],
  kanji: string,
  readings: { readingsOn: readonly string[]; readingsKun: readonly string[] },
): T | null {
  if (NO_SUFFIX.test(kanji)) return null;
  const usual = wordOfLoneKanji(entries, kanji, bareKunReadings(readings.readingsKun));
  if (!usual || isTagged(usual, /^prt$/)) return null;
  const isCommon = (entry: T) => isCommonWordFor(entry, kanji);
  const onReadings = new Set(readings.readingsOn.map((reading) => toHiragana(reading)));
  const isReadOn = ({ kana }: T) => onReadings.has(toHiragana(kana[0]?.text ?? ""));
  const byId = [...entries].sort((a, b) => a.id - b.id);
  // ら for 等 is mostly in kana.
  const suffixes = byId.filter(
    (entry) => isTagged(entry, SUFFIX) && !/\buk\b/.test(entry.senses[0]?.misc ?? ""),
  );
  const common = suffixes.filter(isCommon);
  // じょう for 上 is first of all a suffix, and うえ one only in a later sense.
  const isUsualSuffix = isCommon(usual) && isTagged(usual, SUFFIX);
  if (isUsualSuffix && (isSuffix(usual) || !common.some(isSuffix))) return null;
  const commonReadOn = common.find(isReadOn);
  if (commonReadOn) return commonReadOn;
  // Not あざ for 字 じ.
  if (isReadOn(usual)) return null;
  if (common.length > 0) return common[0];
  const isRareSuffix = (entry: T) => entry.kanji[0]?.text === kanji && isReadOn(entry);
  // しゃ for 社 is tagged as a counter, and やしろ is no common word.
  const counter = isCommon(usual) ? undefined : byId.filter((entry) => isTagged(entry, /^ctr$/));
  return suffixes.find(isRareSuffix) ?? counter?.find(isRareSuffix) ?? null;
}

/** Whether a word stands by itself in a sentence, 昨日 and 結局, so that what follows is a word as well. */
export function standsAlone(entries: readonly Pick<ReadWord, "common" | "senses">[]): boolean {
  return entries.some(
    ({ common, senses }) =>
      (common || entries.length === 1) &&
      senses.some(({ partOfSpeech }) => partOfSpeech?.some((tag) => STANDS_ALONE.test(tag))),
  );
}

/** A length of time or an age. What follows is settled by the counts, ご in 三日後. */
const LENGTH_OF_TIME =
  /(?:[0-9０-９〇一二三四五六七八九十百千万何数幾](?:[年月日時分秒週歳]|時間|分間|秒間|週間|日間|年間|世紀)|[ヶケヵカか箇]月間?|半年)$/;
/** Times and measures that are no adverbs in the dictionary: 午前中, その日, 休み時, 何回, これ以上, この場合. */
const TIME_OR_MEASURE = /(?:[中日時回頃曜年月晩朝夜夕]|期間|以[上下]|場合|結果)$/;
/** Not the ーー of それはーー. */
const KATAKANA_IN_FRONT = /[ァ-ヺ][ァ-ヺー]*$/;
const COUNT_IN_KATAKANA = /[0-9０-９〇一二三四五六七八九十百千万億何数幾][ァ-ヺー]+$/;
/** Units that are no counters in the table of `countOf`. */
const COUNT_IN_OLD_UNITS = /^[〇一二三四五六七八九十百千万何数幾]+[尺寸段歩丁]$/;
/** What is a suffix behind a count as well, ２ページ分, 五人中, 一区間 and 百円札, but not 上 in ５メートル上. */
const SUFFIX_OF_COUNT = /[分中間札]/;

/** What stands right in front of a kanji: a noun, a count or an adverb. For 君 a name is a noun, and a time an adverb. */
export type Front = "noun" | "count" | "adverb" | null;
/** What a word in front is: common, 会議, not marked so, 山中, or one that stands alone, 昨日. */
export type FrontKind = "word" | "rare" | "adverb";

export function kindOfFront(entries: readonly Pick<ReadWord, "common" | "senses">[]): FrontKind {
  if (standsAlone(entries)) return "adverb";
  return entries.some(({ common }) => common) ? "word" : "rare";
}

/** The words that may stand in front, the longest first. None behind katakana, which is mostly a noun. */
export function wordsInFrontOfKanji(before: string): string[] {
  if (!/[々\u4e00-\u9fff\u3400-\u4dbf]$/.test(before)) return [];
  const longest = Math.min(LONGEST_FRONT, before.length);
  return Array.from({ length: longest }, (_, i) => before.slice(i - longest));
}

type KindOf = (word: string) => FrontKind | null;

const TWO_KANJI = /(?<!\p{Script=Han})\p{Script=Han}{2}$/u;

/**
 * Whether a name ends like a time: two kanji that are in no word together, 田中, or in one that is not common, 山中 and
 * 越前. 正月, 元日 and 食後 are common, and so are three names.
 */
function isNameLikeTime(before: string, word: string, kind: FrontKind | null): boolean {
  if (!/[中日月秋前後末]$/.test(word) || !TWO_KANJI.test(before)) return false;
  return word.length === 1 || kind === "rare" || /^(?:望月|野中|朝日)$/.test(word);
}

/** What 君 is きみ behind though it has no tag of an adverb: 皆君, 俺君が好きだ, 食事前君, 晩ご飯何君が and 本当君は. */
const BEFORE_KIMI = /(?:(?<!\p{Script=Han})[皆次俺僕私彼]|[前後末何数幾]|最初|本当)$/u;
/** Adverbs of one kanji that are given names. */
const NAME_AND_ADVERB = /[誠純実真凛凜直尚]/;

/**
 * 君 is くん behind any kanji, as names are in no dictionary of words, 浩之, or end in a word that is another one there,
 * 健一 and 竹内. But not behind what stands alone, 昨日君, or a number that no kanji is in front of.
 */
function frontOfKun(before: string, kindOf: KindOf): Front {
  const word = wordsInFrontOfKanji(before).find((front) => kindOf(front) !== null) ?? "";
  const kind = word && kindOf(word);
  const isAlone = !/\p{Script=Han}.$/u.test(before);
  if (isNameLikeTime(before, word, kind || null)) return "noun";
  if (BEFORE_KIMI.test(before) || TIME_OR_MEASURE.test(before)) return "adverb";
  if (kind === "adverb" && (word.length > 1 || (isAlone && !NAME_AND_ADVERB.test(word))))
    return "adverb";
  if (word.length > 1) return countOf(word) ? null : "noun";
  const beforeNumber = [...before].reverse().find((char) => !isOfNumber(char)) ?? "";
  return /\p{Script=Han}/u.test(beforeNumber) ? "noun" : null;
}

/** What stands in front of `kanji`, which only matters if that is 君. */
export function frontOfKanji(before: string, kindOf: KindOf, kanji = ""): Front {
  if (kanji === "君" && /\p{Script=Han}$/u.test(before) && !LENGTH_OF_TIME.test(before))
    return frontOfKun(before, kindOf);
  if (isOfNumber(before.slice(-1)) || LENGTH_OF_TIME.test(before)) return null;
  // One katakana is a particle in old texts, 二時ノ間ニ.
  const [katakana = ""] = KATAKANA_IN_FRONT.exec(before) ?? [];
  if (COUNT_IN_KATAKANA.test(before)) return "count";
  if (katakana) return katakana.length > 1 ? "noun" : null;
  const word = wordsInFrontOfKanji(before).find((front) => kindOf(front) !== null);
  if (!word) return null;
  const kind = kindOf(word);
  if (word.length === 1 && isNameLikeTime(before, word, kind)) return null;
  if (kind === "adverb") return "adverb";
  if (countOf(word) || COUNT_IN_OLD_UNITS.test(word)) return "count";
  if (TIME_OR_MEASURE.test(word)) return null;
  return word.length > 1 ? "noun" : null;
}

/** Whether a kanji is a suffix behind `front`. */
export function isSuffixBehind(front: Front, kanji: string): boolean {
  if (front === "count") return SUFFIX_OF_COUNT.test(kanji);
  return front === "noun";
}

/** 郎君, 夫君 and 遊君 are words, but the name goes before 君 in 太郎君, 和夫君 and 小鳥遊君. Not in 御夫君. */
const END_OF_NAME_AND_KUN = /(?!御)\p{Script=Han}[郎夫二美人明大忠仁遊]君$/u;

/** Whether a word is only the end of a name and 君, or a name one and 君: nobody was seen with ひろきみ for 博君. */
export function isNameAndKun(before: string, word: string, isName = false): boolean {
  if (word.length !== 2 || word[1] !== "君") return false;
  return isName ? !/[淀犬]/.test(word) : END_OF_NAME_AND_KUN.test(before.slice(-1) + word);
}

/** How 中 is read behind a place, a season or a time, where it is neither なか nor what it is behind other nouns. */
export function readingOfNaka(before: string, front: Front): "じゅう" | "ちゅう" | null {
  if (ALL_OVER.test(before)) return "じゅう";
  const isTime = LENGTH_OF_TIME.test(before) || (front === "adverb" && WITHIN_TIME.test(before));
  return isTime ? "ちゅう" : null;
}
