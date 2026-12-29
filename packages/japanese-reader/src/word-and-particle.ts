/** A particle that stands after a noun as it is. Not な and さ, which make 静かな and 早さ. */
const CASE_PARTICLE =
  /^(.*[\u3005\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff])([のがをにはへともやか])$/u;

/** 彼 of 彼の, 誰 of 誰が: what stands in front of a particle right after a kanji. */
export function wordBeforeParticle(text: string): string | null {
  return CASE_PARTICLE.exec(text)?.[1] ?? null;
}

interface Spelling {
  text: string;
  common: boolean;
}

interface SpelledWord {
  common: boolean;
  kanji: readonly Spelling[];
  kana: readonly { text: string }[];
}

/**
 * The entries that `text` can be, without those that only look like a common word and a
 * particle. あの and かの are both spelled 彼の, but on a page that is 彼 and の.
 *
 * Nothing goes where this is the usual spelling of an entry, 実に. Otherwise an entry stays if
 * it is read as the two are, なんの for 何の, or as the word without the particle, 俄か.
 */
export function withoutWordAndParticle<T extends SpelledWord>(
  text: string,
  entries: T[],
  entriesBefore: readonly SpelledWord[],
): T[] {
  const before = wordBeforeParticle(text);
  if (before === null || entries.length === 0) return entries;
  const spelledCommonly = (entry: SpelledWord, spelling: string) =>
    entry.common && entry.kanji.some((kanji) => kanji.common && kanji.text === spelling);
  if (entries.some((entry) => spelledCommonly(entry, text))) return entries;
  const particle = text.slice(before.length);
  const readings = new Set<string>();
  for (const entry of entriesBefore) {
    if (!spelledCommonly(entry, before)) continue;
    for (const { text: reading } of entry.kana) readings.add(reading).add(reading + particle);
  }
  if (readings.size === 0) return entries;
  return entries.filter((entry) => entry.kana.some(({ text: reading }) => readings.has(reading)));
}
