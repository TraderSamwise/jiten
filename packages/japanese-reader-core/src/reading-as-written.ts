/** Not the ヶ of 一ヶ月, which is read か or が. */
const KANA = /[ぁ-ゖァ-ヴー]+/g;
const inHiragana = (text: string) =>
  text.replace(/[ァ-ヴ]/g, (kana) => String.fromCharCode(kana.charCodeAt(0) - 0x60));

/** Whether `reading` has the kana of `spelling` in their places: よいてんき has those of 良い天気, and not of いい天気. */
function hasKanaOf(spelling: string, reading: string): boolean {
  let pattern = "";
  let end = 0;
  for (const { 0: kana, index } of spelling.matchAll(KANA)) {
    pattern += (index > end ? ".+" : "") + inHiragana(kana);
    end = index + kana.length;
  }
  if (end < spelling.length) pattern += ".+";
  return new RegExp(`^${pattern}$`).test(inHiragana(reading));
}

/**
 * The reading of a dictionary entry that goes with one of its spellings. The entry of いい天気 is read よいてんき first, and
 * that of 調子がよい ちょうしがいい. The first is right for a spelling that has no such kana, 良い天気, and where none fits.
 *
 * いい has no forms, so 良く and 良かった are of よい (`isInflected`).
 */
export function readingAsWritten(
  spelling: string,
  readings: readonly string[],
  isInflected = false,
): string | undefined {
  if (readings.length < 2) return readings[0];
  const isOfYoi = (reading: string) =>
    reading.endsWith("いい") && readings.includes(`${reading.slice(0, -2)}よい`);
  const inUse = isInflected ? readings.filter((reading) => !isOfYoi(reading)) : readings;
  if (!/[ぁ-ゖァ-ヴ]/.test(spelling)) return inUse[0];
  return inUse.find((reading) => hasKanaOf(spelling, reading)) ?? inUse[0];
}
