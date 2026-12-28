import type { DictEntry } from "@/db/types";
import { withoutDots } from "./japanese-surface";
import { shouldHide } from "./tags";
import { toHira } from "./typing-utils";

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
  const spoken = toHira(surfaceReading);
  // Each has a second entry, and the sentence decides: 何を is なに, 何ですか is なん.
  if (headword === "何" && /^な[にん]/.test(spoken)) return [surfaceReading];
  if (headword === "良い" && /^[よい]い/.test(spoken)) {
    return [
      ...new Set([surfaceReading, ...["よい", "いい"].map((kana) => kana + spoken.slice(2))]),
    ];
  }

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
      .filter((stem) => spoken.startsWith(toHira(prefix + stem)))
      .sort((a, b) => b.length - a.length)[0];
    if (read === undefined) continue;
    const rest = surfaceReading.slice(prefix.length + read.length);
    return [...new Set([surfaceReading, ...stems.map((stem) => prefix + stem + rest)])];
  }

  // An old spelling (給ふ, たまう) has no reading with its ending to compare.
  const known = stems.length === 0 || stems.some((stem) => isInCount(entry, stem, spoken));
  return known ? [surfaceReading] : [];
}

/**
 * 三匹 is さんびき and 六個 ろっこ. In other words ぎ for き may be another word (気味),
 * but a ぷ for ふ is always the sound after a number: 分 (ふん) in 三分.
 */
function isInCount(entry: DictEntry, kana: string, spoken: string): boolean {
  const counts = entry.senses.some((sense) =>
    sense.partOfSpeech.some((part) => part === "ctr" || part === "num"),
  );
  if (counts && spoken === toHira(kana).replace(/[くちう]$/, "っ")) return true;
  const mark = counts ? /^(.)[\u3099\u309A]/ : /^(.)\u309A/;
  const plain = (text: string) => toHira(text).normalize("NFD").replace(mark, "$1");
  return plain(kana) === plain(spoken);
}
