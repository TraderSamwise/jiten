import {
  describedPicture,
  pictureIn,
  readLine,
  textOf,
  type Piece,
  type TextFormat,
} from "./book-notation";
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
 * What an Aozora text has before the legend of its notation, and what after it. Null without a
 * legend: other text can have such lines too, as a break between scenes.
 */
export function splitAtLegend(text: string): { head: string; body: string } | null {
  const start = text.indexOf(RULE);
  const end = start < 0 ? -1 : text.indexOf(RULE, start + 1);
  if (end < 0 || !/記号について|：ルビ/.test(text.slice(start, end))) return null;
  return { head: text.slice(0, start), body: text.slice(end + RULE.length) };
}

/**
 * Strip Aozora bibliographic header and footer. Other text can have lines like
 * those of the footer in what it says, so that is looked into.
 */
export function stripAozoraBoilerplate(rawText: string): string {
  let text = splitAtLegend(rawText)?.body ?? rawText;
  const footerSep = [...text.matchAll(/^[ \u3000]*底本：/gm)].pop()?.index;
  if (footerSep !== undefined) {
    const footer = text.slice(footerSep).trimEnd();
    const isOneParagraph = !/\n\s*\n/.test(footer);
    if (isOneParagraph || /青空文庫|(?:入力|校正)：/.test(footer)) text = text.slice(0, footerSep);
  }
  return text.trim();
}

/** Each gaiji, which is a picture in Aozora's XHTML, by the note that Aozora's text has on it. */
export function replaceGaiji(xhtml: string, character: (note: string) => string): string {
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

/**
 * What the page has where a picture is, as no book here comes with its pictures. The stylesheet
 * draws the words, so they are no text: they count in no place, and no dictionary is asked.
 * `description` is HTML already.
 */
function pictureHtml(description: string): string {
  const words = description ? `picture: ${description}` : "picture";
  return `<span class="picture" role="img" aria-label="${words}" data-words="[${words}]"></span>`;
}

/** Of an `<img>`, as HTML. A gaiji in it is written as in the `alt` of its own picture. */
function altOf(img: string): string {
  const alt = /\balt="([^"]*)"/i.exec(img)?.[1] ?? "";
  const noted = alt.replace(/\s+/g, " ").replace(/※[(（]([^()（）]*)[)）]/g, "※［＃$1］");
  return describedPicture(noted);
}
/** All but the gaiji, which are pictures in a download too. */
const PICTURES = /<img\b(?![^>]*\bclass="gaiji")[^>]*>/gi;
const NOTED_PICTURE = "［＃[^［］]*（picture\\.png）入る］";

/** Each picture of a download also as the note that Aozora's text has for it. */
function notePictures(xhtml: string): string {
  const noteIn = (html: string) =>
    html.replace(PICTURES, (img) => {
      // A bracket of its own could end the note too early.
      const words = altOf(img)
        .replace(/[［］「」（）]/g, " ")
        .trim();
      return `${img}［＃${words || "挿絵"}（picture.png）入る］`;
    });
  return xhtml
    .split(LINES)
    .map((line) => {
      if (line.search(PICTURES) < 0) return line;
      // A line without text is not counted. With a note it is, and so would be its blanks.
      const isBlank = aozoraXhtmlToText(line).trim() === "";
      return noteIn(isBlank ? (line.match(/<[^<>]*>/g) ?? []).join("") : line);
    })
    .join("");
}

/**
 * A book loses the blanks that it begins and ends with. Where a picture comes before or after them,
 * they go here.
 */
export function trimBesidePictures(text: string): string {
  const lines = text.split("\n");
  const shown = lines.map((line) => textOf(readLine(line, "aozora")).trim() !== "");
  const [first, last] = [shown.indexOf(true), shown.lastIndexOf(true)];
  if (first < 0) return text;
  const pictures = `((?:${NOTED_PICTURE})+)`;
  lines[first] = lines[first].trimStart().replace(new RegExp(`^${pictures}\\s+`), "$1");
  lines[last] = lines[last].trimEnd().replace(new RegExp(`\\s+${pictures}$`), "$1");
  return lines.join("\n");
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
  const [, name, size] = /\bclass="(jisage|chitsuki)_(\d{1,3})"/i.exec(attributes) ?? [];
  if (!name) return "";
  if (/jisage/i.test(name)) return `［＃${size}字下げ］`;
  return Number(size) === 0 ? "［＃地付き］" : `［＃地から${size}字上げ］`;
}

/** How many blocks in each other a line has the notes of. Books have three, and some never close. */
const DEEPEST = 4;

/** Blanks and tags before the first character of a line. A gaiji is a picture, and is one. */
const LEAD = /^(?:\s|&nbsp;|<(?!img\b)[^<>]*>)*/i;

