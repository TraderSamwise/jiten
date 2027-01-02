/**
 * The ways to read ん in romaji as most write it, the text itself first: shimbun is shinbun, as many
 * write m before b, m and p, and renai can be ren'ai, as few write the apostrophe.
 */
export function withSyllabicN(romaji: string): string[] {
  const plain = romaji.replace(/m(?=[bmp])/g, "n");
  // Every ん before a vowel for 全員一致, and one of them for 日本一, whose first n is a に.
  const spellings = new Set([plain, plain.replace(/n(?=[yaiueo])/g, "n'")]);
  for (const { index } of plain.matchAll(/(?<=[aiueo])n(?=[yaiueo])/g))
    spellings.add(`${plain.slice(0, index)}n'${plain.slice(index + 1)}`);
  return [...spellings];
}
