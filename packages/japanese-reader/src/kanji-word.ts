import { isKanjiAt } from "@tradersamwise/jiten-reader-core";

import { SURU_NOUN_REASON } from "./deinflect";
import { isOfNumber, NUMERAL } from "./numerals";

/** ヶ月 in ヶ月間 and 数ヶ月 in 数ヶ月経つ. */
const MONTHS = /[ヶケヵカか箇]月$/;
const MAX_WORD = 5;
/** Kana that follow a noun, not the kanji of a verb: 必死に, 駄目だった, 慎重さ, 到着いたします, 彼女らしい. */
export const AFTER_NOUN = /^(?:[のがをにはへともでだなさ]|いた[しす]|らし)/;
const MAX_OKURIGANA = 6;

const isInKanjiWord = (text: string, at: number) => text[at] === "々" || isKanjiAt(text, at);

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
    while (head > 0 && isInKanjiWord(text, head - 1)) head--;
    let tail = at;
    while (tail < text.length && isInKanjiWord(text, tail)) tail++;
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

/** The kana that a verb or adjective with its last kanji before `tail` could have, each length of them. */
function okuriganaAt(text: string, tail: number): string[] {
  const [kana = ""] = /^[ぁ-ん]*/.exec(text.slice(tail, tail + MAX_OKURIGANA)) ?? [];
  if (AFTER_NOUN.test(kana)) return [];
  return [...kana].map((_, i) => kana.slice(0, i + 1));
}

/** What `cutsKanjiWord` may ask of verbs and adjectives: 食べた and 昼食べた in お昼|食べた. */
export function verbFormsAtEdges(text: string, start: number, end: number): string[] {
  return edgesInsideKanji(text, start, end).flatMap(({ at, head, tail }) =>
    okuriganaAt(text, tail).flatMap((kana) => {
      const forms: string[] = [];
      for (let from = head; from <= at; from++) forms.push(text.slice(from, tail) + kana);
      return forms;
    }),
  );
}

/**
 * Whether `word`, inflected so, shows that its kanji is its own. Not a stem, 紙入れ and 通行止め, nor a verb
 * in す, which is mostly a noun with する: 実験した is no 験す.
 */
export function isClearlyVerbForm(word: string, reasons: readonly string[]): boolean {
  if (/する?$/.test(word) || reasons.includes(SURU_NOUN_REASON)) return false;
  // 悪すぎる is mostly the end of 最悪すぎる.
  if (reasons.includes("excess")) return false;
  return !["masu-stem", "imperative"].includes(reasons.join());
}

/**
 * Whether a phrase begins or ends inside a word of kanji: 筆を置く in 鉛筆を置く, その事 in その事故. That word
 * reaches the end of the kanji or another word, and neither a longer word ends at the phrase, 人気がある
 * in 日本人気がある, nor does a verb begin there, お昼 in お昼食べた though 昼食 is a word.
 */
export function cutsKanjiWord(
  text: string,
  start: number,
  end: number,
  isWord: (word: string) => boolean,
  isVerbForm: (form: string) => boolean,
): boolean {
  return edgesInsideKanji(text, start, end).some(({ at, isStart, head, tail }) => {
    const okurigana = okuriganaAt(text, tail);
    const isVerbAt = (from: number) =>
      okurigana.some((kana) => isVerbForm(text.slice(from, tail) + kana));
    const isVerbAtEdge = isVerbAt(at);
    const isWordAt = (from: number, to: number) => isWord(text.slice(from, to));
    const isWordOrNothing = (from: number, to: number) =>
      from === to || (to - from > 1 && isWordAt(from, to));
    for (let from = head; from < at; from++) {
      for (let to = tail; to > at; to--) {
        if (!isWordAt(from, to) || (isVerbAtEdge && !isVerbAt(from))) continue;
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

/**
 * Where the kana of a phrase stand from its first kanji to its particle: が of 気がいい, ち and が of 持ちがいい.
 * None in 月はじめ, also 月初め, as that は belongs to a word. The は in two kana mostly does not, 見はり 見張り in
 * 意見はりっぱだ, nor do の, が, と, で and も in any, 年がい 年甲斐 in 少年がいる.
 */
export function kanaToParticle(phrase: string, spellings: readonly string[]): number[] {
  let at = 0;
  while (at < phrase.length && isInKanjiWord(phrase, at)) at++;
  const rest = phrase.slice(at);
  const [kana = ""] = /^[ぁ-ん]??[のがをにはへともで]/.exec(rest) ?? [];
  const isOfWord =
    !/^([のがともで]|[をにはへ].?$)/.test(rest) &&
    spellings.some(
      (spelling) => spelling.startsWith(phrase.slice(0, at)) && isInKanjiWord(spelling, at),
    );
  return at > 0 && !isOfWord ? [...kana].map((_, i) => at + i) : [];
}
