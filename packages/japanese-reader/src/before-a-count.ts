/**
 * A name that stands in front of a number, 田中|一人 and 柳生|一刀流. Its last kanji and the numeral make a name or a word
 * of their own, 中一 and 生一, and a tap came to those first. See reader-lookup-decisions.md.
 */
import { isKanjiAt } from "@tradersamwise/jiten-reader-core";

import type { LookupResult } from "./types";

/** Not 数, or 旗本数名 and 正実数 lose 本数 and 実数. */
const NUMERALS = "0-9０-９一二三四五六七八九十百千万";
const FIRST_NUMERAL = new RegExp(`(?<!^)[${NUMERALS}]`);
/** Not 一城 in 一城一兵, two counts, nor 金五 in 金五十銭, where all of 五十 is the number. */
const NAME = new RegExp(
  `^(?![${NUMERALS}])\\p{Script=Han}{1,3}(?![${NUMERALS}])\\p{Script=Han}$`,
  "u",
);

/**
 * The name that `answer` may be cut out of, from where the kanji begin to its numeral: 田中 for 中一 in 田中一人, and 片岡
 * for the whole person 岡八郎 in 片岡八郎. Nothing for 中一 in 中一の弟, for 羽二重, which goes on behind the numeral, nor for
 * 安五郎 in 森安五郎 and the place 北九州.
 */
export function nameBeforeNumeral(
  text: string,
  answer: Pick<LookupResult, "matchedText" | "matchStart" | "nameMatches"> | undefined,
): { name: string; start: number; endsInNumeral: boolean } | null {
  const at = answer?.matchStart;
  const numeral = answer?.matchedText.search(FIRST_NUMERAL) ?? -1;
  if (!answer || at === undefined || numeral < 0) return null;
  const endsInNumeral = numeral === answer.matchedText.length - 1;
  if (!endsInNumeral && answer.nameMatches?.[0]?.nameType !== "person") return null;
  let start = at;
  while (isKanjiAt(text, start - 1)) start--;
  const name = text.slice(start, at + numeral);
  return start < at && NAME.test(name) ? { name, start, endsInNumeral } : null;
}
