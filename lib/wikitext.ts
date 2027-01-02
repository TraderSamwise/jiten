/**
 * Enough of Wiktionary's wikitext to render a kanji's "Glyph origin" section as
 * plain prose. Not a wikitext engine: it knows the templates that the 3,000 RTK
 * frames use more than once or twice. The text ends before a sentence with any other,
 * as that would have a hole, and what follows can speak of it.
 */

/** Stands for what a reader of the page sees and this cannot say. */
const HOLE = "\uFFFC";

interface Params {
  positional: string[];
  named: Record<string, string>;
}

/** Split on top-level `|`, ignoring the ones inside nested templates or links. */
function splitParams(body: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = "";
  for (let i = 0; i < body.length; i++) {
    const two = body.slice(i, i + 2);
    if (two === "{{" || two === "[[") {
      depth++;
      current += two;
      i++;
    } else if (two === "}}" || two === "]]") {
      depth--;
      current += two;
      i++;
    } else if (body[i] === "|" && depth === 0) {
      parts.push(current);
      current = "";
    } else {
      current += body[i];
    }
  }
  parts.push(current);
  return parts;
}

function parseParams(body: string): { name: string; params: Params } {
  const [head, ...rest] = splitParams(body);
  const params: Params = { positional: [], named: {} };
  for (const part of rest) {
    const eq = part.indexOf("=");
    // A `=` inside a nested template is not a parameter name.
    if (eq > 0 && !/[[{]/.test(part.slice(0, eq))) {
      params.named[part.slice(0, eq).trim()] = part.slice(eq + 1).trim();
    } else {
      params.positional.push(part.trim());
    }
  }
  return { name: head.trim(), params };
}

/** A term as Wiktionary prints it: the glyph, then its gloss in parentheses. */
function term(glyph: string, gloss?: string): string {
  // `*` marks a reconstructed Old Chinese form; it is noise outside a
  // reconstruction, where the glyph is the thing being pointed at.
  // `//` separates the simplified form, or says that there is none, and `#` a part of the page.
  const clean = glyph
    .replace(/^\*/, "")
    .split(/\/\/|#/)[0]
    .trim();
  if (!clean) return "";
  return gloss?.trim() ? `${clean} (${gloss.trim()})` : clean;
}

const LIUSHU: Record<string, string | undefined> = {
  __proto__: null as never,
  p: "Pictogram",
  i: "Ideogram",
  ic: "Ideogrammic compound",
  psc: "Phono-semantic compound",
  pb: "Phonetic borrowing",
  j: "Phonetic borrowing",
  1: "Pictogram",
  2: "Ideogram",
  3: "Ideogrammic compound",
};

const LANGUAGES: Record<string, string | undefined> = {
  __proto__: null as never,
  en: "English",
  ja: "Japanese",
  ko: "Korean",
  vi: "Vietnamese",
  wuu: "Wu",
  yue: "Cantonese",
  zh: "Chinese",
};

function decap(text: string, params: Params): string {
  if (params.named.nocap !== "y" && params.named.nocap !== "yes") return text;
  return text.charAt(0).toLowerCase() + text.slice(1);
}

/** `{{Han compound|水|每|c1=s|c2=p|alt1=氵|t1=water|ls=psc}}` */
function hanCompound(params: Params): string {
  const pieces = params.positional
    .map((glyph, i) => {
      const n = i + 1;
      const shown = params.named[`alt${n}`] || glyph;
      const named = term(shown, params.named[`t${n}`]);
      if (!named) return "";
      const role = params.named[`c${n}`];
      const prefix = role === "s" ? "semantic " : role === "p" ? "phonetic " : "";
      return prefix + named;
    })
    .filter(Boolean);
  if (pieces.length === 0) return "";
  const kind = LIUSHU[params.named.ls] ?? "Compound";
  return `${decap(kind, params)}: ${pieces.join(" + ")}`;
}

/** The `l`/`m` family: a link to a term, in one of several parameter orders. */
function linkTemplate(name: string, params: Params): string {
  // `l`/`m` name the language first (`{{m|zh|鹿|t=deer}}`); the per-language
  // shorthands do not (`{{och-l|閒|space, gap}}`), and their second parameter
  // is the gloss rather than an alternative spelling. In Japanese it is the reading.
  const hasLang = !name.includes("-") || name.endsWith("-self");
  const [glyph = "", alt, last] = hasLang ? params.positional.slice(1) : params.positional;
  const tail = hasLang || name.startsWith("ja-") ? last : alt;
  if (glyph === "-") return LANGUAGES[params.positional[0]] ?? HOLE;
  const gloss = params.named.t || params.named.gloss || tail || "";
  const { pref = "", suf = "" } = params.named; // as in 《玉篇》
  const named = term((hasLang && alt) || glyph);
  const shown = named && term(pref + named + suf, gloss);
  if (!shown) return HOLE;
  return name === "noncog" ? `unrelated to ${shown}` : shown;
}

/** `{{jiajie|雲|to say|sc=雨|scm=rain}}`, in the words of that template. */
function borrowedFor(params: Params): string {
  const [glyph = "", meaning] = params.positional;
  const original = term(glyph);
  const part = term(params.named.sc ?? "", params.named.scm);
  return [
    `${LIUSHU.j} – the character was subsequently borrowed for a near-homophone`,
    meaning && ` meaning “${meaning}”`,
    original && `, and the original meaning came to be represented by ${original}`,
    original && part && `, through the addition of a semantic component ${part}`,
    ".",
  ]
    .filter(Boolean)
    .join("");
}

/** `{{obor|zh|ja|鰯|t=sardine}}`: from the second language into the first. */
function borrowed(params: Params): string {
  const [, from, glyph = ""] = params.positional;
  if (!LANGUAGES[from]) return HOLE;
  const shown = glyph === "-" ? "" : term(glyph, params.named.t || params.positional[4]);
  return `${LANGUAGES[from]} ${shown}`.trim();
}

/** Banners, stubs and citations, which a reader does not miss, and quotations. */
const UNSEEN =
  /^(han ety[ml]|etystub|rf[a-z-]+|attn|attention|zh-forms|zh-wp|wp|reflist|r:.*|cite-.*|multiple images|och-retrieve-pron|zh-x|zh-q|ux|anchor|senseid|c|cln|topics)$/;
/** What they show is their first parameter, or the one after the language. */
const FIRST = /^(m-g|gl|glossary|ja-glossary|smallcaps|taxfmt|zh-ref|defdate)$/;
const LINKS = /^(l|m|noncog|cog|lang|lw|l-self|m-self|zh-l|zh-m|och-l|ltc-l|ja-l|ja-r|vi-l|ko-l)$/;

function renderTemplate(body: string): string {
  const { name, params } = parseParams(body);
  const lower = name.toLowerCase().replace(/_/g, " ");
  const [first = "", second] = params.positional;

  if (lower === "han compound") return hanCompound(params) || HOLE;
  if (lower === "jiajie") return borrowedFor(params);
  if (lower === "liushu") return decap(LIUSHU[first] ?? HOLE, params);
  if (lower === "han simp") {
    const from = term(first);
    const f = term(params.named.f ?? "");
    const t = term((params.named.t ?? "").replace("&nbsp;", ""));
    if (!from) return HOLE;
    const how = f && t ? ` (${f} → ${t})` : "";
    return decap(`Simplified from ${from}${how}`, params);
  }
  if (lower === "han phonetically borrowed") return "Phonetically borrowed";
  if (lower === "zh-etym-double" || lower === "zh-etym-triple") {
    const what = term(first, second);
    return what ? `${lower.endsWith("double") ? "Duplication" : "Triplication"} of ${what}` : HOLE;
  }
  if (lower === "ja-etym-kokuji") return "Character coined in Japan";
  if (lower === "ja-ligature") return decap("Ligature", params);
  if (lower === "doublet") return decap("Doublet", params);
  if (lower === "shuowen") return "Shuowen Jiezi";
  if (lower === "unc" || lower === "unk")
    return params.named.title || (lower === "unc" ? "Uncertain" : "Unknown");
  if (lower === "obor") return `Orthographic borrowing from ${borrowed(params)}`;
  if (lower === "bor") return borrowed(params);
  if (/^(bce?|ce|ad)$/.test(lower)) return name.toUpperCase();
  if (lower === "w") return (second || first).replace(/^:?[a-z-]{2,6}:/, "") || HOLE;
  if (lower === "q") return first ? `(${first})` : "";
  if (lower === ",") return ",";
  if (FIRST.test(lower)) return first || HOLE;
  const link = lower.replace(/-lite$/, "");
  if (LINKS.test(link)) return linkTemplate(link, params);
  return UNSEEN.test(lower) ? "" : HOLE;
}

const KIND =
  /^(pictogram|ideogram|phonetic|phono-|compound|duplication|triplication|character coined|ligature|doublet|simplified from|orthographic)/i;

/** With a capital where a sentence begins and none within it, whatever the page asks for. */
function inPlace(shown: string, before: string): string {
  if (!KIND.test(shown)) return shown;
  const first = /(^|[.\n])[\s*#]*$/.test(before)
    ? shown[0].toUpperCase()
    : /[a-z,(\]}]\s*$/i.test(before)
      ? shown[0].toLowerCase()
      : shown[0];
  return first + shown.slice(1);
}

// Single braces are text: `{{zh-x|才{zài}}}`.
const TEMPLATE = /\{\{((?:(?!\{\{|\}\})[\s\S])*)\}\}(?!\}(?!\}))/g;

/** Expand every template, innermost first so a nested one is already prose. */
function expandTemplates(src: string): string {
  // Banners first: a sentence begins behind them.
  let text = src.replace(TEMPLATE, (whole, body: string) =>
    UNSEEN.test(parseParams(body).name.toLowerCase()) ? "" : whole,
  );
  for (let pass = 0; pass < 10; pass++) {
    let changed = false;
    text = text.replace(TEMPLATE, (_, body: string, at: number) => {
      changed = true;
      return inPlace(renderTemplate(body), text.slice(Math.max(0, at - 20), at));
    });
    if (!changed) break;
  }
  return text;
}

/**
 * Drop `[[File:...]]` whole, captions and nested markup included. One within a sentence, not
 * beside the text, leaves a hole: "recorded as [[File:x.svg|30px]]".
 */
function stripFileLinks(src: string): string {
  let out = "";
  for (let i = 0; i < src.length; i++) {
    if (!/^\[\[(File|Image):/i.test(src.slice(i, i + 9))) {
      out += src[i];
      continue;
    }
    let depth = 0;
    const start = i;
    for (; i < src.length; i++) {
      if (src.slice(i, i + 2) === "[[") {
        depth++;
        i++;
      } else if (src.slice(i, i + 2) === "]]") {
        depth--;
        i++;
        if (depth === 0) break;
      }
    }
    const isBeside = /\|\s*(thumb|frame|right|left|none)\b/.test(src.slice(start, i));
    if (!isBeside && /[^\s*:#][ \t]*$/.test(out)) out += HOLE;
  }
  return out;
}

/**
 * The "Glyph origin" section of a Wiktionary page's wikitext. It sits at
 * several heading depths, and not every character has one.
 */
export function glyphOriginSection(source: string): string | null {
  const match = /^=+\s*Glyph origin\s*=+[ \t]*$\n([\s\S]*?)(?=^=|$(?![\s\S]))/m.exec(source);
  return match ? match[1].trim() : null;
}

const ENTITIES: Record<string, string | undefined> = {
  __proto__: null as never,
  nbsp: " ",
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  ndash: "–",
  mdash: "—",
};

const decodeEntities = (text: string) =>
  text.replace(/&(?:#x([\da-f]+)|#(\d+)|(\w+));/gi, (whole, hex, decimal, name) => {
    if (name) return ENTITIES[name.toLowerCase()] ?? whole;
    const code = hex ? parseInt(hex, 16) : parseInt(decimal, 10);
    return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });

/** A hole, or markup that nothing above has taken away. */
const UNSAYABLE = new RegExp(`[${HOLE}{}|]|\\[\\[|\\]\\]|https?:|&#?\\w+;|<\\/?[a-z]`, "i");

/** Far above the longest of the 3,000 frames. Anybody can edit the pages that the server reads. */
const MAX_LENGTH = 20_000;

/**
 * Brackets with a hole; of one that the page does not close, up to a hole that ends the sentence.
 * Each try ends at the next bracket, or an unclosed one would take minutes.
 */
const ASIDE = new RegExp(
  `\\s?\\([^()${HOLE}]*${HOLE}(?:[^()]*\\)|(?:[^().\\n]*${HOLE})?(?=\\.(?:\\s|$)))`,
  "g",
);
/** "An ancient form recorded in Shuowen as", with a picture of it: that it is recorded is enough. */
const AS_PICTURED = new RegExp(
  `(\\brecorded in (?:the )?[A-Z][a-z]+(?: [A-Z][a-z]+){0,3}) as ${HOLE}(?=\\s*[.;])`,
  "g",
);

/** What comes before the first sentence that cannot be said. */
function untilHole(text: string): string {
  // In brackets it is an aside, which nobody misses.
  const whole = text.replace(ASIDE, "").replace(AS_PICTURED, "$1");
  const at = whole.search(UNSAYABLE);
  if (at === -1) return whole;
  const said = whole.slice(0, at);
  const end = Math.max(...[...said.matchAll(/[.;](?=\s)|\n/g)].map(({ index }) => index), -1);
  return said.slice(0, end + 1).replace(/[;:]\s*$/, ".");
}

export function wikitextToPlain(src: string): string {
  let text = src
    .slice(0, MAX_LENGTH)
    .replaceAll(HOLE, "")
    .replace(/<!--[\s\S]*?-->/g, "");
  text = text.replace(/^\{\|[\s\S]*?^\|\}/gm, "");
  text = stripFileLinks(text);
  text = text.replace(/<ref[^>]*\/>/gi, "");
  text = text.replace(/<ref[^>]*>[\s\S]*?<\/ref>/gi, "");
  text = text.replace(/<(gallery|references)[^>]*>[\s\S]*?<\/\1>/gi, "");
  // What introduces a quotation ends there without it, and a sentence around one has a hole.
  text = text.replace(/:\s*(?=[*:# ]*\{\{(?:zh-x|zh-q|ux)\|)/g, ".\n");
  text = text.replace(/([^\s*:#.])([ \t]*)\{\{(?:zh-x|zh-q|ux)\|/g, "$1$2{{quotation|");
  text = expandTemplates(text);
  // None of these runs on over the next bracket, or an unclosed one would take minutes.
  text = text.replace(/\[\[[^[\]|]*\|([^[\]]*)\]\]/g, "$1");
  text = text.replace(/\[\[([^[\]#]*)(?:#[^[\]]*)?\]\]/g, "$1");
  text = text.replace(/\[https?:[^\s[\]]*(?:\s([^[\]]*))?\]/g, "$1");
  text = text.replace(/'{2,}/g, "");
  text = text.replace(/<br\s*\/?>/gi, " ").replace(/<\/?[a-z][^>]*>/gi, "");
  text = decodeEntities(text);
  // Punctuation left stranded by a dropped template: " – ", ": .", " ()".
  text = text.replace(/\(\s*\)/g, "");
  text = untilHole(text)
    .split("\n")
    .map((line) =>
      line
        .replace(/\s+/g, " ")
        .replace(/^[\s*#–—:;,.]+/, "")
        .trim(),
    )
    .filter(Boolean)
    .join("\n");
  return text.replace(/ ([.,;:])/g, "$1").trim();
}

/**
 * The first sentences that fit, for a card or a drill header. Cuts on a
 * sentence boundary rather than mid-word, and never returns a dangling clause.
 */
export function firstSentences(text: string, maxChars: number): string {
  // Newlines are list items as often as paragraphs; a line alone is often
  // just the lead-in ("Two possible interpretations:").
  const flat = text.split("\n").join(" ").replace(/\s+/g, " ").trim();
  if (flat.length <= maxChars) return flat;
  const cut = flat.slice(0, maxChars);
  const stop = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("; "));
  if (stop > maxChars * 0.4) return cut.slice(0, stop + 1);
  const space = cut.lastIndexOf(" ");
  return (space > 0 ? cut.slice(0, space) : cut).replace(/[\s,;:–—]+$/, "") + "…";
}
