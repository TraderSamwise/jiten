/**
 * Which names without a count are people that a text speaks of: 関羽, 孫権 and 管仲, and 典膳 in an older novel. Nobody of
 * today was seen with them, and a tap had 関 and 羽. Three things together say it, and none of them alone: both kanji are
 * read on, かんう, where a surname or a given name of the same kanji is mostly not; the data has that reading as a person;
 * and the text has the name again and again. See reader-lookup-decisions.md.
 */
import { decodeHtmlEntities, inNewForms } from "@tradersamwise/jiten-reader-core";
import { toHiragana } from "wanakana";

import type { ReaderSqlDb } from "./backend";
import { getKanjiAsync } from "./lookup-db";
import type { ReaderNameEntry } from "./types";

/** How often the name has to stand in the text around the tap, itself included. */
const TIMES_NEAR = 3;
/** How far around the tap that is, in characters to either side. */
export const NEAR = 1500;

const VOICED: Readonly<Record<string, string>> = Object.fromEntries(
  [..."かきくけこさしすせそたちつてとはひふへほ"].map((kana, i) => [
    kana,
    [..."がぎぐげござじずぜぞだぢづでどばびぶべぼ"][i],
  ]),
);
const HALF_VOICED: Readonly<Record<string, string>> = {
  は: "ぱ",
  ひ: "ぴ",
  ふ: "ぷ",
  へ: "ぺ",
  ほ: "ぽ",
};

/** Whether `kana` is one on reading after the other, the first maybe shortened, がっ, and the second maybe voiced, ぞう. */
export function isReadOn(
  kana: string,
  first: readonly string[],
  second: readonly string[],
): boolean {
  const inHiragana = (reading: string) => toHiragana(reading.replace(/[-.]/g, ""));
  return first.map(inHiragana).some((front) => {
    const fronts = /.[つちくき]$/.test(front) ? [front, `${front.slice(0, -1)}っ`] : [front];
    return second.map(inHiragana).some((back) => {
      const changed = [VOICED[back[0]], HALF_VOICED[back[0]]].filter(Boolean);
      const backs = [back, ...changed.map((kana) => kana + back.slice(1))];
      return fronts.some((a) => backs.some((b) => a + b === kana));
    });
  });
}

const isPerson = ({ nameType }: ReaderNameEntry) =>
  /given|masc|person|unclass/.test(nameType ?? "") && !/surname/.test(nameType ?? "");

/** The text around a tap, asked only where a name may be a person. */
export type TextNear = () => string;

/** What the page shows of `html`, without its readings, in one line. */
export const shownText = (html: string): string =>
  decodeHtmlEntities(html.replace(/<(r[tp])\b[^>]*>[\s\S]*?<\/\1>|<[^>]*>/g, "")).replace(
    /\s/g,
    "",
  );

/**
 * Of what the page shows, the part near `line`, the text that a tap sends, where it stands nearest to `place`. Nothing if
 * it is not there.
 */
export function textAround(shown: string, line: string, place: number): string {
  const wanted = line.replace(/\s/g, "");
  let at = shown.indexOf(wanted);
  for (let next = at; next >= 0; next = shown.indexOf(wanted, next + 1))
    if (Math.abs(next - place) < Math.abs(at - place)) at = next;
  return at < 0 ? "" : shown.slice(Math.max(0, at - NEAR), at + NEAR);
}

/** Of `names` of one spelling in two kanji, the person that the text near them speaks of, or null. */
export async function personInText(
  names: readonly ReaderNameEntry[],
  textNear: TextNear,
  dictDb: ReaderSqlDb,
): Promise<ReaderNameEntry | null> {
  const name = names[0]?.kanji ?? "";
  if (!/^\p{Script=Han}{2}$/u.test(name)) return null;
  const people = names.filter((entry) => entry.kanji === name && isPerson(entry));
  if (people.length === 0 || names.some(({ freq }) => (freq ?? 0) > 0)) return null;
  // 旭川 is きょくせん too, but where the data has a place, a text speaks of that.
  if (names.some(({ nameType }) => /place|station/.test(nameType ?? ""))) return null;
  const text = textNear();
  const times = (written: string) => written.split(name).length - 1;
  // 關羽 on the page is 関羽 in the data.
  if (Math.max(times(text), times(inNewForms(text))) < TIMES_NEAR) return null;
  const [first, second] = await Promise.all([...name].map((kanji) => getKanjiAsync(dictDb, kanji)));
  if (!first || !second) return null;
  return (
    people.find(({ kana }) =>
      kana
        .split(/[,、]\s*/)
        .some((reading) => isReadOn(toHiragana(reading), first.readingsOn, second.readingsOn)),
    ) ?? null
  );
}
