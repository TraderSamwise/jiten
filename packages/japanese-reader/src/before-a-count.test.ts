/** JTN-251: 田中 in 田中一人, and not 中一. A name in front of a number keeps its last kanji. */
import Database from "better-sqlite3";
import { afterAll, describe, expect, it } from "vitest";

import { DICT_DB_PATH, EXT_DB_PATH, hasBothDbs } from "../../../test/dictionary-db";
import type { ReaderSqlDb } from "./backend";
import { nameBeforeNumeral } from "./before-a-count";
import { isSaidAsCounted } from "./counts";
import { applyFuriganaToHtml, extractSurfacesFromHtml, resolveFuriganaBatch } from "./furigana";
import { defaultReaderFuriganaSettings } from "./furigana-types";
import { autoLookupInText, autoSelectionLookup, smartLookupWithOffset } from "./lookup";
import type { LookupResult } from "./types";

describe("the name in front of a number", () => {
  it.each([
    ["田中一人", "中一", 1, "田中"],
    ["その田中一人", "中一", 3, "田中"],
    ["諸葛亮一人", "亮一", 2, "諸葛亮"],
    ["田中１人", "中１", 1, "田中"],
  ])("in %s, which %s is cut out of", (text, matchedText, matchStart, name) => {
    expect(nameBeforeNumeral(text, { matchedText, matchStart })?.name).toBe(name);
  });
  it("may be cut by a whole person with a numeral inside, but by no other name or word", () => {
    const as = (nameType: string) => ({
      matchedText: "岡八郎",
      matchStart: 1,
      nameMatches: [{ id: 1, kanji: "岡八郎", kana: "おかはちろう", nameType, translation: null }],
    });
    expect(nameBeforeNumeral("片岡八郎", as("person"))?.name).toBe("片岡");
    expect(nameBeforeNumeral("片岡八郎", as("given"))).toBeNull();
    expect(nameBeforeNumeral("片岡八郎", { ...as("person"), nameMatches: undefined })).toBeNull();
  });
  it.each([
    ["中一の弟", "中一", 0],
    ["の中一", "中一", 1],
    // The word goes on behind the numeral.
    ["黒羽二重", "羽二重", 1],
    ["田中さん", "中", 1],
    ["金五十銭", "五十", 1],
    ["一城一兵", "城一", 1],
  ])("is none in %s for %s", (text, matchedText, matchStart) => {
    expect(nameBeforeNumeral(text, { matchedText, matchStart })).toBeNull();
  });
});

describe("a count that is said otherwise than the dictionary has first", () => {
  it.each([
    ["さんぞく", "さんそく", "足", "そく", true],
    ["はっぽん", "はちほん", "本", "ほん", true],
    ["ななにん", "しちにん", "人", "にん", false],
  ])("%s for %s", (counted, listed, counter, counterReading, isSaid) => {
    expect(isSaidAsCounted(counted, listed, { counter, counterReading })).toBe(isSaid);
  });
});

const raw = hasBothDbs
  ? [DICT_DB_PATH, EXT_DB_PATH].map((path) => new Database(path, { readonly: true }))
  : [];
afterAll(() => raw.forEach((db) => db.close()));
const wrap = (db: Database.Database): ReaderSqlDb => ({
  getAllAsync: async <T>(sql: string, params: unknown[] = []) =>
    db.prepare(sql).all(...params) as T[],
  getFirstAsync: async <T>(sql: string, params: unknown[] = []) =>
    (db.prepare(sql).get(...params) as T) ?? null,
});

