import {
  aozoraXhtmlToText,
  hasAozoraMarkup,
  noteBlockLines,
  noteFormatting,
  showAozoraMarkup,
  stripAozoraBoilerplate,
  trimBesidePictures,
} from "./aozora-parser";
import {
  hasReadings,
  readLine,
  shownLength,
  textOf,
  type Piece,
  type TextFormat,
} from "./book-notation";
import { decodeHtmlEntities, keepBookMarkup } from "./html-text";
import { isInsidePair } from "./japanese-text";

export type BookFormat = TextFormat | "html";

export interface TextModel {
  rawText: string;
  totalChars: number;
  format: BookFormat;
  /**
   * By where each starts in the raw text, and its place. Of text the lines that are not blank, and of
   * markup those at which it can be cut, with the tags that are open there.
   */
  lines: { index: number; place: number; open?: string[] }[];
}

/**
 * Goes through markup as the page counts it. `onCharacter` hears of each character that has a
 * place, which those of a reading do not, and ends it with `true`.
 */
function readMarkup(
  html: string,
  onCharacter: (index: number, end: number) => boolean | void,
  onTag?: (tag: string, end: number) => void,
): void {
  let readings = 0;
  let i = 0;
  while (i < html.length) {
    const ch = html[i];
    if (ch === "<") {
      const close = html.indexOf(">", i);
      const end = close < 0 ? html.length : close + 1;
      const tag = html.slice(i, end);
      if (/^<rt[ >]/.test(tag)) readings++;
      else if (tag === "</rt>") readings = Math.max(0, readings - 1);
      onTag?.(tag, end);
      i = end;
      continue;
    }
    let end = i + 1;
    if (ch === "&") {
      const semi = html.indexOf(";", i);
      if (semi >= 0 && semi - i <= 8) end = semi + 1;
    }
    if (ch !== ">" && readings === 0 && onCharacter(i, end)) return;
    i = end;
  }
}

/** How many characters the page counts in markup: an entity is one, and a reading is none. */
export function visibleTextLength(html: string): number {
  let count = 0;
  readMarkup(html, () => void count++);
  return count;
}

const VOID_TAGS = new Set(["br", "hr", "img"]);
const ENDS_LINE = /^(?:<br\b|<\/(?:blockquote|div|h[1-6]|p)\b)/i;
const CAN_BE_CUT = new Set(
  "a b blockquote div em h1 h2 h3 h4 h5 h6 i p small span strong sub sup u".split(" "),
);

const nameOf = (tag: string) => /^<\/?\s*([a-z0-9]+)/i.exec(tag)?.[1].toLowerCase() ?? "";

/** What is open at a cut is closed before it and opened after it, which a frame or a table would show. */
const canBeCut = (tag: string) => CAN_BE_CUT.has(nameOf(tag)) && !/keigakomi|border/i.test(tag);

/**
 * The lines of markup at whose start it can be cut, so that the page shows nothing of the cut. The
 * character before has to be one that shows: it tells the page that it has reached the end of what
 * is loaded.
 */
function markupLines(html: string): { lines: TextModel["lines"]; totalChars: number } {
  const lines: TextModel["lines"] = [];
  const open: string[] = [];
  let totalChars = 0;
  let brackets = 0;
  let last = "";
  const isLastShown = () => /\S/.test(decodeHtmlEntities(last));
  readMarkup(
    html,
    (index, end) => {
      totalChars++;
      last = brackets === 0 ? html.slice(index, end) : "";
    },
    (tag, index) => {
      const name = nameOf(tag);
      const isEnd = tag.startsWith("</");
      if (name === "rp") brackets = isEnd ? Math.max(0, brackets - 1) : brackets + 1;
      if (!VOID_TAGS.has(name)) {
        const at = open.map(nameOf).lastIndexOf(name);
        // A paragraph ends where the next one starts.
        if (at >= 0 && (isEnd || name === "p")) open.splice(at, 1);
        if (!isEnd) open.push(tag);
        // It ends nothing, and no line.
        else if (at < 0) return;
      }
      if (!ENDS_LINE.test(tag) || !isLastShown() || !open.every(canBeCut)) return;
      // Of several with the same place the first, as where the page takes the text away.
      if (lines[lines.length - 1]?.place === totalChars) return;
      lines.push({ index, place: totalChars, open: [...open] });
    },
  );
  return { lines: lines.filter(({ place }) => place < totalChars), totalChars };
}

