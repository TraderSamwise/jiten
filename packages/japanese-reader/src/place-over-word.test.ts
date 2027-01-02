/** 上野 is no こうずけ and 大分に行く no だいぶ, and 西宮 is the city にしのみや, though some people are called にしみや. */
import Database from "better-sqlite3";
import { afterAll, describe, expect, it } from "vitest";

import { DICT_DB_PATH, EXT_DB_PATH, hasBothDbs } from "../../../test/dictionary-db";
import type { ReaderSqlDb } from "./backend";
import { applyFuriganaToHtml, extractSurfacesFromHtml, resolveFuriganaBatch } from "./furigana";
import { defaultReaderFuriganaSettings } from "./furigana-types";
import { autoLookupWithOffset, autoSelectionLookup } from "./lookup";
import { placeOverWord, readingsOfPlaces } from "./place-names";

const wrap = (db: Database.Database): ReaderSqlDb => ({
  getAllAsync: async <T>(sql: string, params: unknown[] = []) =>
    db.prepare(sql).all(...params) as T[],
  getFirstAsync: async <T>(sql: string, params: unknown[] = []) =>
    (db.prepare(sql).get(...params) as T) ?? null,
});

describe("the rules", () => {
  it.each([
    ["上野", "に行った", "うえの"],
    ["上野", "国の武士", null],
    ["上野", "国立博物館", "うえの"],
    ["春日", "の候", null],
    ["大分", "に行く", "おおいた"],
    ["大分", "から来た", "おおいた"],
    ["大分", "にぎやかだ", null],
    ["大分", "はれている", null],
    ["三重", "に住む", "みえ"],
    ["三重", "に巻く", null],
    ["三重", "から成る", null],
    ["三重", "ではない", null],
    ["三重", "に行われた", null],
    ["三重", "に行き渡る", null],
    ["三重", "に行った", "みえ"],
    ["大分", "でかい", null],
    ["大分", "からかわれた", null],
    ["大分", "からんでいる", null],
    ["大分", "へった", null],
    ["大分", "で生まれた", "おおいた"],
    ["古河", "に行く", null],
    ["宮城", "の仙台", "みやぎ"],
    ["宮城", "前の広場", null],
    ["高山", "に登る", null],
  ])("%s before %s: %s", (word, behind, reading) => {
    expect(placeOverWord(word, behind)).toBe(reading);
  });

  it("a city proves a name that few people have, a station and a ward do not", async () => {
    const db = new Database(":memory:");
    db.exec("CREATE TABLE names (id INTEGER PRIMARY KEY, kanji TEXT, kana TEXT)");
    for (const [kanji, kana] of [
      ["尼崎市", "あまがさきし"],
      ["熊谷市", "くまがやし"],
      ["上地区", "かみちく"],
      ["大河内駅", "おおかわちえき"],
      ["秦野市", "はだのし"],
    ])
      db.prepare("INSERT INTO names (kanji, kana) VALUES (?, ?)").run(kanji, kana);
    const names = (commoner: string, place: string, freq: number) => [
      { kana: commoner, nameType: "surname", freq },
      { kana: place, nameType: "place" },
    ];
    const proven = await readingsOfPlaces(
      wrap(db),
      new Map([
        ["尼崎", names("あまさき", "あまがさき", 5)],
        ["熊谷", names("くまがい", "くまがや", 142)],
        ["上地", names("うえち", "かみち", 9)],
        ["大河内", names("おおこうち", "おおかわち", 8)],
        ["秦野", names("はたの", "はだの", 10)],
        ["亀岡", names("かみおか", "かめおか", 21)],
      ]),
    );
    expect([...proven].sort()).toEqual([
      ["亀岡", "かめおか"],
      ["尼崎", "あまがさき"],
    ]);
    db.close();
  });
});

