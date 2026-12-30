import { isOfNumber, NUMERAL } from "./numerals";

const KANJI = /[\u3005\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]/u;
/** ヶ月 in ヶ月間 and ヶ月経つ, whatever number is in front. */
const MONTHS = /^[ヶケヵカか箇]月/;
const MAX_WORD = 5;

/** A place between two kanji where a phrase begins or ends, and the kanji around it. */
interface Edge {
  at: number;
  isStart: boolean;
  head: number;
  tail: number;
}

function edgesInsideKanji(text: string, start: number, end: number): Edge[] {
  return [start, end].flatMap((at) => {
    let head = at;
    while (head > 0 && KANJI.test(text[head - 1])) head--;
    let tail = at;
    while (tail < text.length && KANJI.test(text[tail])) tail++;
    if (head === at || tail === at) return [];
    // 国民 in 日本国民 is no phrase, and 7日 in 7日付け and 第1回 in 第1回目 are counts.
    const isStart = at === start;
    const phrase = text.slice(start, end);
    const isCount =
      NUMERAL.test(phrase) || MONTHS.test(phrase) || (start > 0 && isOfNumber(text[start - 1]));
    const isPhrase = isStart ? end > tail : start < head && !isCount;
    return isPhrase ? [{ at, isStart, head, tail }] : [];
  });
}

/** What `cutsKanjiWord` may ask of the dictionary. */
export function kanjiWordsAtEdges(text: string, start: number, end: number): string[] {
  const words = new Set<string>();
  for (const { head, tail } of edgesInsideKanji(text, start, end)) {
    for (let from = head; from < tail; from++) {
      for (let to = from + 1; to <= Math.min(tail, from + MAX_WORD); to++) {
        words.add(text.slice(from, to));
      }
    }
  }
  return [...words];
}

/**
 * Whether a phrase begins or ends inside a word of kanji: 筆を置く in 鉛筆を置く, その事 in その事故.
 *
 * That word must reach the end of the kanji or another word, and no longer way round may end at the
 * phrase: 人気がある stays in 日本人気がある though 日本人 is a word, and 気がつく in 今日気がつく.
 */
export function cutsKanjiWord(
  text: string,
  start: number,
  end: number,
  isWord: (word: string) => boolean,
): boolean {
  return edgesInsideKanji(text, start, end).some(({ at, isStart, head, tail }) => {
    const isWordAt = (from: number, to: number) => isWord(text.slice(from, to));
    const isWordOrNothing = (from: number, to: number) =>
      from === to || (to - from > 1 && isWordAt(from, to));
    for (let from = head; from < at; from++) {
      for (let to = tail; to > at; to--) {
        if (!isWordAt(from, to)) continue;
        if (!(isStart ? isWordOrNothing(to, tail) : isWordOrNothing(head, from))) continue;
        let isBoundary = false;
        if (isStart) for (let i = head; i < from; i++) isBoundary ||= isWordAt(i, at);
        else for (let i = to + 1; i <= tail; i++) isBoundary ||= isWordAt(at, i);
        if (!isBoundary) return true;
      }
    }
    return false;
  });
}

const UP_TO_PARTICLE = new RegExp(`^(${KANJI.source}+)([ぁ-ん]??[のがをにはへともで])`, "u");

/** Where the kana of a phrase stand from its first kanji to its particle: が of 気がいい, ち and が of 持ちがいい. */
export function kanaToParticle(phrase: string): number[] {
  const [, kanji = "", kana = ""] = UP_TO_PARTICLE.exec(phrase) ?? [];
  return [...kana].map((_, i) => kanji.length + i);
}
