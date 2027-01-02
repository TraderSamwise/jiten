import type { FrontKind } from "./suffix-behind-noun";

export type FuriganaMatchLevel = "n5" | "n4" | "n3" | "n2" | "n1" | "nonJouyou";

export type ReaderFuriganaRule =
  | "matchAnyKanji"
  | "matchWordLevel"
  | "matchIrregularReading"
  | "matchMostlyKunyomi"
  | "matchMostlyOnyomi"
  | "matchMixedOnKun";

export interface FuriganaKanjiSet {
  all: boolean;
  chars: Set<string>;
}

/**
 * Readings this book has been told to use, keyed on the kanji run as the page
 * spells it. The empty reading means "show no furigana over this run".
 *
 * A pin is the user overruling the resolver, so it is checked before every
 * dictionary surface and it ignores the rest of these settings — a name
 * reading pinned while names are switched off must still appear, or the
 * gesture looks broken.
 */
export type ReaderFuriganaPinMap = ReadonlyMap<string, string>;

export interface ReaderFuriganaSettings {
  sourceDefault: boolean;
  showNames: boolean;
  showCounters: boolean;
  ruleLevels: Record<ReaderFuriganaRule, Record<FuriganaMatchLevel, boolean>>;
  pins?: ReaderFuriganaPinMap;
}

export interface FuriganaEntry {
  kanjiPart: string;
  reading: string;
  kanjiPartLen: number;
  wordJlpt?: number;
  isName?: boolean;
  /** People with a name spelled so were seen so often that it stays before a word, 宮本 in 宮本家. */
  isNameSeenOften?: boolean;
  /** A name that can be a given name, 颯太, and not only a surname or a place. */
  isGivenName?: boolean;
  /** Whether it can be a surname, 井上, whatever else it is: 清水 is a word too. */
  isSurname?: boolean;
  isCounter?: boolean;
  /** A count that the dictionary has as a word, 六人. It does not give way to 人出 in 六人出て. */
  isCountedWord?: boolean;
  /** A name that is a number and a counter, and with which hardly anybody was seen: 何本, なにもと. */
  isRatherCount?: boolean;
  /** How the count is read where it cannot be the word: 十八番 is おはこ, but 第十八番 is not. */
  asCount?: string;
  /** How a kanji alone is read behind a noun, 中 ちゅう in 会議中に, where that is another word. */
  asSuffix?: string;
  /** Whether a word of the dictionary stands by itself, 昨日 and 彼女. Not on names and counts. */
  frontKind?: FrontKind;
  /** How people are called whose name is a place too, にしみや for 西宮. */
  asPerson?: string;
  /** How people are called who have the kanji of this word, だいさく for 大作, see `isPersonHere`. Not on names. */
  asPersonHere?: string;
  /** A word that people have as a given name as well, 大輔 and 三郎. */
  isGivenNameToo?: boolean;
  /** A name that nobody was seen with, which two words side by side often are: 米一 in 米一升. */
  isNameNeverSeen?: boolean;
  /** A common word that is more than a counter or suffix: no count ends inside it, 番組 in 3番組. */
  endsCount?: boolean;
  /** A common word as it is written, which a phrase may not cut in two. */
  isCommonWord?: boolean;
  /** A form of a common verb or adjective, 食べた, which keeps its kanji from the noun before it. */
  isVerbForm?: boolean;
  /** The reading of the rare word that gave way, for `readingOfRareWordHere`: 越え in 山越え. */
  rareReading?: string;
  /** 指示す for 指示す and 指示せ, which are 指示 with する where べき, まい, れば or ん follows. */
  verbLikeNoun?: string;
  /** The word that it is a form of where that has a short spelling, 動す. In 旋動した it is none. */
  shortSpelling?: string;
  /** Why it is a form that depends on its place, 言はない, 近き and 知らん. In 助言はない it is none. */
  formInPlace?: string;
  fullKanjiForm?: string;
  fullKanaForm?: string;
  readingPattern?: "mostly_onyomi" | "mostly_kunyomi" | "mixed_on_kun" | "irregular" | "unknown";
}

export const defaultFuriganaMatchLevels: Record<FuriganaMatchLevel, boolean> = {
  n5: false,
  n4: false,
  n3: false,
  n2: false,
  n1: false,
  nonJouyou: false,
};

export const defaultReaderFuriganaRuleLevels: Record<
  ReaderFuriganaRule,
  Record<FuriganaMatchLevel, boolean>
> = {
  matchAnyKanji: { ...defaultFuriganaMatchLevels },
  matchWordLevel: { ...defaultFuriganaMatchLevels },
  matchIrregularReading: { ...defaultFuriganaMatchLevels },
  matchMostlyKunyomi: { ...defaultFuriganaMatchLevels },
  matchMostlyOnyomi: { ...defaultFuriganaMatchLevels },
  matchMixedOnKun: { ...defaultFuriganaMatchLevels },
};

export const defaultReaderFuriganaSettings: ReaderFuriganaSettings = {
  sourceDefault: true,
  showNames: false,
  showCounters: false,
  ruleLevels: defaultReaderFuriganaRuleLevels,
};
