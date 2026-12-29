const KANJI = /[\u3005\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]/u;
const INFLECTS = /^(v[15]|vk|vn|vr|vs-|vz|adj-i)/;
/** The same with the classes of old verbs, 得る うる. No rule undoes those. */
const VERB_OR_ADJECTIVE = /^(v[1-5]|vk|vn|vr|vs-|vz|adj-i)/;
/** What is read so mostly beside another word: どおり, and おろか "not to mention". */
const DEPENDENT = /^(n-)?(suf|pref)$|^(ctr|exp)$/;

interface UsedWord {
  common: boolean;
  jlptLevel: number | null;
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
  if (entry.kanji.some(({ text, common }) => common && text === word)) return true;
  return entry.kanji[0]?.text === word && scoreKanaSpelling(entry) === 10;
}

/** How usual it is to write `entry` as `word`. */
function fitOf(entry: UsedWord, word: string): number {
  return KANJI.test(word) ? Number(isUsualSpelling(entry, word)) : kanaFit(entry);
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
    Math.floor((entry.jlptLevel ?? 0) / 2),
    entry.senses.length,
  ];
}

/**
 * The same between two dictionary forms, 覆う and 覆る for 覆った. They are different words, each with
 * its own level, so all of it counts, and 下りる is no less likely for being listed under 降りる.
 */
export function usageOfForm(entry: UsedWord, word: string): Usage | null {
  if (!isVerbOrAdjective(entry)) return null;
  return [Number(entry.common), fitOf(entry, word), entry.jlptLevel ?? 0, entry.senses.length];
}

/**
 * How likely the furigana over `word`, a common noun in kanji, is the reading of `entry`: へた and
 * not したて for 下手. Only for readings: a tap shows both words, and keeps their order. Null for
 * what inflects. The level counts step by step here: 出来 でき is N3 and しゅったい N2.
 */
export function nounReadingUsage(entry: UsedWord, word: string): Usage | null {
  if (!entry.common || !KANJI.test(word) || isVerbOrAdjective(entry)) return null;
  const tags = entry.senses[0]?.partOfSpeech ?? [];
  const isDependent = tags.length > 0 && tags.every((tag) => DEPENDENT.test(tag));
  const isCommonSpelling = entry.kanji.some(({ text, common }) => common && text === word);
  // No evidence for a lone kanji: 側 is mostly read そば, though そば is mostly in kana.
  const isCompound = [...word].length > 1;
  return [
    Number(!isDependent),
    Number(isCommonSpelling),
    Number(!isCompound || scoreKanaSpelling(entry) !== 10),
    Number(!isCompound || !isCommonSpelling || entry.kanji.filter((k) => k.common).length === 1),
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

/**
 * `entries` by `score`, and by use where that is equal: 居る before 要る. In kana a verb also
 * goes before nouns that are all harder, よい 良い before 宵, but はる stays 春 and not 張る.
 */
export function sortByScoreAndUse<T extends UsedWord>(
  entries: readonly T[],
  word: string,
  score: (entry: T) => number,
): T[] {
  const sorted = [...entries].sort((a, b) => score(b) - score(a));
  const byUse = tradePlaces(sorted, score, (entry) => usageOf(entry, word));
  if (KANJI.test(word)) return byUse;
  const easiestNoun = new Map<number, number>();
  for (const entry of byUse) {
    if (isVerbOrAdjective(entry)) continue;
    const level = Math.max(entry.jlptLevel ?? 0, easiestNoun.get(score(entry)) ?? 0);
    easiestNoun.set(score(entry), level);
  }
  const goesFirst = (entry: T) =>
    isVerbOrAdjective(entry) &&
    (entry.jlptLevel ?? 0) > (easiestNoun.get(score(entry)) ?? Number.POSITIVE_INFINITY);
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
