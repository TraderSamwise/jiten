import { webAddress } from "../web-address";

export interface SharedArticle {
  title?: string;
  content?: string;
  url?: string;
  byline?: string;
  imageUrl?: string;
  /** The text was too long for a link, so this is only its beginning. */
  cut?: boolean;
  /** All there is: an address, whose page the app has to read itself. */
  link?: string;
}

/** What another app shared that is no page: a link, also as the only thing in a text, or a text. */
export function sharedWithoutPage(url = "", text = ""): SharedArticle {
  const link = webAddress(url) ?? (/^\S+$/.test(text.trim()) ? webAddress(text.trim()) : null);
  if (link) return { link };
  return { title: text.trim().split("\n", 1)[0].slice(0, 40).trim(), content: text };
}

// Longer than this may not fit in a link.
const MAX_CONTENT = 200_000;

/** The link that hands an article to the app, where `app/import-article.tsx` stores it. */
export function articleLink({ content = "", ...article }: SharedArticle): string {
  const json = JSON.stringify({
    ...article,
    // Not between the halves of a character.
    content: content.slice(0, MAX_CONTENT).replace(/[\ud800-\udbff]$/, ""),
    cut: content.length > MAX_CONTENT,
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
