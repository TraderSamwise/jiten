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
const LONGEST_FRONT = 8;
const NUMBER_AT_END = /[0-9０-９〇一二三四五六七八九十百千万億何数數幾]+$/;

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
/** What is a suffix behind a count as well, ２ページ分, 五人中 and 一区間, but not 上 in ５メートル上. */
const SUFFIX_OF_COUNT = /[分中間]/;

/** What stands right in front of a kanji: a noun, a count or an adverb. For 君 a name is a noun, and a time an adverb. */
export type Front = "noun" | "count" | "adverb" | null;

/** The words that may stand in front, the longest first. None behind katakana, which is mostly a noun. */
export function wordsInFrontOfKanji(before: string): string[] {
  if (!/[々\u4e00-\u9fff\u3400-\u4dbf]$/.test(before)) return [];
  const longest = Math.min(LONGEST_FRONT, before.length);
  return Array.from({ length: longest }, (_, i) => before.slice(i - longest));
}

type KindOf = (word: string) => "word" | "adverb" | null;

/** No name ends so, and 君 behind it is きみ: 今君, 食事前君, 本当君は and 俺君が好きだ. */
const NO_NAME = /(?:(?<!\p{Script=Han})[今昔皆次昼春夏秋冬俺僕私彼]|[前後末]|最初|本当)$/u;

/**
 * 君 is くん behind any kanji, as names are in no dictionary of words, 浩之, or end in a word that is another one there,
 * 健一 and 竹内. But not behind what stands alone, 昨日君, or a number that no kanji is in front of.
 */
function frontOfKun(before: string, kindOf: KindOf): Front {
  const word = wordsInFrontOfKanji(before).find((front) => kindOf(front) !== null) ?? "";
  if (NO_NAME.test(before) || TIME_OR_MEASURE.test(before)) return "adverb";
  if (word.length > 1) return kindOf(word) === "adverb" ? "adverb" : countOf(word) ? null : "noun";
  return isOfNumber(before.slice(-1)) && !/\p{Script=Han}$/u.test(before.replace(NUMBER_AT_END, ""))
    ? null
    : "noun";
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
  if (kindOf(word) === "adverb") return "adverb";
  if (countOf(word) || COUNT_IN_OLD_UNITS.test(word)) return "count";
  if (TIME_OR_MEASURE.test(word)) return null;
  return word.length > 1 ? "noun" : null;
}

/** Whether a kanji is a suffix behind `front`. */
export function isSuffixBehind(front: Front, kanji: string): boolean {
  if (front === "count") return SUFFIX_OF_COUNT.test(kanji);
  return front === "noun";
}

/** 郎君, 夫君 and 二君 are words, but the name goes before 君 in 太郎君, 和夫君 and 健二君. Not in 御夫君. */
const END_OF_NAME_AND_KUN = /(?!御)\p{Script=Han}[郎夫二美人明大忠仁]君$/u;

/** Whether a word or a name in the dictionary is only what ends in front of 君. As a name 博君 was seen of nobody, 淀君 was. */
export function isNameAndKun(before: string, word: string, isName = false): boolean {
  if (word.length !== 2 || word[1] !== "君") return false;
  return isName ? word !== "淀君" : END_OF_NAME_AND_KUN.test(before.slice(-1) + word);
}
