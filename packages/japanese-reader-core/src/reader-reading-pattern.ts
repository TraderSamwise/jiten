import { isKanji } from "./japanese-text";

export interface ReaderKanjiCharacter {
  literal: string;
  readingsOn: string[];
  readingsKun: string[];
  nanori: string[];
}

export type ReaderReadingPattern =
  | "mostly_onyomi"
  | "mostly_kunyomi"
  | "mixed_on_kun"
  | "irregular"
  | "unknown";

type ReadingKind = "on" | "kun" | "nanori";

interface ReadingSegment {
  text: string;
  kind: ReadingKind;
}

interface MatchResult {
  penalty: number;
  kinds: ReadingKind[];
}

const VOICED_EQUIVALENTS: Record<string, string[]> = {
  か: ["が"],
  き: ["ぎ"],
  く: ["ぐ"],
  け: ["げ"],
  こ: ["ご"],
  さ: ["ざ"],
  し: ["じ"],
  す: ["ず"],
  せ: ["ぜ"],
  そ: ["ぞ"],
  た: ["だ"],
  ち: ["ぢ", "じ"],
  つ: ["づ", "ず"],
  て: ["で"],
  と: ["ど"],
  は: ["ば", "ぱ"],
  ひ: ["び", "ぴ"],
  ふ: ["ぶ", "ぷ"],
  へ: ["べ", "ぺ"],
  ほ: ["ぼ", "ぽ"],
};

const LENGTHENED: [RegExp, string][] = [
  [/([あかがさざただなはばぱまやらわゃぁ])ー/g, "$1あ"],
  [/([いきぎしじちぢにひびぴみりぃ])ー/g, "$1い"],
  [/([うくぐすずつづぬふぶぷむゆるゅぅゔおこごそぞとどのほぼぽもよろょぉ])ー/g, "$1う"],
  [/([えけげせぜてでねへべぺめれぇ])ー/g, "$1え"],
];

/** In hiragana, サイコー as さいこう. */
const normalizeKana = (text: string): string =>
  LENGTHENED.reduce(
    (kana, [long, asVowel]) => kana.replace(long, asVowel),
    text
      .replace(/[ァ-ヶ]/g, (letter) => String.fromCodePoint(letter.codePointAt(0)! - 0x60))
      .replace(/-/g, ""),
  );

/** What a letter of the word can be in its reading. */
function soundsOf(letter: string): string[] {
  if (letter === "ー") return ["あ", "い", "う", "え"];
  if (/[ヶヵ]/.test(letter)) return ["か", "が", "こ"];
  return [normalizeKana(letter)];
}

const voiced = (text: string): string[] =>
  (VOICED_EQUIVALENTS[text[0]] ?? []).map((first) => first + text.slice(1));

/** Its last sound doubles the next one: がく is がっ in 学校, and き.る is きっ in 切手. */
const doubled = (text: string): string => `${text.slice(0, -1)}っ`;

const withVoiced = (readings: string[]): string[] => [...readings, ...readings.flatMap(voiced)];

const STEM_ENDINGS: Record<string, string> = {
  う: "い",
  く: "き",
  ぐ: "ぎ",
  す: "し",
  つ: "ち",
  ぬ: "に",
  ぶ: "び",
  む: "み",
  る: "り",
};

/** With the forms that a verb has inside of words: う.ける is うけ in 受付, and かた.る かたり in 物語. */
function expandKunReading(reading: string): string[] {
  const [base, ending] = normalizeKana(reading).split(".");
  if (!base) return [];
  if (!ending) return withVoiced(base.length > 1 ? [base, doubled(base)] : [base]);
  const whole = base + ending;
  const stem = STEM_ENDINGS[whole.at(-1)!];
  // Some leave okurigana out: おと of お.とす in 落し物.
  const beginnings = [...ending].map((_, at) => whole.slice(0, base.length + at));
  const forms = [...beginnings, whole, doubled(whole)];
  if (stem) forms.push(whole.slice(0, -1) + stem);
  if (/[いきぎしじちぢにひびみりえけげせぜてでねへべめれ]る$/.test(whole))
    forms.push(whole.slice(0, -1));
  return withVoiced(forms);
}

function expandOnReading(reading: string): string[] {
  const whole = normalizeKana(reading);
  if (!whole) return [];
  return /[くつちき]$/.test(whole) ? [whole, doubled(whole)] : [whole];
}

function buildReadingSegments(kanji: ReaderKanjiCharacter, isPlain: boolean): ReadingSegment[] {
  const segments: ReadingSegment[] = [];
  for (const reading of kanji.readingsOn) {
    const readings = expandOnReading(reading);
    for (const expanded of isPlain ? readings : withVoiced(readings)) {
      segments.push({ text: expanded, kind: "on" });
    }
  }
  for (const reading of kanji.readingsKun) {
    for (const expanded of expandKunReading(reading)) {
      segments.push({ text: expanded, kind: "kun" });
    }
  }
  for (const reading of kanji.nanori) {
    const normalized = normalizeKana(reading);
    if (normalized) segments.push({ text: normalized, kind: "nanori" });
  }
  return dedupeSegments(segments);
}

