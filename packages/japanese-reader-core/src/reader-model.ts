import {
  aozoraXhtmlToText,
  BAR_WITH_READING,
  hasAozoraMarkup,
  stripAozoraBoilerplate,
} from "./aozora-parser";
import { keepBookMarkup } from "./html-text";

export type BookFormat = "aozora" | "plain" | "html";

export interface TextModel {
  rawText: string;
  totalChars: number;
  format: BookFormat;
}

/**
 * Count visible characters in an HTML string.
 * Skips tags and <rt> content. Treats HTML entities as single characters.
 */
export function visibleTextLength(html: string): number {
  let count = 0;
  let inTag = false;
  let rtDepth = 0;
  let i = 0;

  while (i < html.length) {
    const ch = html[i];

    if (ch === "<") {
      if (html.startsWith("<rt>", i) || html.startsWith("<rt ", i)) {
        rtDepth++;
        const close = html.indexOf(">", i);
        i = close >= 0 ? close + 1 : i + 1;
        continue;
      }
      if (html.startsWith("</rt>", i)) {
        rtDepth = Math.max(0, rtDepth - 1);
        i += 5;
        continue;
      }
      inTag = true;
      i++;
      continue;
    }

    if (ch === ">") {
      inTag = false;
      i++;
      continue;
    }

    if (!inTag && rtDepth === 0) {
      if (ch === "&") {
        const semi = html.indexOf(";", i);
        if (semi >= 0 && semi - i <= 8) {
          count++;
          i = semi + 1;
          continue;
        }
      }
      count++;
    }

    i++;
  }

  return count;
}

const BAR_WITH_READING_HERE = new RegExp(BAR_WITH_READING, "y");

/**
 * Where the notation that starts at `i` in a line of Aozora text ends, or `i` if
 * the character there is on the page: 《...》 (a reading), ［＃...］ (a note), and
 * the bar before a word with a reading. Any other bar is part of the text.
 */
function skipAozoraNotation(line: string, i: number): number {
  const ch = line[i];
  if (ch === "《" || (ch === "［" && line[i + 1] === "＃")) {
    const close = line.indexOf(ch === "《" ? "》" : "］", i + 1);
    return close >= 0 ? close + 1 : i + 1;
  }
  if (ch === "｜" || ch === "|") {
    BAR_WITH_READING_HERE.lastIndex = i;
    if (BAR_WITH_READING_HERE.test(line)) return i + 1;
  }
  return i;
}

/** Count the characters of a line of raw Aozora markup that are on the page. */
export function visibleAozoraTextLength(line: string): number {
  let count = 0;
  let i = 0;

  while (i < line.length) {
    const next = skipAozoraNotation(line, i);
    if (next === i) count++;
    i = Math.max(next, i + 1);
  }

  return count;
}

/**
 * Until JTN-72 a bar on the page was not counted if a 《 followed in its line. How many
 * such bars are before the slice that a version of then began at `start`, in its own
 * count. It began one that would cut a word, or such a bar from its reading, before them,
 * and one that would begin in the blank end of a line, where the line does.
 */
export function barsNotCounted(model: TextModel, start = Infinity): number {
  if (model.format !== "aozora" || start <= 0) return 0;
  let counted = 0;
  let missed = 0;
  for (const line of model.rawText.split("\n")) {
    if (line.trim() === "") continue;
    const lastReading = line.lastIndexOf("《");
    const blankEnd = line.trimEnd().length;
    const missedBefore = missed;
    let sinceReading = 0;
    let lastCounted = 0;
    for (let i = 0; i < line.length; ) {
      if (i === blankEnd && start >= counted && start < counted + line.length - i) {
        // Any other note there is, for a place right before it, not blank.
        const between = line.slice(lastCounted, i);
        const notes = between.slice(afterNotes(between, 0));
        if (start > counted || notes === "") return missedBefore;
      }
      if (line[i] === "《") {
        if (counted > start) return missed;
        missed += sinceReading;
        sinceReading = 0;
      }
      const next = skipAozoraNotation(line, i);
      if (next === i) {
        if ((line[i] === "｜" || line[i] === "|") && i < lastReading) sinceReading++;
        else {
          counted++;
          lastCounted = i + 1;
        }
      }
      i = Math.max(next, i + 1);
    }
    if (counted > start) return missed;
    missed += sinceReading;
  }
  return missed;
}

/**
 * Parse book content into a TextModel with total visible char count.
 *
 * For "aozora" and "plain" formats: splits by newline, filters blanks,
 * counts with format-appropriate counter.
 *
 * For "html" format: counts with visibleTextLength.
 */
