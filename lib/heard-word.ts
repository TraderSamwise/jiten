import { numberInKanji } from "@tradersamwise/jiten-reader-react-native";
import type { DictEntry } from "@/db/types";
import { inOneWidth } from "@/lib/one-width";
import { getAcceptedReadings, toHira } from "@/lib/typing-utils";

/** What makes the vowel of a kana longer. Another え behind せい, or お behind こう, is a new one. */
const LONG_VOWEL = [
  ["あかがさざただなはばぱまやらわゃぁ", "[あー]*"],
  ["いきぎしじちぢにひびぴみりぃ", "[いー]*"],
  ["うくぐすずつづぬふぶぷむゆるゅぅゔ", "[うー]*"],
  ["えけげせぜてでねへべぺめれぇ", "え*[いー]*"],
  ["おこごそぞとどのほぼぽもよろをょぉ", "お*[うー]*"],
].map(([kana, vowels]) => `[${kana}]${toHira(vowels)}`);
const LONG_VOWELS = new RegExp(LONG_VOWEL.join("|"), "g");

/** Speech recognition writes 3日 for 三日, and may end with 。 */
export function plainSpelling(text: string): string {
  const numbered = inOneWidth(text).replace(
    /[0-9]+(?:,[0-9]+)*[万億]?/g,
    (run) => numberInKanji(run) ?? run.replace(/^0$/, "〇"),
  );
  return numbered.replace(/[^\P{P}%&]|[\p{Z}\s~]/gu, "");
}

/** Kana by their sound, as ショー may stand for しょう. Kanji stay as they are. */
export function soundOf(text: string): string {
  const kana = toHira(plainSpelling(text)).toLowerCase();
  return kana.replace(LONG_VOWELS, (sound) => sound[0].padEnd(sound.length, "ー"));
}

/** Whether a transcript is this word, in kana or in any spelling of it. */
export function isHeardAs(transcript: string, entry: DictEntry): boolean {
  const heard = soundOf(transcript);
  return heard !== "" && getAcceptedReadings(entry).some((form) => soundOf(form) === heard);
}
