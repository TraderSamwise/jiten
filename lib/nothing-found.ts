const IN_JAPANESE = "Titles and names are in Japanese here, so search in Japanese, such as 猫.";

/** For a search among Japanese texts, which finds no English and no romaji. Empty if it was in Japanese. */
export const whyNothingFound = (query: string): string =>
  !query.trim() || /[\u3040-\u30ff\u3400-\u9fff\uff66-\uff9f]/.test(query) ? "" : IN_JAPANESE;

export const nothingFound = (query: string): string =>
  `Nothing was found for "${query}". ${whyNothingFound(query)}`.trim();