const dict = hasBothDbs ? new Database(DICT_DB_PATH, { readonly: true }) : null;
const ext = hasBothDbs ? new Database(EXT_DB_PATH, { readonly: true }) : null;
afterAll(() => {
  dict?.close();
  ext?.close();
});
const levels = { n5: true, n4: true, n3: true, n2: true, n1: true, nonJouyou: true };
const every = { all: true, chars: new Set<string>() };

describe.skipIf(!hasBothDbs)("with the dictionary", () => {
  const pageOf = async (text: string, showNames: boolean) => {
    const html = `<p>${text}</p>`;
    const found = await resolveFuriganaBatch(
      extractSurfacesFromHtml(html, every),
      wrap(dict!),
      wrap(ext!),
      { includeNames: showNames, includeCounters: false },
    );
    const painted = applyFuriganaToHtml(html, new Map(Object.entries(found)), every, {
      ...defaultReaderFuriganaSettings,
      sourceDefault: true,
      showNames,
      ruleLevels: { ...defaultReaderFuriganaSettings.ruleLevels, matchAnyKanji: levels },
    });
    const plain = painted.replace(/<ruby[^>]*>(.*?)<rt>(.*?)<\/rt><\/ruby>/g, "$1[$2]");
    return plain.replace(/<[^>]*>/g, "");
  };

  it.each([
    "上野[うえの]に行[い]った。",
    "上田[うえだ]さんが来[き]た。",
    "河内[かわち]の国[くに]",
    "宮城[みやぎ]に住[す]む。",
    "宮城[きゅうじょう]前[まえ]に立[た]つ。",
    "大分[おおいた]から来[き]た。",
    "大分[だいぶ]はれている。",
    "三重[さんじゅう]に巻[ま]く。",
  ])("the page reads %s, with names and without", async (page) => {
    const text = page.replace(/\[.*?\]/g, "");
    expect(await pageOf(text, true)).toBe(page);
    expect(await pageOf(text, false)).toBe(page);
  });

  it.each([
    "西宮[にしのみや]に行[い]った。",
    "西宮[にしみや]さん",
    "亀岡[かめおか]さん",
    "米子[よなご]に着[つ]く。",
    "熊谷[くまがい]さん",
  ])("the page with names reads %s", async (page) => {
    expect(await pageOf(page.replace(/\[.*?\]/g, ""), true)).toBe(page);
  });

  it.each([
    ["|上野に行った。", "うえの"],
    ["|宮城に行った。", "みやぎ"],
    ["|宮城前の広場に立つ。", "きゅうじょう"],
    ["|大分に行く。", "おおいた"],
    ["顔が|大分はれている。", "だいぶ"],
    ["|尼崎で降りる。", "あまがさき"],
    ["|西宮さんが来た。", "にしみや"],
    ["|上野国の武士。", "こうずけ"],
    ["|三宮駅で会う。", "さんのみやえき"],
    ["|都城さんが来た。", "みやこのじょう"],
  ])("a tap at %s answers %s", async (marked, kana) => {
    const text = marked.replace("|", "");
    const [top] = await autoLookupWithOffset(text, marked.indexOf("|"), wrap(dict!), wrap(ext!));
    const reading =
      top.lookupKind === "name" ? top.nameMatches?.[0]?.kana : top.entries[0]?.kana[0]?.text;
    expect(reading).toBe(kana);
  });

  it.each([
    ["西宮", "さんが来た。", "にしみや"],
    ["西宮", "に行った。", "にしのみや"],
    ["上野", "国の武士。", "こうずけ"],
    ["上野", "に行った。", "うえの"],
    ["宮城", "前の広場。", "きゅうじょう"],
    ["野", "国の武士。", "こうずけ", "上"],
    ["野", "に行った。", "うえの", "上"],
  ])("a drag over %s before %s answers %s", async (word, suffix, kana, prefix = "") => {
    const [top] = await autoSelectionLookup(word, wrap(dict!), wrap(ext!), { prefix, suffix });
    const isName = top.lookupKind === "name";
    expect(isName ? top.nameMatches?.[0]?.kana : top.entries[0]?.kana[0]?.text).toBe(kana);
  });
});
