import { ANY_TYPE_MASK } from "./deinflect";
import { fullSpelling, isByFullSpelling, isNounBeforeSuru } from "./short-okurigana";
import type { ReaderDictSense } from "./types";

const KANJI = /[\u3005\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]/u;
const INFLECTS = /^(v[15]|vk|vn|vr|vs-|vz|adj-i)/;
/** The same with the classes of old verbs, 得る うる. No rule undoes those. */
const VERB_OR_ADJECTIVE = /^(v[1-5]|vk|vn|vr|vs-|vz|adj-i)/;
/** What is read so mostly beside another word: どおり, and おろか "not to mention". */
const DEPENDENT = /^(n-)?(suf|pref)$|^(ctr|exp)$/;
const SUFFIX = /^(n-)?suf$/;
const NOUN = /^(n|n-suf|n-pref|pn|num|adj-na|adj-no)$/;

interface UsedWord {
  common: boolean;
  jlptLevel: number | null;
  frequency?: number | null;
  kanji: readonly { text: string; common: boolean }[];
  senses: readonly { partOfSpeech?: readonly string[] | null; misc?: string | null }[];
}

/** Only an inflecting word has okurigana; a noun's trailing kana is a particle. */
export function entryInflects({ senses }: Pick<UsedWord, "senses">): boolean {
  return senses.some((sense) => sense.partOfSpeech?.some((pos) => INFLECTS.test(pos)));
}

/**
 * How well a surface in kana fits an entry: は is the particle, which has no kanji, before
 * it is 歯. Below 20, the least any other evidence is worth, so it only orders equal entries.
 * Only for common words: rare ones are marked too, and リッパ is 立派, not a seam ripper.
 */
export function scoreKanaSpelling(entry: UsedWord): number {
  if (!entry.common) return 0;
  if (entry.kanji.length === 0) return 10;
  const usuallyKana = entry.senses.findIndex((sense) => /\buk\b/.test(sense.misc ?? ""));
  if (usuallyKana === 0) return 10;
  return usuallyKana > 0 ? 5 : 0;
}

/**
 * How much a word belongs in kana: 2 for 居る and です, 1 for 要る and 来る, 0 for 会う and 以内.
 * 要る is marked as firmly as 居る, but 要る is a common spelling and 居る is not.
 */
export function kanaFit(entry: UsedWord): 0 | 1 | 2 {
  const marked = scoreKanaSpelling(entry);
  if (marked === 0) return 0;
  return marked === 10 && !entry.kanji.some(({ common }) => common) ? 2 : 1;
}

function isVerbOrAdjective({ senses }: UsedWord): boolean {
  return senses.some(({ partOfSpeech: tags }) => tags?.some((tag) => VERB_OR_ADJECTIVE.test(tag)));
}

/** 居る is marked as a rare spelling of いる only because いる is mostly in kana. */
function isUsualSpelling(entry: UsedWord, word: string): boolean {
  if (isCommonSpelling(entry, word)) return true;
  return entry.kanji[0]?.text === word && scoreKanaSpelling(entry) === 10;
}

/** How usual it is to write `entry` as `word`. */
function fitOf(entry: UsedWord, word: string): number {
  return KANJI.test(word) ? Number(isUsualSpelling(entry, word)) : kanaFit(entry);
}

/** Where a rare word that is spelled alike comes first in the dictionary: 夏中 is also げちゅう, of monks. */
export const USUAL_READING: ReadonlyMap<string, string> = new Map([["夏中", "なつじゅう"]]);

/** 弾き is mostly ひき and 弾ける ひける, "can play". 辛く is つらく as often as からく. */
const BY_HAND: ReadonlyMap<string, boolean> = new Map([
  ["弾き", true],
  ["弾ける", true],
  ["辛く", false],
]);
/** What is no word by itself in the prose of today, or an adverb that hardly anybody writes so: 越え ごえ, 降って くだって. */
const GIVES_WAY = /^(?:(?:n-)?(?:suf|pref)|adv|conj|adj-(?:shiku|ku|pn)|v[24].*)$/;

