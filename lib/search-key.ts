import { inNewForms } from "@tradersamwise/jiten-reader-core";
import { inOneWidth } from "./one-width";

/**
 * The words of a title, a name or a query, however they are written: in small letters
 * of one width, and with 龍 as 竜. The parts of a foreign name count as words, as in
 * ルイス・キャロル or サン＝テグジュペリ.
 */
export const searchWords = (text: string) =>
  inNewForms(inOneWidth(text))
    .toLowerCase()
    .split(/[\s・=゠]+/)
    .filter(Boolean);

/** What to look for those words in. */
export const searchKey = (text: string) => searchWords(text).join("");
