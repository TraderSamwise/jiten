import { characterAt, inNewForms, isKanji } from "@tradersamwise/jiten-reader-core";
import type { LookupResult } from "./types";
import { wordsInFront } from "./word-and-particle";

type Tap = (text: string, tapOffset: number) => Promise<LookupResult[]>;

/**
 * The answer to a tap, or that to the same text in new forms where a word in old forms is there: the
 * dictionary has 讀者 only as 読者. A word of two kanji or more counts if it reaches further than what
 * the page itself spells, もの at 讀者, or as far as a name, さわやま at 澤山. One with a single
 * kanji counts with the kana behind it, 觸れた, and alone only where there is nothing, since 眞 is
 * まこと and 真 is not.
 */
export async function tapInOldForms(
  text: string,
  tapOffset: number,
  tap: Tap,
): Promise<LookupResult[]> {
  const asWritten = await tap(text, tapOffset);
  if (inNewForms(text) === text) return asWritten;

  // A kanji can be of another length than its new form, 𢌞 and 廻.
  const placeInText: number[] = [];
  let newText = "";
  for (let at = 0; at < text.length; ) {
    const character = characterAt(text, at);
    const newForm = inNewForms(character);
    for (let unit = 0; unit < newForm.length; unit++) placeInText.push(at + unit);
    newText += newForm;
    at += character.length;
  }
  placeInText.push(text.length);

  const newOffset = placeInText.indexOf(tapOffset);
  const asOnPage = (answer: LookupResult): LookupResult => {
    const start = answer.matchStart ?? newOffset;
    const [from, to] = [placeInText[start], placeInText[start + answer.matchedText.length]];
    return {
      ...answer,
      matchStart: from,
      matchedText: text.slice(from, to),
      alternateResults: answer.alternateResults?.map(asOnPage),
    };
  };
  const onPage = (await tap(newText, newOffset)).map(asOnPage);
  if (onPage.length === 0) return asWritten;

  const [before, after] = [asWritten[0], onPage[0]];
  if (inNewForms(after.matchedText) === after.matchedText) return asWritten;
  if (!before) return onPage;
  const isWordForName = before.lookupKind === "name" && after.lookupKind !== "name";
  const isFurther = after.matchedText.length > before.matchedText.length;
  if ([...after.matchedText].filter(isKanji).length < 2) {
    // 樂しみ rather than 樂, and 氣がする rather than 氣, but not a word and a particle, 真の.
    const isWithParticle = wordsInFront(inNewForms(after.matchedText)).length === 1;
    return isFurther && !isWithParticle && after.lookupKind !== "name" ? onPage : asWritten;
  }
  if (isFurther) return onPage;
  if (after.matchedText.length < before.matchedText.length || !isWordForName) return asWritten;
  // 兩國 is a name, りょうごく, and one of the words 両国 is read so too.
  const nameReading = before.nameMatches?.[0]?.kana;
  const isNameOfWord = after.entries.some(({ kana }) => kana.some((k) => k.text === nameReading));
  return isNameOfWord ? asWritten : onPage;
}
