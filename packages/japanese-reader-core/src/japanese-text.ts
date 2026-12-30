/**
 * Whether a word can go on over this character. Anything else ends a run, for the matcher of saved
 * words and for the page alike: they find each other's runs by their text. The page's bundle holds
 * this file built in, so it imports nothing.
 */
export function isJapaneseTextChar(ch: string): boolean {
  const code = ch.charCodeAt(0);
  return (
    code === 0x3005 || // 々
    (code >= 0x3040 && code <= 0x30ff) ||
    (code >= 0x3400 && code <= 0x4dbf) ||
    (code >= 0x4e00 && code <= 0x9fff) ||
    (code >= 0xff10 && code <= 0xff19) ||
    (code >= 0x0030 && code <= 0x0039)
  );
}
