import { describe, expect, test } from "vitest";

import type { DictEntry } from "@/db/types";
import { surfaceReadings } from "./surface-readings";

const read = (headword: string, kana: string[], surfaceReading: string, hidden: string[] = []) =>
  surfaceReadings(
    {
      kana: [
        ...kana.map((text) => ({ text, tags: [] as string[] })),
        ...hidden.map((text) => ({ text, tags: ["sk"] })),
      ],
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

  test("is empty for another word with that spelling", () => {
    expect(read("方", ["ほう"], "かた")).toEqual([]);
  });

  test("leaves out readings that are only there for the search", () => {
    expect(read("本", ["ほん"], "ほん", ["もと"])).toEqual(["ほん"]);
  });
});
