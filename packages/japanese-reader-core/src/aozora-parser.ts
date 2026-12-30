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

/** Every kind of emphasis dot, which are all shown as the one. In capitals before 2010. */
const DOT_NAMES =
  "(?:(?:white_)?sesame_dot|(?:black|white)_(?:circle|up-pointing_triangle)|bullseye|fisheye|saltire)(?:_after)?";

/** What Aozora's text would say of words with this class, or nothing if we do not show it. */
function emphasisNote(className: string): string {
  if (new RegExp(`^${DOT_NAMES}$`, "i").test(className)) return "に傍点";
  if (/^underline_/i.test(className)) return "に傍線";
  return /^overline_/i.test(className) ? "の左に傍線" : "";
}

const EMPHASIS =
  /<(em|strong) class="([^"<>]*)"[^<>]*>((?:(?!<\/?(?:em|strong)\b)[\s\S])*)<\/\1>/gi;

/** What is on each line, and what is between them. */
const LINES = /(<br\b[^>]*>|\n)/i;

function noteEmphasis(xhtml: string): string {
  return xhtml.replace(EMPHASIS, (tags, _tag, className: string, words: string) => {
    const kind = emphasisNote(className);
    if (!kind) return tags;
    const noteLine = (line: string) => {
      const word = line.trim();
      const note = `［＃「${word}」${kind}］`;
      // With brackets of its own in it, a word can end its note too early.
      const [read, ...others] = readLine(aozoraXhtmlToText(note), "aozora");
      if (!read?.note || others.length > 0 || aozoraXhtmlToText(word).trim() === "") return line;
      return line.replace(word, () => word + note);
    };
    return words.split(LINES).map(noteLine).join("");
  });
}

function blockNote(attributes: string): string {
  const [, name, size] = /\bclass="(jisage|chitsuki)_(\d+)"/i.exec(attributes) ?? [];
  if (!name) return "";
  if (/jisage/i.test(name)) return `［＃${size}字下げ］`;
  return Number(size) === 0 ? "［＃地付き］" : `［＃地から${size}字上げ］`;
}

/** How many blocks in each other a line has the notes of. Books have three, and some never close. */
const DEEPEST = 4;

/** Blanks and tags before the first character of a line. A gaiji is a picture, and is one. */
const LEAD = /^(?:\s|&nbsp;|<(?!img\b)[^<>]*>)*/i;

/** Each line of a block has the notes, so that the text can be cut between any two of them. */
function noteBlocks(xhtml: string): string {
  /** For each open block, the notes that a line in it has. */
  const open: string[][] = [];
  const notes = () => open[open.length - 1] ?? [];
  const follow = (html: string) =>
    html.replace(/<(\/?)div\b([^<>]*)>/gi, (_tag, closes: string, attributes: string) => {
      if (closes) open.pop();
      const note = closes ? "" : blockNote(attributes);
      if (!closes) open.push(note ? [...notes(), note].slice(-DEEPEST) : notes());
      return note;
    });
  const noteLine = (line: string) => {
    // One with only a picture that is not shown is blank too.
    const isBlank = aozoraXhtmlToText(line).trim() === "";
    const lead = isBlank ? line : LEAD.exec(line)![0];
    follow(lead);
    if (isBlank) return line;
    return lead + notes().join("") + follow(line.slice(lead.length));
  };
  return xhtml.split(LINES).map(noteLine).join("");
}

/** A download with what we show of its layout also in the notes that Aozora's own text has for it. */
export function noteFormatting(xhtml: string): string {
  return noteBlocks(noteEmphasis(xhtml.replace(/<[^<>]*>/g, (tag) => tag.replace(/\n/g, " "))));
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

const DOTS = new RegExp(`(<(?:em|strong) class=")${DOT_NAMES}"`, "gi");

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

const EMPHASIS_NOTE =
  /^［＃「(.+)」(の左)?に(?:((?:白ゴマ|白?丸|[黒白]三角|二重丸|蛇の目|ばつ)?傍点)|(?:二重)?傍線|鎖線|破線|波線)］$/;

/**
 * The markup for a note, after `html`, the part of the paragraph before it, which ends in `text`
 * and is only space if the note `isFirst`.
 */
function withNote(html: string, note: string, text: string, isFirst: boolean): string {
  // The dots or the line go on the word before the note, which only repeats it.
  const [, quoted = "", left, dots] = EMPHASIS_NOTE.exec(note) ?? [];
  const word = textOf(readLine(quoted, "aozora"));
  if (word && text.endsWith(word)) {
    const plain = escapeHtmlText(word);
    const name = dots ? "bouten" : left ? "overline_solid" : "underline_solid";
    return `${html.slice(0, -plain.length)}<em class="${name}">${plain}</em>`;
  }
  // What is first on its line takes all of it, with the space it begins with.
  const before = isFirst ? html.trimEnd() : html;
  const open = (style: string) => `${before}<span style="${style}">${html.slice(before.length)}`;
  const indent = /^［＃([\d０-９]+)字下げ］$/.exec(note)?.[1].normalize("NFKC");
  if (indent)
    return open(`${isFirst ? "display: block; " : ""}margin-inline-start: ${indentOf(indent)}`);
  const [atEnd, raised = "0"] = /^［＃地(?:付き|から([\d０-９]+)字上げ)］$/.exec(note) ?? [];
  if (atEnd) {
    // After other text it is on a line of its own, as in the markup that Aozora makes of it.
    const room = indentOf(raised.normalize("NFKC"));
    return open(`display: block; text-align: end; margin-inline-end: ${room}`);
  }
  return note === "［＃字下げ終わり］" ? `${html}</span>` : html;
}

function piecesToHtml(pieces: Piece[]): string {
  let html = "";
  /** What `html` ends in, up to where any markup is. */
  let plain = "";
  let isFirst = true;
  for (const { text, word, reading, note } of pieces) {
    if (note) html = withNote(html, note, plain, isFirst);
    else if (word) html += `<ruby>${piecesToHtml(word)}<rt>${escapeHtmlText(reading!)}</rt></ruby>`;
    else html += escapeHtmlText(text);
    plain = note || word ? "" : plain + text;
    if (text.trim() !== "") isFirst = false;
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