/**
 * Whether `entry`, listed as `word` and not common, gives way to a common word that has `word` as a form: 越え ごえ to
 * 越える, 正しく まさしく to 正しい, and 若く しく, which is 如く, to 若い. A noun stays, 千切り せんぎり, and so does a verb in its own
 * spelling, 陥れる, or one that only looks like "can", 捻れる ねじれる.
 */
export function givesWayToForm(entry: UsedWord, word: string): boolean {
  if (entry.common) return false;
  const byHand = BY_HAND.get(word);
  if (byHand !== undefined) return byHand;
  if (GIVES_WAY.test(entry.senses[0]?.partOfSpeech?.[0] ?? "")) return true;
  if (!isVerbOrAdjective(entry) || /[えけげせてねべめれ]る$/.test(word)) return false;
  return entry.kanji[0]?.text !== word && !isCommonSpelling(entry, word);
}

/**
 * Where a tap keeps the order of the dictionary and does not go by the reading over the word. That is one step of a
 * JLPT level or two away from the other here, and in sentences it loses or either is right: 市場へ買物に is いちば.
 * And 一一 is eleven, and not 一々.
 */
const KEEPS_ORDER: ReadonlySet<string> = new Set([
  "故郷",
  "寒気",
  "何分",
  "何方",
  "相対",
  "市場",
  "一一",
]);

/**
 * How common a word is, on the scale of the JLPT levels. For a word in kana it is the word's frequency, if the
 * dictionary has that: 漢字 is N5 and 感じ N3, and かんじ is mostly 感じ. In kanji the furigana asks the level too,
 * and the two have to agree.
 */
function commonness(entry: UsedWord, word: string): number {
  return hasFrequency(entry, word) ? entry.frequency! / 100 : (entry.jlptLevel ?? 0);
}

function hasFrequency({ frequency }: UsedWord, word: string): boolean {
  return frequency != null && !KANJI.test(word);
}

/** Evidence of how likely a page means a word, the strongest first. */
export type Usage = readonly number[];

/**
 * How likely a page means `entry` by `word`, its dictionary form as the page would spell it, and
 * not another entry of that form: そる for 反る, かえる under 返る. Levels count by twos, N5 with N4,
 * since words of one spelling are ranked by the spelling: はぐれる is N3 and それる, the commoner
 * 逸れる, N2. The number of senses stands for frequency: 居る has more than 要る.
 * Null for what does not inflect: nouns keep their place, or 向う むこう would be 向かう.
 */
export function usageOf(entry: UsedWord, word: string): Usage | null {
  if (!isVerbOrAdjective(entry)) return null;
  return [
    Number(entry.common),
    fitOf(entry, word),
    Number(KANJI.test(word) && entry.kanji[0]?.text === word),
    hasFrequency(entry, word) ? commonness(entry, word) : Math.floor((entry.jlptLevel ?? 0) / 2),
    entry.senses.length,
  ];
}

/**
 * Words whose level is wrong in the dictionary, as it comes in part from a list of frequencies: easier than 胸, 写生,
 * 舞台 and 首相, though each is by far the rarer. To go when a new dictionary has them right.
 */
const RARER_THAN_LISTED = new Set(["棟", "射精", "部隊", "殊勝"]);

/**
 * The same for a noun by its kana, where nothing else tells two apart: 今日 before 京 for きょう and 先生 before 先制 for
 * せんせい. With する behind it first the one that takes it, 減少 and not 現象 in げんしょうした. Null keeps the order of the
 * dictionary: in kanji, for one kana alone, which is seldom a noun, for what is none, なんて, and for loanwords, ホール.
 */
