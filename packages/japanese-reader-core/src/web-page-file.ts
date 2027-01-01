import { replaceGaiji } from "./aozora-parser";
import { BREAKS_LINE, webPageToText } from "./html-text";

const NOT_TEXT = new Set(["script", "style", "template", "noscript", "title"]);

/** More names of characters than every web page here needs, as a file can come from any program. */
const CHARACTERS: Record<string, string> = {
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  laquo: "«",
  raquo: "»",
  mdash: "—",
  ndash: "–",
  hellip: "…",
  middot: "·",
  bull: "•",
  times: "×",
  deg: "°",
  copy: "©",
  ensp: " ",
  emsp: " ",
  szlig: "ß",
  aelig: "æ",
  oelig: "œ",
  oslash: "ø",
};
const MARKS: Record<string, string> = {
  acute: "\u0301",
  grave: "\u0300",
  circ: "\u0302",
  uml: "\u0308",
  tilde: "\u0303",
  cedil: "\u0327",
  ring: "\u030a",
};

const nameCharacters = (html: string) =>
  html.replace(/&([a-z]+);/gi, (entity, name: string) => {
    if (Object.hasOwn(CHARACTERS, name)) return CHARACTERS[name];
    const mark = MARKS[name.slice(1)];
    return mark ? (name[0] + mark).normalize("NFC") : entity;
  });

/**
 * A page as `webPageToText()` can read it, whatever the file is: each tag whole and without
 * attributes, no comment and nothing that is not shown, and a line break for each in a `<pre>`.
 * Goes through the page once. The expressions there would start again at each tag that never ends.
 */
function simplify(html: string): string {
  const lower = html.replace(/[A-Z]+/g, (letters) => letters.toLowerCase());
  const found = new Map<string, { from: number; at: number }>();
  /** Where it is next, or -1. Each place is looked for once, as the same one can be asked for often. */
  const find = (what: string, from: number) => {
    const known = found.get(what);
    if (known && known.from <= from && (known.at < 0 || known.at >= from)) return known.at;
    const at = lower.indexOf(what, from);
    found.set(what, { from, at });
    return at;
  };
  /** Behind the tag at `from`. A value can have a > in it, if its quotes end. */
  const endOfTag = (from: number) => {
    const end = lower.indexOf(">", from) + 1;
    const marks = /=\s*(["'])|>/g;
    marks.lastIndex = from;
    for (let values = 0; values < 30; values++) {
      const mark = marks.exec(html);
      if (!mark) return end;
      if (!mark[1]) return marks.lastIndex;
      const close = find(mark[1], marks.lastIndex);
      if (close >= 0) marks.lastIndex = close + 1;
    }
    return end;
  };

  let out = "";
  let pre = 0;
  /** The `rt` or `rp` that is open, and whether a word with a reading is. Many pages do not end them. */
  let open = "";
  let isInRuby = false;
  const close = () => {
    if (open) out += `</${open}>`;
    open = "";
  };

  const endRuby = () => {
    close();
    if (isInRuby) out += "</ruby>";
    isInRuby = false;
  };

  for (let at = 0; at < html.length; ) {
    const next = find("<", at);
    const text = nameCharacters(html.slice(at, next < 0 ? html.length : next));
    out += pre > 0 ? text.replace(/\r\n?|\n/g, "<br>") : text;
    if (next < 0) break;
    if (html.startsWith("<!--", next)) {
      const end = find("-->", next);
      if (end < 0) break;
      at = end + 3;
      continue;
    }
    const [, slash, name] = /^<(\/?)([a-z][a-z0-9]*|[!?])/.exec(lower.slice(next, next + 20)) ?? [];
    if (!name || find(">", next) < 0) {
      out += "&lt;";
      at = next + 1;
      continue;
    }
    at = endOfTag(next);
    if (NOT_TEXT.has(name) && !slash) {
      const end = find(`</${name}`, at);
      if (end < 0) break;
      at = find(">", end) + 1 || html.length;
    } else if (name === "img") {
      // One that stands for a character. Any other is no tag for the text, nor is one of any length.
      const shown = replaceGaiji(html.slice(next, Math.min(at, next + 2000)), (note) => `※${note}`);
      if (!shown.startsWith("<")) out += shown;
    } else if (name === "rt" || name === "rp") {
      if (!slash) {
        close();
        open = name;
        out += `<${name}>`;
      } else if (name === open) close();
    } else if (name === "ruby") {
      endRuby();
      // One without a reading is only text.
      const reading = slash ? -1 : find("<rt", at);
      const end = find("</ruby", at);
      isInRuby = reading >= 0 && (end < 0 || reading < end);
      if (isInRuby) out += "<ruby>";
    } else if (name === "rb") {
      close();
    } else if (BREAKS_LINE.test(name)) {
      // No word goes on in the next line.
      if (name !== "br") endRuby();
      if (name === "pre") pre = Math.max(0, pre + (slash ? -1 : 1));
      out += `<${slash}${name}>`;
    }
  }
  endRuby();
  return out;
}

/** In a page of Aozora's, the book without what is around it. */
function aozoraBook(html: string): string | null {
  const start = html.indexOf('class="main_text"');
  if (start < 0) return null;
  const after = ['class="bibliographical_information"', 'class="notation_notes"', 'id="card"']
    .map((what) => html.indexOf(what, start))
    .filter((at) => at >= 0);
  const end = after.length > 0 ? html.lastIndexOf("<", Math.min(...after)) : html.length;
  return html.slice(html.indexOf(">", start) + 1, end);
}

/** The page that a file is, from its first tag on, or null. */
function pageIn(file: string): string | null {
  let start = file.trimStart();
  for (;;) {
    const end = start.startsWith("<!--") ? "-->" : start.startsWith("<?xml") ? ">" : null;
    if (!end) break;
    const at = start.indexOf(end);
    if (at < 0) return null;
    start = start.slice(at + end.length).trimStart();
  }
  // A text that only begins with the word has no end of a tag.
  const isPage = /^<(?:!doctype\s+html|html)[\s>]/i.test(start) && start.includes("</");
  return isPage ? start : null;
}

/** The text of a file that is a web page, with its readings. Any other text as it is. */
export function webPageFileToText(file: string): string {
  const page = pageIn(file);
  return page === null ? file : webPageToText(simplify(aozoraBook(page) ?? page));
}
