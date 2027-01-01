import type { DictEntry, KanjiCharacter } from "@/db/types";
import { getDisplayText, getEnglishGloss, getTargetReading } from "./typing-utils";

const spoken = (parts: (string | undefined)[]) => [...new Set(parts.filter(Boolean))].join(", ");

/** The answer of a study card for a screen reader: the word, its reading and its first meaning. */
export const spokenEntry = (entry: DictEntry) =>
  spoken([getDisplayText(entry), getTargetReading(entry), getEnglishGloss(entry)]);

/** With the first reading of each kind, まな.ぶ without its mark, and the keyword if there is one. */
export const spokenKanji = (kanji: KanjiCharacter, keyword?: string) =>
  spoken([
    kanji.literal,
    ...[kanji.readingsOn[0], kanji.readingsKun[0]].map((reading) => reading?.replace(/[.-]/g, "")),
    keyword || kanji.meanings[0],
  ]);
