/** "1 card", "12 cards". */
export const countOf = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;

/** "12 words", "80 kanji", or "12 words, 3 kanji" for a list of both. */
export function describeCount(entries: number, kanji = 0): string {
  if (kanji <= 0) return countOf(entries, "word");
  return entries > kanji ? `${countOf(entries - kanji, "word")}, ${kanji} kanji` : `${kanji} kanji`;
}
