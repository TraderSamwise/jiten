const KANJI = /[\u3005\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]/u;
const INFLECTS = /^(v[15]|vk|vn|vr|vs-|vz|adj-i)/;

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

/** How much a word belongs in kana: 2 for 居る and です, 1 for 要る and 来る, 0 for 会う and 以内. */
export function kanaFit({ kanji, senses }: UsedWord): 0 | 1 | 2 {
  if (kanji.length === 0) return 2;
  const marked = senses.findIndex(({ misc }) => /\buk\b/.test(misc ?? ""));
  if (marked < 0) return 0;
  return marked === 0 && !kanji.some(({ common }) => common) ? 2 : 1;
}

/** Evidence of how likely a page means a word, the strongest first. */
export type Usage = readonly number[];

/**
 * How likely a page means `entry` by `word`, its dictionary form as the page would spell it.
 * The number of senses stands for frequency: 居る has more than 要る, both N5 and both common.
 */
export function usageOf(entry: UsedWord, word: string): Usage {
  if (!entryInflects(entry)) return [Number(entry.common)];
  const spelledSo = entry.kanji.some((kanji) => kanji.common && kanji.text === word);
  return [
    Number(entry.common),
    1,
    KANJI.test(word) ? Number(spelledSo) : kanaFit(entry),
    entry.jlptLevel ?? 0,
    entry.senses.length,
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
 * The candidates, with the commoner word first where one ending comes from several: 行った is
 * the past of 行う, 行る and 行く. Only those trade places. される is an entry's form in fewer
 * steps than する's, and stays ahead of it.
 */
export function commonerFirst<T extends { reasons: readonly string[] }>(
  candidates: readonly T[],
  usage: (candidate: T) => Usage,
): T[] {
  const sameEnding = new Map<string, number[]>();
  candidates.forEach(({ reasons }, place) => {
    if (reasons.length === 0) return;
    const ending = reasons.join();
    sameEnding.set(ending, [...(sameEnding.get(ending) ?? []), place]);
  });
  const ordered = [...candidates];
  for (const places of sameEnding.values()) {
    if (places.length < 2) continue;
    const ranked = places
      .map((place) => ({ candidate: candidates[place], usage: usage(candidates[place]) }))
      .sort((a, b) => compareUsage(b.usage, a.usage));
    places.forEach((place, rank) => (ordered[place] = ranked[rank].candidate));
  }
  return ordered;
}
