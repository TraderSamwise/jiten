export interface SharedArticle {
  title?: string;
  content?: string;
  url?: string;
  byline?: string;
  imageUrl?: string;
  /** The text was too long for a link, so this is only its beginning. */
  cut?: boolean;
  /** What came without a page, or beside one: as an app that is not Safari shares it. */
  other?: { url?: string; text?: string };
}

// Longer than this may not fit in a link.
const MAX_CONTENT = 200_000;

/** Several novels. A page can have any length, and a book is read and sent whole. */
export const MOST_CHARACTERS = 2_000_000;
/** Of a title, or of who wrote it. The library shows both. */
export const LONGEST_NAME = 300;

/** Not between the halves of a character. */
export const shorten = (text = "", most = MAX_CONTENT) =>
  text.length > most ? text.slice(0, most).replace(/[\ud800-\udbff]$/, "") : text;

/** The link that hands an article to the app, where `app/import-article.tsx` stores it. */
export function articleLink({ content = "", ...article }: SharedArticle): string {
  const { other } = article;
  const json = JSON.stringify({
    ...article,
    other: other && { ...other, text: shorten(other.text) },
    content: shorten(content),
    cut: (content.trim() ? content : (other?.text ?? "")).length > MAX_CONTENT,
  });
  // expo-router decodes a link four times on its way to a screen, and in between
  // reads it as a query again. So nothing in it may look encoded, or be & = + or #.
  const plain = encodeURIComponent(json).replace(/_/g, "%5F").replace(/%/g, "_");
  return `import-article?article=${plain}`;
}

export function articleFromLink(params: Record<string, string | undefined>): SharedArticle {
  // An update of the app can meet the extension of an older build, which sent each part by itself.
  if (!params.article) return params as SharedArticle;
  const article: unknown = JSON.parse(decodeURIComponent(params.article.replace(/_/g, "%")));
  if (!article || typeof article !== "object") throw new Error("There is no article in the link.");
  return article;
}
