/** JTN-251: 田中 in 田中一人, and not 中一. A name in front of a number keeps its last kanji. */
import Database from "better-sqlite3";
import { afterAll, describe, expect, it } from "vitest";

import { DICT_DB_PATH, EXT_DB_PATH, hasBothDbs } from "../../../test/dictionary-db";
import type { ReaderSqlDb } from "./backend";
import { nameBeforeNumeral } from "./before-a-count";
import { isSaidAsCounted } from "./counts";
import { autoLookupInText, autoSelectionLookup, smartLookupWithOffset } from "./lookup";
import type { LookupResult } from "./types";

describe("the name in front of a number", () => {
  it.each([
    ["田中一人", "中一", 1, "田中"],
    ["その田中一人", "中一", 3, "田中"],
    ["諸葛亮一人", "亮一", 2, "諸葛亮"],
    ["竹内数馬", "内数", 1, "竹内"],
  ])("in %s, which %s is cut out of", (text, matchedText, matchStart, name) => {
    expect(nameBeforeNumeral(text, { matchedText, matchStart })?.name).toBe(name);
  });
  it("may be cut by a name with the numeral in it, but by no such word", () => {
    const answer = { matchedText: "岡八郎", matchStart: 1, lookupKind: "name" } as const;
    expect(nameBeforeNumeral("片岡八郎", answer)?.name).toBe("片岡");
    expect(nameBeforeNumeral("片岡八郎", { ...answer, lookupKind: "word" })).toBeNull();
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
    ["竹内数馬の", "竹内", ["竹内 たけうち", "数馬 かずま"]],
    // 井上一 is a person of the data.
    ["井上一郎は", "井上", ["井上 いのうえ", "一郎 いちろう"]],
    // 岡八郎 is a person of the data.
    ["片岡八郎は", "片岡", ["片岡 かたおか", "八郎 はちろう"]],
    // Proved by the text.
    ["関羽一人が来た。", "関羽", ["関羽 かんう", "一人 (ひとり)"]],
    ["曹操三人が来た。", "曹操", ["曹操 そうそう", "三人 (さんにん)"]],
    ["柏軒七歳、", "柏軒", ["柏軒 はくけん", "七歳 (ななさい)"]],
  ])("has the name and the count, %s", async (line, name, expected) => {
    expect(await taps(line, name, 4)).toEqual(expected);
  });

  it.each([
    ["中一の弟が", "中一", 2, ["中一 (ちゅういち)"]],
    ["日本一の", "日本", 3, ["日本一 (にほんいち)"]],
    ["黒羽二重の", "黒羽", 4, ["黒羽 くろは", "羽二重 (はぶたえ)"]],
    ["保己一である。", "保己", 1, ["保己一 ほきいち"]],
    ["子鉄三郎は", "子鉄", 4, ["子 (し)", "鉄三郎 てつさぶろう"]],
    ["甚六は笑う", "甚六", 2, ["甚六 (じんろく)"]],
    ["金五十銭で", "金五", 3, ["金 (かね)", "五十 (ごじゅう)"]],
    ["一城一兵も", "一城", 2, ["一 (いち)", "城 (じょう)"]],
    ["百八の星", "百八", 2, ["百八 (ひゃくはち)"]],
    ["三月三日に", "三月", 4, ["三月 (さんがつ)", "三日 (みっか)"]],
  ])("leaves what goes on with the numeral, %s", async (line, name, characters, expected) => {
    expect(await taps(line, name, characters)).toEqual(expected);
  });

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
