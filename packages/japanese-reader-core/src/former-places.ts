import { NOTE_TAGS, showAozoraMarkup } from "./aozora-parser";
import { readLine, type Piece, type TextFormat } from "./book-notation";
import {
  parseBookContent,
  parseStoredBook,
  rawIndexOf,
  RUBY_TAG,
  shipsOwnRuby,
  shownBefore,
  sliceContent,
  storedMarkup,
  storedText,
  visibleTextLength,
  type TextModel,
} from "./reader-model";

/**
 * How versions before JTN-141 counted text with notation: no 《》 at all, though the page
 * showed those that are no reading. Before JTN-72, no bar either if a 《 follows in its line.
 */
interface FormerCount {
  /** Where in a line the characters are that it counted. */
  counted(line: string): number[];
  /** What it kept whole when it cut the text, besides words with a reading. */
  whole: RegExp;
  /** Up to what length it kept a paragraph whole. */
  longest: number;
}

const WITH_BARS: FormerCount = {
  counted(line) {
    const counted: number[] = [];
    const bar = /[｜|][^｜|《]+《[^》]+》/y;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === "《" || (ch === "［" && line[i + 1] === "＃")) {
        const close = line.indexOf(ch === "《" ? "》" : "］", i + 1);
        if (close >= 0) i = close;
        continue;
      }
      bar.lastIndex = i;
      if ((ch !== "｜" && ch !== "|") || !bar.test(line)) counted.push(i);
    }
    return counted;
  },
  whole: /(?!)/g,
  longest: 1000,
};

const WITHOUT_BARS: FormerCount = {
  counted(line) {
    const lastReading = line.lastIndexOf("《");
    return WITH_BARS.counted(line).filter((i) => i > lastReading || !/[｜|]/.test(line[i]));
  },
  whole: /[｜|][^《]*《/g,
  longest: 0,
};

/** The text of a book as those versions took it, if they found notation in it. */
function formerModel(source: string, rawContent: string): TextModel | null {
  const { text, format } = storedText(source, rawContent);
  return format === "aozora" ? parseBookContent(text, format) : null;
}

function formerLength({ rawText }: TextModel, { counted }: FormerCount): number {
  let length = 0;
  for (const line of rawText.split("\n")) if (line.trim() !== "") length += counted(line).length;
  return length;
}

/** How long a book was before JTN-72, when a place was last kept as the share of it. */
export function lengthBeforeBars(source: string, rawContent: string): number {
  if (shipsOwnRuby(source, rawContent)) return visibleTextLength(storedMarkup(rawContent));
  const former = formerModel(source, rawContent);
  if (former) return formerLength(former, WITHOUT_BARS);
  return parseStoredBook(source, rawContent).totalChars;
}

/** Where the text is that such a version counted as character number `place`. */
function formerIndex({ rawText }: TextModel, { counted, whole }: FormerCount, place: number) {
  let before = 0;
  let lineStart = 0;
  for (const line of rawText.split("\n")) {
    if (line.trim() !== "") {
      if (place <= before) return lineStart;
      const places = counted(line);
      if (place < before + places.length) {
        const at = places[place - before];
        for (const { index, 0: kept } of line.matchAll(whole))
          if (index < at && at < index + kept.length) return lineStart + index;
        return lineStart + at;
      }
      before += places.length;
    }
    lineStart += line.length + 1;
  }
  return rawText.length;
}

/** What such a version had counted up to there. */
function formerPlace({ rawText }: TextModel, { counted }: FormerCount, index: number): number {
  const lineStart = rawText.lastIndexOf("\n", index - 1) + 1;
  const line = rawText.slice(lineStart).split("\n", 1)[0];
  let place = 0;
  for (const before of rawText.slice(0, lineStart).split("\n"))
    if (before.trim() !== "") place += counted(before).length;
  if (line.trim() === "") return place;
  return place + counted(line).filter((at) => at < index - lineStart).length;
}

/** Where the text is `length` characters on from `from`, as the page of then counted them. */
function formerPageIndex({ rawText }: TextModel, from: number, length: number): number {
  let lineStart = rawText.lastIndexOf("\n", from - 1) + 1;
  let left = length;
  for (const line of rawText.slice(lineStart).split("\n")) {
    if (line.trim() !== "") {
      // It showed what was counted, and all else that is no notation.
      const shown = new Set(WITH_BARS.counted(line));
      for (const { start, end, text } of readLine(line, "aozora"))
        if (text.length === end - start) for (let i = start; i < end; i++) shown.add(i);
      const places = [...shown].filter((i) => lineStart + i >= from).sort((a, b) => a - b);
      if (left < places.length) return lineStart + places[left];
      left -= places.length;
    }
    lineStart += line.length + 1;
  }
  return rawText.length;
}

