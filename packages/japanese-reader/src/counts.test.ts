/** The reading of a count that is no word of the dictionary, and which counts get one. */
import Database from "better-sqlite3";
import { afterAll, describe, expect, it } from "vitest";

import { DICT_DB_PATH, EXT_DB_PATH, hasBothDbs } from "../../../test/dictionary-db";
import { countAt, isRestOfRange, readingOfCount } from "./counts";
import { autoLookupWithOffset, selectionLookup, smartLookupWithOffset } from "./lookup";
import type { LookupResult } from "./types";

const HON =
  "いっぽん にほん さんぼん よんほん ごほん ろっぽん ななほん はっぽん きゅうほん じゅっぽん";
const HIKI =
  "いっぴき にひき さんびき よんひき ごひき ろっぴき ななひき はっぴき きゅうひき じゅっぴき";
const NIN = "ひとり ふたり さんにん よにん ごにん ろくにん しちにん はちにん きゅうにん じゅうにん";
const NEN =
  "いちねん にねん さんねん よねん ごねん ろくねん ななねん はちねん きゅうねん じゅうねん";
const SAI =
  "いっさい にさい さんさい よんさい ごさい ろくさい ななさい はっさい きゅうさい じゅっさい";

describe("the reading of a count", () => {
  it.each([
    ["三", "本", HON, "さんぼん"],
    ["十八", "歳", SAI, "じゅうはっさい"],
    ["二十一", "本", HON, "にじゅういっぽん"],
    ["四十", "本", HON, "よんじゅっぽん"],
    ["百", "本", HON, "ひゃっぽん"],
    ["三百", "匹", HIKI, "さんびゃっぴき"],
    ["百十", "匹", HIKI, "ひゃくじゅっぴき"],
    ["二百四十", "歳", SAI, "にひゃくよんじゅっさい"],
    ["二千", "本", HON, "にせんぼん"],
    ["三千", "匹", HIKI, "さんぜんびき"],
    ["一", "人", NIN, "ひとり"],
    ["十一", "人", NIN, "じゅういちにん"],
    ["百二", "人", NIN, "ひゃくににん"],
    ["二十四", "人", NIN, "にじゅうよにん"],
    ["百", "人", NIN, "ひゃくにん"],
    ["千", "人", NIN, "せんにん"],
    ["千九百九十四", "年", NEN, "せんきゅうひゃくきゅうじゅうよねん"],
    ["三万", "人", NIN, "さんまんにん"],
    ["一万", "本", HON, "いちまんぼん"],
    ["一億二千万", "人", NIN, "いちおくにせんまんにん"],
    ["二億", "人", NIN, "におくにん"],
    ["二億", "本", HON, null],
    ["二千", "階", "いっかい にかい さんがい よんかい ごかい ろっかい", null],
  ])("%s%s", (number, counter, toTen, reading) => {
    expect(readingOfCount(number, counter, toTen.split(" "))).toBe(reading);
  });
});

describe("the rest of a range", () => {
  it.each([
    ["十四、", "五"],
    ["二十四、", "五"],
    ["百四、", "五十"],
    ["25、", "6"],
    ["１２，", "３"],
    ["11・", "2"],
    ["一九九五、", "六"],
    ["二〇一四、", "五"],
    ["一万二、", "三千"],
    ["十四、", "五万"],
    ["百二、", "三十万"],
    ["千四、", "五百万"],
    ["3万5、", "6千"],
    ["1万2、", "3,000"],
    ["1億2、", "3千万"],
    ["3兆5、", "6千億"],
  ])("%s%s", (before, number) => expect(isRestOfRange(before, number)).toBe(true));

  it.each([
    ["二、", "三"],
    ["四、", "五万"],
    ["2,", "3"],
    ["10、", "11"],
    ["21、", "22"],
    ["二十一、", "二十二"],
    ["十四、", "七"],
    ["十一、", "二十"],
    ["12,", "300"],
    ["十四", "五"],
  ])("is not in %s%s", (before, number) => expect(isRestOfRange(before, number)).toBe(false));
});