/**
 * Parse book content into a TextModel with total visible char count.
 *
 * For text: splits by newline, filters blanks, and counts what the page shows.
 *
 * For "html" format: counts as visibleTextLength does, and finds where it can be cut.
 */
export function parseBookContent(text: string, format: BookFormat = "html"): TextModel {
  if (format === "html") return { rawText: text, format, ...markupLines(text) };

  const lines: TextModel["lines"] = [];
  let totalChars = 0;
  // Slicing takes a line break for one character, so it has to be one.
  const rawText = text.replace(/\r+\n/g, "\n");
  let index = 0;
  for (const line of rawText.split("\n")) {
    if (line.trim() !== "") {
      lines.push({ index, place: totalChars });
      totalChars += shownLength(line, format);
    }
    index += line.length + 1;
  }

  return { rawText, totalChars, format, lines };
}

export const RUBY_TAG = /<ruby[\s>]/;

/**
 * Such a book is shown with the ruby it came with, and no dictionary is asked.
 * Only an Aozora download is markup; from anywhere else, a tag is something the text says.
 */
export function shipsOwnRuby(source: string, rawContent: string): boolean {
  return source === "aozora" && RUBY_TAG.test(rawContent);
}

/**
 * The markup of a book with ruby of its own, with one character for a line break, as on a page. A
 * number there that stands for two, as of 𠮷, is written as them. Every other is the browser's to read.
 */
export function storedMarkup(rawContent: string): string {
  return keepBookMarkup(rawContent)
    .replace(/&#(?:x[\da-f]+|\d+);/gi, (number) => {
      const character = decodeHtmlEntities(number);
      return character.codePointAt(0)! > 0xffff ? character : number;
    })
    .replace(/\r\n?/g, "\n");
}

/**
 * A book's text without its markup, if it is an Aozora download, which is XHTML, and without
 * what Aozora puts around it, if it is in its notation. Gaiji are no sign of that: they were
 * only ※ before JTN-143, and what is taken off must stay the same for the places saved then.
 */
export function storedText(source: string, rawContent: string) {
  const isDownload = source === "aozora";
  const text = isDownload ? aozoraXhtmlToText(rawContent) : rawContent;
  const format: TextFormat = hasAozoraMarkup(text) ? "aozora" : "plain";
  return {
    text: isStripped(source, rawContent, format) ? stripAozoraBoilerplate(text) : text,
    format,
  };
}

function isStripped(source: string, rawContent: string, format: TextFormat): boolean {
  if (format !== "aozora") return false;
  if (source !== "aozora") return true;
  return hasAozoraMarkup(aozoraXhtmlToText(rawContent, { gaijiNotes: false }));
}

/** What the page shows of a text, a line for each that is not blank. */
function textShown({ rawText, format, lines }: TextModel): string {
  return (
    lines
      .map(({ index }) => {
        const end = rawText.indexOf("\n", index);
        const line = rawText.slice(index, end < 0 ? rawText.length : end);
        return textOf(readLine(line, format as TextFormat));
      })
      // A line with only a picture shows no text.
      .filter((line) => line !== "")
      .join("\n")
  );
}

/**
 * A download that is shown as text, with notes on its layout and its pictures. They are no part of
 * what is shown, so where they would change that, as before a 《 or after a ※, the text goes without.
 */
function withLayout(model: TextModel, rawContent: string): TextModel {
  const isCut = isStripped("aozora", rawContent, model.format as TextFormat);
  const words = textShown(model);
  const without = noteFormatting(rawContent, { pictures: false });
  const noted = noteFormatting(rawContent);
  const isSame = (shown: TextModel) => textShown(shown) === words;
  const read = (xhtml: string, trim = (text: string) => text) => {
    const text = aozoraXhtmlToText(xhtml);
    return parseBookContent(isCut ? trim(stripAozoraBoilerplate(text)) : text, "aozora");
  };
  // A picture must not cost the book its layout.
  const ways = [
    ...(noted === without ? [] : [() => read(noted), () => read(noted, trimBesidePictures)]),
    ...(without === rawContent ? [] : [() => read(without)]),
  ];
  for (const way of ways) {
    const shown = way();
    if (isSame(shown)) return shown;
  }
  return model;
}

