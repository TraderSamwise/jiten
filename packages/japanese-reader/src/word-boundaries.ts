import { COST_STEPS, FORMS_BY_COST } from "./word-costs";

const KANJI = /[一-鿿々〇]/;
const KANJI_WORD = 6;
const KANJI_BEFORE_KANA = 3;
const UNKNOWN_LETTER = 16;
const LONGEST_FORM = 12;
const LONGEST_TAIL = 7;
/**
 * An answer that was not counted, a name or a sound, costs no more than this as one word. Less where it begins with a
 * word, かいこ|とは, than where it begins inside one, め of だめだった.
 */
const UNKNOWN_WORD = 12;
const UNKNOWN_INSIDE = 15;
/** What a conjunction, particle or expression of the dictionary costs at most, counted or not: または and てもいい. */
const PHRASE = 8;
/** What a common word costs at most in a text without kanji, where it would stand in kana. */
const COMMON = 8;
/** How much dearer a division has to be with the answer than without. */
const MARGIN = 3;
/**
 * Letters that are words, or endings that the index has apart. A division that leaves another one over holds a word that
 * was not counted, こわくない in ど|こ|わ|くない, and proves nothing.
 */
const LETTER_WORD =
  /[のがをにはへともやかでなしたてだばお]|[ねよわぞさえ](?=[よねなとえぇー]|[^ぁ-んー]|$)/y;

/** What no clause begins with, nor what stands behind この or おおきな: は|この is not はこ|の. */
const NEVER_FIRST = /[はがをにもへのねよ]/;
const FIRST_IN_PHRASE =
  /(?:^|[^\p{L}\p{N}]|[こそあど]の|[こそあど]んな|おおきな|ちいさな|いろんな)$/u;

function isLetterWord(text: string, at: number): boolean {
  LETTER_WORD.lastIndex = at;
  return LETTER_WORD.test(text);
}

let costs: Map<string, number> | undefined;
/** Unpacks the table, which the first tap would have to wait for. */
export function prepareWordCosts(): Map<string, number> {
  return (costs ??= new Map(
    FORMS_BY_COST.split("\n").flatMap((line, step) =>
      line.split(" ").map((known): [string, number] => [known, step / COST_STEPS]),
    ),
  ));
}
const costOf = (form: string) => prepareWordCosts().get(form);

const kindOf = (letter: string) =>
  /[ァ-ヺー]/.test(letter) ? "katakana" : /[0-9０-９]/.test(letter) ? "digit" : "sign";

/** The words that may begin at a place, as their end and cost. */
function* wordsFrom(text: string, start: number): Generator<[end: number, cost: number]> {
  const first = text[start];
  if (KANJI.test(first)) {
    let end = start + 1;
    while (end < text.length && KANJI.test(text[end])) end++;
    for (let each = start + 1; each <= end; each++) yield [each, KANJI_WORD];
    for (let tail = 1; tail <= Math.min(LONGEST_TAIL, text.length - end); tail++) {
      const cost = costOf(`~${text.slice(end, end + tail)}`);
      if (cost !== undefined) yield [end + tail, KANJI_BEFORE_KANA + cost];
    }
    return;
  }
  if (!/[ぁ-ゖー]/.test(first)) {
    let end = start + 1;
    const kind = kindOf(first);
    while (kind !== "sign" && end < text.length && kindOf(text[end]) === kind) end++;
    yield [end, KANJI_WORD];
  }
  for (let length = 1; length <= Math.min(LONGEST_FORM, text.length - start); length++) {
    const cost = costOf(text.slice(start, start + length));
    if (cost !== undefined) yield [start + length, cost];
    else if (length === 1) yield [start + 1, UNKNOWN_LETTER];
  }
}

/** The cheapest division of a text: what each beginning of it costs, and where the last word of that begins. */
function divide(text: string): { cost: number[]; from: number[] } {
  const cost = [0, ...Array<number>(text.length).fill(Infinity)];
  const from = [0, ...Array<number>(text.length).fill(0)];
  for (let start = 0; start < text.length; start++) {
    for (const [end, word] of wordsFrom(text, start)) {
      if (cost[start] + word >= cost[end]) continue;
      cost[end] = cost[start] + word;
      from[end] = start;
    }
  }
  return { cost, from };
}

/**
 * Whether an answer in kana is cut out of the words of the page, はい of に|は|いられません, by how often each word is
 * seen. Only as a veto: the division is no better than the dictionary where the two agree.
 */