export function parseBookContent(text: string, format: BookFormat = "html"): TextModel {
  let totalChars = 0;
  let rawText = text;

  if (format === "aozora" || format === "plain") {
    const counter = format === "aozora" ? visibleAozoraTextLength : (s: string) => s.length;
    // Slicing takes a line break for one character, so it has to be one.
    rawText = text.replace(/\r+\n/g, "\n");
    const lines = rawText.split("\n");
    for (const line of lines) {
      if (line.trim() === "") continue;
      const len = counter(line);
      if (len > 0) totalChars += len;
    }
  } else {
    totalChars = visibleTextLength(text);
  }

  return { rawText, totalChars, format };
}

export const RUBY_TAG = /<ruby[\s>]/;

/**
 * Such a book is shown with the ruby it came with, and no dictionary is asked.
 * Only an Aozora download is markup; from anywhere else, a tag is something the text says.
 */
export function shipsOwnRuby(source: string, rawContent: string): boolean {
  return source === "aozora" && RUBY_TAG.test(rawContent);
}

/** The text of a book as it is stored, in the form its places are counted in. */
export function parseStoredBook(source: string, rawContent: string): TextModel {
  // Aozora's own ruby goes to the page whole, which counts all but the readings,
  // and a line break as one character however it is written.
  if (shipsOwnRuby(source, rawContent))
    return parseBookContent(keepBookMarkup(rawContent).replace(/\r\n?/g, "\n"), "html");
  const text = source === "aozora" ? aozoraXhtmlToText(rawContent) : rawContent;
  return hasAozoraMarkup(text)
    ? parseBookContent(stripAozoraBoilerplate(text), "aozora")
    : parseBookContent(text, "plain");
}

/**
 * Walk raw text with format-specific skip rules to find the raw byte position
 * of the Nth visible character.
 */
function visibleCharToRawIndex(
  text: string,
  format: BookFormat,
  targetVisibleChar: number,
): number {
  if (targetVisibleChar <= 0) return 0;

  let visibleCount = 0;
  let i = 0;

  if (format === "aozora") {
    // Walk lines, skipping blank lines and newlines (they aren't visible chars)
    const lines = text.split("\n");
    let rawPos = 0;

    for (const line of lines) {
      if (line.trim() === "") {
        rawPos += line.length + 1; // +1 for \n
        continue;
      }

      let j = 0;
      while (j < line.length) {
        if (visibleCount >= targetVisibleChar) {
          return rawPos + j;
        }

        const next = skipAozoraNotation(line, j);
        if (next > j) {
          j = next;
          continue;
        }

        visibleCount++;
        j++;
      }

      rawPos += line.length + 1; // +1 for \n
    }

    return text.length;
  }

  if (format === "plain") {
    const lines = text.split("\n");
    let rawPos = 0;

    for (const line of lines) {
      if (line.trim() === "") {
        rawPos += line.length + 1;
        continue;
      }

      for (let j = 0; j < line.length; j++) {
        if (visibleCount >= targetVisibleChar) {
          return rawPos + j;
        }
        visibleCount++;
      }

      rawPos += line.length + 1;
    }

    return text.length;
  }

  // HTML format: skip tags and <rt> content
  let inTag = false;
  let rtDepth = 0;

  while (i < text.length) {
    if (visibleCount >= targetVisibleChar) return i;

    const ch = text[i];

    if (ch === "<") {
      if (text.startsWith("<rt>", i) || text.startsWith("<rt ", i)) {
        rtDepth++;
        const close = text.indexOf(">", i);
        i = close >= 0 ? close + 1 : i + 1;
        continue;
      }
      if (text.startsWith("</rt>", i)) {
        rtDepth = Math.max(0, rtDepth - 1);
        i += 5;
        continue;
      }
      inTag = true;
      i++;
      continue;
    }

    if (ch === ">") {
      inTag = false;
      i++;
      continue;
    }

    if (!inTag && rtDepth === 0) {
      if (ch === "&") {
        const semi = text.indexOf(";", i);
        if (semi >= 0 && semi - i <= 8) {
          visibleCount++;
          i = semi + 1;
          continue;
        }
      }
      visibleCount++;
    }

    i++;
  }

  return text.length;
}

/**
 * What is said of the word before: its reading, with what may stand between them,
 * and any note that quotes it. None of it is counted.
 */
const NOTES_ON_WORD_BEFORE = /(?:［＃「[^］]*］|(?:［＃[^］]*］)*《[^》]*》)+/y;

