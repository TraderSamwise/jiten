import { aozoraXhtmlToText, hasAozoraMarkup, stripAozoraBoilerplate } from "./aozora-parser";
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

/**
 * Count visible characters in raw Aozora markup text.
 * Skips 《...》 (ruby readings), ｜ (group marker), and ［＃...］ (formatting directives).
 * Produces the same counts as visibleTextLength(parseAozoraToHtml(line)).
 */
export function visibleAozoraTextLength(text: string): number {
  let count = 0;
  let i = 0;

  while (i < text.length) {
    const ch = text[i];

    // Skip ruby reading: 《...》
    if (ch === "《") {
      const close = text.indexOf("》", i + 1);
      i = close >= 0 ? close + 1 : i + 1;
      continue;
    }

    // Skip group marker: ｜ or |
    if (ch === "｜" || ch === "|") {
      // Only skip if followed by text + 《》 (actual ruby delimiter usage)
      const rubyStart = text.indexOf("《", i + 1);
      if (rubyStart !== -1) {
        i++;
        continue;
      }
    }

    // Skip formatting directive: ［＃...］
    if (ch === "［" && i + 1 < text.length && text[i + 1] === "＃") {
      const close = text.indexOf("］", i + 2);
      i = close >= 0 ? close + 1 : i + 1;
      continue;
    }

    count++;
    i++;
  }

  return count;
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

        const ch = line[j];

        // Skip ruby reading: 《...》
        if (ch === "《") {
          const close = line.indexOf("》", j + 1);
          j = close >= 0 ? close + 1 : j + 1;
          continue;
        }

        // Skip group marker: ｜ or |
        if (ch === "｜" || ch === "|") {
          const rubyStart = line.indexOf("《", j + 1);
          if (rubyStart !== -1) {
            j++;
            continue;
          }
        }

        // Skip formatting directive: ［＃...］
        if (ch === "［" && j + 1 < line.length && line[j + 1] === "＃") {
          const close = line.indexOf("］", j + 2);
          j = close >= 0 ? close + 1 : j + 1;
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
const NOTES_ON_WORD_BEFORE = /^(?:［＃「[^］]*］|(?:［＃[^］]*］|[｜|])*《[^》]*》)+/;

/**
 * The part of a line that a cut at `at` would break: a ruby group, or a line of
 * which one side would be blank, since a blank line is left out of the page.
 */
function brokenByCut(line: string, at: number, format: BookFormat): [number, number] | null {
  let from = at;
  let to = at;
  if (format === "aozora") {
    const head = line.slice(0, at);
    const base = head.lastIndexOf("《") + 1;
    const bar = head.slice(base).search(/[｜|]/);
    const open = line.indexOf("《", at);
    const close = line.indexOf("》", open + 1);
    if (bar >= 0 && open >= 0 && close >= 0) [from, to] = [base + bar, close + 1];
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
    else if (format === "aozora") index += NOTES_ON_WORD_BEFORE.exec(rest)?.[0].length ?? 0;
  }
  const broken = brokenByCut(line, index - lineStart, format);
  if (!broken) return { index, place };

  const [from, to] = broken;
  const after = place + count(line.slice(index - lineStart, to));
  const moved = edge === "end" ? after : after - count(line.slice(from, to));
  // Looked up again, so that a place is cut at one index however it was reached.
  if (edge === "end" ? moved > place : moved < place) return cutAt(model, moved, edge);
  return { index: lineStart + (edge === "end" ? to : from), place };
}

/**
 * The `charBudget` characters of the book from `startVisibleChar`, and what is
 * around them where a cut would lose or add characters on the page. `charOffset`
 * and `endChar` are where the slice starts and ends.
 */
export function sliceContent(
  model: TextModel,
  startVisibleChar: number,
  charBudget: number,
): { text: string; charOffset: number; endChar: number } {
  const start = cutAt(model, startVisibleChar, "start");
  const end = cutAt(model, startVisibleChar + charBudget, "end");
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
