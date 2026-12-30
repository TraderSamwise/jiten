// The page's bundle holds this file built in, so it imports nothing.

/** The character that holds this code unit, which may be the second half of a pair, as in 𠮟. */
function codePointAround(text: string, at: number): number {
  const pair = text.codePointAt(at - 1) ?? 0;
  return pair > 0xffff ? pair : (text.codePointAt(at) ?? 0);
}

/** The whole character that starts here, which is two code units where it is a pair. */
export function characterAt(text: string, at: number): string {
  return text.slice(at, isInsidePair(text, at + 1) ? at + 2 : at + 1);
}

/** Whether a cut at this place would leave half a character on each side. */
export function isInsidePair(text: string, at: number): boolean {
  return (text.codePointAt(at - 1) ?? 0) > 0xffff;
}

/** Whether this code unit is a kanji or half of one. */
export function isKanjiAt(text: string, at: number): boolean {
  const code = codePointAround(text, at);
  return (
    (code >= 0x3400 && code <= 0x4dbf) ||
    (code >= 0x4e00 && code <= 0x9fff) ||
    (code >= 0xf900 && code <= 0xfaff) || // 﨑, kept apart from 崎 for compatibility
    (code >= 0x20000 && code <= 0x3ffff) // 𠮟
  );
}

/** Whether a character is a kanji. */
export function isKanji(character: string): boolean {
  return isKanjiAt(character, 0);
}

/** Whether a text has kana or kanji. */
export function hasJapanese(text: string): boolean {
  return /[\u3040-\u30ff]/.test(text) || [...text].some(isKanji);
}

/**
 * Whether a word can go on over this code unit. Anything else ends a run, for the matcher of saved
 * words and for the page alike: they find each other's runs by their text.
 */
export function isJapaneseTextAt(text: string, at: number): boolean {
  const code = text.charCodeAt(at);
  return (
    code === 0x3005 || // 々
    (code >= 0x3040 && code <= 0x30ff) ||
    (code >= 0xff10 && code <= 0xff19) ||
    (code >= 0x0030 && code <= 0x0039) ||
    isKanjiAt(text, at)
  );
}
