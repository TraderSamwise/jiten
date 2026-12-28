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
 * The part of a line that a cut at `at` would break: a ruby group, or a line of
 * which one side would be blank, since a blank line is left out of the page.
 */
function brokenByCut(line: string, at: number, format: BookFormat): [number, number] | null {
  let from = at;
  let to = at;
  if (format === "aozora") {
    const bar = Math.max(line.slice(0, at).lastIndexOf("｜"), line.slice(0, at).lastIndexOf("|"));
    const open = line.indexOf("《", bar + 1);
    const close = line.indexOf("》", open + 1);
    if (bar >= 0 && open >= at && close >= 0) [from, to] = [bar, close + 1];
  }
  const isBlank = (part: string) => part !== "" && part.trim() === "";
  if (isBlank(line.slice(0, from)) || isBlank(line.slice(from))) return [0, line.length];
  return from < to ? [from, to] : null;
}

/**
 * Where to cut the text for a slice to start or end at a place: there, or before
 * what a cut there would break. That is after it if before is not past `floor`.
 */
function cutAt(model: TextModel, place: number, floor = -1): { index: number; place: number } {
  const { rawText, format, totalChars } = model;
  if (place <= 0) return { index: 0, place: 0 };
  if (place >= totalChars) return { index: rawText.length, place: totalChars };

  let index = visibleCharToRawIndex(rawText, format, place);
  if (format === "html") return { index, place };

  const lineStart = rawText.lastIndexOf("\n", index - 1) + 1;
  const lineEnd = rawText.indexOf("\n", index);
  const line = rawText.slice(lineStart, lineEnd < 0 ? rawText.length : lineEnd);
  // A reading stays with the word before it. It is not counted, so the place is the same.
  if (format === "aozora" && rawText[index] === "《") {
    const close = line.indexOf("》", index - lineStart);
    if (close >= 0) index = lineStart + close + 1;
  }
  const broken = brokenByCut(line, index - lineStart, format);
  if (!broken) return { index, place };

  const [from, to] = broken;
  const count = format === "aozora" ? visibleAozoraTextLength : (text: string) => text.length;
  const after = place + count(line.slice(index - lineStart, to));
  const before = after - count(line.slice(from, to));
  // Looked up again, so that a place is cut at one index however it was reached.
  return cutAt(model, before > floor ? before : after, floor);
}

/**
 * About `charBudget` characters of the book from about `startVisibleChar`: the
 * ends move a little where a cut would lose or add characters on the page.
 * `charOffset` and `endChar` are where they are.
 */
export function sliceContent(
  model: TextModel,
  startVisibleChar: number,
  charBudget: number,
): { text: string; charOffset: number; endChar: number } {
  const start = cutAt(model, startVisibleChar);
  const end = cutAt(model, startVisibleChar + charBudget, start.place);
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