/** Where what is said of the word before `at` ends. A copy of the line's rest would be slow. */
function afterNotes(line: string, at: number): number {
  NOTES_ON_WORD_BEFORE.lastIndex = at;
  return NOTES_ON_WORD_BEFORE.test(line) ? NOTES_ON_WORD_BEFORE.lastIndex : at;
}

/** A longer paragraph is loaded in parts, of whole sentences if none is longer still. */
const LONGEST_WHOLE = 1000;

/** Where a sentence may end, with the brackets that close there. Or notation, to pass over. */
const STOPS = /[｜|][^｜|《]+《[^》]+》|《[^》]*》?|［＃[^］]*］?|[。！？!?」』）)】〉”〟]+/g;

/** 「行くよ。」と云った。 has one sentence, and 「行くよ」「待て」 has two. */
function endsSentence(stop: string, next: string | undefined): boolean {
  if (/^[｜|《［]/.test(stop)) return false;
  return /[。！？!?]$/.test(stop) || (/[」』]$/.test(stop) && (next === "「" || next === "『"));
}

/**
 * The paragraph or else the sentence that a cut at `at` would break. The page gives each
 * side a line of its own, and looks up readings and words in each on its own.
 */
function textBrokenByCut(
  line: string,
  at: number,
  count: (text: string) => number,
  longest: number,
): [number, number] | null {
  if (at <= 0 || at >= line.length) return null;
  if (count(line) <= longest) return [0, line.length];
  let from = 0;
  let to = line.length;
  for (const { 0: stop, index } of line.matchAll(STOPS)) {
    if (!endsSentence(stop, line[index + stop.length])) continue;
    const end = afterNotes(line, index + stop.length);
    if (end >= at) {
      to = end;
      break;
    }
    from = end;
  }
  return at < to && count(line.slice(from, to)) <= longest ? [from, to] : null;
}

/**
 * The part of a line that a cut at `at` would break: a ruby group, or a line of
 * which one side would be blank, since a blank line is left out of the page.
 */
function brokenByCut(line: string, at: number, format: BookFormat): [number, number] | null {
  let from = at;
  let to = at;
  if (format === "aozora") {
    const bar = Math.max(line.lastIndexOf("｜", at - 1), line.lastIndexOf("|", at - 1));
    BAR_WITH_READING_HERE.lastIndex = Math.max(bar, 0);
    const group = at > 0 ? BAR_WITH_READING_HERE.exec(line)?.[0] : undefined;
    if (group && at < bar + group.length) [from, to] = [bar, bar + group.length];
  }
  const isBlank = (part: string) => part !== "" && part.trim() === "";
  if (isBlank(line.slice(0, from)) || isBlank(line.slice(from))) return [0, line.length];
  return from < to ? [from, to] : null;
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
): { index: number; place: number } {
  const { rawText, format, totalChars } = model;
  if (place <= 0) return { index: 0, place: 0 };
  if (place >= totalChars) return { index: rawText.length, place: totalChars };

  let index = visibleCharToRawIndex(rawText, format, place);
  if (format === "html") return { index, place };

  const lineStart = rawText.lastIndexOf("\n", index - 1) + 1;
  const lineEnd = rawText.indexOf("\n", index);
  const line = rawText.slice(lineStart, lineEnd < 0 ? rawText.length : lineEnd);
  const count = format === "aozora" ? visibleAozoraTextLength : (text: string) => text.length;
  // What is not counted stays with the text before it, so the place is the same:
  // the notation that ends a line, and what is said of a word.
  if (index > lineStart) {
    const rest = line.slice(index - lineStart);
    if (count(rest) === 0) index += rest.length;
    else if (format === "aozora") index = lineStart + afterNotes(line, index - lineStart);
  }
  const broken =
    brokenByCut(line, index - lineStart, format) ??
    textBrokenByCut(line, index - lineStart, count, longest);
  if (!broken) return { index, place };

  const [from, to] = broken;
  const after = place + count(line.slice(index - lineStart, to));
  const moved = edge === "end" ? after : after - count(line.slice(from, to));
  // Looked up again, so that a place is cut at one index however it was reached.
  if (edge === "end" ? moved > place : moved < place) return cutAt(model, moved, edge, longest);
  return { index: lineStart + (edge === "end" ? to : from), place };
}

/**
 * The `charBudget` characters of the book from `startVisibleChar`, and what is
 * around them where a cut would lose or add characters on the page, or break a
 * paragraph of up to `longest`. `charOffset` and `endChar` are where the slice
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
    text: model.rawText.slice(start.index, end.index),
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
