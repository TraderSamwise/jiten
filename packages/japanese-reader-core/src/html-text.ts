/** Text as HTML that renders as exactly that text, character for character. */
export function escapeHtmlText(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

const NAMED_ENTITIES = new Map([
  ["amp", "&"],
  ["lt", "<"],
  ["gt", ">"],
  ["quot", '"'],
  ["apos", "'"],
  ["nbsp", "\u00a0"],
]);

/** Each entity as the character it stands for; one it does not know is left as written. */
export function decodeHtmlEntities(html: string): string {
  return html.replace(/&(?:#x([\da-f]+)|#(\d+)|([a-z]+));/gi, (entity, hex, decimal, name) => {
    if (name) return NAMED_ENTITIES.get(name) ?? entity;
    const code = hex ? parseInt(hex, 16) : parseInt(decimal, 10);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : entity;
  });
}

/** The text of an HTML fragment, a line for each `<br>`. Its formatting is dropped. */
export function htmlToText(html: string): string {
  return decodeHtmlEntities(html.replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, ""));
}

/** Each reading as Aozora's notation, ｜漢字《かんじ》, since as mere text it would run on from its word. */
export function rubyToNotation(html: string): string {
  return html.replace(/<ruby\b[^>]*>([\s\S]*?)<\/ruby\s*>/gi, (_match, inner: string) => {
    const ruby = inner.replace(/<rp\b[^>]*>[\s\S]*?<\/rp\s*>/gi, "");
    const words: { word: string; reading: string }[] = [];
    let end = 0;
    for (const part of ruby.matchAll(/([\s\S]*?)<rt\b[^>]*>([\s\S]*?)<\/rt\s*>/gi)) {
      end = part.index + part[0].length;
      const [word, reading] = [part[1], part[2]].map((html) => htmlToText(html).trim());
      // Several <rb> may come first and then an <rt> for each.
      const last = words[words.length - 1];
      if (word || !last) words.push({ word, reading });
      else last.reading += reading;
    }
    const noted = words.map(({ word, reading }) =>
      word && reading && !/[｜|《》\n]/.test(word + reading) ? `｜${word}《${reading}》` : word,
    );
    return escapeHtmlText(noted.join("")) + ruby.slice(end);
  });
}

const BLOCKS =
  "address|article|aside|blockquote|body|center|dd|details|dialog|div|dl|dt|fieldset|figcaption|figure|" +
  "footer|form|h[1-6]|header|hr|li|main|nav|ol|p|pre|section|summary|table|tbody|tfoot|thead|tr|ul";

/** The names of tags that end a line. */
export const BREAKS_LINE = new RegExp(`^(?:br|t[dh]|${BLOCKS})$`, "i");

/**
 * The character that stands at `at` or next behind it, past tags and readings, and past spaces with one in front.
 * A line break where a line or a block ends there, and nothing at the end.
 */
export function characterBehind(html: string, at: number): string {
  const tag = /<\/?([a-z][a-z0-9]*)\b[^>]*>|<!--[\s\S]*?-->/iy;
  const entity = /&(?:#x[\da-f]+|#\d+|[a-z]+);/iy;
  let space = "";
  for (let i = at; i < html.length; ) {
    tag.lastIndex = entity.lastIndex = i;
    const [whole, name = ""] = tag.exec(html) ?? [];
    if (whole === undefined) {
      const written = entity.exec(html)?.[0] ?? String.fromCodePoint(html.codePointAt(i)!);
      const character = decodeHtmlEntities(written);
      if (!/^[ \t\u00a0\u3000]$/.test(character)) return space + character;
      space = " ";
      i += written.length;
      continue;
    }
    if (BREAKS_LINE.test(name)) return `${space}\n`;
    i += whole.length;
    if (/^<r[tp]\b/i.test(whole)) {
      const end = html.slice(i).search(new RegExp(`</${name}\\s*>`, "i"));
      if (end >= 0) i += end;
    }
  }
  return space;
}

/** The end of the text before `at` on its line, 設定 in <b>設定</b>は行全体に. */
export function textOfLineBefore(html: string, at: number): string {
  const breaks = new RegExp(`</?(?:br|t[dh]|${BLOCKS})\\b[^>]*>`, "i");
  const lines = html.slice(Math.max(0, at - 200), at).split(breaks);
  const line = lines[lines.length - 1].replace(/<(r[tp])\b[^>]*>[\s\S]*?<\/\1\s*>|<[^>]*>/gi, "");
  return decodeHtmlEntities(line);
}

/** The text of a web page, on the lines a browser would show it on, with its readings. */
export function webPageToText(html: string): string {
  const flat = html
    .replace(/<!--[\s\S]*?-->|<(script|style|template|noscript)\b[\s\S]*?<\/\1\s*>/gi, "")
    // Japanese has no spaces, so where the source breaks a line there is nothing to show.
    .replace(
      /([\u3000-\u9fff\uff00-\uffef])[ \t]*[\r\n][ \t\r\n]*(?=[\u3000-\u9fff\uff00-\uffef])/g,
      "$1",
    )
    .replace(/[ \t\r\n]+/g, " ")
    .replace(/<\/t[dh]\s*>/gi, " ")
    .replace(new RegExp(`</?(?:${BLOCKS})(?:\\s[^>]*)?/?>`, "gi"), "<br>");
  return htmlToText(rubyToNotation(flat))
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/^[ \n]+|[ \n]+$/g, "");
}

const BOOK_TAGS = new Set(
  (
    "a b blockquote br caption dd div dl dt em h1 h2 h3 h4 h5 h6 hr i img li ol p pre rb rp rt " +
    "ruby small span strong sub sup table tbody td th thead tr u ul"
  ).split(" "),
);
const BOOK_ATTRIBUTES = new Set("alt class colspan dir height rowspan src style width".split(" "));

/** A book's markup with only the tags and attributes that lay out text. */
export function keepBookMarkup(html: string): string {
  return html.replace(
    /<!--[\s\S]*?-->|<(\/?)([a-z][a-z0-9]*)([^>]*)>?|</gi,
    (match, slash, name, rest) => {
      if (match === "<") return "&lt;";
      if (!name || !BOOK_TAGS.has(name.toLowerCase())) return "";
      if (slash) return `</${name}>`;
      let tag = `<${name}`;
      for (const [, attribute, value] of rest.matchAll(/([a-z-]+)\s*=\s*"([^"]*)"/gi)) {
        if (!BOOK_ATTRIBUTES.has(attribute.toLowerCase())) continue;
        tag += ` ${attribute}="${value.replace(/</g, "&lt;")}"`;
      }
      return `${tag}${rest.endsWith("/") ? " /" : ""}>`;
    },
  );
}
