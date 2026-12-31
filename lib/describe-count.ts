const words = (n: number) => `${n} ${n === 1 ? "word" : "words"}`;

/** "12 words", "80 kanji", or "12 words, 3 kanji" for a list of both. */
export function describeCount(entries: number, kanji = 0): string {
  if (kanji <= 0) return words(entries);
  return entries > kanji ? `${words(entries - kanji)}, ${kanji} kanji` : `${kanji} kanji`;
}
