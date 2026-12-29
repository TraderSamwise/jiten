const KANJI = "[\\u3005\\u4e00-\\u9fff\\u3400-\\u4dbf\\uf900-\\ufaff]";
/** A particle that stands after a noun as it is. Not な and さ, which make 静かな and 早さ. */
const PARTICLE = "[のがをにはへともやか]";
const WORD_AND_PARTICLE = new RegExp(`^(.*${KANJI})${PARTICLE}$`, "u");
const GOES_ON_AFTER_PARTICLE = new RegExp(`^(.*?${KANJI}${PARTICLE}).`, "u");

function wordBeforeParticle(text: string): string | null {
  return WORD_AND_PARTICLE.exec(text)?.[1] ?? null;
}

/** What `withoutWordAndParticle` asks about for `text`: 彼 for 彼の, 彼の and 彼 for 彼の人. */
export function wordsInFront(text: string): string[] {
  const before = wordBeforeParticle(text);
  if (before !== null) return [before];
  const start = GOES_ON_AFTER_PARTICLE.exec(text)?.[1];
  return start ? [start, wordBeforeParticle(start)!] : [];
}

interface SpelledWord {
  common: boolean;
  kanji: readonly { text: string; common: boolean }[];
  kana: readonly { text: string }[];
}

const spelledCommonly = (entry: SpelledWord, spelling: string) =>
  entry.common && entry.kanji.some((kanji) => kanji.common && kanji.text === spelling);

/**
 * The entries that `text` can be, without those that only look like a common word and a
 * particle. あの and かの are both spelled 彼の, but on a page that is 彼 and の.
 *
 * Nothing goes where this is the usual spelling of an entry, 実に. Otherwise an entry stays if
 * it is read as the two are, なんの for 何の, or as the word without the particle, 俄か.
 * Where nothing is left of 彼の, あの人 is no answer for 彼の人 either.
 */
export function withoutWordAndParticle<T extends SpelledWord>(
  text: string,
  entries: T[],
  entriesOf: (word: string) => readonly SpelledWord[],
): T[] {
  if (entries.length === 0 || entries.some((entry) => spelledCommonly(entry, text))) return entries;
  const before = wordBeforeParticle(text);
  if (before === null) return withoutLongerLookalikes(text, entries, entriesOf);

  const entriesBefore = entriesOf(before);
  const usual = entriesBefore.filter((entry) => spelledCommonly(entry, before));
  if (usual.length === 0) return entries;
  // The one the reader reads the word as, though 何時 is only a rare spelling of いつ.
  const first = entriesBefore.find((entry) => entry.common && entry.kanji[0]?.text === before);
  const particle = text.slice(before.length);
  const readings = new Set<string>();
  for (const entry of first ? [...usual, first] : usual) {
    for (const { text: reading } of entry.kana) readings.add(reading).add(reading + particle);
  }
  return entries.filter((entry) => entry.kana.some(({ text: reading }) => readings.has(reading)));
}

/** 彼の人 is listed under あの人, 彼の地 under itself: the first goes and the second stays. */
function withoutLongerLookalikes<T extends SpelledWord>(
  text: string,
  entries: T[],
  entriesOf: (word: string) => readonly SpelledWord[],
): T[] {
  const [start] = wordsInFront(text);
  if (!start) return entries;
  const refused = [...entriesOf(start)];
  if (withoutWordAndParticle(start, refused, entriesOf).length > 0) return entries;
  const readings = refused.flatMap((entry) => entry.kana.map((kana) => kana.text));
  return entries.filter(
    (entry) => !readings.some((reading) => entry.kanji[0]?.text.startsWith(reading)),
  );
}
