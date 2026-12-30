/**
 * Numbers spelled in kanji.
 *
 * JMdict carries the short ones — 四十 is よんじゅう, 十三 is じゅうさん — and
 * stops well before prose does. 四十三 and 五十八 are in no dictionary, so the
 * reader fell through to JMnedict, where both are real given names: 四十三 was
 * furigana'd よそぞう in a sentence counting someone's age.
 *
 * A number is composed, not looked up, so compose it.
 */

const DIGIT_TO_KANJI: Record<string, string> = {
  "0": "〇",
  "０": "〇",
  "1": "一",
  "１": "一",
  "2": "二",
  "２": "二",
  "3": "三",
  "３": "三",
  "4": "四",
  "４": "四",
  "5": "五",
  "５": "五",
  "6": "六",
  "６": "六",
  "7": "七",
  "７": "七",
  "8": "八",
  "８": "八",
  "9": "九",
  "９": "九",
};

export const NUMERAL = /[0-9０-９〇一二三四五六七八九十百千万億]/;
/** 何, 数 and 幾 stand for a digit, 十何人 and 数十人. */
export const isOfNumber = (char: string) => /[何数數幾]/.test(char) || NUMERAL.test(char);

/** A page writes ３日 as often as 三日, and the dictionaries only carry one. */
export function normalizeDigitsToKanji(text: string): string {
  return text.replace(/[0-9０-９]/g, (ch) => DIGIT_TO_KANJI[ch] ?? ch);
}

/** Digits by place as a number is said: 2003 and 二〇〇三 as 二千三. Null for 007. */
function placesInKanji(run: string, next = ""): string | null {
  const digits = normalizeDigitsToKanji(run);
  if (digits.startsWith("〇") || digits.length > 12) return null;
  let number = "";
  for (let end = digits.length, power = 0; end > 0; end -= 4, power++) {
    const group = digits.slice(Math.max(0, end - 4), end);
    const said = [...group]
      .map((digit, i) => {
        const unit = ["", "十", "百", "千"][group.length - 1 - i];
        if (digit === "〇") return "";
        return digit === "一" && unit ? unit : digit + unit;
      })
      .join("");
    // 1000万 is いっせんまん, though 1000 is せん and 1500万 せんごひゃくまん.
    const isCounted = power > 0 || /[万億]/.test(next);
    const full = isCounted ? said.replace(/^千$/, "一千") : said;
    if (said) number = full + ["", "万", "億"][power] + number;
  }
  return number;
}

/**
 * A number in kanji as it is said, however the page writes it: 1,500 and 一五〇〇 as 千五百, 3万 as
 * 三万. Null if it is none, or may be two: 二三 is two or three, but 一九四五 a year.
 */
export function numberInKanji(written: string): string | null {
  const plain = written.replace(
    /(?<![0-9０-９,，])[0-9０-９]{1,3}(?:[,，][0-9０-９]{3})+(?![0-9０-９,，])/g,
    (groups) => groups.replace(/[,，]/g, ""),
  );
  const number = /^[一二三四五六七八九]{4}$/.test(plain)
    ? placesInKanji(plain)
    : plain.replace(
        /[0-9０-９]+|[一二三四五六七八九]*〇[〇一二三四五六七八九]*/g,
        (run, at: number) => placesInKanji(run, plain[at + run.length]) ?? "?",
      );
  if (!number || /^[万億]|兆/.test(number)) return null;
  return kanjiNumeralReading(number) === null ? null : number;
}

const DIGITS: Record<string, string> = {
  一: "いち",
  二: "に",
  三: "さん",
  四: "よん",
  五: "ご",
  六: "ろく",
  七: "なな",
  八: "はち",
  九: "きゅう",
};

/** Powers within a myriad group, largest first, with their sound changes. */
const POWERS: { kanji: string; base: string; euphonic: Record<string, string> }[] = [
  { kanji: "千", base: "せん", euphonic: { 三: "さんぜん", 八: "はっせん", 一: "いっせん" } },
  {
    kanji: "百",
    base: "ひゃく",
    euphonic: { 三: "さんびゃく", 六: "ろっぴゃく", 八: "はっぴゃく" },
  },
  { kanji: "十", base: "じゅう", euphonic: {} },
];

const MYRIADS: { kanji: string; reading: string }[] = [
  { kanji: "兆", reading: "ちょう" },
  { kanji: "億", reading: "おく" },
  { kanji: "万", reading: "まん" },
];

const NUMERAL_CHARS = new Set([
  ...Object.keys(DIGITS),
  ...POWERS.map((power) => power.kanji),
  ...MYRIADS.map((myriad) => myriad.kanji),
  "〇",
  "零",
]);

/** True when every character is a numeral, so no name reading can be right. */
export function isKanjiNumeralRun(text: string): boolean {
  const chars = [...text];
  return chars.length > 0 && chars.every((char) => NUMERAL_CHARS.has(char));
}

/**
 * The reading of a kanji-spelled number, or null when it is not one or is
 * written in a shape this does not compose (十十, a myriad out of order).
 */
export function kanjiNumeralReading(text: string): string | null {
  if (!isKanjiNumeralRun(text)) return null;
  if (text === "〇" || text === "零") return "れい";

  let rest = text;
  let reading = "";
  for (const { kanji, reading: myriadReading } of MYRIADS) {
    const at = rest.indexOf(kanji);
    if (at < 0) continue;
    const head = readMyriadGroup(rest.slice(0, at));
    if (head === null) return null;
    reading += (head === "" ? "いち" : head) + myriadReading;
    rest = rest.slice(at + 1);
  }

  const tail = readMyriadGroup(rest);
  if (tail === null) return null;
  return reading + tail === "" ? null : reading + tail;
}

/** One group below 万: up to 千, 百, 十 and a digit, each at most once. */
function readMyriadGroup(text: string): string | null {
  if (text === "") return "";
  let rest = text;
  let reading = "";

  for (const { kanji, base, euphonic } of POWERS) {
    const at = rest.indexOf(kanji);
    if (at < 0) continue;
    const multiplier = rest.slice(0, at);
    if (multiplier === "") {
      reading += base;
    } else if ([...multiplier].length === 1 && DIGITS[multiplier]) {
      reading += euphonic[multiplier] ?? DIGITS[multiplier] + base;
    } else {
      return null;
    }
    rest = rest.slice(at + 1);
  }

  if (rest === "") return reading;
  if ([...rest].length === 1 && DIGITS[rest]) return reading + DIGITS[rest];
  return null;
}
