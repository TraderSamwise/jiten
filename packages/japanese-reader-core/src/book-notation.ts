/**
 * How the text of a book is written: as Aozora Bunko does; as this app stores what it takes
 * from a web page, with ｜ before each word that has a reading; or with no notation.
 */
export type TextFormat = "aozora" | "marked" | "plain";

/** A part of a line, from `start` to `end` in it. */
export interface Piece {
  start: number;
  end: number;
  /** What the page shows of it, which is what counts as its length. A reading does not. */
  text: string;
  /** Of a word with a reading: the word, which can have notes in it. */
  word?: Piece[];
  reading?: string;
  note?: string;
}

const NOTE = "［＃[^］]*］|\\[#改ページ\\]";
const KANJI = "[々〆ヶ\\u4e00-\\u9fff\\u3400-\\u4dbf\\uf900-\\ufaff\\u{20000}-\\u{3ffff}]";

/**
 * What is not simply text. A reading with no ｜ belongs to the kanji before it, where ※ is
 * one that the note after it describes. After kana, Latin letters or 〇, 《》 are brackets
 * around a name in anything but Aozora's books, and ruby would hide it with furigana off.
 */
const NOTATION: Record<TextFormat, RegExp> = {
  aozora: new RegExp(
    `[｜|](?<word>(?:${NOTE}|(?!［＃)[^｜|《])+)《(?<reading>[^》]+)》|` +
      `(?<kanji>(?:${KANJI}|※(?:${NOTE}))+)《(?<kanjiReading>[^》]+)》|` +
      // A long run is taken at once, or each kanji in it would start another search.
      `(?<text>${KANJI}{20,})|${NOTE}`,
    "gu",
  ),
  marked: /｜(?<word>[^｜|《》\n]+)《(?<reading>[^｜|《》\n]+)》/gu,
  plain: /(?!)/g,
};

/**
 * The one reading of a line that both the page and the count of its characters go by.
 * It goes from left to right, so what follows a piece reads the same without what is before.
 */
export function readLine(line: string, format: TextFormat): Piece[] {
  const pieces: Piece[] = [];
  let read = 0;
  const readTextTo = (end: number) => {
    if (end > read) pieces.push({ start: read, end, text: line.slice(read, end) });
    read = end;
  };
  const add = (start: number, end: number, piece: Omit<Piece, "start" | "end">) => {
    readTextTo(start);
    pieces.push({ start, end, ...piece });
    read = end;
  };

  for (const match of line.matchAll(NOTATION[format])) {
    const { index: start, groups = {} } = match;
    if (groups.text) continue;
    const reading = groups.reading ?? groups.kanjiReading;
    if (!reading) add(start, start + match[0].length, { text: "", note: match[0] });
    else {
      const word = readLine(groups.word ?? groups.kanji, format);
      add(start, start + match[0].length, {
        text: textOf(word),
        word,
        reading: textOf(readLine(reading, format)),
      });
    }
  }
  readTextTo(line.length);
  return pieces;
}

/** Whether a word in text from a web page has a reading. */
export const hasReadings = (text: string) => text.search(NOTATION.marked) >= 0;

const textOf = (pieces: Piece[]) => pieces.map(({ text }) => text).join("");

/** How many characters of a line are on the page. */
export function shownLength(line: string, format: TextFormat): number {
  if (format === "plain") return line.length;
  let length = 0;
  for (const { text } of readLine(line, format)) length += text.length;
  return length;
}
