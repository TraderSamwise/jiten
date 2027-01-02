import { describedCharacter } from "./gaiji";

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
  /** Of a word with a reading: the word, which can have notes in it, also by its place in the line. */
  word?: Piece[];
  reading?: string;
  note?: string;
}

const GAIJI_NOTE = "※［＃[^［］]*］";
/** 「［第一章］」 or 「※［＃「口＋它」、第3水準1-14-88］」 in a note: these brackets are no end of it. */
const QUOTE = `「(?:[^「」［］]|［(?!＃)[^「」［］]*］|${GAIJI_NOTE})*」`;
/**
 * A note ends at the first ］ that is not surely quoted. One that quotes ］ alone leaves its
 * tail on the page, as nobody can tell it from one that ends there, before text of the book.
 */
const NOTE = `［＃(?:${QUOTE}|${GAIJI_NOTE}|(?!${QUOTE})[^［］]|［(?!＃))*］|\\[#改ページ\\]`;
const KANJI = "[々〆ヶ\\u4e00-\\u9fff\\u3400-\\u4dbf\\uf900-\\ufaff\\u{20000}-\\u{3ffff}]";

/**
 * What is not simply text. A reading with no ｜ belongs to the kanji before it, where ※ is
 * one that the note after it describes. After kana, Latin letters or 〇, 《》 are brackets
 * around a name in anything but Aozora's books, and ruby would hide it with furigana off.
 * The groups have no names, as the JavaScript of a phone gives none in `matchAll()`.
 */
const NOTATION: Record<TextFormat, RegExp> = {
  aozora: new RegExp(
    `[｜|]((?:${NOTE}|(?!［＃)[^｜|《])+)《([^》]+)》|` +
      `((?:${KANJI}|※(?:${NOTE}))+)《([^》]+)》|` +
      // A long run is taken at once, or each kanji in it would start another search.
      `(?:${KANJI}|※(?:${NOTE})){20,}|※?(?:${NOTE})`,
    "gu",
  ),
  marked: /｜([^｜|《》\n]+)《([^｜|《》\n]+)》/gu,
  plain: /(?!)/g,
};
const NOTES = new RegExp(`※?(?:${NOTE})`, "g");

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
    const { index: start, 1: markedWord, 2: markedReading, 3: kanji, 4: kanjiReading } = match;
    const reading = markedReading ?? kanjiReading;
    if (reading) {
      const wordStart = markedWord ? start + 1 : start;
      const word = readLine(markedWord ?? kanji, format).map((piece) => ({
        ...piece,
        start: piece.start + wordStart,
        end: piece.end + wordStart,
      }));
      add(start, start + match[0].length, {
        text: textOf(word),
        word,
        reading: textOf(readLine(reading, format)),
      });
      continue;
    }
    for (const { 0: note, index } of match[0].matchAll(NOTES)) {
      const piece = note[0] === "※" ? { text: describedCharacter(note) } : { text: "", note };
      add(start + index, start + index + note.length, piece);
    }
  }
  readTextTo(line.length);
  return pieces;
}

const PICTURE_FILE = /\.(?:png|jpe?g|gif|bmp|svg|webp|tiff?)(?![a-z])/i;
/** What says no more than that it is a picture. */
const ANY_PICTURE = /^(?:挿し?絵|さし絵|挿画|図版?|絵|写真|画像)?$/;
const IS_PICTURE = /(?:図版?|絵|画|写真|画像|楽譜)[\d０-９一二三四五六七八九十]*$/;

/** What a picture shows, by the words that Aozora has for it: 湯島の図, or nothing if they say no more than 挿絵. */
export function describedPicture(words: string): string {
  const [, caption] = /^「(.+)」のキャプション付きの/.exec(words) ?? [];
  const described = textOf(readLine(caption ?? words, "aozora")).trim();
  return ANY_PICTURE.test(described) ? "" : described;
}

/**
 * The words for the picture that stands where a note is, or null if the note is on something else:
 * ［＃挿絵（fig1.png、横320×縦240）入る］, ［＃「湯島の図」のキャプション付きの図（fig2.png）入る］ and ［＃家系図入る］.
 */
export function pictureIn(note = ""): string | null {
  const [, said, goesIn] = /^［＃(.*?)、?(入る|入り)?］$/.exec(note) ?? [];
  if (!said) return null;
  const [, words, file = ""] = /^(.*)[（(]([^（）()]*)[）)]$/.exec(said) ?? [];
  if (PICTURE_FILE.test(file.normalize("NFKC"))) return describedPicture(words);
  const isNamed = goesIn === "入る" && IS_PICTURE.test(said) && !said.includes("底本");
  return isNamed ? describedPicture(said) : null;
}

/** Whether any word of a text has a reading. Its notes are none. */
export function hasReadings(text: string, format: TextFormat): boolean {
  if (format === "plain" || !text.includes("《")) return false;
  return text.split("\n").some((line) => readLine(line, format).some(({ word }) => word));
}

/** What the page shows of these, without the readings. */
export const textOf = (pieces: Piece[]) => pieces.map(({ text }) => text).join("");

/** How many characters of a line are on the page. */
export function shownLength(line: string, format: TextFormat): number {
  if (format === "plain") return line.length;
  let length = 0;
  for (const { text } of readLine(line, format)) length += text.length;
  return length;
}
