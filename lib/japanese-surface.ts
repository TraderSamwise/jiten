/**
 * Surface-form helpers shared by the AI games, which all have to reconcile a
 * conjugated form the model wrote against the headword it was asked about.
 *
 * This is imported by Vercel function code under `server/`, which resolves relative
 * paths only, so what it imports is a file without imports of its own.
 */

import { isKanji } from "../packages/japanese-reader-core/src/japanese-text";

export const KANA_ONLY = /^[ぁ-ゖァ-ヺーヽヾゝゞ]+$/;
export const isKanjiOfWord = (character: string) => character === "々" || isKanji(character);

/** For comparing what the model wrote with what it was given: Tシャツ is Ｔシャツ. */
export const normalizeWord = (text: string) => text.normalize("NFKC").trim();

/** Nobody says, or types, the dots of シー・エム. */
export const withoutDots = (reading: string) => reading.replace(/・/g, "");

export function occurrences(haystack: string, needle: string): number {
  let count = 0;
  let from = 0;
  for (;;) {
    const at = haystack.indexOf(needle, from);
    if (at === -1) return count;
    count++;
    from = at + needle.length;
  }
}

/**
 * A conjugated surface keeps the headword's kanji: 食べる → 食べました, 新しい →
 * 新しかった. Requiring a shared kanji (and the same opening kanji, when the
 * headword starts with one) rejects a surface that belongs to some other word
 * entirely — which passes every self-contained check on its own. A headword of letters
 * or digits (Ｔシャツ, ２０) has to be there as it is, and 2020 is not ２０.
 */
export function matchesHeadword(targetSurface: string, headword: string): boolean {
  const headwordKanji = [...headword].filter(isKanjiOfWord);
  if (headwordKanji.length === 0) {
    const [surface, word] = [normalizeWord(targetSurface), normalizeWord(headword)];
    const rest = surface.slice(word.length);
    return KANA_ONLY.test(headword) || (surface.startsWith(word) && !/^[0-9a-z]/i.test(rest));
  }

  if (!headwordKanji.some((ch) => targetSurface.includes(ch))) return false;

  // お待ちください / ご飯 — an honorific prefix is no part of the word, but may be in both (御中).
  const opening = (text: string) => [...text.replace(/^[おご御]+(?=.)/, "")][0];
  return !isKanjiOfWord([...headword][0]) || opening(targetSurface) === opening(headword);
}

/**
 * Anchor a surface to the headword it claims to be a form of.
 *
 * A kana-only headword stays kana through every conjugation (する → します,
 * きれい → きれいです), so a surface that gained kanji belongs to some other word.
 * That case needs its own rule because `matchesHeadword` has no kanji to anchor
 * on and accepts anything. A first-mora check would be the obvious alternative
 * and is wrong — it rejects irregulars like 来る → きます.
 */
export function surfaceBelongsToHeadword(surface: string, headword: string): boolean {
  if (KANA_ONLY.test(withoutDots(headword))) return KANA_ONLY.test(withoutDots(surface));
  return matchesHeadword(surface, headword);
}
