const KANJI = "[\\u3005\\u4e00-\\u9fff\\u3400-\\u4dbf\\uf900-\\ufaff]";
/** A particle that stands after a noun as it is. Not な and さ, which make 静かな and 早さ. */
const PARTICLE = "[のがをにはへともやか]";
const WORD_AND_PARTICLE = new RegExp(`^(.*${KANJI})${PARTICLE}$`, "u");
const GOES_ON_AFTER_PARTICLE = new RegExp(`^(.*?${KANJI}${PARTICLE}).`, "u");

/**
 * One word in the dictionary, and several on a page: ほうが 邦画 is ほう and が. The list is closed, each was
 * counted, see reader-lookup-decisions.md.
 */
const SEVERAL_WORDS_IN_KANA = new Set(
  "ここに そこに それを ほうが したもの さんと ものは かと うちに なのか ここの ところから".split(
    " ",
  ),
);

export function isSeveralWordsInKana(text: string): boolean {
  return SEVERAL_WORDS_IN_KANA.has(text);
}

/** Whether `withoutWordAndParticle` may have something to take away from `text`. */
export function mayBeSeveralWords(text: string): boolean {
  return text === "ことに" || isSeveralWordsInKana(text) || wordsInFront(text).length > 0;
}

/** Whether ほう is all of its clause, and so the cry 「ほう、そうか」 and not 方. */
export function isCry(word: string, before: string, after: string): boolean {
  return word === "ほう" && !/[\p{L}\p{N}]$/u.test(before) && !/^[\p{L}\p{N}]/u.test(after);
}

export function isGreeting(word: string): boolean {
  return /^今[日晩]は$/.test(word);
}

const ENDS_CLAUSE = /^[ \t\u00a0\u3000]*(?:[。．！？!?」』）)】〕］》〉”"…―—\r\n]|$)/;

/**
 * Whether `word` is several where it stands, and not the one it is listed as. 今日は is a greeting where it is all
 * of its clause, 「今日は。」, and ことに is 殊に where a clause begins or a particle is before it, 中でもことに.
 */
export function isSeveralWordsHere(word: string, before: string, after: string): boolean {
  if (isGreeting(word)) return !ENDS_CLAUSE.test(after);
  return word === "ことに" && /[^はがにもでを\P{L}]$/u.test(before);
}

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

/** What a page reads `word` as: every reading of its usual entries, and of the first it heads. */
function readingsOf(word: string, entries: readonly SpelledWord[]): string[] {
  const usual = entries.filter((entry) => spelledCommonly(entry, word));
  if (usual.length === 0) return [];
  // 何時 is only a rare spelling of いつ, but the first common entry that it heads.
  const first = entries.find((entry) => entry.common && entry.kanji[0]?.text === word);
  return (first ? [...usual, first] : usual).flatMap((entry) => entry.kana.map(({ text }) => text));
}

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
  if (isSeveralWordsInKana(text)) return [];
  if (entries.length === 0 || entries.some((entry) => spelledCommonly(entry, text))) return entries;
  const before = wordBeforeParticle(text);
  if (before === null) return withoutLongerLookalikes(text, entries, entriesOf);

  const particle = text.slice(before.length);
  const readings = readingsOf(before, entriesOf(before));
  if (readings.length === 0) return entries;
  const fitting = new Set(readings.flatMap((reading) => [reading, reading + particle]));
  return entries.filter((entry) => entry.kana.some(({ text: reading }) => fitting.has(reading)));
}

/**
 * 彼の人 is listed under あの人, and 誰がし under 誰それ, だれそれ, which has no が in it: both go.
 * 彼の地 is listed under itself and stays, and so does 天の川, which is no reading of 天 and の.
 */
function withoutLongerLookalikes<T extends SpelledWord>(
  text: string,
  entries: T[],
  entriesOf: (word: string) => readonly SpelledWord[],
): T[] {
  const [start, before] = wordsInFront(text);
  if (!start) return entries;
  const refused = [...entriesOf(start)];
  if (refused.length === 0 || withoutWordAndParticle(start, refused, entriesOf).length > 0) {
    return entries;
  }
  const refusedReadings = refused.flatMap((entry) => entry.kana.map((kana) => kana.text));
  const readings = readingsOf(before, entriesOf(before));
  const particle = start.slice(before.length);
  return entries.filter((entry) => {
    const beginsWith = (reading: string) => entry.kana.some((k) => k.text.startsWith(reading));
    if (refusedReadings.some((reading) => entry.kanji[0]?.text.startsWith(reading))) return false;
    return !readings.some(beginsWith) || readings.some((reading) => beginsWith(reading + particle));
  });
}
