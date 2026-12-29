import { describe, expect, it } from "vitest";
import { matchNovelFrequencies, parseNovelFrequencies, type EntryForms } from "./novel-freq";

type Bank = Parameters<typeof parseNovelFrequencies>[0];

const read = (spelling: string, reading: string, value: number, displayValue = `${value}`) =>
  [spelling, "freq", { reading, frequency: { value, displayValue } }] as Bank[number];
const alone = (spelling: string, value: number, displayValue = `${value}`) =>
  [spelling, "freq", { value, displayValue }] as Bank[number];

/** As the list has them: each spelling with a reading, and the kana count ㋕ of a word twice. */
const BANK: Bank = [
  read("石", "いし", 1045),
  read("石", "せき", 5241),
  read("石", "こく", 11318),
  read("石", "いし", 27480, "27480㋕"),
  alone("いし", 27480, "27480㋕"),
  read("忠実", "ちゅうじつ", 5757),
  read("抱く", "いだく", 1061),
  read("抱く", "いだく", 23588, "23588㋕"),
  alone("いだく", 23588, "23588㋕"),
  alone("だく", 4516, "4516㋕"),
  alone("ね", 18, "18㋕"),
  read("音", "おと", 241),
  read("無い", "ない", 33, "33㋕"),
  alone("ない", 33, "33㋕"),
  read("其れじゃ", "それじゃ", 1005, "1005㋕"),
  alone("それじゃ", 1005, "1005㋕"),
  read("蛸", "たこ", 32618),
  alone("タコ", 8678),
  read("乃", "の", 12265),
  alone("の", 1, "1㋕"),
  alone("Ｔシャツ", 10283),
];

const word = (kanji: string[], kana: string[], usuallyKana = false): EntryForms => ({
  kanji,
  kana: kana.map((text) => ({ text, appliesToKanji: ["*"] })),
  usuallyKana,
});

function rankOf(entry: EntryForms, others: EntryForms[] = []) {
  const entries = new Map([entry, ...others].map((e, i) => [i, e]));
  return matchNovelFrequencies(entries, parseNovelFrequencies(BANK)).get(0);
}

describe("the novel frequency of a dictionary entry", () => {
  const stone = word(["石"], ["いし"]);

  it("is that of its reading, not of its kanji", () => {
    expect(rankOf(stone)?.rank).toBe(1045);
    expect(rankOf(word(["石", "斛"], ["こく"]), [stone])?.rank).toBe(11318);
  });

  it("is found whether the reading is in hiragana or katakana", () => {
    expect(rankOf(word(["石"], ["イシ"]), [stone])?.rank).toBe(1045);
    const embrace = word(["抱く"], ["いだく"]);
    expect(rankOf(word(["抱く"], ["ダク"]), [embrace])?.rank).toBe(4516);
  });

  it("is unknown where the list has the kanji only for another entry", () => {
    expect(rankOf(word(["忠実"], ["まめ"]), [word(["忠実"], ["ちゅうじつ"])])).toBeUndefined();
  });

  it("is that of the kanji if no entry has the reading of the list", () => {
    expect(rankOf(word(["Ｔシャツ"], ["ティーシャツ"]))?.rank).toBe(10283);
  });

  it("is at least that of its kana where the list reads the kanji another way", () => {
    const embrace = word(["抱く"], ["いだく"]);
    expect(rankOf(word(["抱く"], ["だく"]), [embrace])).toEqual({ rank: 4516, isLowerBound: true });
  });

  it("does not come from the kana of a word without kanji", () => {
    const others = [word([], ["ね"]), word(["音"], ["おと"])];
    expect(rankOf(word(["音"], ["ね"]), others)).toBeUndefined();
  });

  it("does not come from the kana of a word with kanji", () => {
    expect(rankOf(word([], ["ない"]), [word(["無い"], ["ない"])])).toBeUndefined();
    expect(rankOf(word([], ["それじゃ"]))?.rank).toBe(1005);
  });

  it("is that of the kana for a word usually written in kana", () => {
    expect(rankOf(word(["蛸"], ["たこ", "タコ"], true))?.rank).toBe(8678);
    expect(rankOf(word(["蛸"], ["たこ", "タコ"]))?.rank).toBe(32618);
    expect(rankOf(word(["乃"], ["の"], true))).toEqual({ rank: 1, isLowerBound: false });
  });

  it("does not mix spellings with the readings of others in the same entry", () => {
    const entry: EntryForms = {
      kanji: ["石", "斛"],
      kana: [
        { text: "いし", appliesToKanji: ["斛"] },
        { text: "こく", appliesToKanji: ["石"] },
      ],
      usuallyKana: false,
    };
    expect(rankOf(entry)?.rank).toBe(11318);
  });
});