function nounInKanaUsage(entry: UsedWord, word: string, hasSuru: boolean): Usage | null {
  const [spelling] = entry.kanji;
  if (word.length === 1 || KANJI.test(word) || !spelling || isVerbOrAdjective(entry)) return null;
  const tags = entry.senses[0]?.partOfSpeech;
  if (!tags?.some((tag) => NOUN.test(tag))) return null;
  const isMislisted = !hasFrequency(entry, word) && RARER_THAN_LISTED.has(spelling.text);
  return [Number(hasSuru && tags.includes("vs")), isMislisted ? 0 : commonness(entry, word)];
}

/**
 * The same between two dictionary forms, 覆う and 覆る for 覆った. They are different words, each with
 * its own level, so all of it counts, and 下りる is no less likely for being listed under 降りる.
 */
export function usageOfForm(entry: UsedWord, word: string): Usage | null {
  if (!isVerbOrAdjective(entry)) return null;
  return [Number(entry.common), fitOf(entry, word), commonness(entry, word), entry.senses.length];
}

/** Whether an entry is first an affix, a counter or an expression, no word by itself. */
function isDependent({ senses }: UsedWord): boolean {
  const tags = senses[0]?.partOfSpeech ?? [];
  return tags.length > 0 && tags.every((tag) => DEPENDENT.test(tag));
}

export function isSuffix({ senses }: UsedWord): boolean {
  return SUFFIX.test(senses[0]?.partOfSpeech?.[0] ?? "");
}

export function isOnlyCounter({ senses }: UsedWord): boolean {
  return senses[0]?.partOfSpeech?.every((tag) => tag === "ctr") ?? false;
}

/** A counter or a suffix and nothing else, 年生 or 分間. */
export function isTail({ senses }: UsedWord): boolean {
  return senses.every(({ partOfSpeech }) => partOfSpeech?.every((tag) => /^(ctr|suf)$/.test(tag)));
}

function isCommonSpelling({ kanji }: UsedWord, word: string): boolean {
  return kanji.some(({ text, common }) => common && text === word);
}

/**
 * How likely the furigana over `word`, a common noun in kanji, is the reading of `entry`: へた and
 * not したて for 下手. A tap shows both words, and asks it which is first. Null for what inflects.
 * The level counts step by step here: 出来 でき is N3 and しゅったい N2.
 */
export function nounReadingUsage(entry: UsedWord, word: string): Usage | null {
  if (!entry.common || !KANJI.test(word) || isVerbOrAdjective(entry)) return null;
  const isSpelledSo = isCommonSpelling(entry, word);
  // No evidence for a lone kanji: 側 is mostly read そば, though そば is mostly in kana.
  const isCompound = [...word].length > 1;
  return [
    Number(!isDependent(entry)),
    Number(isSpelledSo),
    Number(!isCompound || scoreKanaSpelling(entry) !== 10),
    Number(!isCompound || !isSpelledSo || entry.kanji.filter((k) => k.common).length === 1),
    entry.jlptLevel ?? 0,
  ];
}

