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

/**
 * What a word in front is: one that stands by itself, 昨日, 結局 and 彼女, so that a word follows, one that is not marked
 * common, 山中, or any other.
 */
export type FrontKind = "word" | "rare" | "adverb" | "pronoun";

export function kindOfFront(entries: readonly Pick<ReadWord, "common" | "senses">[]): FrontKind {
  const isUsually = (tags: RegExp) =>
    entries.some(
      ({ common, senses }) =>
        (common || entries.length === 1) &&
        senses.some(({ partOfSpeech }) => partOfSpeech?.some((tag) => tags.test(tag))),
    );
  if (isUsually(STANDS_ALONE)) return "adverb";
  if (isUsually(/^pn$/)) return "pronoun";
  return entries.some(({ common }) => common) ? "word" : "rare";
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

/** What stands right in front of a kanji: a noun, a count, an adverb or a pronoun. For 君 a name is a noun too. */
export type Front = "noun" | "count" | "adverb" | "pronoun" | null;

/** The words that may stand in front, the longest first. None behind katakana, which is mostly a noun. */
function wordsInFrontOfKanji(before: string): string[] {
  if (!/[々\u4e00-\u9fff\u3400-\u4dbf]$/.test(before)) return [];
  const longest = Math.min(LONGEST_FRONT, before.length);
  return Array.from({ length: longest }, (_, i) => before.slice(i - longest));
}

type KindOf = (word: string) => FrontKind | null;

/** The words that decide what stands in front of `kanji`. For 君 also those that end one kanji before. */
export function wordsAskedInFront(before: string, kanji: string): string[] {
  const inFront = wordsInFrontOfKanji(before);
  return kanji === "君" ? [...inFront, ...wordsInFrontOfKanji(before.slice(0, -1))] : inFront;
}

const TWO_KANJI = /(?<!\p{Script=Han})\p{Script=Han}{2}$/u;

/** Names that stay names though a word may reach across their front: 本朝 in 山本朝日 and 晩春 in 昨晩春日. */
const DAY_OR_MONTH_AS_NAME = /(?:[春朝]日|[秋望葉水如皐観]月)$/;

/** Whether a common word reaches across the front of the last two kanji: 旅行 in 旅行中 and 出産 in 出産日. */
function isWordAcross(before: string, kindOf: KindOf): boolean {
  if (!/\p{Script=Han}{3}$/u.test(before) || DAY_OR_MONTH_AS_NAME.test(before)) return false;
  const across = kindOf(before.slice(-3, -1));
  return across !== null && across !== "rare";
}

/** The surname, but not all over a place, 秋田中, 成田中 and 早稲田中. */
const TANAKA = /(?<![秋成羽神町蒲稲反])田中$/;
/** Frequent names in 中 and 月 that are in no word. Not 川中 and 谷中, as 隅田川 and 世田谷 are in none either. */
const NAME_IN_NO_WORD = /(?:[竹畑浜濱畠里弘広廣安]中|[美菜奈沙紗香結優柚彩咲夏若]月)$/;

/**
 * Whether two kanji that are in no word together are a name: 広末 alone, 竹中 and 美月 behind other kanji if no word ends
 * in front of the last one, 授業中, and 田中, though 下田 is a word in 部下田中. A noun may be in no word too, 合唱祭中.
 */
function isNameInNoWord(before: string, kindOf: KindOf): boolean {
  if (TWO_KANJI.test(before) || TANAKA.test(before)) return true;
  const inFront = wordsInFrontOfKanji(before.slice(0, -1));
  const endsWord = inFront.some((word) => word.length > 1 && kindOf(word) !== null);
  return NAME_IN_NO_WORD.test(before) && !endsWord;
}

/**
 * Whether a name ends like a time: two kanji that are in no word together, 田中, or in one that is not common, 山中 and
 * 越前. 正月, 元日 and 食後 are common, and so are three names.
 */
function isNameLikeTime(before: string, word: string, kindOf: KindOf): boolean {
  if (word.length === 1) return /[中日月秋末]/.test(word) && isNameInNoWord(before, kindOf);
  if (!/^\p{Script=Han}[中日月秋前後末]$/u.test(word) || isWordAcross(before, kindOf)) return false;
  return kindOf(word) === "rare" || /^(?:望月|野中|朝日)$/.test(word);
}

/** 吾 is one too, but mostly the end of a name, 健吾君. */
const isPronoun = (word: string, kind: FrontKind | null) =>
  kind === "pronoun" && (word.length > 1 || /[僕俺私彼誰]/.test(word));

/** What 君 is きみ behind, tagged as an adverb or not: 今君, 皆君, 食事前君, 晩ご飯何君が and 本当君は. But not 健次君. */
const BEFORE_KIMI = /(?:(?<!\p{Script=Han})次|[今昔昼皆又亦只前後末何数幾]|最初|本当|唯一)$/u;
/** Adverbs of one kanji that are given names. */
const NAME_AND_ADVERB = /^[誠純実真凛凜直尚]$/;

/**
 * 君 is くん behind any kanji, as names are in no dictionary of words, 浩之, or end in a word that is another one there,
 * 健一 and 竹内. But not behind what stands alone, 昨日君, or a number that no other kanji is in front of, 二十君.
 */
function frontOfKun(before: string, word: string, kindOf: KindOf): Front {
  if (isNameLikeTime(before, word, kindOf)) return "noun";
  if (BEFORE_KIMI.test(before) || TIME_OR_MEASURE.test(before)) return "adverb";
  const kind = kindOf(word);
  if (isPronoun(word, kind)) return "pronoun";
  const mayEndName = word.length === 1 && /\p{Script=Han}.$/u.test(before);
  if (kind === "adverb" && !mayEndName && !NAME_AND_ADVERB.test(word)) return "adverb";
  if (countOf(word)) return null;
  const beforeNumber = [...before].reverse().find((char) => !isOfNumber(char)) ?? "";
  return /\p{Script=Han}/u.test(beforeNumber) ? "noun" : null;
}

export function frontOfKanji(before: string, kanji: string, kindOf: KindOf): Front {
  const word = wordsInFrontOfKanji(before).find((front) => kindOf(front) !== null) ?? "";
  const kind = kindOf(word);
  if (kanji === "君" && /\p{Script=Han}$/u.test(before) && !LENGTH_OF_TIME.test(before))
    return frontOfKun(before, word, kindOf);
  if (isOfNumber(before.slice(-1)) || LENGTH_OF_TIME.test(before)) return null;
  // One katakana is a particle in old texts, 二時ノ間ニ.
  const [katakana = ""] = KATAKANA_IN_FRONT.exec(before) ?? [];
  if (COUNT_IN_KATAKANA.test(before)) return "count";
  if (katakana) return katakana.length > 1 ? "noun" : null;
  if (!word) return null;
  if (/^[中日月秋]$/.test(word) && TWO_KANJI.test(before)) return null;
  if (kind === "adverb") return "adverb";
  if (countOf(word) || COUNT_IN_OLD_UNITS.test(word)) return "count";
  if (TIME_OR_MEASURE.test(word)) return null;
  if (isPronoun(word, kind)) return "pronoun";
  return word.length > 1 ? "noun" : null;
}

/** 郎君, 夫君 and 遊君 are words, but the name goes before 君 in 太郎君, 和夫君 and 小鳥遊君. Not in 御夫君. */
const END_OF_NAME_AND_KUN = /(?!御)\p{Script=Han}[郎夫二美人明大忠仁遊]君$/u;

/** Whether a word is only the end of a name and 君, or a name one and 君: nobody was seen with ひろきみ for 博君. */
export function isNameAndKun(before: string, word: string, isName = false): boolean {
  if (word.length !== 2 || word[1] !== "君") return false;
  return isName ? !/[淀犬]/.test(word) : END_OF_NAME_AND_KUN.test(before + word);
}

function isSuffixBehind(front: Front, kanji: string): boolean {
  if (front === "count") return SUFFIX_OF_COUNT.test(kanji);
  if (front === "pronoun") return kanji === "側";
  return front === "noun";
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

/**
 * A noun before 通り: it ends in a kanji, but not in a number, 三通り and 全通り, or a day, 昨日通りで, or it
 * is in katakana or one of a few in kana.
 */
const BEFORE_DOORI =
  /(?:[々\p{Script=Han}](?<![〇一二三四五六七八九十百千万億壱弐参何数幾全限風今朝晩夜夕]|[今昨明毎先翌]日)|[ァ-ヺ][ァ-ヺー]+|\p{Script=Han}[りみきけ]|見かけ|言いつけ|決まり)$/u;
/** 通る and not a suffix: 審査通りやすい, but 時間通りにくる. */
const FORM_OF_TORU =
  /^(?:そう|ながら|つつ|ま[すしせく]|た[いがく]|やす|易|にく[いかくそ]|づら|次第|さえ|かけ|かか)/;
/** Behind these 通り is the street, if somebody is on it or comes out to it: 先週通りで and 突然通りに出た, but 昨年通りに. */
const TIME_OR_ADVERB =
  /(?:[先今来毎][週月年]|去年|昨年|最近|夜中|午[前後]|夕方|当時|この前|突然|結局|一歩|全員|彼女?)$/;
const ON_THE_STREET = /^(?:[でを]|[にへ][出飛])/;

const LENGTH_BEFORE_BURI =
  /(?:[0-9０-９〇一二三四五六七八九十百千何数半ヵヶカケか](?:日|月|年|週間?|時間|分|年間)|久)$/;
/** 語り, はたらき and やり, but not 思い切り, where 振り is a form of 振る. */
const STEM_BEFORE_BURI = /(?:\p{Script=Han}(?<!切)[りき]|(?:はた|働)らき|やり)$/u;
/** 混雑 and 逃走, but not what is swung or given, 竹刀, 片手 and 番号, nor 数回 and 時々. */
const NOUN_BEFORE_BURI =
  /\p{Script=Han}{2}(?<![〇一二三四五六七八九十百千万億何数幾回度手刀剣棒旗腰首尻号題下])$/u;
const PARTICLE_BEHIND_BURI = /^(?:[のにだでをがはと]|も(?!ぎ))/;
const BEHIND_LENGTH = /^(?:$|[^\p{Script=Han}ぁ-ゖ]|[よね]|[くぐ]らい|じゃ|か(?![ざぶえけ]))/u;

/** Whether 通り and 振り are どおり and ぶり here, right behind a noun: 時刻通り, 昔通り and 混雑振り. */
const VOICED_BEHIND_NOUN: ReadonlyMap<
  string,
  { reading: string; isHere: (before: string, behind: string) => boolean }
> = new Map([
  [
    "通り",
    {
      reading: "どおり",
      isHere: (before, behind) =>
        BEFORE_DOORI.test(before) &&
        !FORM_OF_TORU.test(behind) &&
        !(TIME_OR_ADVERB.test(before) && ON_THE_STREET.test(behind)),
    },
  ],
  // 10日付けの and 10日付けで, and not 10日付けた or 三日付け忘れた.
  [
    "付け",
    {
      reading: "づけ",
      isHere: (before, behind) =>
        /[0-9０-９〇一二三四五六七八九十何]日$/.test(before) &&
        /^(?:$|[のでをはが]|[^\p{L}、])/u.test(behind),
    },
  ],
  [
    "振り",
    {
      reading: "ぶり",
      isHere: (before, behind) => {
        const goesOn = PARTICLE_BEHIND_BURI.test(behind);
        if (LENGTH_BEFORE_BURI.test(before)) return goesOn || BEHIND_LENGTH.test(behind);
        return goesOn && (STEM_BEFORE_BURI.test(before) || NOUN_BEFORE_BURI.test(before));
      },
    },
  ],
]);

/** どおり or ぶり for 通り or 振り on its line, null where it is no suffix. The furigana and a tap ask it. */
export function readingBehindNoun(
  word: string,
  before: () => string,
  behind: string,
): string | null {
  const voiced = VOICED_BEHIND_NOUN.get(word);
  return voiced?.isHere(before(), behind) ? voiced.reading : null;
}

/** With the units of 30％超え and 30℃超え. */
const ENDS_IN_NOUN = /[々\p{Script=Han}ァ-ヶーA-Za-zＡ-Ｚａ-ｚ0-9０-９%％℃°\u3380-\u33df]$/u;
const ENDS_IN_STEM = /[いきぎしじちひびみりえけげせぜてでねへべめれ]$/;
/** しょうゆ and らっきょう, and not 海水に. */
const MAY_BE_NOUN_IN_KANA = /[ぁ-ゖ](?<![をにでともはがへて])$/;

/** Rare words that give way to a form of a common one, `givesWayToForm`, and where each is meant after all. */
const RARE_WORDS: ReadonlyMap<string, (before: string, behind: string) => boolean> = new Map([
  // 出ずる, いずる, has no でる in it.
  ["出ず", (_: string, behind: string) => /^[るれ]/.test(behind)],
  // 弾き返す and そろばんを弾き are はじく, and 何度も弾きかえた is not.
  [
    "弾き",
    (before: string, behind: string) =>
      /^(?:[落返飛取]|かえ[さしすせそ]|とば)/.test(behind) || /(?:そろばん|算盤)を$/.test(before),
  ],
  // まぬがれ難し is がたし behind a verb. 難し in 難しすぎる is not.
  [
    "難し",
    (before: string, behind: string) =>
      ENDS_IN_STEM.test(before) && !/^[すいくさかそげみめけ過]/.test(behind),
  ],
]);

export const mayBeRareWord = (word: string) => RARE_WORDS.has(word);

/** How such a word is read where it is meant after all, or null. A suffix is right behind a noun: 山|越え and 30％|超え. */
export function readingOfRareWordHere(
  word: string,
  rare: string,
  before: string,
  behind: string,
): string | null {
  const isHere = RARE_WORDS.get(word);
  if (isHere) return isHere(before, behind) ? (word === "難し" ? "がた" : rare) : null;
  // しょうゆ漬け and らっきょう漬け、, but not よく漬け、.
  const isVerb = /(?:(?<!にんに)く|っくり)$/.test(before) && behind.startsWith("、");
  const isBehindKana = word === "漬け" && MAY_BE_NOUN_IN_KANA.test(before) && !isVerb;
  return ENDS_IN_NOUN.test(before) || isBehindKana ? rare : null;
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
