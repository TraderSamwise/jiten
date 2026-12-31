/**
 * Where a tap would answer a word that begins inside the word before it, 食前 in 朝食前, and the page has 朝食 and 前.
 * The page decides; only which words are worth asking it for is settled here. See reader-lookup-decisions.md.
 */
import type { ReaderSqlDb } from "./backend";
import { wordOnPageAround } from "./furigana";
import { NUMERAL } from "./numerals";
import type { LookupResult, ReaderDictEntry } from "./types";

type LookupWord = (word: string) => Promise<ReaderDictEntry[]>;

/** 朝食 is the word in front, 朝 is cut off and 前 is left behind. */
interface CutWord {
  start: number;
  end: number;
  word: string;
  cutOff: string;
  left: string;
}

const LONGEST_CUT_OFF = 6;
const KANJI_AT_START = /^\p{Script=Han}+/u;

/** The words that would be cut if the answer is right, by their place alone. */
function wordsCutByAnswer(text: string, start: number, answer: string): CutWord[] {
  const [kanji = ""] = KANJI_AT_START.exec(answer) ?? [];
  const [before] = /[\p{Script=Han}ぁ-ゖァ-ヺー]*$/u.exec(text.slice(0, start))!;
  const words: CutWord[] = [];
  for (let from = start - Math.min(before.length, LONGEST_CUT_OFF); from < start; from++) {
    for (let end = start + 1; end < start + kanji.length; end++) {
      const cutOff = text.slice(from, start);
      const left = answer.slice(end - start);
      words.push({ start: from, end, word: text.slice(from, end), cutOff, left });
    }
  }
  return words;
}

const isCommonAs = (word: string) => (entry: ReaderDictEntry) =>
  entry.common && entry.kanji.some(({ text }) => text === word);
const isSuffix = ({ senses }: ReaderDictEntry) =>
  senses.some(({ partOfSpeech }) => partOfSpeech?.some((tag) => /^(n-)?suf$/.test(tag)));
const isPrefix = ({ common, senses }: ReaderDictEntry) =>
  common && /^(n-)?pref$/.test(senses[0]?.partOfSpeech?.[0] ?? "");

/** Whether the word in front is rather meant than the answer, if the page has it. */
async function isRatherMeant(
  { word, start, cutOff, left }: CutWord,
  text: string,
  isCommonAnswer: boolean,
  lookupOnce: LookupWord,
): Promise<boolean> {
  // Numbers have rules of their own. 御 goes before any word, 御家老, and 末 behind a word makes 週末, as in 先週末.
  if (NUMERAL.test(word) || word.includes("何") || cutOff === "御" || left.startsWith("末"))
    return false;
  if (!(await lookupOnce(word)).some(isCommonAs(word))) return false;
  if (!isCommonAnswer) return true;
  // The kanji begin with the word in front: 友人達, but not 軒先 in 泰軒先生, where a name is before it.
  if (/\p{Script=Han}$/u.test(text.slice(0, start))) return false;
  // Not two whole words, 高校 and 生活 in 高校生活, though 高校生 is a word and 活 a suffix.
  if (cutOff.length > 1 && (await lookupOnce(cutOff)).some(isCommonAs(cutOff))) return false;
  // A suffix is left behind: 友人達, but not 違い in この間違い.
  if (!(await lookupOnce(left)).some(isSuffix)) return false;
  // No prefix is cut off, or it goes before the whole answer: 全 in 全人類.
  return !(await lookupOnce(cutOff)).some(isPrefix);
}

/** The places where no answer may begin, as they are inside the word that the page has in front: 食 of 朝食前. */
export async function startsInsideWordOfPage(
  text: string,
  answer: LookupResult | undefined,
  dictDb: ReaderSqlDb,
  {
    lookupOnce,
    prefetch,
  }: { lookupOnce: LookupWord; prefetch: (words: string[]) => Promise<void> },
): Promise<number[]> {
  if (!answer?.matchStart) return [];
  const { matchStart, matchedText, lookupKind, entries } = answer;
  const words = wordsCutByAnswer(text, matchStart, matchedText);
  if (words.length === 0) return [];
  // 人気がある is not marked common, but its word 人気 is.
  const [kanji] = KANJI_AT_START.exec(matchedText)!;
  await prefetch([kanji, ...words.map(({ word }) => word)]);
  const isCommonAnswer =
    lookupKind !== "name" &&
    (!!entries[0]?.common || (await lookupOnce(kanji)).some(isCommonAs(kanji)));
  const meant: CutWord[] = [];
  for (const word of words)
    if (await isRatherMeant(word, text, isCommonAnswer, lookupOnce)) meant.push(word);
  if (meant.length === 0) return [];
  const onPage = await wordOnPageAround(text, matchStart, dictDb);
  if (!meant.some(({ start, end }) => start === onPage?.start && end === onPage.end)) return [];
  const { start, end } = onPage!;
  return Array.from({ length: end - start - 1 }, (_, i) => start + 1 + i);
}