function dedupeSegments(segments: ReadingSegment[]): ReadingSegment[] {
  const seen = new Set<string>();
  return segments.filter((segment) => {
    const key = `${segment.kind}:${segment.text}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function classifyKinds(kinds: ReadingKind[]): ReaderReadingPattern {
  if (kinds.length === 0) return "unknown";
  if (kinds.includes("nanori")) return "irregular";
  const hasOn = kinds.includes("on");
  const hasKun = kinds.includes("kun");
  if (hasOn && hasKun) return "mixed_on_kun";
  if (hasOn) return "mostly_onyomi";
  if (hasKun) return "mostly_kunyomi";
  return "unknown";
}

function scoreKind(kind: ReadingKind): number {
  switch (kind) {
    case "on":
      return 0;
    case "kun":
      return 0;
    case "nanori":
      return 2;
  }
}

function matchWord(
  chars: string[],
  index: number,
  reading: string,
  pos: number,
  kanjiByLiteral: Map<string, ReaderKanjiCharacter>,
  cache: Map<string, MatchResult | null>,
  isPlain: boolean,
): MatchResult | null {
  const key = `${index}:${pos}`;
  if (cache.has(key)) return cache.get(key)!;

  if (index === chars.length) {
    const done = pos === reading.length ? { penalty: 0, kinds: [] } : null;
    cache.set(key, done);
    return done;
  }

  const ch = chars[index];
  let best: MatchResult | null = null;

  if (!isKanji(ch)) {
    for (const literal of soundsOf(ch)) {
      if (!reading.startsWith(literal, pos)) continue;
      best ??= matchWord(
        chars,
        index + 1,
        reading,
        pos + literal.length,
        kanjiByLiteral,
        cache,
        isPlain,
      );
    }
    cache.set(key, best);
    return best;
  }

  const kanji = kanjiByLiteral.get(ch);
  if (!kanji) {
    cache.set(key, null);
    return null;
  }

  for (const segment of buildReadingSegments(kanji, isPlain)) {
    if (!reading.startsWith(segment.text, pos)) continue;
    const next = matchWord(
      chars,
      index + 1,
      reading,
      pos + segment.text.length,
      kanjiByLiteral,
      cache,
      isPlain,
    );
    if (!next) continue;
    const candidate: MatchResult = {
      penalty: scoreKind(segment.kind) + next.penalty,
      kinds: [segment.kind, ...next.kinds],
    };
    if (
      !best ||
      candidate.penalty < best.penalty ||
      (candidate.penalty === best.penalty && candidate.kinds.length < best.kinds.length)
    ) {
      best = candidate;
    }
  }

  cache.set(key, best);
  return best;
}

/**
 * Of the table of special readings in the list of kanji for general use (常用漢字表, 付表), those that
 * the readings of their kanji would seem to give. None of the others can be split.
 */
const SPECIAL_ALL_THE_SAME: [string, string][] = [
  ["一人", "ひとり"],
  ["二人", "ふたり"],
  ["友達", "ともだち"],
  ["上手", "じょうず"],
  ["手伝", "てつだ"],
  ["仮名", "かな"],
  ["仮名", "がな"],
  ["笑顔", "えがお"],
  ["乙女", "おとめ"],
  ["早苗", "さなえ"],
  ["砂利", "じゃり"],
  ["草履", "ぞうり"],
  ["凸凹", "でこぼこ"],
  ["稚児", "ちご"],
  ["居士", "こじ"],
  ["波止場", "はとば"],
  ["伝馬船", "てんません"],
  ["数寄屋", "すきや"],
  ["数奇屋", "すきや"],
  ["立ち退", "たちの"],
  ["立退", "たちの"],
  ["差し支", "さしつか"],
  ["差支", "さしつか"],
];

const hasSpecialPart = (kanjiForm: string, reading: string): boolean =>
  SPECIAL_ALL_THE_SAME.some(
    ([word, special]) => kanjiForm.includes(word) && reading.includes(special),
  );

/** "irregular" is a word that is not read as its kanji are elsewhere, 今日 (きょう). */
export function classifyReaderReadingPattern(params: {
  kanjiForm: string;
  kanaForm: string;
  kanjiByLiteral: Map<string, ReaderKanjiCharacter>;
  /** Only on-readings as they are alone: not ぱい of 心配, nor a 々. */
  isPlain?: boolean;
}): ReaderReadingPattern {
  const { kanjiForm, kanaForm, kanjiByLiteral, isPlain = false } = params;

  const written = [...kanjiForm.replace(/・/g, "")];
  // 々 is the kanji before it.
  const chars = written.map((ch, at) => (ch === "々" ? (written[at - 1] ?? ch) : ch));
  if (isPlain && kanjiForm.includes("々")) return "unknown";
  const kanjiChars = chars.filter(isKanji);
  if (kanjiChars.length === 0) return "unknown";
  // １月 and Ｘ線, or a kanji whose readings are not known.
  if (!chars.every((ch) => kanjiByLiteral.has(ch) || /[\u3041-\u30ff]/.test(ch))) return "unknown";

  const reading = normalizeKana(kanaForm.replace(/・/g, ""));
  if (!reading) return "unknown";
  if (hasSpecialPart(kanjiForm, reading)) return "irregular";

  const split = (of: string[]) => matchWord(of, 0, reading, 0, kanjiByLiteral, new Map(), isPlain);
  // 各 alone has おのおの of 各々.
  const result = split(chars) ?? split(written.filter((ch) => ch !== "々"));
  return result ? classifyKinds(result.kinds) : "irregular";
}
