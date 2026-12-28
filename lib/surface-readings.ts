import type { DictEntry } from "@/db/types";
import { withoutDots } from "./japanese-surface";
import { shouldHide } from "./tags";
import { toHira } from "./typing-utils";

/** びき and ぴき as ひき: only the first sound of a counter changes behind a number. */
const unvoiced = (kana: string) =>
  toHira(kana).replace(/^./, (first) => first.normalize("NFD").charAt(0));

/**
 * The ways `surface`, a form of `headword`, may be read, `surfaceReading` first: 明日 is
 * あした and あす. Empty if that is not a reading of this entry but of another word spelled
 * the same, such as かた for 方 (ほう).
 */
export function surfaceReadings(
  entry: DictEntry,
  headword: string,
  surfaceReading: string,
): string[] {
  const ending = headword.match(/[ぁ-ゖ]*$/)![0];
  const stems = entry.kana
    .filter((form) => !shouldHide(form.tags))
    .map((form) => withoutDots(form.text))
    .filter((kana) => toHira(kana).endsWith(ending))
    .map((kana) => kana.slice(0, kana.length - ending.length))
    // くる, but きます and こない; する, but します.
    .map((stem) => (/[来為]る$/.test(headword) ? stem.slice(0, -1) : stem));

  for (const prefix of ["", "お", "ご"]) {
    const read = stems
      .filter((stem) => toHira(surfaceReading).startsWith(toHira(prefix + stem)))
      .sort((a, b) => b.length - a.length)[0];
    if (read === undefined) continue;
    const rest = surfaceReading.slice(prefix.length + read.length);
    return [...new Set([surfaceReading, ...stems.map((stem) => prefix + stem + rest)])];
  }

  // 三匹 is さんびき. An old spelling (給ふ, たまう) has no reading with its ending to compare.
  const isCounter = entry.senses.some((sense) => sense.partOfSpeech.includes("ctr"));
  const voiced = stems.some((stem) => unvoiced(surfaceReading) === unvoiced(stem));
  return (isCounter && voiced) || stems.length === 0 ? [surfaceReading] : [];
}