describe.skipIf(!hasBothDbs)("a tap on a name in front of a number", () => {
  const show = (result?: LookupResult) =>
    result?.lookupKind === "name"
      ? `${result.matchedText} ${result.nameMatches?.[0]?.kana}`
      : `${result?.matchedText} (${result?.countReading ?? result?.entries[0]?.kana[0]?.text})`;
  /** Taps on each of the first characters of `line`, in a text that has `name` four times besides. */
  const taps = async (line: string, name: string, characters: number) => {
    const text = line + `${name}が来た。`.repeat(4);
    const found = Array.from({ length: characters }, (_, at) =>
      autoLookupInText(line, at, wrap(raw[0]), wrap(raw[1]), () => text),
    );
    return [...new Set((await Promise.all(found)).map(([first]) => show(first)))];
  };

  it.each([
    ["田中一人が来た。", "田中", ["田中 たなか", "一人 (ひとり)"]],
    ["柳生一刀流の", "柳生", ["柳生 やぎゅう", "一刀 (いっとう)"]],
    ["足利一類の", "足利", ["足利 あしかが", "一類 (いちるい)"]],
    ["田中１人が来た。", "田中", ["田中 たなか", "１人 (ひとり)"]],
    // 井上一 is a person of the data.
    ["井上一郎は", "井上", ["井上 いのうえ", "一郎 いちろう"]],
    // 岡八郎 is a person of the data.
    ["片岡八郎は", "片岡", ["片岡 かたおか", "八郎 はちろう"]],
    // 小平二 is a given name.
    ["小平二冊の本", "小平", ["小平 こだいら", "二冊 (にさつ)"]],
    // 三木三 is a given name, and 志保三 a woman's.
    ["三木三郎は", "三木三郎", ["三木 みき", "木 (もく)", "三郎 (さぶろう)"]],
    ["志保三十六、", "志保", ["志保 しほ", "三十 (さんじゅう)", "十六 (じゅうろく)"]],
    // Nobody else was seen with the whole.
    ["鈴木一は", "鈴木", ["鈴木 すずき", "一 (いち)", "は (は)"]],
    // Proved by the text.
    ["関羽一人が来た。", "関羽", ["関羽 かんう", "一人 (ひとり)"]],
    ["曹操三人が来た。", "曹操", ["曹操 そうそう", "三人 (さんにん)"]],
    ["柏軒七歳、", "柏軒", ["柏軒 はくけん", "七歳 (ななさい)"]],
    // 春二 is a given name.
    ["春二月の", "小春", ["春 (はる)", "二月 (にがつ)", "の (の)"]],
    // 徳三 is seen today, and 玄徳 is not.
    ["玄徳三顧の礼", "玄徳", ["玄徳 げんとく", "三顧の礼 (さんこのれい)"]],
  ])("has the name and the count, %s", async (line, name, expected) => {
    expect(await taps(line, name, 4)).toEqual(expected);
  });

  it.each([
    ["中一の弟が", "中一", 2, ["中一 (ちゅういち)"]],
    ["日本一の", "日本", 3, ["日本一 (にほんいち)"]],
    ["黒羽二重の", "黒羽", 4, ["黒羽 くろは", "羽二重 (はぶたえ)"]],
    ["保己一である。", "保己", 1, ["保己一 ほきいち"]],
    ["子鉄三郎は", "子鉄", 4, ["子 (し)", "鉄三郎 てつさぶろう"]],
    // A given name, though people are called 久仁.
    ["久仁一は", "久仁", 1, ["久仁一 くにいち"]],
    ["金田一本人が", "金田一", 3, ["金田一 きんだいち"]],
    ["森安五郎は", "森安", 4, ["森安 もりやす", "安五郎 やすごろう"]],
    ["甚六は笑う", "甚六", 2, ["甚六 (じんろく)"]],
    ["金五十銭で", "金五", 3, ["金 (かね)", "五十 (ごじゅう)"]],
    ["一城一兵も", "一城", 2, ["一 (いち)", "城 (じょう)"]],
    ["百八の星", "百八", 2, ["百八 (ひゃくはち)"]],
    ["三月三日に", "三月", 4, ["三月 (さんがつ)", "三日 (みっか)"]],
    ["順二夫人は", "順二", 4, ["順二 じゅんじ", "夫人 (ふじん)"]],
    ["憲三二十五歳", "憲三", 2, ["憲三 けんぞう"]],
    ["憲三四十歳は", "憲三", 2, ["憲三 けんぞう"]],
    ["憲三千葉県の", "憲三", 2, ["憲三 けんぞう", "三千 (さんぜん)"]],
    ["憲三という人", "憲三", 2, ["憲三 けんぞう"]],
  ])("leaves what goes on with the numeral, %s", async (line, name, characters, expected) => {
    expect(await taps(line, name, characters)).toEqual(expected);
  });

  it.each([
    ["前北九州市長の", 1, "北九州 (きたきゅうしゅう)"],
    ["駒尺八の", 1, "尺八 (しゃくはち)"],
    ["憤然と、旗本数名、", 5, "本数 (ほんすう)"],
    ["任意の正実数に", 4, "実数 (じっすう)"],
    ["新関数を", 1, "関数 (かんすう)"],
  ])(
    "a word or place that only looks so keeps its answer, %s at %i",
    async (line, at, expected) => {
      const found = await autoLookupInText(line, at, wrap(raw[0]), wrap(raw[1]), () => line);
      expect(show(found[0])).toBe(expected);
    },
  );

  it("is what a drag over the name has", async () => {
    for (const [name, suffix, expected] of [
      ["田中", "一人が来た。", "田中 たなか"],
      ["関羽", "一人が来た。", "関羽 かんう"],
    ]) {
      const textNear = () => `${name}${suffix}`.repeat(4);
      const options = { prefix: "", suffix, textNear };
      const [first] = await autoSelectionLookup(name, wrap(raw[0]), wrap(raw[1]), options);
      expect(show(first)).toBe(expected);
    }
  });

  it.each([
    ["三足の靴", "三足 (さんぞく)"],
    ["八本の木", "八本 (はっぽん)"],
    ["十回の", "十回 (じゅっかい)"],
    // The page has these so too.
    ["七人の", "七人 (しちにん)"],
    ["三階の", "三階 (さんがい)"],
    ["一箱の", "一箱 (ひとはこ)"],
    ["三尊の", "三尊 (さんぞん)"],
  ])("%s begins with the reading of the page", async (text, expected) => {
    expect(show((await autoLookupInText(text, 0, wrap(raw[0]), wrap(raw[1]), undefined))[0])).toBe(
      expected,
    );
    expect(show((await smartLookupWithOffset(text, 0, wrap(raw[0]), wrap(raw[1])))[0])).toBe(
      expected,
    );
  });
});

