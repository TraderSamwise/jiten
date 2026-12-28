import { escapeHtmlText, htmlToText } from "./html-text";

/**
 * Convert halfwidth punctuation to fullwidth equivalents for proper
 * upright display in vertical (vertical-rl) typesetting.
 */
function toFullwidthPunctuation(text: string): string {
  return text
    .replace(/\?/g, "？")
    .replace(/!/g, "！")
    .replace(/~/g, "〜")
    .replace(
      /([^<]*?)(<[^>]*>|$)/g,
      (_, textPart, tag) =>
        textPart.replace(/[0-9]/g, (ch: string) => String.fromCharCode(ch.charCodeAt(0) + 0xfee0)) +
        (tag ?? ""),
    );
}

const RULE = "-------------------------------------------------------";

/**
 * Strip Aozora bibliographic header and footer. Other text can have such lines
 * too, as a break between scenes or in what it says, so both are looked into.
 */
export function stripAozoraBoilerplate(rawText: string): string {
  let text = rawText;
  const headerSep = text.indexOf(RULE);
  const secondSep = headerSep < 0 ? -1 : text.indexOf(RULE, headerSep + 1);
  if (secondSep !== -1 && /記号について|：ルビ/.test(text.slice(headerSep, secondSep))) {
    text = text.slice(secondSep + RULE.length);
  }
  const footerSep = [...text.matchAll(/^[ \u3000]*底本：/gm)].pop()?.index;
  if (footerSep !== undefined) {
    const footer = text.slice(footerSep).trimEnd();
    const isOneParagraph = !/\n\s*\n/.test(footer);
    if (isOneParagraph || /青空文庫|(?:入力|校正)：/.test(footer)) text = text.slice(0, footerSep);
  }
  return text.trim();
}

/**
 * The text of a book as Aozora Bunko publishes it, which is XHTML even when it
 * has no ruby. A gaiji is a picture there; ※ is how Aozora's own text marks one.
 */
export function aozoraXhtmlToText(xhtml: string): string {
  return htmlToText(xhtml.replace(/<img\b[^>]*\bclass="gaiji"[^>]*>/gi, "※"));
}

/** A bar marks where a word with a reading starts only if no other bar is between them. */
export const BAR_WITH_READING = /[｜|]([^｜|《]+)《([^》]+)》/;
const BARS_WITH_READING = new RegExp(BAR_WITH_READING, "g");

/**
 * What a reading with no ｜ belongs to: a run of kanji, where ※ is one that the
 * note after it describes. Not kana, Latin letters or 〇: outside Aozora, 《》 after
 * those are brackets around a name, and ruby would hide it when furigana is off.
 */
const WORD_WITH_READING =
  /((?:[々〆ヶ\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff\u{20000}-\u{3ffff}]|※［＃[^］]*］)+)《([^》]+)》/gu;

/**
 * Puts dots on the word before each emphasis note, which only repeats it. Runs
 * before ruby goes in, so that dropping a note cannot drop half of a ruby tag.
 */
function emphasise(html: string): string {
  let out = "";
  let end = 0;
  for (const note of html.matchAll(/［＃「([^」]+)」に傍点］/g)) {
    out += html.slice(end, note.index);
    end = note.index + note[0].length;
    const word = note[1];
    if (out.endsWith(word) && !/[｜|《》]/.test(word))
      out = `${out.slice(0, -word.length)}<em class="bouten">${word}</em>`;
  }
  return out + html.slice(end);
}

/**
 * Converts Aozora Bunko markup to HTML with ruby annotations.
 * Also handles plain text gracefully.
 */
export function parseAozoraToHtml(rawText: string, { strip = true } = {}): string {
  const text = strip ? stripAozoraBoilerplate(rawText) : rawText;

  const lines = text.split(/\r?\n/);
  const htmlParts: string[] = [];

  for (const line of lines) {
    if (line.trim() === "") continue;

    if (line.includes("［＃改ページ］") || line.includes("[#改ページ]")) {
      htmlParts.push('<div class="page-break"></div>');
      continue;
    }

    // Before any markup of ours goes in: the notation uses none of these characters.
    let processed = emphasise(escapeHtmlText(line));

    processed = processed.replace(BARS_WITH_READING, "<ruby>$1<rt>$2</rt></ruby>");
    processed = processed.replace(WORD_WITH_READING, "<ruby>$1<rt>$2</rt></ruby>");
    processed = processed.replace(
      /［＃(\d+)字下げ］/g,
      (_match, n) => `<span style="margin-inline-start: ${n}em">`,
    );
    processed = processed.replace(/［＃字下げ終わり］/g, "</span>");
    processed = processed.replace(/［＃[^］]*見出し］/g, "");
    processed = processed.replace(/［＃[^］]*］/g, "");

    htmlParts.push(`<p>${toFullwidthPunctuation(processed)}</p>`);
  }

  return htmlParts.join("");
}

/**
 * Simple wrapper for plain text (no Aozora markup).
 * Wraps each non-empty line in a <p> tag.
 */
export function plainTextToHtml(text: string): string {
  return text
    .split(/\r?\n/)
    .filter((line) => line.trim() !== "")
    .map((line) => `<p>${toFullwidthPunctuation(escapeHtmlText(line))}</p>`)
    .join("");
}

/**
 * Detect if text has Aozora markup.
 */
export function hasAozoraMarkup(text: string): boolean {
  return /《[^》]+》/.test(text) || /［＃/.test(text);
}
