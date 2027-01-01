import type { CharStatus, KanjiColor } from "@/lib/typing-utils";

/** The letter being typed: neither right nor wrong yet. */
export const PENDING_LETTER = "text-green-900 dark:text-green-300";

/** Underlined as well, as not everybody can tell its red from the green of a right one. */
const WRONG = "text-destructive underline";

const LETTERS: Partial<Record<CharStatus | KanjiColor, string>> = {
  correct: "text-success",
  green: "text-success",
  wrong: WRONG,
  red: WRONG,
  pending: PENDING_LETTER,
};

/** How a letter or kanji is drawn while its reading is typed, and after. */
export const letterClass = (
  state?: CharStatus | KanjiColor | null,
  otherwise = "text-muted-foreground",
) => (state && LETTERS[state]) ?? otherwise;