describe.skipIf(!hasBothDbs)("the page with names", () => {
  const every = { all: true as const, chars: new Set<string>() };
  const levels = { n5: true, n4: true, n3: true, n2: true, n1: true, nonJouyou: true };
  const read = async (text: string) => {
    const html = `<p>${text}</p>`;
    const surfaces = extractSurfacesFromHtml(html, every);
    const options = { includeNames: true, includeCounters: true };
    const found = await resolveFuriganaBatch(surfaces, wrap(raw[0]), wrap(raw[1]), options);
    const painted = applyFuriganaToHtml(html, new Map(Object.entries(found)), every, {
      ...defaultReaderFuriganaSettings,
      sourceDefault: true,
      showNames: true,
      showCounters: true,
      ruleLevels: { ...defaultReaderFuriganaSettings.ruleLevels, matchAnyKanji: levels },
    });
    const plain = painted.replace(/<ruby[^>]*>(.*?)<rt>(.*?)<\/rt><\/ruby>/g, "$1[$2]");
    return plain.replace(/<[^>]*>/g, "");
  };

  it.each([
    "田中[たなか]一人[ひとり]が",
    "佐藤[さとう]三名[さんめい]が",
    // 井上一, 鈴木一 and 小野一 are persons of the data, and 安井一 is a place.
    "井上[いのうえ]一郎[いちろう]は",
    "鈴木[すずき]一行[いっこう]は",
    "小野[おの]一行[いっこう]は",
    "安井[やすい]一行[いっこう]は",
    // 小山 is a word to the page, and 小山三 こさんざ.
    "小山[こやま]三郎[さぶろう]は",
    "三木[みき]三郎[さぶろう]は",
    "丁[ちょう]二郎[じろう]は",
    // 五郎 is no surname, and 五郎一 begins as it does.
    "五郎[ごろう]一行[いっこう]は",
    "朝倉[あさくら]一五〇[ひゃくごじゅう]の",
    "志保[しほ]三十六[さんじゅうろく]、",
    // 国二, 兵三, 挙一, 明三 and 正八 are given names in the data.
    "国[くに]二十二[にじゅうに]の",
    "兵[へい]三万[さんまん]を",
    "国[くに]二万一千[にまんいっせん]の",
    "挙[きょ]一男[いちなん]二女[にじょ]",
    "明[みょう]三日[みっか]に",
    "正[せい]八時[はちじ]に",
    "中央[ちゅうおう]一部[いちぶ]の",
    "国[くに]一五〇[ひゃくごじゅう]の",
    "兵[へい]二三[にさん]百[ひゃく]を",
    "文[ぶん]稿[こう]二三[にさん]巻[かん]を",
    // 春二, 秋八, 閏二 and 又三 are given names in the data.
    "その春[はる]二月[にがつ]に",
    "秋[あき]八月[はちがつ]の",
    "閏[うるう]二月[にがつ]に",
    "又[また]三月[さんがつ]には",
    // 丁目 and 大事 are words as well, and cut neither 三丁目 nor 一大事.
    "日本橋[にっぽんばし]通[つう]三丁[さんちょう]目[め]の",
    "鈴木[すずき]一大事[いちだいじ]だ",
  ])("ends a name before the numeral of what follows, %s", async (page) => {
    expect(await read(page.replace(/\[.*?\]/g, ""))).toBe(page);
  });

  it.each([
    "鈴木一[すずきはじめ]は",
    "鈴木一[すずきはじめ]さんは",
    "井上一[いのうえはじめ]も",
    "斎藤[さいとう]道三[みちぞう]は",
    // No 三一 either.
    "道三[みちぞう]一行[いっこう]は",
    "角三[かくぞう]は",
    "甚六[じんろく]三人[さんにん]が",
    // A surname itself.
    "金田一[きんだいち]本人[ほんにん]が",
    "金田一[きんだいち]春子[はるこ]は",
    // 伝 alone is つて.
    "伝七[でんしち]郎[ろう]は",
    "百八[ひゃくはち]の星[ほし]",
    "不二三[ふじぞう]郎[ろう]が",
    // 喜久 is no surname, and きくぞう does not begin as よしひさ.
    "喜久三[きくぞう]平[ひら]が",
    "徳一[とくいち]君[くん]は",
    "鈴木一[すずきはじめ]",
    "鈴木一[すずきはじめ]曰[いわ]く",
    "鈴木一[すずきはじめ]氏[し]は",
    "憲三[けんぞう]月見[つきみ]に",
    // 博士 crosses the edge of 一博, a given name.
    "鈴木一[すずきはじめ]博士[はかせ]は",
    // 三大, 一来 and 三投 are words or counts, and 夫人, 大佐, 来た and 投手 cross their end.
    "順二[じゅんじ]夫人[ふじん]は",
    "憲三[けんぞう]大佐[たいさ]は",
    "俊三[しゅんぞう]社長[しゃちょう]は",
    "武一[ぶいち]来[き]た",
    "文三[ぶんぞう]投手[とうしゅ]が",
    // 三二十 is no number, nor is 三四十 before 八.
    "憲三[けんぞう]二十五歳[にじゅうごさい]",
    "憲三[けんぞう]四十八歳[よんじゅうはっさい]",
    "鈴木一[すずきはじめ]三十歳[さんじゅっさい]",
    "憲三[けんぞう]二十名[にじゅうめい]は",
    "憲三[けんぞう]四十歳[よんじゅっさい]は",
    "順二[じゅんじ]三十才[さんじゅっさい]の",
    "憲三[けんぞう]四十代[よんじゅうだい]の",
    "憲三[けんぞう]一行[いっこう]は",
    "文三[ぶんぞう]一座[いちざ]は",
    "憲三[けんぞう]一郎[いちろう]は",
    "武一[ぶいち]十日[とおか]に",
    "武一[ぶいち]十月[じゅうがつ]に",
    // What begins in a numeral and is no number.
    "憲三[けんぞう]百姓[ひゃくしょう]の",
    "憲三[けんぞう]百貨店[ひゃっかてん]へ",
    "憲三[けんぞう]百合子[ゆりこ]と",
    "憲三[けんぞう]千葉県[ちばけん]の",
    "順二[じゅんじ]千鶴[ちづる]の",
    "井上一[いのうえはじめ]万引[まんび]き",
    "憲三[けんぞう]百科事典[ひゃっかじてん]の",
    "憲三[けんぞう]千島[ちしま]の",
    "憲三[けんぞう]千鳥[ちどり]が",
    "憲三[けんぞう]千秋楽[せんしゅうらく]の",
    "憲三[けんぞう]十字架[じゅうじか]を",
    "憲三[けんぞう]十字路[じゅうじろ]で",
    "憲三[けんぞう]万能[ばんのう]の",
    "憲三[けんぞう]万全[ばんぜん]の",
    "憲三[けんぞう]万事[ばんじ]を",
    "憲三[けんぞう]万国[ばんこく]の",
    "憲三[けんぞう]万葉集[まんようしゅう]の",
    "憲三[けんぞう]万博[ばんぱく]の",
    "憲三[けんぞう]万華鏡[まんげきょう]の",
    "憲三[けんぞう]万病[まんびょう]の",
    "憲三[けんぞう]万物[ばんぶつ]の",
    "憲三[けんぞう]万民[ばんみん]の",
    "憲三[けんぞう]万屋[よろずや]の",
    "憲三[けんぞう]万里子[まりこ]と",
    "憲三[けんぞう]万里の長城[ばんりのちょうじょう]",
    "憲三[けんぞう]千切[ちぎ]った",
    "鈴木一[すずきはじめ]又[また]は",
    "憲三[けんぞう]共[とも]に",
    "憲三[けんぞう]両人[りょうにん]の",
    "憲三[けんぞう]両名[りょうめい]の",
    "憲三[けんぞう]万一[まんいち]の",
    "順二[じゅんじ]十一月[じゅういちがつ]に",
    // 三とい and 三って would be forms of 三つ, and 三した of 三する.
    "喜代三[きよぞう]という",
    "憲三[けんぞう]って人[ひと]",
    "憲三[けんぞう]した",
  ])("leaves a name its own numeral, %s", async (page) => {
    expect(await read(page.replace(/\[.*?\]/g, ""))).toBe(page);
  });
});
