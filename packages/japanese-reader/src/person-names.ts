/**
 * Which names without a count are people that a text speaks of: 関羽, 孫権 and 管仲, and 典膳 in an older novel. Nobody of
 * today was seen with them, and a tap had 関 and 羽. Three things together say it, and none of them alone: both kanji are
 * read on, かんう, where a surname or a given name of the same kanji is mostly not; the data has that reading as a person;
 * and the text has the name again and again. See reader-lookup-decisions.md.
 */
import { decodeHtmlEntities, inNewForms } from "@tradersamwise/jiten-reader-core";
import { toHiragana } from "wanakana";

import type { ReaderSqlDb } from "./backend";
import { getKanjiBatchAsync } from "./furigana-db";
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

/** Whether two readings are the same but for the voice behind their first kana, けいし and けいじ. */
function differOnlyInVoice(a: string, b: string): boolean {
  const unvoiced = (kana: string) =>
    kana[0] +
    kana
      .slice(1)
      .normalize("NFD")
      .replace(/[\u3099\u309a]/g, "");
  return unvoiced(a) === unvoiced(b);
}

interface ListedName {
  kana: string;
  nameType?: string | null;
  freq?: number | null;
  /** Whether it is proved a place, which the data need not say. */
  isPlace?: boolean;
}

const isPerson = ({ nameType }: ListedName) =>
  /given|masc|person|unclass/.test(nameType ?? "") && !/surname/.test(nameType ?? "");

/** Whether nobody was seen with a name of two kanji that is no place either. 旭川 is きょくせん too, and means the place. */
const isOfNobodySeen = (name: string, listed: readonly ListedName[]) =>
  /^\p{Script=Han}{2}$/u.test(name) &&
  !listed.some(
    ({ freq, nameType, isPlace }) =>
      (freq ?? 0) > 0 || isPlace || /place|station/.test(nameType ?? ""),
  );

/**
 * Of each of `names` that nobody was seen with, the entry that is a person read on, 関羽 かんう beside せきわ. A woman's
 * name stays what it is beside a mere given name, 静葉 しずは beside せいよう, but not 晏子 あこ beside あんし.
 */
export async function personsReadOn<T extends ListedName>(
  dictDb: ReaderSqlDb,
  names: ReadonlyMap<string, readonly T[]>,
): Promise<Map<string, T>> {
  const persons = new Map<string, T>();
  const asked = [...names].flatMap(([name, listed]) => {
    const isWoman = listed.some(({ nameType }) => /fem/.test(nameType ?? ""));
    const people = listed.filter(
      (entry) => isPerson(entry) && !(isWoman && /given|masc/.test(entry.nameType ?? "")),
    );
    return isOfNobodySeen(name, listed) && people.length > 0 ? [{ name, people }] : [];
  });
  const kanji = [...new Set(asked.flatMap(({ name }) => [...name]))];
  const readings = new Map(
    (await getKanjiBatchAsync(dictDb, kanji)).map(({ literal, readingsOn }) => [
      literal,
      readingsOn,
    ]),
  );
  for (const { name, people } of asked) {
    const [first, second] = [...name].map((kanji) => readings.get(kanji) ?? []);
    const readOn = people.filter(({ kana }) =>
      kana.split(/[,、]\s*/).some((reading) => isReadOn(toHiragana(reading), first, second)),
    );
    // 啓士 is the given name けいじ, though けいし is in the data too and comes before it.
    const person =
      readOn.find(
        ({ kana, nameType }) =>
          /given|masc/.test(nameType ?? "") && differOnlyInVoice(kana, readOn[0].kana),
      ) ?? readOn[0];
    if (person) persons.set(name, person);
  }
  for (const [name, readings] of await readingsOfLongerWords(dictDb, [...persons.keys()])) {
    const read = persons
      .get(name)!
      .kana.split(/[,、]\s*/)
      .map((kana) => toHiragana(kana));
    // 大英 is no たいえい, as 大英帝国 is だいえいていこく, and 猶一 no ゆういち, as 猶一層 is なおいっそう.
    if (!readings.some((word) => read.some((kana) => word.startsWith(kana)))) persons.delete(name);
  }
  return persons;
}

/** How the words of the dictionary are read that begin with each of `names`, for those with any. */
async function readingsOfLongerWords(
  dictDb: ReaderSqlDb,
  names: readonly string[],
): Promise<Map<string, string[]>> {
  const readings = new Map<string, string[]>();
  for (let i = 0; i < names.length; i += 100) {
    const batch = names.slice(i, i + 100);
    const rows = await dictDb.getAllAsync<{ text: string; kana: string }>(
      `SELECT k.text, a.text AS kana FROM kanji k JOIN kana a ON a.entry_id = k.entry_id
       WHERE ${batch.map(() => "(k.text > ? AND k.text < ?)").join(" OR ")}`,
      batch.flatMap((name) => [name, `${name}\uffff`]),
    );
    for (const { text, kana } of rows) {
      const name = batch.find((begin) => text.startsWith(begin))!;
      readings.set(name, [...(readings.get(name) ?? []), toHiragana(kana)]);
    }
  }
  return readings;
}

/** The text around a tap, asked only where a name may be a person. */
export type TextNear = () => string;

/** What the page shows of `html`, without its readings. The place of a tap counts these characters. */
export const textWithSpaces = (html: string): string =>
  decodeHtmlEntities(html.replace(/<(r[tp])\b[^>]*>[\s\S]*?<\/\1>|<[^>]*>/g, ""));

/** The same in one line. */
export const shownText = (html: string): string => textWithSpaces(html).replace(/\s/g, "");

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
  const listed = names.filter(({ kanji }) => kanji === name);
  if (!isOfNobodySeen(name, names) || !listed.some(isPerson)) return null;
  const text = textNear();
  const times = (written: string) => written.split(name).length - 1;
  // 關羽 on the page is 関羽 in the data.
  if (Math.max(times(text), times(inNewForms(text))) < TIMES_NEAR) return null;
  return (await personsReadOn(dictDb, new Map([[name, listed]]))).get(name) ?? null;
}