/** The blocks that a line can be in, as it is read from the start of a text to its end. */
interface Blocks {
  /** What a line can begin with before its notes: the notes can be before or after its blanks. */
  lead: RegExp;
  /** Whether nothing is shown of a line. It has no notes then, or it would count as one. */
  isBlank: (line: string) => boolean;
  /** Opens and closes what does so in a part of a line, and gives the part as it is to be. */
  follow: (part: string) => string;
  /** The notes of the blocks that are open. */
  notes: () => string[];
}

/** Each line of a block has the notes, so that the text can be cut between any two of them. */
function noteLines(lines: string[], { lead, isBlank, follow, notes }: Blocks): string[] {
  return lines.map((line) => {
    const isEmpty = isBlank(line);
    const start = isEmpty ? line : lead.exec(line)![0];
    follow(start);
    if (isEmpty) return line;
    return start + notes().join("") + follow(line.slice(start.length));
  });
}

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
  const isBlank = (line: string) => aozoraXhtmlToText(line).trim() === "";
  return noteLines(xhtml.split(LINES), { lead: LEAD, isBlank, follow, notes }).join("");
}

const BLOCK_NOTE = /［＃ここ(から|で)([^［］\n]*)］/g;
/** In a book it is two at most. Each line of a block has it, so it is not to be as long as it likes. */
const SIZE = "[\\d０-９]{1,3}字";
const INDENT_OF_BLOCK = new RegExp(
  `^(?:${SIZE}下げ(?:、折り返して${SIZE}下げ)?|改行天付き、折り返して${SIZE}下げ)`,
);
const END_OF_LINE_BLOCK = new RegExp(`^(?:地付き|地から${SIZE}上げ)`);

/** What kind of block a note is on, and the note that a line in one that begins there has. */
function blockOf([, edge, what]: RegExpMatchArray): { kind: string; note: string } {
  if (edge === "で") {
    if (/見出し/.test(what)) return { kind: "heading", note: "" };
    const kind = /字下げ/.test(what) ? "indent" : /地付き|字上げ/.test(what) ? "end" : "";
    return { kind, note: "" };
  }
  if (/^[大中小]見出し$/.test(what)) return { kind: "heading", note: `［＃${what}］` };
  const indent = INDENT_OF_BLOCK.exec(what);
  const [note = ""] = indent ?? END_OF_LINE_BLOCK.exec(what) ?? [];
  return { kind: note && (indent ? "indent" : "end"), note: note && `［＃${note}］` };
}

/**
 * A text in Aozora's notation with the notes on its blocks, ［＃ここから２字下げ］, on each of
 * their lines too. A block ends where the next of its kind begins, and is none if it never ends.
 */
export function noteBlockLines(text: string): string {
  if (!text.includes("［＃ここから")) return text;
  const blocks = [...text.matchAll(BLOCK_NOTE)].map(blockOf);
  for (const kind of ["indent", "end", "heading"]) {
    const last = blocks.filter((block) => block.kind === kind).pop();
    if (last) last.note = "";
  }
  const open = new Map<string, string>();
  let read = 0;
  const follow = (part: string) => {
    for (let n = part.match(BLOCK_NOTE)?.length ?? 0; n > 0; n--) {
      const { kind, note } = blocks[read++];
      if (note) open.set(kind, note);
      else open.delete(kind);
    }
    return part;
  };
  const isBlank = (line: string) => {
    if (open.size === 0 && !line.includes("［＃ここ")) return false;
    const pieces = readLine(line, "aozora");
    return textOf(pieces).trim() === "" && !pieces.some(({ note }) => pictureIn(note) !== null);
  };
  const lead = /^(?:\s*［＃ここ(?:から|で)[^［］\n]*］)*/;
  return noteLines(text.split("\n"), {
    lead,
    isBlank,
    follow,
    notes: () => [...open.values()],
  }).join("\n");
}

/** A download with what we show of its layout and its pictures also in the notes that Aozora's own text has for it. */
export function noteFormatting(xhtml: string, { pictures = true } = {}): string {
  const inLines = xhtml.replace(/<[^<>]*>/g, (tag) => tag.replace(/\n/g, " "));
  const noted = noteEmphasis(inLines);
  return noteBlocks(pictures ? notePictures(noted) : noted);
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
function indentOf(characters: string, scale = 1): string {
  // They are characters of the text, also in a heading, which is `scale` times their size.
  const size = scale === 1 ? characters : (Number(characters) / scale).toFixed(2);
  return `min(${size}em, 50%)`;
}

/** Where the first line of a block begins, from where the others do. The two must leave room. */
function hangingOf(characters: string | number): string {
  return Number(characters) < 0 ? `max(${characters}em, -50%)` : `min(${characters}em, 25%)`;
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
      .replace(/\btext-indent: *(-?[\d.]+)em/i, (_, n) => `text-indent: ${hangingOf(n)}`)
      .replace(/\btext-align: *right/i, "text-align: end")
      .replace(/\bwidth:/i, "max-inline-size:"),
  );
}

const DOTS = new RegExp(`(<(?:em|strong) class=")${DOT_NAMES}"`, "gi");

