import { describe, expect, it } from "vitest";
import type { DictEntry } from "@/db/types";
import { isHeardAs } from "./heard-word";

function entry(kana: string[], kanji: string[] = []): DictEntry {
  const form = (text: string) => ({ text, common: true, tags: [] });
  return {
    id: 1,
    common: true,
    jlptLevel: null,
    kanji: kanji.map(form),
    kana: kana.map((text) => ({ ...form(text), romaji: null })),
    senses: [],
    pitchAccents: [],
  };
}

describe("a word said aloud", () => {
  it.each([
    ["ねこ", entry(["ねこ"], ["猫"])],
    ["ネコ", entry(["ねこ"], ["猫"])],
    ["猫", entry(["ねこ"], ["猫"])],
    ["テレビ", entry(["テレビ"])],
    ["てれび", entry(["テレビ"])],
    ["ラーメン", entry(["ラーメン"], ["拉麺"])],
    ["ﾗｰﾒﾝ", entry(["ラーメン"], ["拉麺"])],
    ["会う", entry(["あう"], ["会う", "逢う"])],
    ["逢う", entry(["あう"], ["会う", "逢う"])],
    ["Tシャツ", entry(["ティーシャツ"], ["Ｔシャツ"])],
    ["アイスクリーム", entry(["アイス・クリーム"])],
    ["猫。", entry(["ねこ"], ["猫"])],
    [" お 茶 ", entry(["おちゃ"], ["お茶"])],
  ])("is taken from %s", (heard, word) => {
    expect(isHeardAs(heard, word)).toBe(true);
  });

  it.each([
    ["1つ", entry(["ひとつ"], ["一つ"])],
    ["３日", entry(["みっか"], ["三日"])],
    ["10時", entry(["じゅうじ"], ["十時"])],
    ["20歳", entry(["はたち"], ["二十歳"])],
    ["0点", entry(["れいてん"], ["零点", "〇点"])],
    ["3,", entry(["さん"], ["三"])],
    ["1,000", entry(["せん"], ["千"])],
    ["1000万", entry(["いっせんまん"], ["一千万"])],
    ["2、3日", entry(["にさんにち"], ["二三日"])],
  ])("is taken from %s, with the number in digits", (heard, word) => {
    expect(isHeardAs(heard, word)).toBe(true);
  });

  it.each([
    ["ショー", entry(["しょう"], ["賞"])],
    ["オカーサン", entry(["おかあさん"], ["お母さん"])],
    ["オーキー", entry(["おおきい"], ["大きい"])],
    ["センセー", entry(["せんせい"], ["先生"])],
    ["コーコー", entry(["こうこう"], ["高校"])],
    ["ヴウドゥー", entry(["ヴードゥー"])],
    ["コーウン", entry(["こううん"], ["幸運"])],
    ["セイーク", entry(["せいいく"], ["成育"])],
    ["ジョオー", entry(["じょおう"], ["女王"])],
    ["おかあさん", entry(["おかあさん"], ["お母さん"])],
  ])("is taken from %s, however its long vowels are written", (heard, word) => {
    expect(isHeardAs(heard, word)).toBe(true);
  });

  it.each([
    ["橋", entry(["はし"], ["箸"])],
    ["いぬ", entry(["ねこ"], ["猫"])],
    ["猫が", entry(["ねこ"], ["猫"])],
    ["2つ", entry(["ひとつ"], ["一つ"])],
    ["ビル", entry(["ビール"])],
    ["ていえん", entry(["ていいん"], ["定員"])],
    ["こうおん", entry(["こううん"], ["幸運"])],
    ["オバサン", entry(["おばあさん"], ["お婆さん"])],
    ["100%", entry(["ひゃく"], ["百"])],
    ["3.5", entry(["さんじゅうご"], ["三十五"])],
    ["。", entry(["ねこ"], ["猫"])],
    ["", entry([])],
  ])("is not taken from %s", (heard, word) => {
    expect(isHeardAs(heard, word)).toBe(false);
  });
});
