import Database from "better-sqlite3";
import { afterAll, describe, expect, it } from "vitest";

import { DICT_DB_PATH, hasDictDb } from "@/test/dictionary-db";
import type { DictEntry } from "@/db/types";
import { getEntries } from "@/db/search";
import { kanjiSpellingOf, spellingOf } from "./word-spelling";

const form = (text: string, ...tags: string[]) => ({ text, common: true, romaji: null, tags });
const word = (
  kanji: DictEntry["kanji"],
  kana: DictEntry["kana"],
  ...misc: (string | null)[]
): Pick<DictEntry, "id" | "kanji" | "kana" | "senses"> => ({
  id: 1,
  kanji,
  kana,
  senses: misc.map((one) => ({
    partOfSpeech: [],
    glosses: [],
    field: null,
    misc: one,
    info: null,
  })),
});

describe("how a word is written in a list", () => {
  it("has the kana first where the dictionary says so of the first meaning", () => {
    expect(spellingOf(word([form("頁")], [form("ページ")], "uk"))).toEqual({
      text: "ページ",
      beside: "頁",
      isKana: true,
    });
    expect(spellingOf(word([form("成る", "rK")], [form("なる")], "uk", null)).text).toBe("なる");
    expect(spellingOf(word([form("辛い")], [form("つらい")], "col, uk")).text).toBe("つらい");
  });

  it("has the kanji first where only a later meaning is in kana, or none", () => {
    expect(spellingOf(word([form("雨")], [form("あめ")], null))).toEqual({
      text: "雨",
      beside: "あめ",
      isKana: false,
    });
    expect(spellingOf(word([form("時")], [form("とき")], null, "uk")).text).toBe("時");
  });

  it("shows no spelling that is outdated or only searched for", () => {
    const janai = word([form("じゃ無い", "sK")], [form("じゃない")], "uk");
    expect(spellingOf(janai)).toEqual({ text: "じゃない", beside: null, isKana: true });
    expect(spellingOf(word([form("古", "oK"), form("今")], [form("いま")], null)).text).toBe("今");
    expect(spellingOf(word([form("古", "oK")], [form("いま")], null))).toMatchObject({
      text: "いま",
      isKana: true,
    });
    expect(spellingOf(word([form("雨")], [form("さめ", "ok"), form("あめ")], null)).beside).toBe(
      "あめ",
    );
  });

  it("has a kanji spelling on a card only where it is written with kanji", () => {
    expect(kanjiSpellingOf(word([form("頁")], [form("ページ")], "uk"))).toBeNull();
    expect(kanjiSpellingOf(word([], [form("ここ")], null))).toBeNull();
    expect(kanjiSpellingOf(word([form("雨")], [form("あめ")], null))).toBe("雨");
  });

  it("has nothing beside a word without kanji", () => {
    expect(spellingOf(word([], [form("ここ")], null))).toEqual({
      text: "ここ",
      beside: null,
      isKana: true,
    });
  });
});

describe.skipIf(!hasDictDb)("in the dictionary", () => {
  const db = hasDictDb ? new Database(DICT_DB_PATH, { readonly: true }) : null;
  afterAll(() => db?.close());
  const dictDb = {
    getAllAsync: async (sql: string, params: unknown[] = []) => db!.prepare(sql).all(...params),
    getFirstAsync: async (sql: string, params: unknown[] = []) =>
      db!.prepare(sql).get(...params) ?? null,
  } as never;
  const shown = async (...ids: number[]) =>
    (await getEntries(dictDb, ids)).map((entry) => {
      const { text, beside } = spellingOf(entry);
      return beside ? `${text} ${beside}` : text;
    });

  it("家 is いえ with the kanji and うち in kana", async () => {
    expect(await shown(1191730, 1191740)).toEqual(["家 いえ", "うち 家"]);
  });

  it("ページ, する and あたし are in kana", async () => {
    expect(await shown(1120410, 1157170, 1311125)).toEqual(["ページ 頁", "する 為る", "あたし 私"]);
  });

  it("a word in kana has the kana that is common, though another comes first", async () => {
    expect(
      await shown(1066590, 1077270, 1288490, 1459790, 1497400, 1586400, 1596910, 1611570),
    ).toEqual([
      ...["ジンギスカン 成吉思汗", "ダントツ 断トツ", "ぼける 呆ける", "トナカイ 馴鹿"],
      ...["うきうき 浮き浮き", "あじ 鯵", "たこ 蛸", "ぼや 小火"],
    ]);
    expect(await shown(2005620, 2560520)).toEqual(["イケメン イケ面", "ワンコ ワン子"]);
    // ハマる and とんカツ are the common ones there.
    expect(await shown(1601030, 1457410)).toEqual(["はまる 嵌まる", "とんかつ 豚カツ"]);
  });

  it("the words that are mostly written with kanji keep them", async () => {
    expect(
      await shown(
        ...[1611030, 1188420, 1579080, 1601260, 1319580, 1448930, 1603050, 1302070, 1335230],
        ...[1577670, 1177390, 1253270, 1365330, 1312880, 1589190, 1533340, 1419930],
        ...[1487970, 2261500, 2059390, 1640370, 2019390, 2203080, 1911810, 1188400, 2839191],
      ),
    ).toEqual([
      ...["何でも なんでも", "何とか なんとか", "頃 ころ", "馬鹿 ばか", "叱る しかる"],
      ...["当てはまる あてはまる", "故郷 ふるさと", "参る まいる", "従って したがって"],
      ...["眼鏡 メガネ", "猿 さる", "鯨 クジラ", "親父 おやじ", "雌 めす", "雄 おす", "綿 わた"],
      ...["段ボール だんボール", "紐 ひも", "伯母さん おばさん", "良ければ よければ"],
      ...["首になる くびになる", "当てにする あてにする", "当てにならない あてにならない"],
      ...["眼鏡をかける メガネをかける", "何でもない なんでもない", "他にも ほかにも"],
    ]);
  });
});