/**
 * Where a place is now in a book with ruby of its own. Versions before JTN-143 showed the
 * notes in it, and counted them, as the page counts all of such a book. The length tells
 * which count it was.
 */
function placeInMarkup(model: TextModel, rawContent: string, place: number, length: number) {
  const former = parseBookContent(storedMarkup(rawContent), "html");
  const isOff = (total: number) => Math.abs(total - length);
  if (length > 0 && isOff(model.totalChars) <= isOff(former.totalChars)) return place;
  let at = rawIndexOf(former, place);
  // A place in a note is now where the note was.
  for (const { index, 0: note } of former.rawText.matchAll(NOTE_TAGS))
    if (index < at && at < index + note.length) at = index;
  return visibleTextLength(showAozoraMarkup(former.rawText.slice(0, at)));
}

/** Between JTN-141 and JTN-355 a phone found no readings: they were on the page as written, and counted. */
function lengthAsWritten(line: string, { start, text, reading }: Piece) {
  const bar = reading && /[｜|]/.test(line[start]) ? 1 : 0;
  return { bar, counted: text.length + (reading ? bar + reading.length + 2 : 0) };
}

/** Where such a place is now, or null if the book had another length then. */
function placeWithoutReadings({ rawText, format }: TextModel, place: number, length: number) {
  let then = 0;
  let now = 0;
  let found: number | null = null;
  for (const line of rawText.split("\n")) {
    if (line.trim() === "") continue;
    for (const piece of readLine(line, format as TextFormat)) {
      const { bar, counted } = lengthAsWritten(line, piece);
      if (found === null && place < then + counted)
        found = now + Math.min(Math.max(0, place - then - bar), piece.text.length);
      then += counted;
      now += piece.text.length;
    }
  }
  return then === length ? (found ?? now) : null;
}

/**
 * Where a place is now that a version which counted the book differently saved. The page has
 * always counted what it showed, so only what is before the slice it had loaded was off.
 * `window` is how far back of the place that slice began.
 */
export function placeNow(
  model: TextModel,
  source: string,
  rawContent: string,
  { charOffset, totalChars }: { charOffset: number; totalChars: number },
  window: number,
): number {
  // The start is the start, whatever the text begins with.
  if (totalChars === model.totalChars || charOffset <= 0)
    return Math.min(charOffset, model.totalChars);
  if (model.format === "html")
    return Math.min(placeInMarkup(model, rawContent, charOffset, totalChars), model.totalChars);
  const onPhone = placeWithoutReadings(model, charOffset, totalChars);
  if (onPhone !== null) return onPhone;
  const former = formerModel(source, rawContent);
  const count = former && totalChars === formerLength(former, WITH_BARS) ? WITH_BARS : WITHOUT_BARS;
  const length = former ? formerLength(former, count) : model.totalChars;
  if (totalChars !== length && source !== "aozora" && RUBY_TAG.test(rawContent)) {
    // It was shown as markup, so its tags and readings were not counted.
    const markup = parseBookContent(rawContent.replace(/\r\n/g, "\n"), "html");
    let before = markup.rawText.slice(0, rawIndexOf(markup, charOffset));
    // No part of a reading is counted, so neither is one that the cut goes through.
    if (model.format === "aozora") before = before.replace(/《[^》\n]*$/, "《…》");
    return Math.min(parseBookContent(before, model.format).totalChars, model.totalChars);
  }

  let place = charOffset;
  if (totalChars > length) {
    // It counted this book's tags.
    const before = Math.max(0, charOffset - window);
    place += Math.round((before / totalChars) * length) - before;
  }
  place = Math.min(place, length);
  if (!former) return place;
  const from = formerIndex(former, count, Math.max(0, place - window));
  const slice = sliceContent(former, shownBefore(former, from), 0, count.longest);
  const start = rawIndexOf(former, slice.charOffset);
  const index = formerPageIndex(former, start, place - formerPlace(former, count, start));
  // Such a text has more notes on its layout by now, but its places are those of the text without.
  if (source === "aozora" || source === "import") return shownBefore(former, index);
  // The text of then was cut from this one at characters that are not blank, so it is in it.
  return shownBefore(model, model.rawText.indexOf(former.rawText) + index);
}
