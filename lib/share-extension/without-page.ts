import { webAddress } from "../web-address";
import type { SharedArticle } from "./article-link";

/**
 * An address at the end, after no more than a title, or a line or two about it. Who shares that wants
 * the page. Japanese marks end an address.
 */
const ADDRESS = /^[^]{0,150}?(https?:\/\/[^\s、。，．！？「」『』（）【】]+)$/i;

/** As it is to be asked for, or null if it is none of the web. iOS loads nothing by plain http. */
export function addressOf(text: unknown): string | null {
  const known = typeof text === "string" ? webAddress(text.trim()) : null;
  // Written out, as `https:example.com` would end the app in the WebView.
  return known && new URL(known).href.replace(/^http:/, "https:");
}

/**
 * What to do with what an app shared that has no page to give: read the one at `address`, or store
 * the text. Not decided in the share extension, whose `URL` knows little and which no update reaches.
 */
export function withoutPage({
  url,
  text = "",
}: NonNullable<SharedArticle["other"]>): { address: string } | { article: SharedArticle } | null {
  const address = addressOf(url) ?? addressOf(ADDRESS.exec(text.trim())?.[1]);
  if (address) return { address };
  if (!text.trim()) return null;
  const [line] = text.trim().split("\n", 1);
  // Not between the halves of a character.
  return { article: { title: [...line].slice(0, 40).join("").trim(), content: text } };
}