/** The text of a book as it is stored, in the form its places are counted in. */
export function parseStoredBook(source: string, rawContent: string): TextModel {
  // Aozora's own ruby is shown as markup, of which the page counts all but the readings,
  // and a line break as one character however it is written.
  if (shipsOwnRuby(source, rawContent))
    return parseBookContent(showAozoraMarkup(storedMarkup(rawContent)), "html");
  // What comes from a web page has each reading marked, so any other bracket is text.
  if (source === "syosetu" || source === "article")
    return parseBookContent(rawContent, hasReadings(rawContent, "marked") ? "marked" : "plain");
  const { text, format } = storedText(source, rawContent);
  if (source === "aozora") return withLayout(parseBookContent(text, format), rawContent);
  return parseBookContent(format === "aozora" ? noteBlockLines(text) : text, format);
}

/** The number of the last line of which this is true, as it is of all before it, or -1. */
function lastLine({ lines }: TextModel, isBefore: (line: TextModel["lines"][0]) => boolean) {
  let low = -1;
  let high = lines.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (isBefore(lines[middle])) low = middle;
    else high = middle - 1;
  }
  return low;
}

/** The line of a book that was read last. A cut looks at one several times, and it can be the book. */
const lastRead = new WeakMap<TextModel, LineRead>();

interface LineRead {
  index: number;
  pieces: Piece[];
  /** Where it is cut into parts of up to `longest`. */
  cuts?: { longest: number; places: number[] };
}

function readLineAt(model: TextModel, index: number): Piece[] {
  const known = lastRead.get(model);
  if (known?.index === index) return known.pieces;
  const { rawText, format } = model;
  const end = rawText.indexOf("\n", index);
  const line = rawText.slice(index, end < 0 ? rawText.length : end);
  const pieces = readLine(line, format as TextFormat);
  lastRead.set(model, { index, pieces });
  return pieces;
}

/** Where in its line the character is that has `shown` before it, if it is in these pieces. */
function indexIn(pieces: Piece[], shown: number): number | undefined {
  for (const { start, text, word } of pieces) {
    if (shown === 0) return start;
    if (shown < text.length) return word ? indexIn(word, shown) : start + shown;
    shown -= text.length;
  }
}

function textPlaceToRawIndex(model: TextModel, target: number): number {
  const number = lastLine(model, ({ place }) => place < target);
  const line = model.lines[number];
  const at = line && indexIn(readLineAt(model, line.index), target - line.place);
  if (at !== undefined) return line.index + at;
  return model.lines[number + 1]?.index ?? model.rawText.length;
}

/** Where in the raw text its character number `target` is, or what is said of it before it. */
export function rawIndexOf(model: TextModel, target: number): number {
  const { rawText: text, format } = model;
  if (target <= 0) return 0;
  if (format !== "html") return textPlaceToRawIndex(model, target);

  let count = 0;
  let found = text.length;
  readMarkup(text, (_index, end) => {
    if (++count < target) return false;
    found = end;
    return true;
  });
  return found;
}

/** How many characters the page shows of a line between two places in it. */
function shownBetween(pieces: Piece[], from: number, to: number): number {
  let length = 0;
  for (const { start, end, text, word } of pieces) {
    if (start >= from && end <= to) length += text.length;
    else if (word) length += shownBetween(word, from, to);
    else length += Math.min(text.length, Math.max(0, Math.min(end, to) - Math.max(start, from)));
  }
  return length;
}

/** The place of what is at `index` in the raw text of a book that is no markup. */
export function shownBefore(model: TextModel, index: number): number {
  const line = model.lines[lastLine(model, (line) => line.index <= index)];
  if (!line) return 0;
  return line.place + shownBetween(readLineAt(model, line.index), 0, index - line.index);
}

/** Where the notes end that quote the word before piece `i`, or the end of that word. */
function afterNotes(pieces: Piece[], i: number): number {
  while (pieces[i]?.note?.startsWith("［＃「")) i++;
  return pieces[i]?.start ?? pieces[pieces.length - 1].end;
}

