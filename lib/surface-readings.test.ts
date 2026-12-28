import { describe, expect, test } from "vitest";

import type { DictEntry } from "@/db/types";
import { surfaceReadings } from "./surface-readings";

const read = (
  headword: string,
  kana: string[],
  surfaceReading: string,
  { hidden = [], partOfSpeech = [] }: { hidden?: string[]; partOfSpeech?: string[] } = {},
) =>
  surfaceReadings(
    {
      kana: [
        ...kana.map((text) => ({ text, tags: [] as string[] })),
        ...hidden.map((text) => ({ text, tags: ["sk"] })),
      ],
      senses: [{ partOfSpeech }],
    } as unknown as DictEntry,
    headword,
    surfaceReading,
  );

describe("surfaceReadings", () => {
  test("gives every reading of the word, the one of the sentence first", () => {
    expect(read("明日", ["あした", "あす"], "あす")).toEqual(["あす", "あした"]);
    expect(read("ＣＭ", ["シー・エム"], "シーエム")).toEqual(["シーエム"]);
  });

  test("puts them into the form in the sentence", () => {
    expect(read("抱く", ["だく", "いだく"], "いだきました")).toEqual([
      "いだきました",
      "だきました",
    ]);
    expect(read("食べる", ["たべる"], "たべました")).toEqual(["たべました"]);
    expect(read("待つ", ["まつ"], "おまちください")).toEqual(["おまちください"]);
  });

  test("knows the changing stem of 来る", () => {
    expect(read("来る", ["くる"], "きました")).toEqual(["きました"]);
    expect(read("持って来る", ["もってくる"], "もってこない")).toEqual(["もってこない"]);
  });

  test("knows the changing stem of 為る", () => {
    expect(read("為る", ["する"], "しました")).toEqual(["しました"]);
  });

  test("takes the voiced sound of a counter, and then only that", () => {
    const counter = { partOfSpeech: ["ctr"] };
    expect(read("匹", ["ひき"], "びき", counter)).toEqual(["びき"]);
    expect(read("杯", ["はい"], "ぱい", counter)).toEqual(["ぱい"]);
    expect(read("匹", ["ひき"], "ひぎ", counter)).toEqual([]);
    expect(read("羽", ["わ", "ば", "ぱ"], "はね", counter)).toEqual([]);
    expect(read("気味", ["きみ"], "ぎみ")).toEqual([]);
    expect(read("分", ["ふん"], "ぷん")).toEqual(["ぷん"]);
    expect(read("分", ["ふん"], "ぶん")).toEqual([]);
    expect(read("百", ["ひゃく"], "びゃく", { partOfSpeech: ["num"] })).toEqual(["びゃく"]);
  });

  test("takes the shortened number before a counter", () => {
    const number = { partOfSpeech: ["num"] };
    expect(read("六", ["ろく"], "ろっ", number)).toEqual(["ろっ"]);
    expect(read("十", ["じゅう", "とお"], "じゅっ", number)).toEqual(["じゅっ"]);
    expect(read("六", ["ろく"], "ろ", number)).toEqual([]);
  });

  test("何 and 良い are read as the sentence needs, whichever entry asked", () => {
    expect(read("何", ["なに"], "なん")).toEqual(["なん"]);
    expect(read("何", ["なん"], "なに")).toEqual(["なに"]);
    expect(read("何", ["なに"], "どの")).toEqual([]);
    expect(read("良い", ["よい"], "いいです")).toEqual(["いいです", "よいです"]);
    expect(read("良い", ["よい"], "よい")).toEqual(["よい", "いい"]);
    expect(read("良い", ["よい"], "よかった")).toEqual(["よかった"]);
  });

  test("keeps the reading of an old spelling, which ends in other kana", () => {
    expect(read("給ふ", ["たまう"], "たまう")).toEqual(["たまう"]);
  });

  test("is empty for another word with that spelling", () => {
    expect(read("方", ["ほう"], "かた")).toEqual([]);
  });

  test("leaves out readings that are only there for the search", () => {
    expect(read("本", ["ほん"], "ほん", { hidden: ["もと"] })).toEqual(["ほん"]);
  });
});
