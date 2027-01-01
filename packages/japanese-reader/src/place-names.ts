/**
 * Which names are places that a page means. Nobody is counted with 新宿 and 池袋, as the counts are of people, and the data
 * has あらじゅく first. But it lists 新宿駅 and 帯広市 too, and those say that it is a real place and how it is read. A tap, a
 * drag and the furigana ask this. See reader-lookup-decisions.md.
 */
import type { ReaderSqlDb } from "./backend";

/** What stands behind a place in its second entry, a city before a station. */
const BEHIND_PLACE: ReadonlyMap<string, string> = new Map([
  ["市", "し"],
  ["区", "く"],
  ["県", "けん"],
  ["駅", "えき"],
]);
const STATION = "駅";
/** 向島駅 むかいじま is in Kyoto, and a book means the quarter of Tokyo, whose stations are 東向島 and 曳舟. */
const READ_BY_HAND: ReadonlyMap<string, string> = new Map([["向島", "むこうじま"]]);

interface ListedName {
  kana: string;
  nameType: string | null;
  freq?: number | null;
}

const isGivenName = ({ nameType }: ListedName) => /given|fem|masc/.test(nameType ?? "");

/** In two kanji or more, with the small words that stand in the names of places, 自由が丘 and 市ヶ谷. */
export const SPELLED_LIKE_PLACE = /^\p{Script=Han}(?:[ヶケヵノのがツ]?\p{Script=Han})+$/u;

/** Whether `name` can be proved a place: spelled like one, listed as one, and no one was seen with it. */
function mayBePlace(name: string, listed: readonly ListedName[]): boolean {
  return (
    SPELLED_LIKE_PLACE.test(name) &&
    listed.some(({ nameType }) => /place/.test(nameType ?? "")) &&
    !listed.some(({ freq }) => (freq ?? 0) > 0)
  );
}

/** The reading of each of `names` that a second entry proves a place. None where that fails. */
export async function readingsOfPlaces(
  db: ReaderSqlDb,
  names: ReadonlyMap<string, readonly ListedName[]>,
): Promise<Map<string, string>> {
  const proven = new Map<string, string>();
  const asked = [...names].filter(([name, listed]) => mayBePlace(name, listed));
  const spellings = asked.flatMap(([name]) => [...BEHIND_PLACE.keys()].map((kind) => name + kind));
  const readings = new Map<string, string[]>();
  for (let i = 0; i < spellings.length; i += 500) {
    const batch = spellings.slice(i, i + 500);
    try {
      const rows = await db.getAllAsync<{ kanji: string; kana: string }>(
        `SELECT kanji, kana FROM names WHERE kanji IN (${batch.map(() => "?").join(",")}) ORDER BY id`,
        batch,
      );
      for (const { kanji, kana } of rows)
        readings.set(kanji, [...(readings.get(kanji) ?? []), kana]);
    } catch {
      return proven;
    }
  }
  const readWith = (name: string, kind: string, ending: string) =>
    (readings.get(name + kind) ?? [])
      .filter((kana) => kana.endsWith(ending))
      .map((kana) => kana.slice(0, -ending.length));
  for (const [name, listed] of asked) {
    // 寿町区 and 本町区 are no wards. They prove nothing, nor does 本町駅, which is read otherwise.
    const asWard = name.endsWith("町") ? readWith(name, "区", "く") : [];
    for (const [kind, ending] of BEHIND_PLACE) {
      // 波子 is a woman, though はし is a station, and 今船 two words. With a city behind it a name stays, 熱海.
      if (kind === STATION && (name.startsWith("今") || listed.some(isGivenName))) continue;
      if (kind === "区" && asWard.length > 0) continue;
      const read = readWith(name, kind, ending)
        .map((kana) => READ_BY_HAND.get(name) ?? kana)
        .find((kana) => listed.some((other) => other.kana === kana));
      if (!read || (asWard.length > 0 && !asWard.includes(read))) continue;
      proven.set(name, read);
      break;
    }
  }
  return proven;
}
