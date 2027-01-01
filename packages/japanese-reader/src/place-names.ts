/**
 * Which names are places that a page means. Nobody is counted with 新宿 and 池袋, as the counts are of people, and the data
 * has あらじゅく first. But it lists 新宿駅 and 帯広市 too, and those say that it is a real place and how it is read. A tap, a
 * drag and the furigana ask this. See reader-lookup-decisions.md.
 */
import { PROFESSION, TITLE } from "./auto-name";
import type { ReaderSqlDb } from "./backend";

/** What stands behind a place in its second entry, a city before a station. */
const BEHIND_PLACE: ReadonlyMap<string, string> = new Map([
  ["市", "し"],
  ["区", "く"],
  ["県", "けん"],
  ["駅", "えき"],
]);
const STATION = "駅";
/**
 * Places in the kanji of a word that comes first in the dictionary and that a text hardly ever means: 上野 is こうずけ there,
 * a province, 上田 じょうでん, a good field, and 河内 ハノイ.
 */
const PLACE_OVER_WORD: ReadonlyMap<string, string> = new Map([
  ["上野", "うえの"],
  ["上田", "うえだ"],
  ["下田", "しもだ"],
  ["宮城", "みやぎ"],
  ["河内", "かわち"],
  ["春日", "かすが"],
  ["東山", "ひがしやま"],
  ["岩国", "いわくに"],
  ["岩倉", "いわくら"],
  ["大洲", "おおず"],
  ["都城", "みやこのじょう"],
  ["向日", "むこう"],
  ["名寄", "なよろ"],
  ["三宮", "さんのみや"],
  ["二宮", "にのみや"],
  ["安土", "あづち"],
  ["鞍馬", "くらま"],
  ["烏丸", "からすま"],
  ["舎人", "とねり"],
  ["鶯谷", "うぐいすだに"],
  ["水道橋", "すいどうばし"],
  ["大分", "おおいた"],
  ["三重", "みえ"],
]);
/** And not 行う, 来襲, 帰結, 着る, いくつ and いったん. */
const GOES_OR_LIVES =
  "(?:行(?:[かくけこ]|き(?!渡|届|わた)|っ[たて])|い(?:っ[たて](?!ん)|く(?![つら])|きま|きた)|来(?:[たてまる]|な[いか])|住|" +
  "着(?:い|く(?!ず)|き(?!込))|帰(?!結)|戻[っりるら]|向か(?!い合)|引っ?越|旅行|出張)";
/** What stands behind some of them where they are the place. 大分 is mostly だいぶ, 三重 さんじゅう, and 宮城前 きゅうじょうまえ. */
const ONLY_BEFORE: ReadonlyMap<string, RegExp> = new Map([
  ["上野", /^(?!介|守|の?国(?![際立]))/],
  ["宮城", /^(?!前|内|門|外苑|遥拝|へ参|を拝|の(?:[森門濠堀]|二重橋))/],
  ["春日", /^(?!の[候光]|遅)/],
  ["名寄", /^(?!帳)/],
  [
    "大分",
    new RegExp(
      `^(?:から(?!だ|い|か[わっいう]|[まんっ]|く[なて])|まで|で(?:[はもの、。]|す|し[たょ]|\\p{Script=Han})|へ(?:[はもの、。]|\\p{Script=Han})|` +
        `に(?:[はも]|${GOES_OR_LIVES}|い(?:る|た|ま[すし])|あ[るりっ])|を(?:出|離|訪|旅)|出身|空港|駅|市内)`,
      "u",
    ),
  ],
  [
    "三重",
    new RegExp(
      `^(?:から(?:来|帰|戻|参|通|引っ?越)|では、|(?:へ|まで|に(?:は|も)?)${GOES_OR_LIVES}|出身|市内)`,
    ),
  ],
]);

/** How a place is read whose kanji the dictionary has as another word first, with `behind` behind it, or null. */
export function placeOverWord(word: string, behind: string): string | null {
  if (ONLY_BEFORE.get(word)?.test(behind) === false) return null;
  return PLACE_OVER_WORD.get(word) ?? null;
}

