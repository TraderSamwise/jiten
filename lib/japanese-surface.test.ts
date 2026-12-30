import { describe, expect, test } from "vitest";

import { matchesHeadword, occurrences, surfaceBelongsToHeadword } from "./japanese-surface";

describe("occurrences", () => {
  test("counts non-overlapping hits", () => {
    expect(occurrences("毎朝パンを食べました。", "食べました")).toBe(1);
    expect(occurrences("本を読んで本を閉じた。", "本")).toBe(2);
    expect(occurrences("水を飲む。", "茶")).toBe(0);
  });

  test("advances past each match, so a repeated needle cannot loop forever", () => {
    expect(occurrences("ああああ", "ああ")).toBe(2);
  });
});

describe("matchesHeadword", () => {
  test("accepts conjugated forms that keep the headword kanji", () => {
    expect(matchesHeadword("食べました", "食べる")).toBe(true);
    expect(matchesHeadword("新しかった", "新しい")).toBe(true);
    expect(matchesHeadword("勉強しています", "勉強する")).toBe(true);
    expect(matchesHeadword("本", "本")).toBe(true);
  });

  test("knows a form of a word with a kanji such as 𠮟 or 﨑", () => {
    expect(matchesHeadword("𠮟られた", "𠮟る")).toBe(true);
    expect(matchesHeadword("食べた", "𠮟る")).toBe(false);
    expect(surfaceBelongsToHeadword("𠮟られた", "𠮟る")).toBe(true);
  });

  test("rejects a surface belonging to a different word", () => {
    expect(matchesHeadword("本", "食べる")).toBe(false);
    expect(matchesHeadword("飲みました", "食べる")).toBe(false);
  });

  test("accepts an honorific prefix the headword does not carry", () => {
    expect(matchesHeadword("お待ちください", "待つ")).toBe(true);
    expect(matchesHeadword("ご飯", "飯")).toBe(true);
  });

  test("uses shared kanji when the headword starts with kana", () => {
    expect(matchesHeadword("お茶", "お茶")).toBe(true);
    expect(matchesHeadword("水", "お茶")).toBe(false);
  });

  test("accepts anything for a kana-only headword — there is nothing to anchor on", () => {
    expect(matchesHeadword("食べる", "たべる")).toBe(true);
  });
});

describe("headwords without kanji, or with an honorific of their own", () => {
  test("letters and digits are matched in either width", () => {
    expect(matchesHeadword("Tシャツ", "Ｔシャツ")).toBe(true);
    expect(matchesHeadword("２０", "２０")).toBe(true);
    expect(matchesHeadword("水", "Ｔシャツ")).toBe(false);
    expect(matchesHeadword("2020", "２０")).toBe(false);
    expect(surfaceBelongsToHeadword("Ｔシャツ", "Ｔシャツ")).toBe(true);
    expect(surfaceBelongsToHeadword("シャツ", "Ｔシャツ")).toBe(false);
  });

  test("御 belongs to 御中", () => {
    expect(matchesHeadword("御中", "御中")).toBe(true);
    expect(matchesHeadword("御社", "社")).toBe(true);
    expect(matchesHeadword("御社", "御中")).toBe(false);
    expect(matchesHeadword("お御輿", "御輿")).toBe(true);
  });

  test("dots may be there or not", () => {
    expect(surfaceBelongsToHeadword("ジエンド", "ジ・エンド")).toBe(true);
    expect(surfaceBelongsToHeadword("ジ・エンド", "ジ・エンド")).toBe(true);
    expect(surfaceBelongsToHeadword("終わり", "ジ・エンド")).toBe(false);
  });
});

describe("surfaceBelongsToHeadword", () => {
  test("defers to matchesHeadword when the headword has kanji", () => {
    expect(surfaceBelongsToHeadword("食べました", "食べる")).toBe(true);
    expect(surfaceBelongsToHeadword("飲みました", "食べる")).toBe(false);
  });

  test("holds a kana-only headword to a kana surface", () => {
    expect(surfaceBelongsToHeadword("します", "する")).toBe(true);
    expect(surfaceBelongsToHeadword("きれいです", "きれい")).toBe(true);
    expect(surfaceBelongsToHeadword("たくさん", "たくさん")).toBe(true);
    // matchesHeadword alone accepts this: a kana headword gives it nothing to anchor on
    expect(surfaceBelongsToHeadword("食べました", "する")).toBe(false);
  });

  test("accepts irregular conjugations a first-mora check would reject", () => {
    expect(surfaceBelongsToHeadword("来ます", "来る")).toBe(true);
    expect(surfaceBelongsToHeadword("します", "する")).toBe(true);
  });
});
