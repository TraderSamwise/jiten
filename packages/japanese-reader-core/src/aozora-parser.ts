import { readLine, textOf, type Piece, type TextFormat } from "./book-notation";
import { describedCharacter } from "./gaiji";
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

/** Each gaiji, which is a picture in Aozora's XHTML, by the note that Aozora's text has on it. */
function replaceGaiji(xhtml: string, character: (note: string) => string): string {
  return xhtml.replace(/<img\b[^>]*\bclass="gaiji"[^>]*>/gi, (img) => {
    const described = /\balt="※[(（]([^"]*)[)）]"/i.exec(img)?.[1];
    return character(described ? `［＃${described}］` : "");
  });
}

/**
 * The text of a book as Aozora Bunko publishes it, which is XHTML even when it
 * has no ruby, in the notation of Aozora's own text, or with no more than ※ for a gaiji.
 */
export function aozoraXhtmlToText(xhtml: string, { gaijiNotes = true } = {}): string {
  return htmlToText(replaceGaiji(xhtml, (note) => (gaijiNotes ? `※${note}` : "※")));
}

const LINE_BREAKS = /<br\b[^>]*>/gi;
const NO_SPAN = "(?:(?!</?span)[\\s\\S])*";
/** A note can quote a word that has a note of its own. */
const NOTE_TAG = `<span class="notes">${NO_SPAN}(?:<span[^>]*>${NO_SPAN}</span\\s*>${NO_SPAN})*</span\\s*>`;
/** What the editors of a book with ruby of its own noted in it. */
export const NOTE_TAGS = new RegExp(NOTE_TAG, "gi");
/** The notes on a ※ in a word with a reading come after all of the word. */
const WITH_NOTES = new RegExp(
  `(<ruby\\b(?:(?!</?ruby\\b)[\\s\\S])*</ruby\\s*>|※)((?:${NOTE_TAG})+)`,
  "gi",
);

/** Room for so many characters, but for at most half a line: on a small phone some leave too little. */
function indentOf(characters: string): string {
  return `min(${characters}em, 50%)`;
}

const BLOCK_TAGS = /<div class="(?:jisage_|chitsuki_|jizume_|burasage)[^>]*>/gi;

/**
 * Aozora's blocks have their sizes for lines that run across. Here lines run down, and the space
 * would be blank lines beside the block, of a width that is not whole lines, so pages cut text.
 */
function turnBlocks(html: string): string {
  return html.replace(BLOCK_TAGS, (tag) =>
    tag
      .replace(/\bmargin-left: *([\d.]+)em/i, (_, n) => `margin-inline-start: ${indentOf(n)}`)
      .replace(/\bmargin-right: *([\d.]+)em/i, (_, n) => `margin-inline-end: ${indentOf(n)}`)
      .replace(/\btext-indent: *-([\d.]+)em/i, "text-indent: max(-$1em, -50%)")
      // This comes on top of the indent of the block, and the two must leave room.
      .replace(/\btext-indent: *([\d.]+)em/i, "text-indent: min($1em, 25%)")
      .replace(/\btext-align: *right/i, "text-align: end")
      .replace(/\bwidth:/i, "max-inline-size:"),
  );
}

/** Every kind of emphasis dot, all shown as the one. Before 2010 they were `strong`, in capitals. */
const DOTS =
  /(<(?:em|strong) class=")(?:(?:white_)?sesame_dot|(?:black|white)_(?:circle|up-pointing_triangle)|bullseye|fisheye|saltire)(?:_after)?"/gi;

/**
 * The markup of an Aozora book as the page shows it: with its blocks along the lines, a character
 * for each gaiji, and without the editors' notes and the other pictures, which a download lacks.
 */
export function showAozoraMarkup(html: string): string {
  const shown = replaceGaiji(html, describedCharacter)
    .replace(WITH_NOTES, (_match, word: string, notes: string) => {
      // One that tells of a mistake can name a character too, which is not the one here.
      const described = notes.match(NOTE_TAGS)!.filter((note) => !/底本|ママ/.test(note));
      return word.replace(/※/g, () => describedCharacter(described.shift() ?? ""));
    })
    .replace(NOTE_TAGS, "")
    .replace(/<img\b[^>]*>/gi, "");
  return endWithText(turnBlocks(shown).replace(DOTS, '$1bouten"'));
}

/**
 * A download ends in blank lines, which would be a page to turn to after the book is read.
 * Only their tags go: the line breaks in the text are counted in every place saved so far.
 */
function endWithText(html: string): string {
  const end = html.replace(LINE_BREAKS, (tag) => " ".repeat(tag.length)).trimEnd().length;
  const text = html.slice(0, end);
  // A rule is thinner than what is counted as a page, so it needs a line after it to be on one.
  const [afterRule, ...before] = text.split(/<hr\b[^>]*>/i).reverse();
  if (before.length > 0 && !afterRule.replace(/<[^>]*>/g, "").trim()) return html;
  return text + html.slice(end).replace(LINE_BREAKS, "");
}

/** The markup for a note, after `html`, the part of the paragraph before it, which ends in `text`. */
function withNote(html: string, note: string, text: string): string {
  // The dots go on the word before the note, which only repeats it.
  const quoted = /^［＃「(.+)」に傍点］$/.exec(note)?.[1] ?? "";
  const word = textOf(readLine(quoted, "aozora"));
  if (word && text.endsWith(word)) {
    const plain = escapeHtmlText(word);
    return `${html.slice(0, -plain.length)}<em class="bouten">${plain}</em>`;
  }
  const indent = /^［＃([\d０-９]+)字下げ］$/.exec(note)?.[1].normalize("NFKC");
  if (indent) {
    // All lines of the paragraph, but a note inside a line is not to break it.
    const lines = html === "" ? "display: block; " : "";
    return `${html}<span style="${lines}margin-inline-start: ${indentOf(indent)}">`;
  }
  return note === "［＃字下げ終わり］" ? `${html}</span>` : html;
}

function piecesToHtml(pieces: Piece[]): string {
  let html = "";
  /** What `html` ends in, up to where any markup is. */
  let plain = "";
  for (const { text, word, reading, note } of pieces) {
    if (note) html = withNote(html, note, plain);
    else if (word) html += `<ruby>${piecesToHtml(word)}<rt>${escapeHtmlText(reading!)}</rt></ruby>`;
    else html += escapeHtmlText(text);
    plain = note || word ? "" : plain + text;
  }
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