export function compareUsage(a: Usage, b: Usage): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const difference = (a[i] ?? 0) - (b[i] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

/** Whether a common word is usually spelled so: は 歯, but not し 肆, which is 四. */
export function isCommonWordFor(entry: UsedWord, word: string): boolean {
  return entry.common && isCommonSpelling(entry, word);
}

/** Whether a kanji alone is the usual spelling of a word, and its headword: 本 of ほん, not of もと. */
export function ownsKanji(entry: UsedWord, kanji: string): boolean {
  return isCommonWordFor(entry, kanji) && !isSuffix(entry) && entry.kanji[0]?.text === kanji;
}

export interface ReadWord extends UsedWord {
  id: number;
  kana: readonly { text: string }[];
}

/** Whether the entries of `verb`, 指示す, are hardly ever spelled so, and `noun`, 指示, is a common one that takes する. */
export function isRatherNoun(
  verb: string,
  verbs: readonly Omit<ReadWord, "id">[],
  noun: string,
  nouns: readonly Omit<ReadWord, "id">[],
): boolean {
  const spelled = (entry: Omit<ReadWord, "id">, word: string) => ({
    kana: entry.kana[0]?.text ?? "",
    common: entry.common,
    isUsual: isCommonWordFor(entry, word) || entry.kanji[0]?.text === word,
  });
  return nouns.some(
    (entry) =>
      entry.senses.some(({ partOfSpeech }) => partOfSpeech?.some((tag) => tag.startsWith("vs"))) &&
      verbs.every((each) => isNounBeforeSuru(spelled(each, verb), spelled(entry, noun))),
  );
}

/**
 * Which entries of a kanji are preferred where no other kanji is beside it: those read kun, unless
 * a word read on owns it, 本 ほん. If a kun word does too, the on word has to be the easier, 字 じ but
 * 心 こころ, and no affix: 毎 is ごと.
 */
function preferredForLoneKanji<T extends ReadWord>(
  entries: readonly T[],
  kanji: string,
  readsKun: (entry: T) => boolean,
): (entry: T) => boolean {
  const own = entries.filter((entry) => ownsKanji(entry, kanji));
  const kunLevels = own.filter(readsKun).map(({ jlptLevel }) => jlptLevel ?? 0);
  const rivals = own.filter(
    (entry) =>
      !readsKun(entry) &&
      (kunLevels.length === 0 ||
        (!isDependent(entry) && (entry.jlptLevel ?? 0) > Math.max(...kunLevels))),
  );
  return rivals.length > 0 ? (entry) => rivals.includes(entry) : readsKun;
}

/**
 * KANJIDIC writes okurigana after a dot (おく.れる) and prefixes and suffixes with a hyphen. A
 * word's kana form has neither.
 */
export function bareKunReadings(readingsKun: readonly string[]): Set<string> {
  return new Set(
    readingsKun.map((reading) => reading.split(".")[0].replace(/-/g, "")).filter(Boolean),
  );
}

/** The word that a kanji with no other kanji beside it most likely is. The furigana and a tap ask it. */
export function wordOfLoneKanji<T extends ReadWord>(
  entries: readonly T[],
  kanji: string,
  kunReadings: ReadonlySet<string>,
): T | null {
  const isPreferred = preferredForLoneKanji(entries, kanji, (entry) =>
    kunReadings.has(entry.kana[0]?.text ?? ""),
  );
  const usage = (entry: T): Usage => [
    Number(entry.common),
    Number(isPreferred(entry)),
    ...(nounReadingUsage(entry, kanji) ?? []),
  ];
  const [first] = [...entries].sort((a, b) => compareUsage(usage(b), usage(a)) || a.id - b.id);
  return first ?? null;
}

/** Whether `a` is likelier than `b` by more than the number of senses, the weakest evidence and the last. */
function isClearlyLikelier(a: Usage | null, b: Usage | null): boolean {
  return a !== null && b !== null && compareUsage(a.slice(0, -1), b.slice(0, -1)) > 0;
}

/**
 * The entries that a page can mean by `word`, which has kanji: the usual one, and all that nothing
 * clearly tells from it. `kunReadings` are given where the word is one kanji and stands alone.
 *
 * 彼 is かれ and never あれ, 私 is not あたし, and 入る not いる. 方 stays かた and ほう, 開く ひらく and あく, and
 * 市場 しじょう and いちば.
 */
export function entriesMeantBy<T extends ReadWord>(
  entries: readonly T[],
  word: string,
  kunReadings: ReadonlySet<string> | null,
): T[] {
  // 居る is a rare spelling of いる, and still means it. 何時 いつ is a noun and only rare.
  const spelledSo = entries.filter(
    (entry) =>
      isCommonWordFor(entry, word) || (isVerbOrAdjective(entry) && isUsualSpelling(entry, word)),
  );
  if (spelledSo.length === 0) return [...entries];
  // With no noun and no number in front it is no suffix and no counter: 的 is まと, 歳 とし.
  const alone = entries.filter((entry) => !isSuffix(entry) && !isOnlyCounter(entry));
  const possible = alone.length > 0 ? alone : entries;
  const usual = kunReadings && wordOfLoneKanji(possible, word, kunReadings);
  if (usual) {
    return possible.filter(
      (entry) =>
        entry === usual ||
        (ownsKanji(usual, word) && ownsKanji(entry, word) && entry.jlptLevel === usual.jlptLevel),
    );
  }
  return spelledSo.filter(
    (entry) =>
      !spelledSo.some((other) => isClearlyLikelier(usageOf(other, word), usageOf(entry, word))),
  );
}

/** Of one inflected form, whether it is clearly `other` and not `entry`: 行った is 行く, not 行う. */
export function isClearlyFormOf(
  other: { entry: UsedWord; word: string },
  { entry, word }: { entry: UsedWord; word: string },
): boolean {
  return isClearlyLikelier(usageOfForm(other.entry, other.word), usageOfForm(entry, word));
}

/** Whether an entry of the class `typeMask` has the form that was undone. */
export function takesEnding(typeMask: number, { entryMask }: { entryMask: number }): boolean {
  return entryMask === ANY_TYPE_MASK || (typeMask & entryMask) !== 0;
}

/** One word that a surface can be a form of. */
interface FormOfWord {
  /** Whether its entry takes the ending that is on the page. */
  takesEnding: boolean;
  /** Whether it has a class that some rule undoes. Nouns, adverbs and verbs of old classes have none. */
  inflects: boolean;
  /** How many endings were undone to reach it. */
  steps: number;
  guessed: boolean;
}

/**
 * `candidates` without the words that cannot have the form on the page, where another one can: 勝てない
 * is 勝つ and not 勝る. A noun may have する though the dictionary does not say so, 仲良くしよう, and yields only
 * to a word that is as near: 話している is 話す, and not 話 with する.
 */
export function withoutImpossibleForms<T>(
  candidates: readonly T[],
  formOf: (candidate: T) => FormOfWord,
): T[] {
  const forms = candidates.map(formOf);
  return candidates.filter((_, i) => {
    const { takesEnding, inflects, steps, guessed } = forms[i];
    if (takesEnding) return true;
    return !forms.some(
      (other) =>
        other.takesEnding && other.guessed === guessed && (inflects || other.steps <= steps),
    );
  });
}

/**
 * `items` with the likelier first within each group, on the places that the group has. One
 * without a group or a usage stays where it is.
 */
function tradePlaces<T>(
  items: readonly T[],
  groupOf: (item: T) => string | number | null,
  usage: (item: T) => Usage | null,
): T[] {
  const groups = new Map<string | number, { place: number; item: T; usage: Usage }[]>();
  items.forEach((item, place) => {
    const group = groupOf(item);
    const used = group === null ? null : usage(item);
    if (group === null || used === null) return;
    groups.set(group, [...(groups.get(group) ?? []), { place, item, usage: used }]);
  });
  const ordered = [...items];
  for (const members of groups.values()) {
    const ranked = [...members].sort((a, b) => compareUsage(b.usage, a.usage));
    members.forEach(({ place }, rank) => (ordered[place] = ranked[rank].item));
  }
  return ordered;
}

/** `sorted` with the noun first that the furigana over `word` reads, とおり and not どおり, if none scores higher. */
function asOnPage<T extends UsedWord>(
  sorted: readonly T[],
  word: string,
  score: (entry: T) => number,
): T[] {
  const [first] = sorted;
  let likeliest = first;
  for (const entry of sorted) {
    if (score(entry) !== score(first)) continue;
    const usage = nounReadingUsage(entry, word);
    const best = nounReadingUsage(likeliest, word);
    if (usage && best && compareUsage(usage, best) > 0) likeliest = entry;
  }
  return likeliest === first ? [...sorted] : [likeliest, ...sorted.filter((e) => e !== likeliest)];
}

/**
 * `entries` by `score`, and by use where that is equal: 居る before 要る, and in kana 今日 before 京. There a verb also
 * goes before nouns that are all harder, よい 良い before 宵, but はる stays 春 and not 張る. What a short
 * spelling stands for is first of all, あつまる before たかる for 集る.
 */
export function sortByScoreAndUse<T extends UsedWord>(
  entries: readonly T[],
  word: string,
  score: (entry: T) => number,
  hasSuru = false,
  isBehindNumber = false,
): T[] {
  const sorted = [...entries].sort((a, b) => score(b) - score(a));
  const verbsByUse = tradePlaces(sorted, score, (entry) => usageOf(entry, word));
  if (fullSpelling(word)) {
    const isMeant = (entry: T) => isByFullSpelling(word, entry.kanji);
    return [...verbsByUse.filter(isMeant), ...verbsByUse.filter((entry) => !isMeant(entry))];
  }
  if (KANJI.test(word)) {
    // Before する it can be the other, 心中する しんじゅうする, and behind a number, 三人前 にんまえ.
    const mayBeOther = hasSuru || isBehindNumber || KEEPS_ORDER.has(word);
    // A lone kanji has `wordOfLoneKanji`.
    const keepsOrder = mayBeOther || [...word].length === 1;
    return keepsOrder ? verbsByUse : asOnPage(verbsByUse, word, score);
  }
  const byUse = tradePlaces(verbsByUse, score, (entry) => nounInKanaUsage(entry, word, hasSuru));
  const easiestNoun = new Map<number, number>();
  for (const entry of byUse) {
    if (isVerbOrAdjective(entry)) continue;
    const level = Math.max(commonness(entry, word), easiestNoun.get(score(entry)) ?? 0);
    easiestNoun.set(score(entry), level);
  }
  const goesFirst = (entry: T) =>
    isVerbOrAdjective(entry) &&
    commonness(entry, word) > (easiestNoun.get(score(entry)) ?? Number.POSITIVE_INFINITY);
  return byUse.sort((a, b) => score(b) - score(a) || Number(goesFirst(b)) - Number(goesFirst(a)));
}

/**
 * The candidates, with the commoner word first where one ending comes from several: 行った is
 * the past of 行う, 行る and 行く. Only those trade places. される is an entry's form in fewer
 * steps than する's, and stays ahead of it. One without a word keeps its place: 済まない, which
 * is an entry, must not pass 済む at 済まなかった on the place of 済まなう.
 */
export function commonerFirst<T extends { reasons: readonly string[] }>(
  candidates: readonly T[],
  usage: (candidate: T) => Usage | null,
): T[] {
  return tradePlaces(candidates, ({ reasons }) => reasons.join() || null, usage);
}

interface Written {
  common: boolean;
  kanji: readonly unknown[];
  senses: readonly Pick<ReaderDictSense, "partOfSpeech" | "misc">[];
}

/** First of all a particle, a form of だ or an expression, as に就いて. */
export function isFunctionWord({ senses }: Pick<Written, "senses">): boolean {
  return !!senses[0]?.partOfSpeech?.some((tag) => /^(prt|exp|conj|cop|aux)/.test(tag));
}

export const isWrittenInKana = ({ kanji, senses }: Pick<Written, "kanji" | "senses">) =>
  kanji.length === 0 || !!senses[0]?.misc?.includes("uk");

/**
 * Whether a word is a conjunction, particle or expression as it is written in kana: または, てもいい, このため. One that is
 * seldom so has to be long, and to leave no scraps of the words at its ends, うそのよう.
 */
export function isPhraseAsWritten(
  surface: string,
  reasons: readonly string[],
  entries: readonly Written[],
  leavesWords: () => boolean,
): boolean {
  if (reasons.length > 0) return false;
  const phrases = entries.filter(isFunctionWord);
  return (
    phrases.some((entry) => entry.common || isWrittenInKana(entry)) ||
    (phrases.length > 0 && surface.length >= 5 && leavesWords())
  );
}
