import { characterAt, inNewForms, isKanji } from "@tradersamwise/jiten-reader-core";
import { TITLE } from "./auto-name";
import type { LookupResult } from "./types";

type Tap = (text: string, tapOffset: number) => Promise<LookupResult[]>;

/**
 * The answer to a tap, or that to the same text in new forms where a word in old forms is there: the
 * dictionary has 讀者 only as 読者. A word of two kanji or more counts if it reaches further than what
 * the page itself spells, もの at 讀者, or as far as a name, さわやま at 澤山. One with a single
 * kanji counts with the kana behind it, 觸れた, and alone where there is nothing or only a name, かずさき at 數.
 * The name is second then, and first before a title, 眞さん.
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
  const reach = after.matchedText.length - before.matchedText.length;
  if ([...after.matchedText].filter(isKanji).length > 1) {
    return reach > 0 || (reach === 0 && isWordForName) ? onPage : asWritten;
  }
  const isBeforeTitle = TITLE.test(
    text.slice((before.matchStart ?? tapOffset) + before.matchedText.length),
  );
  // 惠 and 榮 are people rather than 恵 え and 栄 はやし, which nobody says.
  const isCommon = after.entries.some((entry) => entry.common);
  const isWithNo = after.matchedText.endsWith("の");
  const isAsFar = reach === 0 || (reach > 0 && isWithNo);
  if (isWordForName && isCommon && isAsFar && !isBeforeTitle) return [...onPage, before];
  // 靜か rather than 靜, but 眞 and の are no 真の where 眞 is a word.
  return reach > 0 && !isWithNo && after.lookupKind !== "name" ? onPage : asWritten;
}
