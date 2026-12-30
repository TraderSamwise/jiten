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
  return (
    isSeveralWordsSomewhere(text) || isSeveralWordsInKana(text) || wordsInFront(text).length > 0
  );
}

/** Whether ほう is all of its clause, and so the cry 「ほう、そうか」. Not ゆきの ほう が, nor the reading in 方（ほう）. */
export function isCry(word: string, before: string, after: string): boolean {
  if (word !== "ほう" || /(?:[\p{L}\p{N}][ \t\u00a0\u3000]*|[（(])$/u.test(before)) return false;
  return /^(?:[^\p{L}\p{N}\s]|[ \t\u00a0\u3000]*(?:[\r\n]|$))/u.test(after);
}

export function isGreeting(word: string): boolean {
  return /^今[日晩]は$/.test(word);
}

/** Behind a space a straight quote or a dash opens something, 今日は "特別"な日だ. */
const ENDS_CLAUSE = /^(?:[”"…―—]|[ \t\u00a0\u3000]*(?:[。．！？!?」』）)】〕］》〉\r\n]|$))/;

const beginsWithAny = (words: string[]) => new RegExp(`^(?:${words.join("|")})`);

/** Verbs that take に, 全力でことに当たる and 新しいことに挑む. ことに当時は, ことに当たり前だ and ことにのぞましい are 殊に. */
const TAKES_NI = beginsWithAny([
  "(?:当た?|あた)(?:[るれろっ]|ら[なずせれ]|り[ま、な])",
  "臨[まみむめん]|のぞ(?:[むめん]|み[ま、た]|ま[なずせ])|挑(?:[まみむめん]|戦(?![的者]))",
  "対[しすせ]|従[わいうえおっ]|際し|処[しす]|触れ(?!合)|ふれ[たてるま]|つけて",
  "取り?組|とりく[まみむめん]|取り?かか|とりかか|立ち?向か|たちむか|備え|そなえ",
  "かか(?:[るっれろ]|わ|り[ま、]|ら[なず])|関わ|及[ばびぶべん]|およ[ばびぶべん]",
]);

/** What それ and に go on with at the start of a sentence too, それについて and それに気づく. それに昨夜は is "besides". */
const TAKES_SORE_NI = beginsWithAny([
  "は|も(?!う)|すら|さえ|だけ|つ[いけれきづ]|続|よ[っりる]|よく似|かか|かわ|代[えわっ]|加え|くわえ|伴|ともな",
  "対[しす]|たい[しす]|関[しすわ]|反[しす対論]|比[べしぶ]|くらべ|引[きかく]|ひき[かくつ]|応[えじず]|答え|こたえ",
  "従|したが|基づ|もとづ|似[たてる合]|違い|ちがい|相[違当応]|近[いくづ]|気[づ付にも]|気がつ|初めて気|決[まめ]",
  "し[てよなまちろ]|いたし|致し|する|な[るっ]|当た|あた[るりっ]|触れ|ふれ|添え|そえ|乗[っりる込]|のりこ|手を|火を|目を|耳を|口を|習|就い|即|付け|連れ|依|和し|列ん|問う|ゃ",
  "優る|まさる|超[えし]|匹敵|間に合|掴ま|つかま|支払|同[意情]|異[議論存]|むか[いっ]|向[かい]",
]);

/** One word where a clause begins, and elsewhere several: 行ったところ|が and 恋をする|と. */
const SEVERAL_INSIDE_CLAUSE = new Set(["ところが", "ところで", "すると", "それに", "そこで"]);
/** Adverbs that are one word behind は, が, に, も, で and を too: 月夜はことに低い, 彼は時に笑う. */
const ADVERBS_IN_NI = new Set(["ことに", "時に", "ときに"]);

export function isSeveralWordsSomewhere(word: string): boolean {
  return SEVERAL_INSIDE_CLAUSE.has(word) || ADVERBS_IN_NI.has(word);
}

/**
 * Whether `word` is several where it stands, and not the one it is listed as. 今日は is a greeting where it is all
 * of its clause, 「今日は。」. そこで and それに are mostly several behind a comma too, 家を建て、そこで暮らす.
 */
export function isSeveralWordsHere(word: string, before: string, after: string): boolean {
  if (isGreeting(word)) return !ENDS_CLAUSE.test(after);
  if (!isSeveralWordsSomewhere(word)) return false;
  if (word === "ことに" && TAKES_NI.test(after)) return true;
  if (/[\p{L}\p{N}]$/u.test(before))
    return !ADVERBS_IN_NI.has(word) || !/[はがにもでを]$/.test(before);
  if (after.startsWith("、") || !(word === "それに" || word === "そこで")) return false;
  return /[、，]$/.test(before) || (word === "それに" ? TAKES_SORE_NI : /^[はもの]/).test(after);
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
