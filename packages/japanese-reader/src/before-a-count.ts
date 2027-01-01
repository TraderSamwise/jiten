/**
 * A name that stands in front of a number, 田中|一人 and 柳生|一刀流. Its last kanji and the numeral make a name or a word
 * of their own, 中一 and 生一, and a tap came to those first. See reader-lookup-decisions.md.
 */
import { isKanjiAt } from "@tradersamwise/jiten-reader-core";

import type { LookupResult } from "./types";

const ENDS_IN_NUMERAL = /[一二三四五六七八九十百千万数]$/;
/** Not 一城 in 一城一兵, two counts, nor 金五 in 金五十銭, where all of 五十 is the number. */
const NAME =
  /^(?![一二三四五六七八九十百千万数])\p{Script=Han}{1,3}(?![一二三四五六七八九十百千万数])\p{Script=Han}$/u;

/**
 * The name that `answer` may be cut out of, 田中 for 中一 in 田中一人: from where the kanji begin to the numeral at its
 * end. Nothing for 中一 in 中一の弟, or where the word goes on, 羽二重.
 */
export function nameBeforeNumeral(
  text: string,
  answer: Pick<LookupResult, "matchedText" | "matchStart"> | undefined,
): { name: string; start: number } | null {
  const at = answer?.matchStart;
  if (!answer || at === undefined || !ENDS_IN_NUMERAL.test(answer.matchedText)) return null;
  let start = at;
  while (isKanjiAt(text, start - 1)) start--;
  const name = text.slice(start, at + answer.matchedText.length - 1);
  return start < at && NAME.test(name) ? { name, start } : null;
}
