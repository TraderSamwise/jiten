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

/** What a word in front is: one that stands by itself, 昨日, 結局 and 彼女, so that a word follows, or any other. */
export type FrontKind = "word" | "adverb" | "pronoun";

export function kindOfFront(entries: readonly Pick<ReadWord, "common" | "senses">[]): FrontKind {
  const isUsually = (tags: RegExp) =>
    entries.some(
      ({ common, senses }) =>
        (common || entries.length === 1) &&
        senses.some(({ partOfSpeech }) => partOfSpeech?.some((tag) => tags.test(tag))),
    );
  if (isUsually(STANDS_ALONE)) return "adverb";
  return isUsually(/^pn$/) ? "pronoun" : "word";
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
/** Names of two kanji that end like a time. Those of the first kind are no words, 田中, and the others are, 山中. */
const NAME_LIKE_TIME = /(?:^|[^々\u4e00-\u9fff])[々\u4e00-\u9fff][中日月秋]$/;
const NAME_AND_WORD = /^(?:山中|春日|朝日|望月|葉月|皐月|如月|秋月|千秋)$/;

/** What stands right in front of a kanji: a noun, the end of a name, 木 of 鈴木, a count, an adverb or a pronoun. */
export type Front = "noun" | "kanji" | "count" | "adverb" | "pronoun" | null;

/** The words that may stand in front, the longest first. None behind katakana, which is mostly a noun. */
export function wordsInFrontOfKanji(before: string): string[] {
  if (!/[々\u4e00-\u9fff\u3400-\u4dbf]$/.test(before)) return [];
  const longest = Math.min(LONGEST_FRONT, before.length);
  return Array.from({ length: longest }, (_, i) => before.slice(i - longest));
}

export function frontOfKanji(before: string, kindOf: (word: string) => FrontKind | null): Front {
  if (isOfNumber(before.slice(-1)) || LENGTH_OF_TIME.test(before)) return null;
  // One katakana is a particle in old texts, 二時ノ間ニ.
  const [katakana = ""] = KATAKANA_IN_FRONT.exec(before) ?? [];
  if (COUNT_IN_KATAKANA.test(before)) return "count";
  if (katakana) return katakana.length > 1 ? "noun" : null;
  const word = wordsInFrontOfKanji(before).find((front) => kindOf(front) !== null);
  if (!word) return null;
  const kind = kindOf(word);
  const isName = word.length === 1 ? NAME_LIKE_TIME.test(before) : NAME_AND_WORD.test(word);
  if (isName) return "kanji";
  if (kind === "adverb") return "adverb";
  if (countOf(word) || COUNT_IN_OLD_UNITS.test(word)) return "count";
  if (TIME_OR_MEASURE.test(word)) return null;
  // 吾 is one too, but mostly the end of a name, 健吾君.
  if (kind === "pronoun" && (word.length > 1 || /[僕俺私彼誰]/.test(word))) return "pronoun";
  return word.length > 1 ? "noun" : "kanji";
}

/** Whether a kanji is a suffix behind `front`. Behind the last kanji of a name only 君 is, 鈴木君. */
function isSuffixBehind(front: Front, kanji: string): boolean {
  if (front === "count") return SUFFIX_OF_COUNT.test(kanji);
  if (front === "pronoun") return kanji === "側";
  return front === "noun" || (front === "kanji" && kanji === "君");
}

/** How 中 is read behind a place, a season or a time, where it is neither なか nor what it is behind other nouns. */
function readingOfNaka(before: string, front: Front): "じゅう" | "ちゅう" | null {
  if (ALL_OVER.test(before)) return "じゅう";
  const isTime = LENGTH_OF_TIME.test(before) || (front === "adverb" && WITHIN_TIME.test(before));
  return isTime ? "ちゅう" : null;
}

/**
 * How `kanji` is read as the suffix of what stands in front of it, or null where it is a word there. `asSuffix` is
 * the reading of `suffixOfKanji`. The furigana, a tap on the kanji and one on an expression all ask this.
 */
export function readingAsSuffix(
  before: string,
  kanji: string,
  front: Front,
  asSuffix: string | undefined,
): string | null {
  if (!asSuffix) return null;
  const naka = kanji === "中" ? readingOfNaka(before, front) : null;
  return naka ?? (isSuffixBehind(front, kanji) ? asSuffix : null);
}

/** Nothing but particles, a plural, or の and a word all in kanji. */
const BEHIND_SUFFIX = /^(?:(?:[のにはもをへとで]|から|より)+|たち|の[\u4e00-\u9fff]+)$/;

/**
 * Whether `expression` may be a suffix and what goes on behind it, 中の人 in 江戸中の人 and 君たち in 小林君たち. Not a verb
 * or a phrase, 分からない, 間に合う, 後を絶たない and 間の抜けた, nor 主に, 生で and 品もの. 三人分の is read alike either way, and
 * 後で is a word but in 結婚後でも.
 */
export function mayBeSuffixAndMore(expression: string, behind: string): boolean {
  if (/^(?:[生主然態]|.もの|[分大]の|後で(?!も))/.test(expression + behind)) return false;
  return expression === "君ら" || BEHIND_SUFFIX.test(expression.slice(1));
}
