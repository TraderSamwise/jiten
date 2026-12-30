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
  irregularReading?: boolean;
  isName?: boolean;
  isCounter?: boolean;
  /** A common word that is more than a counter or suffix: no count ends inside it, 番組 in 3番組. */
  endsCount?: boolean;
  /** A counter or a suffix and nothing else, 年生: behind a count it is read from the counter on. */
  isTail?: boolean;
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
