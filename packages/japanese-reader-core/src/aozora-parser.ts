import { readLine, type Piece, type TextFormat } from "./book-notation";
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

/** The markup for a note, after `html`, the part of the paragraph before it. */
function withNote(html: string, note: string, before: Piece | undefined): string {
  // The dots go on the word before the note, which only repeats it.
  const word = /^［＃「([^」]+)」に傍点］$/.exec(note)?.[1];
  if (word && before && !before.reading && before.text.endsWith(word)) {
    const plain = escapeHtmlText(word);
    return `${html.slice(0, -plain.length)}<em class="bouten">${plain}</em>`;
  }
  const indent = /^［＃(\d+)字下げ］$/.exec(note)?.[1];
  if (indent) return `${html}<span style="margin-inline-start: ${indent}em">`;
  return note === "［＃字下げ終わり］" ? `${html}</span>` : html;
}

function piecesToHtml(pieces: Piece[]): string {
  let html = "";
  pieces.forEach(({ text, word, reading, note }, i) => {
    if (note) html = withNote(html, note, pieces[i - 1]);
    else if (word) html += `<ruby>${piecesToHtml(word)}<rt>${escapeHtmlText(reading!)}</rt></ruby>`;
    else html += escapeHtmlText(text);
  });
  return html;
}

/** The page's HTML for text of a book, a paragraph for each line that is not blank. */
export function bookTextToHtml(text: string, format: TextFormat): string {
  const html: string[] = [];
  let paragraph: Piece[] = [];
  const endParagraph = () => {
    if (paragraph.length > 0)
      html.push(`<p>${toFullwidthPunctuation(piecesToHtml(paragraph))}</p>`);
    paragraph = [];
  };

  // The page leaves out a NUL, which would then be counted here and not there.
  for (const line of text.replace(/\0/g, "\ufffd").split(/\r?\n/)) {
    if (line.trim() === "") continue;
    for (const piece of readLine(line, format)) {
      if (piece.note?.slice(2, -1) === "改ページ") {
        endParagraph();
        html.push('<div class="page-break"></div>');
      } else paragraph.push(piece);
    }
    endParagraph();
  }
  return html.join("");
}

/**
 * Converts Aozora Bunko markup to HTML with ruby annotations.
 * Also handles plain text gracefully.
 */
export function parseAozoraToHtml(rawText: string, { strip = true } = {}): string {
  return bookTextToHtml(strip ? stripAozoraBoilerplate(rawText) : rawText, "aozora");
}

/**
 * Simple wrapper for plain text (no Aozora markup).
 * Wraps each non-empty line in a <p> tag.
 */
export function plainTextToHtml(text: string): string {
  return bookTextToHtml(text, "plain");
}

/**
 * Detect if text has Aozora markup.
 */
export function hasAozoraMarkup(text: string): boolean {
  return /《[^》]+》/.test(text) || /［＃/.test(text);
}