/**
 * The markup of an Aozora book as the page shows it: with its blocks along the lines, a character
 * for each gaiji, words for each other picture, which a download lacks, and without the editors' notes.
 */
export function showAozoraMarkup(html: string): string {
  const shown = replaceGaiji(html, describedCharacter)
    .replace(WITH_NOTES, (_match, word: string, notes: string) => {
      // One that tells of a mistake can name a character too, which is not the one here.
      const described = notes.match(NOTE_TAGS)!.filter((note) => !/底本|ママ/.test(note));
      return word.replace(/※/g, () => describedCharacter(described.shift() ?? ""));
    })
    .replace(NOTE_TAGS, "")
    .replace(PICTURES, (img) => pictureHtml(altOf(img)));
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

/** After normalizing, which makes the digits and the brackets ASCII. */
const HANGING_NOTE = /^\[#(?:(\d+)字下げ|改行天付き)、折り返して(\d+)字下げ\]$/;

/**
 * The markup for a note, after `html`, the part of the paragraph before it, which ends in `text`
 * and is only space if the note `isFirst`.
 */
function withNote(
  html: string,
  note: string,
  text: string,
  isFirst: boolean,
  scale: number,
): string {
  const picture = pictureIn(note);
  if (picture !== null) return html + pictureHtml(escapeHtmlText(picture).replace(/"/g, "&quot;"));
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
    return open(
      `${isFirst ? "display: block; " : ""}margin-inline-start: ${indentOf(indent, scale)}`,
    );
  const [, first = "0", others] = HANGING_NOTE.exec(note.normalize("NFKC")) ?? [];
  if (others && isFirst) {
    const hanging = hangingOf(+((Number(first) - Number(others)) / scale).toFixed(2));
    return open(
      `display: block; margin-inline-start: ${indentOf(others, scale)}; text-indent: ${hanging}`,
    );
  }
  const [atEnd, raised = "0"] = /^［＃地(?:付き|から([\d０-９]+)字上げ)］$/.exec(note) ?? [];
  if (atEnd) {
    // After other text it is on a line of its own, as in the markup that Aozora makes of it.
    const room = indentOf(raised.normalize("NFKC"), scale);
    return open(`display: block; text-align: end; margin-inline-end: ${room}`);
  }
  return note === "［＃字下げ終わり］" ? `${html}</span>` : html;
}

function piecesToHtml(pieces: Piece[], scale = 1): string {
  let html = "";
  /** What `html` ends in, up to where any markup is. */
  let plain = "";
  let isFirst = true;
  for (const { text, word, reading, note } of pieces) {
    if (note) html = withNote(html, note, plain, isFirst, scale);
    else if (word) html += `<ruby>${piecesToHtml(word)}<rt>${escapeHtmlText(reading!)}</rt></ruby>`;
    else html += escapeHtmlText(text);
    plain = note || word ? "" : plain + text;
    if (text.trim() !== "") isFirst = false;
  }
  return html;
}

const HEADING_NOTE = /^［＃(?:「(.*)」は)?([大中小])見出し］$/;
/** The class of each size, as in the markup of a download, and how it compares with the text. */
const HEADINGS: Record<string, { name: string; scale: number }> = {
  大: { name: "o-midashi", scale: 1.17 },
  中: { name: "naka-midashi", scale: 1 },
  小: { name: "ko-midashi", scale: 0.83 },
};

/** What a paragraph is if all of it is a heading. */
function headingOf(pieces: Piece[]) {
  const shown = textOf(pieces).trim();
  const last = pieces.findIndex(({ note }) => /見出し終わり］$/.test(note ?? ""));
  let isOpen = false;
  for (const [i, { note = "" }] of pieces.entries()) {
    const [, quoted, size] = HEADING_NOTE.exec(note) ?? [];
    if (!size || (isOpen && !quoted)) continue;
    isOpen ||= !quoted;
    const heading = quoted
      ? readLine(quoted, "aozora")
      : pieces.slice(i, last < i ? undefined : last);
    if (shown && textOf(heading).trim() === shown) return HEADINGS[size];
  }
}

/** The page's HTML for text of a book, a paragraph for each line that is not blank. */
export function bookTextToHtml(text: string, format: TextFormat): string {
  const html: string[] = [];
  let paragraph: Piece[] = [];
  const endParagraph = () => {
    if (paragraph.length > 0) {
      const { name, scale } = headingOf(paragraph) ?? {};
      const content = toFullwidthPunctuation(piecesToHtml(paragraph, scale));
      html.push(`<p${name ? ` class="${name}"` : ""}>${content}</p>`);
    }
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
  if (text.includes("［＃")) return true;
  // Not with an expression, which would look for an end of each 《 through all of the text.
  const lastEnd = text.lastIndexOf("》");
  for (let at = text.indexOf("《"); at >= 0 && at + 1 < lastEnd; at = text.indexOf("《", at + 1))
    if (text[at + 1] !== "》") return true;
  return false;
}
