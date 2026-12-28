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

const BOOK_TAGS = new Set(
  (
    "a b blockquote br caption dd div dl dt em h1 h2 h3 h4 h5 h6 hr i img li ol p pre rb rp rt " +
    "ruby small span strong sub sup table tbody td th thead tr u ul"
  ).split(" "),
);
const BOOK_ATTRIBUTES = new Set("alt class colspan dir height rowspan src style width".split(" "));

/** A book's markup with only the tags and attributes that lay out text. No text is dropped. */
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
