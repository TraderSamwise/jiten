/** Kana and kanji. Also what is only written between them, such as 々 and 〆. */
export const JAPANESE =
  /(?:[\u3005-\u3007\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff66-\uff9f]|[\ud840-\ud8bf][\udc00-\udfff])/;
const LATIN = /[A-Za-z\u00c0-\u024f]/;

/**
 * `lang="ja"` for text in Japanese alone, as the page is `lang="en"`. The browser then takes a
 * Japanese voice and Japanese shapes of the kanji. The phones find the language by themselves.
 */
export function japaneseLang(children: unknown): { lang?: "ja" } {
  const parts = Array.isArray(children) ? children : [children];
  if (!parts.every((part) => typeof part === "string" || typeof part === "number")) return {};
  const text = parts.join("");
  return JAPANESE.test(text) && !LATIN.test(text) ? { lang: "ja" } : {};
}
