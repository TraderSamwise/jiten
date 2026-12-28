import type { SharedArticle } from "./article-link";

/** Hardly any sign-in page has more text than this, and most articles have. */
const MAX_LENGTH = 500;

const SIGN_IN = [
  /^(.{0,20}に|会員|(新規)?(会員)?登録(と|・|／|\/| ))?(ログイン|サインイン)(する|画面|ページ|(と|・|／|\/| )?(新規)?(会員)?登録)?$/,
  /^(?!(cannot|can['’]t) )(\S+ )?(log|sign)[ -]?in( (to|with|or) .{1,40})?$/i,
];

/**
 * A guess, so ask the user. It goes by what the page calls itself, because a news page
 * has a link to sign in too, and many an article is about signing in.
 */
export function looksLikeSignInPage({ title = "", content = "" }: SharedArticle): boolean {
  const text = content.trim();
  if (text.length > MAX_LENGTH) return false;
  // "Sign in | Site", "ログイン - サイト". Only without a title does the first line
  // count: an article may begin with what is left of a menu.
  const names = (title.trim() || text.split("\n", 1)[0]).split(/[|｜【】：,]|\s[-–—·]\s/);
  return names.some((name) => SIGN_IN.some((signIn) => signIn.test(name.trim())));
}
