import { toHiragana } from "wanakana";
import type { ReaderSqlDb } from "./backend";
import { wordsOfRuns } from "./bookmarks";
import { withEveryReading } from "./furigana";

/** A stretch of Japanese on the page shown, as the book in the web view tells of it. */
export interface RunOnPage {
  text: string;
  place: number;
  from: number;
  to: number;
}

/** A word on the page shown. */
export interface ReaderPageWord {
  text: string;
  /** Null for a word in kana alone, and where none is known. */
  reading: string | null;
  /** For the book, which finds it by where its run begins and how far into that it is on the page. */
  place: number;
  offset: number;
}

/**
 * The words on a page in their order, for who cannot point at one. A word is cut as for the marks and
 * read as for the furigana, so the list has what the page would show with both of them on.
 */
export async function wordsOnPage(
  { html, runs }: { html: string; runs: RunOnPage[] },
  dictDb: ReaderSqlDb,
  extendedDb: ReaderSqlDb | null,
): Promise<ReaderPageWord[]> {
  // A mark or an emphasis on a part of a word would hide the word.
  const plain = html.replace(/<\/?(?:span|em|strong|b|i)\b[^>]*>/gi, "");
  const cut = await wordsOfRuns(dictDb, await withEveryReading(plain, dictDb, extendedDb));
  // The same text can have another reading in another place.
  const wordsOf = (text: string, i: number) =>
    (cut[i]?.text === text ? cut[i] : cut.find((run) => run.text === text))?.words ?? [];
  return runs.flatMap(({ text, place, from, to }, i) =>
    wordsOf(text, i)
      .filter(({ start, length }) => start < to && start + length > from)
      .map(({ start, length, reading }) => {
        const word = text.slice(start, start + length);
        return {
          text: word,
          reading: reading === toHiragana(word) ? null : reading,
          place,
          offset: Math.max(start, from),
        };
      }),
  );
}
