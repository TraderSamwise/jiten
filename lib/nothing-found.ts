/** For a search among Japanese texts, which finds no English and no romaji. */
export const nothingFound = (query: string): string =>
  /[\u3040-\u30ff\u3400-\u9fff]/.test(query)
    ? `Nothing was found for "${query}".`
    : `Nothing was found for "${query}". Titles and names are in Japanese here, so search in Japanese, such as 猫.`;