describe("the count under a tap", () => {
  const found = (marked: string) => {
    const count = countAt(marked.replace("|", ""), marked.indexOf("|"));
    return count && [count.number, count.counter];
  };

  it.each([
    ["彼は|18歳で", ["十八", "歳"]],
    ["彼は1|８歳で", ["十八", "歳"]],
    ["２０10|年に", ["二千十", "年"]],
    ["３|週間後", ["三", "週間"]],
    ["2,|3人で", ["三", "人"]],
    ["1,|500円の", ["千五百", "円"]],
    ["１２，３４５|円の", ["一万二千三百四十五", "円"]],
    ["3|万人の", ["三万", "人"]],
    ["1万|5000円の", ["一万五千", "円"]],
    ["|8千円で", ["八千", "円"]],
    ["1000|万円で", ["一千万", "円"]],
    ["1500|万円で", ["千五百万", "円"]],
    ["1億2,|500万円で", ["一億二千五百万", "円"]],
    ["三〇|万円で", ["三十万", "円"]],
    ["あと十|分一人で", ["十", "分"]],
    ["23|分15秒", ["二十三", "分"]],
    ["60|分1,000円", ["六十", "分"]],
    ["25|分1セット", ["二十五", "分"]],
    ["十五|分一〇秒", ["十五", "分"]],
    ["一九|四五年に", ["千九百四十五", "年"]],
    ["二〇|一〇年に", ["二千十", "年"]],
    ["三|〇歳の", ["三十", "歳"]],
    ["日数|四週間の", ["四", "週間"]],
    ["定數五|百年を", ["五百", "年"]],
  ])("%s", (marked, count) => expect(found(marked)).toEqual(count));

  it.each([
    "3.|5倍の",
    "1・|25倍の",
    "1、|500円の",
    "何|百人もの",
    "數|百人もの",
    "数|10人の",
    "何|一人として",
    "2.5|万人の",
    "1兆|5000億円の",
    "1兆2,|500億円の",
    "1、|500万円の",
    "五万|分一の",
    "一、|五〇〇円の",
    "|万人の",
    "八|五年の",
    "1234,|500円の",
    "二|三人の",
    "4|0分の1に",
    "|007号の",
    "|0歳の",
  ])("is none in %s", (marked) => expect(found(marked)).toBeNull());
});

const open = (path: string) => (hasBothDbs ? new Database(path, { readonly: true }) : null);
const dict = open(DICT_DB_PATH);
const ext = open(EXT_DB_PATH);
afterAll(() => {
  dict?.close();
  ext?.close();
});
const wrap = (db: Database.Database) => ({
  getAllAsync: async <T>(sql: string, params: unknown[] = []) =>
    db.prepare(sql).all(...params) as T[],
  getFirstAsync: async <T>(sql: string, params: unknown[] = []) =>
    (db.prepare(sql).get(...params) as T) ?? null,
});

const shown = ({ matchedText, entries, countReading }: LookupResult) => [
  matchedText,
  entries[0]?.kanji[0]?.text,
  entries[0]?.kana[0]?.text,
  countReading,
];

