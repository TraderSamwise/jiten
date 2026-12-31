/**
 * Which word a kanji alone is right behind another word: ちゅう for 中 in 会議中に and くん for 君 in トム君が, but
 * みせ for 店 in 昨日店に. The furigana and a tap ask it. See reader-lookup-decisions.md.
 */
import { toHiragana } from "wanakana";

import { NUMERAL } from "./numerals";
import {
  bareKunReadings,
  isCommonWordFor,
  isSuffix,
  wordOfLoneKanji,
  type ReadWord,
} from "./usage";

const SUFFIX = /^(n-)?suf$/;
const STANDS_ALONE = /^(adv|adv-to|conj)$/;
/** Mostly words of their own though tagged as suffixes, チョコ味 あじ. Each has its reason in the document. */
const NO_SUFFIX = new Set(["味", "女", "日", "御", "表", "裏", "重"]);
const LONGEST_FRONT = 8;

const isTagged = ({ senses }: ReadWord, tag: RegExp) =>
  senses.some(({ partOfSpeech }) => partOfSpeech?.some((own) => tag.test(own)));

/** Whether a kanji that the dictionary has as a suffix is mostly a word there all the same. */
export const isNoSuffix = (kanji: string): boolean => NO_SUFFIX.has(kanji);

/**
 * The suffix that `kanji` is behind a noun, if that is not its usual word anyway, as まえ and さま. A rare one, or one
 * read kun, only where the usual word is read kun: せん and not いくさ in ブラジル戦, but not け for 気 き.
 */
export function suffixOfKanji<T extends ReadWord>(
  entries: readonly T[],
  kanji: string,
  readings: { readingsOn: readonly string[]; readingsKun: readonly string[] },
): T | null {
  if (isNoSuffix(kanji)) return null;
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
/** Times and measures that are no adverbs in the dictionary: 午前中, その日, 休み時, 何回, これ以上. */
const TIME_OR_MEASURE = /(?:[中日時回頃曜]|期間|以[上下])$/;
const KATAKANA_IN_FRONT = /[゠-ヿ]+$/;

/** What stands right in front of a kanji: a noun, one kanji that is no word there, 木 of 鈴木, or an adverb. */
export type Front = "noun" | "kanji" | "adverb" | null;

/** The words that may stand in front, the longest first. None behind katakana, which is always a noun. */
export function wordsInFrontOfKanji(before: string): string[] {
  if (!/[々\u4e00-\u9fff\u3400-\u4dbf]$/.test(before)) return [];
  const longest = Math.min(LONGEST_FRONT, before.length);
  return Array.from({ length: longest }, (_, i) => before.slice(i - longest));
}

export function frontOfKanji(
  before: string,
  kindOf: (word: string) => "word" | "adverb" | null,
): Front {
  if (NUMERAL.test(before.slice(-1)) || LENGTH_OF_TIME.test(before)) return null;
  // One katakana is a particle in old texts, 二時ノ間ニ.
  const [katakana = ""] = KATAKANA_IN_FRONT.exec(before) ?? [];
  if (katakana) return katakana.length > 1 ? "noun" : null;
  const word = wordsInFrontOfKanji(before).find((front) => kindOf(front) !== null);
  if (!word) return null;
  if (kindOf(word) === "adverb") return "adverb";
  if (TIME_OR_MEASURE.test(word)) return null;
  return word.length > 1 ? "noun" : "kanji";
}

/** Whether a kanji is a suffix behind `front`. Behind the last kanji of a name only 君 is, 鈴木君. */
export function isSuffixBehind(front: Front, kanji: string): boolean {
  return front === "noun" || (front === "kanji" && kanji === "君");
}
