import { hasAozoraMarkup, stripAozoraBoilerplate } from "./aozora-parser";
import { readLine } from "./book-notation";
import {
  parseBookContent,
  parseStoredBook,
  rawIndexOf,
  RUBY_TAG,
  shipsOwnRuby,
  shownBefore,
  sliceContent,
  storedText,
  type TextModel,
} from "./reader-model";

/**
 * How versions before JTN-141 counted text with notation: no 《》 at all, though the page
 * showed those that are no reading. Before JTN-72, no bar either if a 《 follows in its line.
 */
interface FormerCount {
  /** Where in a line the characters are that it counted. */
  counted(line: string): number[];
  /** What it kept whole when it cut the text, besides what is kept now. */
  whole: RegExp;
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
};

const WITHOUT_BARS: FormerCount = {
  counted(line) {
    const lastReading = line.lastIndexOf("《");
    return WITH_BARS.counted(line).filter((i) => i > lastReading || !/[｜|]/.test(line[i]));
  },
  whole: /[｜|][^《]*《/g,
};

/** The text of a book as those versions took it, if they found notation in it. */
function formerModel(source: string, rawContent: string): TextModel | null {
  const text = storedText(source, rawContent);
  return hasAozoraMarkup(text) ? parseBookContent(stripAozoraBoilerplate(text), "aozora") : null;
}

function formerLength({ rawText }: TextModel, { counted }: FormerCount): number {
  let length = 0;
  for (const line of rawText.split("\n")) if (line.trim() !== "") length += counted(line).length;
  return length;
}

/** How long a book was before JTN-72, when a place was last kept as the share of it. */
export function lengthBeforeBars(source: string, rawContent: string): number {
  const former = shipsOwnRuby(source, rawContent) ? null : formerModel(source, rawContent);
  if (former) return formerLength(former, WITHOUT_BARS);
  return parseStoredBook(source, rawContent).totalChars;
}

/** Where the slice began that such a version opened at `start`, and how much it had counted there. */
function formerSliceStart({ rawText }: TextModel, count: FormerCount, start: number) {
  let before = 0;
  let lineStart = 0;
  for (const line of rawText.split("\n")) {
    if (line.trim() !== "") {
      const counted = count.counted(line);
      if (start < before + counted.length) {
        let at = start > before ? counted[start - before] : 0;
        const wholes = readLine(line, "aozora").filter(({ word }) => word);
        for (const { index, 0: whole } of line.matchAll(count.whole))
          wholes.push({ start: index, end: index + whole.length, text: whole });
        for (const { start, end } of wholes) if (start < at && at < end) at = start;
        // Nor did it leave a blank part of a line on either side.
        if (line.slice(0, at).trim() === "" || line.slice(at).trim() === "") at = 0;
        return { index: lineStart + at, counted: before + counted.filter((i) => i < at).length };
      }
      before += counted.length;
    }
    lineStart += line.length + 1;
  }
  return { index: rawText.length, counted: before };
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
  if (totalChars === model.totalChars) return Math.min(charOffset, model.totalChars);
  const former = formerModel(source, rawContent);
  const count = former && totalChars === formerLength(former, WITH_BARS) ? WITH_BARS : WITHOUT_BARS;
  const length = former ? formerLength(former, count) : model.totalChars;
  if (totalChars !== length && source !== "aozora" && RUBY_TAG.test(rawContent)) {
    // It was shown as markup, so its tags and readings were not counted.
    const markup = parseBookContent(rawContent.replace(/\r\n/g, "\n"), "html");
    let before = sliceContent(markup, 0, charOffset).text;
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
  const start = formerSliceStart(former, count, Math.max(0, place - window));
  const shown = shownBefore(former, start.index) + place - start.counted;
  const index = model.rawText.indexOf(former.rawText) + rawIndexOf(former, shown);
  return shownBefore(model, index);
}