/** A longer paragraph is loaded in parts of up to this length. */
const LONGEST_WHOLE = 3000;

/** Where a sentence may end, with the brackets that close there. */
const STOPS = /[。！？!?」』）)】〉》”〟]+/g;

/** 「行くよ。」と云った。 has one sentence, and 「行くよ」「待て」 has two. */
function endsSentence(stop: string, next: string | undefined): boolean {
  return /[。！？!?]$/.test(stop) || (/[」』]$/.test(stop) && (next === "「" || next === "『"));
}

/** How much of a line is shown up to the end of each of its sentences. */
function sentenceEnds(line: string, pieces: Piece[]): number[] {
  const ends: number[] = [];
  let before = 0;
  for (const { start, text, word } of pieces) {
    if (!word)
      for (const { 0: stop, index } of text.matchAll(STOPS)) {
        const end = index + stop.length;
        if (endsSentence(stop, line[start + end])) ends.push(before + end);
      }
    before += text.length;
  }
  return ends;
}

/** The place nearest to `at` where no word with a reading and no character is cut in two. */
function besideWord(pieces: Piece[], shown: string, at: number, after: number): number {
  let before = 0;
  for (const { start, end, text } of pieces) {
    const next = before + text.length;
    if (at < next) {
      if (text.length !== end - start && before < at) return before > after ? before : next;
      break;
    }
    before = next;
  }
  if (!isInsidePair(shown, at)) return at;
  return at - 1 > after ? at - 1 : at + 1;
}

/**
 * Where the parts of a paragraph start and end, by how much of it is shown before. The page gives each
 * part a line of its own, and looks up readings and words in each on its own. So they are as long as
 * can be, and the same wherever a book is opened: counted from the start of the paragraph.
 */
function partsOf(line: string, pieces: Piece[], longest: number): number[] {
  const shown = textOf(pieces);
  const cuts = [0];
  if (shown.length <= longest) return [...cuts, shown.length];
  // A blank part would be left out of the page.
  const textEnd = shown.trimEnd().length;
  const text = /\S/g;
  const ends = sentenceEnds(line, pieces);
  let i = 0;
  for (let from = 0; shown.length - from > longest; from = cuts[cuts.length - 1]) {
    text.lastIndex = from;
    const first = text.exec(shown)?.index ?? shown.length;
    let to = 0;
    for (; i < ends.length && ends[i] <= from + longest; i++)
      if (ends[i] > first && ends[i] < textEnd) to = ends[i];
    // A sentence that is longer still.
    if (to === 0) to = besideWord(pieces, shown, Math.max(from + longest, first + 1), first);
    if (to >= textEnd) break;
    cuts.push(to);
  }
  return [...cuts, shown.length];
}

function cutsAt(model: TextModel, index: number, line: string, longest: number): number[] {
  const pieces = readLineAt(model, index);
  const read = lastRead.get(model)!;
  if (read.cuts?.longest !== longest)
    read.cuts = { longest, places: partsOf(line, pieces, longest) };
  return read.cuts.places;
}

/**
 * Where to cut the text for a slice to start or end at a place: there, or on the
 * near side of what a cut there would break. A start only moves back and an end
 * only moves on, so the slice always holds what was asked for.
 */