export function makeWordBoundaries(text: string) {
  let whole: ReturnType<typeof divide> | undefined;
  const words: [number, number][] = [];
  const divideOnce = () => {
    if (whole) return whole;
    whole = divide(text);
    for (let at = text.length; at > 0; at = whole.from[at]) words.unshift([whole.from[at], at]);
    return whole;
  };
  /** Whether a span is only a part of one word, おか of おかげ, or a letter of it. */
  const isPart = (start: number, end: number) => {
    divideOnce();
    return words.some(([from, to]) => from <= start && end <= to && to - from > end - start);
  };
  /** Whether it is a counted word that the division has in a longer one, ならない in なければならない, but not うだった in そうだった. */
  const isWordInWord = (start: number, end: number) =>
    isPart(start, end) && costOf(text.slice(start, end)) !== undefined;
  const opensClause = (at: number) => !/[\p{L}\p{N}]/u.test(text[at - 1] ?? "");
  // たち of 大人たち and ないで of くれない|で are endings: the division has them in one with the word.
  const beginsInside = (start: number) =>
    !KANJI.test(text[start - 1] ?? "") &&
    !text.startsWith("ない", start) &&
    !words.some(([from]) => from === start);
  const isWord = (start: number, end: number) => {
    divideOnce();
    return words.some(([from, to]) => from === start && to === end);
  };
  /** Whether letters are left over at a span or right behind it. */
  const isUnsure = (start: number, end: number) => {
    const near = Math.max(...words.map(([from, to]) => (from < end ? to : 0)));
    const first = Math.min(...words.map(([from, to]) => (to > start ? from : text.length)));
    return words.some(
      ([from, to]) =>
        to - from === 1 &&
        from <= near &&
        to >= first &&
        /[ぁ-ゖー]/.test(text[from]) &&
        (!isLetterWord(text, from) ||
          (NEVER_FIRST.test(text[from]) && FIRST_IN_PHRASE.test(text.slice(0, from)))),
    );
  };
  const endsInside = (start: number, end: number) => {
    divideOnce();
    // なんだ of なんだろう and あった of あったろう end before the ろう, where the index has だろう and たろう.
    if (/[ただ]/.test(text[end - 1]) && text.startsWith("ろう", end)) return false;
    return words.some(([from, to]) => start < from && from < end && end < to);
  };
  /** Whether a span begins inside a word, or ends inside one that begins in it. */
  const crosses = (start: number, end: number) =>
    (endsInside(start, end) || beginsInside(start)) && !isUnsure(start, end);
  /** Whether a span is several words, ふう|は. */
  const joins = (start: number, end: number) => words.some(([from]) => start < from && from < end);
  const last = (part: string) => divide(part).cost[part.length];
  const asOneWord = (start: number, end: number, isPhrase: boolean, isCommon: boolean) => {
    const span = text.slice(start, end);
    if (isCommon && !isPhrase && !KANJI.test(text)) return Math.min(last(span), COMMON);
    if (isPhrase) return Math.min(last(span), PHRASE);
    if (beginsInside(start)) return costOf(span) ?? UNKNOWN_INSIDE;
    return Math.min(last(span), UNKNOWN_WORD);
  };
  /** Whether the text is much dearer if a span has to stand in it as one word. */
  const isDearer = (start: number, end: number, isPhrase: boolean, isCommon: boolean) => {
    const whole = divideOnce();
    const withAnswer =
      whole.cost[start] + asOneWord(start, end, isPhrase, isCommon) + last(text.slice(end));
    return withAnswer - whole.cost[text.length] > MARGIN;
  };
  /**
   * Whether an answer in kana is no word here. `isPhrase` where the dictionary has it as a conjunction or expression, or
   * as a name.
   */
  const isCut = (start: number, end: number, isPhrase = false, isCommon = false): boolean => {
    if (end - start < 2 || !/^[ぁ-ゖー]+$/.test(text.slice(start, end))) return false;
    if (!crosses(start, end)) return false;
    // それで opens それでしょうがなく帰った.
    if (isPhrase && opensClause(start)) return false;
    return isDearer(start, end, isPhrase, isCommon);
  };
  /** Whether what a span leaves of the words at its ends are words too: も and に of もうそのように, but not わ of わたしにする. */
  const leavesWords = (start: number, end: number) => {
    divideOnce();
    const isWordOrNothing = (from: number, to: number) =>
      from === to || (to - from === 1 && isLetterWord(text, from));
    const front = words.find(([from, to]) => from < start && start < to);
    const back = words.find(([from, to]) => from < end && end < to);
    return isWordOrNothing(front?.[0] ?? start, start) && isWordOrNothing(end, back?.[1] ?? end);
  };
  return {
    isCut,
    isDearer,
    isPart,
    isUnsure,
    isWord,
    isWordInWord,
    crosses,
    joins,
    leavesWords,
  };
}