/** Whether `name` is such a place with its kind behind it, 三宮駅. */
export const isPlaceOverWordWithKind = (name: string) =>
  /^.{2,}[駅市区町]$/u.test(name) && PLACE_OVER_WORD.has(name.slice(0, -1));

/**
 * 向島駅 むかいじま is in Kyoto, and a book means the quarter of Tokyo, whose stations are 東向島 and 曳舟. The others are
 * cities and wards that more people are called otherwise than `SELDOM_A_PERSON` allows, or that only a ward proves.
 */
const READ_BY_HAND: ReadonlyMap<string, string> = new Map([
  ...PLACE_OVER_WORD,
  ["向島", "むこうじま"],
  ["亀岡", "かめおか"],
  ["小浜", "おばま"],
  ["国分", "こくぶ"],
  ["江東", "こうとう"],
  ["生野", "いくの"],
  ["磯子", "いそご"],
  ["下京", "しもぎょう"],
  ["名東", "めいとう"],
]);
/** With a city behind it, a name is the place up to so many people: 西宮 and 尼崎, but not 熊谷 and 三田. */
const SELDOM_A_PERSON = 16;
/** 秦野屋 はたのや is a merchant in 89 of the 92 places of the books. */
const RATHER_A_PERSON = "秦野";

interface ListedName {
  kana: string;
  nameType: string | null;
  freq?: number | null;
}

const isGivenName = ({ nameType }: ListedName) => /given|fem|masc/.test(nameType ?? "");

/** In two kanji or more, with the small words that stand in the names of places, 自由が丘 and 市ヶ谷. */
export const SPELLED_LIKE_PLACE = /^\p{Script=Han}(?:[ヶケヵノのがツ]?\p{Script=Han})+$/u;

const timesSeen = (listed: readonly ListedName[]) =>
  Math.max(0, ...listed.map(({ freq }) => freq ?? 0));

/** Whether `name` can be proved a place: spelled like one, listed as one, and hardly anyone was seen with it. */
function mayBePlace(name: string, listed: readonly ListedName[]): boolean {
  return (
    SPELLED_LIKE_PLACE.test(name) &&
    name !== RATHER_A_PERSON &&
    listed.some(({ nameType }) => /place/.test(nameType ?? "")) &&
    timesSeen(listed) <= SELDOM_A_PERSON
  );
}

/** The reading of each of `names` that a second entry proves a place. None where that fails. */
export async function readingsOfPlaces(
  db: ReaderSqlDb,
  names: ReadonlyMap<string, readonly ListedName[]>,
): Promise<Map<string, string>> {
  const proven = new Map<string, string>();
  for (const [name, listed] of names) {
    const byHand = READ_BY_HAND.get(name);
    if (byHand && listed.some(({ kana }) => kana === byHand)) proven.set(name, byHand);
  }
  const asked = [...names].filter(
    ([name, listed]) => !proven.has(name) && mayBePlace(name, listed),
  );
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
    const isPersonToo = timesSeen(listed) > 0;
    for (const [kind, ending] of BEHIND_PLACE) {
      // 上地区 is 上 and 地区, and a station has the name of whoever lived there.
      if (isPersonToo && (kind === STATION || kind === "区")) continue;
      // 波子 is a woman, though はし is a station, and 今船 two words. With a city behind it a name stays, 熱海.
      if (kind === STATION && (name.startsWith("今") || listed.some(isGivenName))) continue;
      if (kind === "区" && asWard.length > 0) continue;
      const read = readWith(name, kind, ending).find((kana) =>
        listed.some((other) => other.kana === kana),
      );
      if (!read || (asWard.length > 0 && !asWard.includes(read))) continue;
      proven.set(name, read);
      break;
    }
  }
  return proven;
}

/** A title, or what somebody is, behind a name: 西宮さん is にしみや, and the city にしのみや. */
export const isPersonBefore = (behind: string) => TITLE.test(behind) || PROFESSION.test(behind);

/** Whether people with the name of a place are clearly called otherwise, にしみや but not かみおか in 亀岡, 21 to 16. */
export const isOtherwiseAPerson = (seenAsPerson = 0, seenAsPlace = 0) =>
  seenAsPerson > 1.5 * seenAsPlace;
