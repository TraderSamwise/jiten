import { numberInKanji } from "@tradersamwise/jiten-reader-react-native";
import type { DictEntry } from "@/db/types";
import { getAcceptedReadings, toHira } from "@/lib/typing-utils";

/** Speech recognition writes 3日 for 三日, half or full width as it likes, and may end with 。 */
function plain(text: string): string {
  const bare = text.normalize("NFKC").replace(/[\p{P}\p{Z}\s~]/gu, "");
  return toHira(bare.replace(/[0-9]+/g, (run) => numberInKanji(run) ?? run)).toLowerCase();
}

/**
 * Whether a transcript is this word, in kana or in any spelling of it. One in kanji counts by its
 * spelling only: 橋 is not 箸, though both are はし and the learner may have meant the right one.
 */
export function isHeardAs(transcript: string, entry: DictEntry): boolean {
  const heard = plain(transcript);
  return heard !== "" && getAcceptedReadings(entry).some((form) => plain(form) === heard);
}
