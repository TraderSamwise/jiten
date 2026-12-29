import { hasAozoraMarkup, stripAozoraBoilerplate } from "./aozora-parser";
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
  /** What it kept whole when it cut the text, besides words with a reading. */
  whole: RegExp;
  /** Up to what length it kept a paragraph whole, if not as now. */
  longest?: number;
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
  longest: 0,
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
  const from = formerIndex(former, count, Math.max(0, place - window));
  const { charOffset: start } = sliceContent(former, shownBefore(former, from), 0, count.longest);
  const shown = start + place - formerPlace(former, count, rawIndexOf(former, start));
  // The text of then was cut from this one at characters that are not blank, so it is in it.
  const index = model.rawText.indexOf(former.rawText) + rawIndexOf(former, shown);
  return shownBefore(model, index);
}