function cutAt(
  model: TextModel,
  place: number,
  edge: "start" | "end",
  longest: number,
): TextModel["lines"][0] {
  const { rawText, format, totalChars } = model;
  const textEnd = { index: rawText.length, place: totalChars };
  if (place <= 0) return { index: 0, place: 0 };
  if (place >= totalChars) return textEnd;
  if (format === "html") {
    const number = lastLine(model, (line) => line.place <= place);
    const line = model.lines[number] ?? { index: 0, place: 0 };
    return edge === "start" || line.place === place ? line : (model.lines[number + 1] ?? textEnd);
  }

  const index = rawIndexOf(model, place);
  if (isInsidePair(rawText, index))
    return cutAt(model, edge === "end" ? place + 1 : place - 1, edge, longest);

  const lineStart = rawText.lastIndexOf("\n", index - 1) + 1;
  const lineEnd = rawText.indexOf("\n", index);
  const line = rawText.slice(lineStart, lineEnd < 0 ? rawText.length : lineEnd);
  const pieces = readLineAt(model, lineStart);
  let at = index - lineStart;
  // Looked up again, so that a place is cut at one index however it was reached.
  const moveTo = (from: number, to: number) =>
    cutAt(model, edge === "end" ? to : from, edge, longest);

  // A word and its reading are one, and so is a note with the gaiji it describes.
  const whole = pieces.find(
    ({ start, end, text }) => text.length !== end - start && start < at && at < end,
  );
  if (whole) {
    const from = place - shownBetween(pieces, whole.start, at);
    return moveTo(from, from + whole.text.length);
  }
  // What is not counted stays with the text before it, so the place is the same:
  // the notes that end a line, and those on a word.
  if (at > 0) {
    if (shownBetween(pieces, at, line.length) === 0) at = line.length;
    else {
      const next = pieces.findIndex(({ start }) => start === at);
      if (next >= 0) at = afterNotes(pieces, next);
    }
  }
  // A blank line is left out of the page, so neither side of a cut may be one.
  const isBlank = (part: string) => part !== "" && part.trim() === "";
  const before = shownBetween(pieces, 0, at);
  let cuts = [0, before, shownBetween(pieces, 0, line.length)];
  if (longest > 0) cuts = cutsAt(model, lineStart, line, longest);
  else if (isBlank(line.slice(0, at)) || isBlank(line.slice(at))) cuts = [0, cuts[2]];
  const next = cuts.findIndex((cut) => cut >= before);
  if (cuts[next] > before)
    return moveTo(place - before + cuts[next - 1], place - before + cuts[next]);
  return { index: lineStart + at, place };
}

/**
 * The text between two cuts. Each part of a long paragraph is a line of its own, as it is where the
 * parts are loaded one by one.
 */
function textBetween(
  model: TextModel,
  start: TextModel["lines"][0],
  end: TextModel["lines"][0],
  longest: number,
): string {
  const { rawText, format } = model;
  if (format === "html" || longest === 0) return rawText.slice(start.index, end.index);
  let text = "";
  for (let from = start; from.index < end.index; ) {
    const next = cutAt(model, from.place + 1, "end", longest);
    const to = next.place < end.place ? next : end;
    text += rawText.slice(from.index, to.index);
    const isInLine = to !== end && !text.endsWith("\n") && rawText[to.index] !== "\n";
    if (isInLine) text += "\n";
    from = to;
  }
  return text;
}

/** A block that goes on. Only its first line was indented by itself. */
const opened = (tags: string[] = []) =>
  tags.map((tag) => tag.replace(/text-indent:[^;"]*;?/i, "")).join("");
const closed = (tags: string[] = []) =>
  tags
    .map((tag) => `</${nameOf(tag)}>`)
    .reverse()
    .join("");

/**
 * The `charBudget` characters of the book from `startVisibleChar`, and what is
 * around them where a cut would lose or add characters on the page, or break a
 * paragraph of up to `longest`, or any line of markup. `charOffset` and `endChar` are where the slice
 * starts and ends.
 */
export function sliceContent(
  model: TextModel,
  startVisibleChar: number,
  charBudget: number,
  longest = LONGEST_WHOLE,
): { text: string; charOffset: number; endChar: number } {
  const start = cutAt(model, startVisibleChar, "start", longest);
  const end = cutAt(model, startVisibleChar + charBudget, "end", longest);
  return {
    text: opened(start.open) + textBetween(model, start, end, longest) + closed(end.open),
    charOffset: start.place,
    endChar: end.place,
  };
}

/**
 * Estimate visible characters per page from viewport dimensions and font size.
 */
export function calcCharsPerPage(
  W: number,
  H: number,
  fontSize: number,
  hasFurigana: boolean,
): number {
  const lineW = fontSize * (hasFurigana ? 2.0 : 1.5);
  const cols = Math.floor((W - 32) / lineW);
  const charsPerCol = Math.floor((H - 32) / fontSize);
  return Math.floor(cols * charsPerCol * (hasFurigana ? 0.6 : 0.8));
}

/**
 * Estimate total pages from total chars and chars per page.
 */
export function calcTotalPages(totalChars: number, charsPerPage: number): number {
  if (charsPerPage <= 0) return 1;
  return Math.max(1, Math.ceil(totalChars / charsPerPage));
}