describe.skipIf(!hasBothDbs)("a tap on a count", () => {
  const tap = async (marked: string, lookup = smartLookupWithOffset) =>
    shown((await lookup(marked.replace("|", ""), marked.indexOf("|"), wrap(dict!), wrap(ext!)))[0]);

  it.each([
    ["彼は|18歳です", "18歳", "歳", "さい", "じゅうはっさい"],
    ["彼は１８|歳です", "１８歳", "歳", "さい", "じゅうはっさい"],
    ["役員|十二人の", "十二人", "人", "にん", "じゅうににん"],
    ["本を三|冊買う", "三冊", "冊", "さつ", "さんさつ"],
    ["|15分ほど", "15分", "分", "ふん", "じゅうごふん"],
    ["柱は１０|本の", "１０本", "本", "ほん", "じゅっぽん"],
    ["人口は3|00万人だ", "300万人", "人", "にん", "さんびゃくまんにん"],
    ["一九四|五年に", "一九四五年", "年", "ねん", "せんきゅうひゃくよんじゅうごねん"],
    ["２1|番の", "２1番", "番", "ばん", "にじゅういちばん"],
    ["十二|人目の", "十二人", "人", "にん", "じゅうににん"],
    ["二|夜の", "二夜", "夜", "や", "にや"],
    ["定価|５００円", "５００円", "円", "えん", "ごひゃくえん"],
    ["定価５|００円", "５００円", "円", "えん", "ごひゃくえん"],
    ["定価|１５００円", "１５００円", "円", "えん", "せんごひゃくえん"],
    ["定価１|５００円", "１５００円", "円", "えん", "せんごひゃくえん"],
  ])("%s opens the counter", async (marked, span, kanji, kana, reading) => {
    expect(await tap(marked)).toEqual([span, kanji, kana, reading]);
  });

  it.each([
    ["|二十歳の", "二十歳", "はたち"],
    ["２０|歳未満の", "２０歳", "はたち"],
    ["２|分進む", "２分", "にふん"],
    ["高校2|年生だ", "2年生", "にねんせい"],
    ["|三本の", "三本", "さんぼん"],
    ["腹八|分目に", "腹八分目", "はらはちぶんめ"],
    ["第|2分団の", "第2", "だいに"],
    ["第2|分団の", "分団", "ぶんだん"],
    ["十四、五|歳の", "歳", "さい"],
    ["十四、|五歳の", "五", "ご"],
    ["十二、三|人の", "人", "にん"],
    ["十二、|三人の", "三", "さん"],
    ["十二、|三年生の", "三", "さん"],
    ["二、|三人の", "三人", "さんにん"],
    ["|十八番だ", "十八番", "おはこ"],
    ["3|番組の", "番組", "ばんぐみ"],
    ["20|年間も", "年間", "ねんかん"],
    // ５０ is common and ５００ is not marked so, but no word stops inside a number.
    ["定価|５００ドル", "５００", "ごひゃく"],
    ["値段は|８００", "８００", "はっぴゃく"],
    ["値段は８０|０", "８００", "はっぴゃく"],
    // 後 and 間 behind a length of time, and longer words.
    ["六ヶ月|間も", "間", "かん"],
    ["十日|間の", "間", "かん"],
    ["二日|後に", "後", "ご"],
    ["二日後|に来た", "に", "に"],
    ["五分|後から", "後", "ご"],
    ["三年|間の", "年間", "ねんかん"],
    ["半年|後に", "後", "ご"],
    ["一時間半|後の", "後", "ご"],
    ["一番|後ろの", "後ろ", "うしろ"],
    ["二日の|後に", "後に", "のちに"],
    ["五分|間隔で", "間隔", "かんかく"],
    ["二日|間も", "二日間", "ふつかかん"],
    ["４０|分の１だ", "分の１", "ぶんのいち"],
  ])("%s is a word as before", async (marked, span, kana) => {
    const [matched, , reading, count] = await tap(marked);
    expect([matched, reading, count]).toEqual([span, kana, undefined]);
  });

  it("is not a surname in auto mode, where 五十人 is いとひと", async () => {
    expect(await tap("|五十人が", autoLookupWithOffset)).toEqual([
      "五十人",
      "人",
      "にん",
      "ごじゅうにん",
    ]);
  });

  it("comes second to a name that people were seen with, 八代 やしろ", async () => {
    const [top] = await autoLookupWithOffset("八代さんは", 0, wrap(dict!), wrap(ext!));
    const offered = [top.lookupKind, ...(top.alternateResults ?? []).map((r) => r.countReading)];
    expect(offered).toEqual(["name", undefined, "はちだい"]);
  });

  it("gives 後 and 間 behind a length of time in auto mode too", async () => {
    expect((await tap("二日|後に来た", autoLookupWithOffset)).slice(0, 3)).toEqual([
      "後",
      "後",
      "ご",
    ]);
    expect((await tap("六ヶ月|間も", autoLookupWithOffset)).slice(0, 3)).toEqual([
      "間",
      "間",
      "かん",
    ]);
  });

  it.each([
    ["この数年", "間に", "数年間"],
    ["あの三日", "間の", "間"],
    ["六ヶ月", "間に", "間"],
    ["十年", "後の", "年後"],
    ["二日", "後に", "後"],
    ["そのすぐ", "後に", "後に"],
  ])("begins right where the selection does, %s|%s", async (prefix, text, word) => {
    const found: string[] = [];
    await selectionLookup(text, wrap(dict!), ({ matchedText }) => found.push(matchedText), {
      prefix,
      extendedDb: wrap(ext!),
    });
    expect(found[0]).toBe(word);
  });

  it.each([
    ["", "１５００", "年に", ["１", "５００"]],
    ["定価", "１", "５００円", ["１"]],
    ["は１", "２", "３４", ["２"]],
    ["は２", "０", "２６年", ["０"]],
    // What is selected is the question.
    ["定価", "５０", "０円", ["５０", "５００"]],
  ])(
    "finds no word that stops inside a number for %s|%s|%s",
    async (prefix, text, suffix, words) => {
      const found: string[] = [];
      await selectionLookup(text, wrap(dict!), ({ matchedText }) => found.push(matchedText), {
        prefix,
        suffix,
        extendedDb: wrap(ext!),
      });
      expect(found).toEqual(words);
    },
  );

  it("is no name of a word that begins in it, 年生", async () => {
    expect((await tap("小学6|年生が", autoLookupWithOffset))[0]).toBe("6年");
  });

  it.each([
    ["百四、五十人", "人", "にん"],
    ["二十三、四年前", "年", "ねん"],
    ["３種類の種類", "種類", "しゅるい"],
  ])("leaves the counter in the drag %s", async (text, word, kana) => {
    const found: LookupResult[] = [];
    await selectionLookup(text, wrap(dict!), (result) => found.push(result), {
      extendedDb: wrap(ext!),
    });
    const alone = found.find(({ matchedText }) => matchedText === word);
    expect(alone?.entries[0].kana[0].text).toBe(kana);
  });

  it.each([
    ["六ヶ月間も", "間", "かん"],
    ["三年間の", "間", "かん"],
    ["二日後に", "後", "ご"],
    ["二週間後で", "後", "ご"],
    ["３年後輩", "後輩", "こうはい"],
    ["二人の間", "間", "あいだ"],
  ])("gives 後 and 間 in the drag %s", async (text, word, kana) => {
    const found: LookupResult[] = [];
    await selectionLookup(text, wrap(dict!), (result) => found.push(result), {
      extendedDb: wrap(ext!),
    });
    const alone = found.find(({ matchedText }) => matchedText === word);
    expect(alone?.entries[0].kana[0].text).toBe(kana);
  });

  it.each([
    ["18歳で三冊", ["18歳 じゅうはっさい", "で", "三冊 さんさつ"]],
    ["18歳と19歳", ["18歳 じゅうはっさい", "と", "19歳 じゅうきゅうさい"]],
    ["18歳は18歳だ", ["18歳 じゅうはっさい", "は", "だ"]],
    ["十二、三人", ["十二", "三", "人"]],
    ["6年生の妹", ["6年 ろくねん", "年生", "の", "妹"]],
    ["15分間", ["15分 じゅうごふん", "分間"]],
    ["5分間", ["5分", "分間"]],
    ["3分だけ", ["3分", "だけ"]],
    ["一時間後にどんな", ["一時間", "後", "に", "どんな"]],
    ["10分後には", ["10分", "後", "には"]],
    ["１５００ドル", ["１", "５００", "ドル"]],
    ["七日間にわたって", ["七日", "間", "にわたって"]],
    ["12人中", ["12人 じゅうににん", "中"]],
    ["100人中15人", ["100人 ひゃくにん", "中", "15人 じゅうごにん"]],
    ["50人中3人", ["50人 ごじゅうにん", "中", "3人"]],
    ["五十人中三十人", ["五十人 ごじゅうにん", "中", "三十人 さんじゅうにん"]],
    ["第21回", ["第", "21回 にじゅういっかい"]],
    ["2005年頃", ["2005年 にせんごねん", "頃"]],
    ["1995年生まれ", ["1995年 せんきゅうひゃくきゅうじゅうごねん", "生まれ"]],
    ["１０本の柱", ["１０本 じゅっぽん", "の", "柱"]],
  ])("is one word of the drag %s", async (text, words) => {
    const found: string[] = [];
    await selectionLookup(
      text,
      wrap(dict!),
      ({ matchedText, countReading }) =>
        found.push(countReading ? `${matchedText} ${countReading}` : matchedText),
      { extendedDb: wrap(ext!) },
    );
    expect(found).toEqual(words);
  });
});
