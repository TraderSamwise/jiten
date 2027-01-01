import { numberInKanji } from "@tradersamwise/jiten-reader-react-native";
import type { DictEntry } from "@/db/types";
import { getAcceptedReadings, toHira } from "@/lib/typing-utils";

/** What makes the vowel of a kana longer. Another え behind せい, or お behind こう, is a new one. */
const LONG_VOWEL = [
  ["あかがさざただなはばぱまやらわゃぁ", "[あー]*"],
  ["いきぎしじちぢにひびぴみりぃ", "[いー]*"],
  ["うくぐすずつづぬふぶぷむゆるゅぅ", "[うー]*"],
  ["えけげせぜてでねへべぺめれぇ", "え*[いー]*"],
  ["おこごそぞとどのほぼぽもよろをょぉ", "お*[うー]*"],
].map(([kana, vowels]) => `[${kana}]${toHira(vowels)}`);
const LONG_VOWELS = new RegExp(LONG_VOWEL.join("|"), "g");

/** Speech recognition writes 3日 for 三日 and ショー for しょう, and may end with 。 */
function plain(text: string): string {
  const numbered = text
    .normalize("NFKC")
    .replace(/[0-9][0-9,]*[万億]?/g, (run) => numberInKanji(run) ?? run);
  const kana = toHira(numbered.replace(/[\p{P}\p{Z}\s~]/gu, "")).toLowerCase();
  return kana.replace(LONG_VOWELS, (sound) => sound[0].padEnd(sound.length, "ー"));
}

/**
 * Whether a transcript is this word, in kana or in any spelling of it. One in kanji counts by its
 * spelling only: 橋 is not 箸, though both are はし and the learner may have meant the right one.
 */
export function isHeardAs(transcript: string, entry: DictEntry): boolean {
  const heard = plain(transcript);
  return heard !== "" && getAcceptedReadings(entry).some((form) => plain(form) === heard);
}
