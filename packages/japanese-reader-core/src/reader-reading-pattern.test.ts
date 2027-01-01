import { describe, it, expect } from "vitest";
import { classifyReaderReadingPattern, type ReaderKanjiCharacter } from "./reader-reading-pattern";

function makeKanji(
  literal: string,
  readingsOn: string[],
  readingsKun: string[],
  nanori: string[] = [],
): ReaderKanjiCharacter {
  return {
    literal,
    readingsOn,
    readingsKun,
    nanori,
  };
}

function makeMap(...kanji: ReaderKanjiCharacter[]): Map<string, ReaderKanjiCharacter> {
  return new Map(kanji.map((entry) => [entry.literal, entry]));
}

describe("classifyReaderReadingPattern", () => {
  it("classifies clear onyomi compounds", () => {
    const pattern = classifyReaderReadingPattern({
      kanjiForm: "学校",
      kanaForm: "がっこう",
      kanjiByLiteral: makeMap(
        makeKanji("学", ["ガク"], ["まな.ぶ"]),
        makeKanji("校", ["コウ"], []),
      ),
    });
    expect(pattern).toBe("mostly_onyomi");
  });

  it.each(["﨑", "𠮷"])("knows %s for a kanji", (kanji) => {
    const pattern = classifyReaderReadingPattern({
      kanjiForm: `山${kanji}`,
      kanaForm: "やまさき",
      kanjiByLiteral: makeMap(makeKanji("山", ["サン"], ["やま"]), makeKanji(kanji, [], ["さき"])),
    });
    expect(pattern).toBe("mostly_kunyomi");
  });

  it("classifies clear kunyomi words with okurigana", () => {
    const pattern = classifyReaderReadingPattern({
      kanjiForm: "食べる",
      kanaForm: "たべる",
      kanjiByLiteral: makeMap(makeKanji("食", ["ショク"], ["た.べる"])),
    });
    expect(pattern).toBe("mostly_kunyomi");
  });

  it("classifies mixed on/kun compounds", () => {
    const pattern = classifyReaderReadingPattern({
      kanjiForm: "重箱",
      kanaForm: "じゅうばこ",
      kanjiByLiteral: makeMap(
        makeKanji("重", ["ジュウ"], ["おも.い"]),
        makeKanji("箱", ["ソウ"], ["はこ"]),
      ),
    });
    expect(pattern).toBe("mixed_on_kun");
  });

  it("falls back to irregular when no alignment works", () => {
    const pattern = classifyReaderReadingPattern({
      kanjiForm: "今日",
      kanaForm: "きょう",
      kanjiByLiteral: makeMap(
        makeKanji("今", ["コン"], ["いま"]),
        makeKanji("日", ["ニチ"], ["ひ", "か"]),
      ),
    });
    expect(pattern).toBe("irregular");
  });

  it("handles rendaku on kunyomi compounds", () => {
    const pattern = classifyReaderReadingPattern({
      kanjiForm: "手紙",
      kanaForm: "てがみ",
      kanjiByLiteral: makeMap(makeKanji("手", ["シュ"], ["て"]), makeKanji("紙", ["シ"], ["かみ"])),
    });
    expect(pattern).toBe("mostly_kunyomi");
  });

  const KANJI = makeMap(
    makeKanji("一", ["イチ", "イツ"], ["ひと-", "ひと.つ"]),
    makeKanji("人", ["ジン", "ニン"], ["ひと", "-り", "-と"]),
    makeKanji("友", ["ユウ"], ["とも"]),
    makeKanji("達", ["タツ", "ダ"], ["-たち"]),
    makeKanji("部", ["ブ"], ["-べ"]),
    makeKanji("屋", ["オク"], ["や"]),
    makeKanji("上", ["ジョウ"], ["うえ", "あ.げる"]),
    makeKanji("手", ["シュ", "ズ"], ["て"]),
    makeKanji("自", ["ジ"], ["みずか.ら"]),
    makeKanji("転", ["テン"], ["ころ.がる"]),
    makeKanji("車", ["シャ"], ["くるま"]),
    makeKanji("心", ["シン"], ["こころ"]),
    makeKanji("配", ["ハイ"], ["くば.る"]),
    makeKanji("所", ["ショ"], ["ところ"]),
    makeKanji("受", ["ジュ"], ["う.ける"]),
    makeKanji("付", ["フ"], ["つ.ける"]),
    makeKanji("物", ["ブツ"], ["もの"]),
    makeKanji("語", ["ゴ"], ["かた.る"]),
    makeKanji("切", ["セツ"], ["き.る"]),
    makeKanji("時", ["ジ"], ["とき"]),
    makeKanji("最", ["サイ"], ["もっと.も"]),
    makeKanji("高", ["コウ"], ["たか.い"]),
    makeKanji("京", ["キョウ"], []),
    makeKanji("月", ["ゲツ"], ["つき"]),
    makeKanji("落", ["ラク"], ["お.とす"]),
    makeKanji("各", ["カク"], ["おのおの"]),
    makeKanji("平", ["ヘイ"], ["ひら"]),
    makeKanji("仮", ["カ"], ["かり"]),
    makeKanji("名", ["メイ"], ["な"]),
    makeKanji("立", ["リツ"], ["た.つ"]),
    makeKanji("退", ["タイ"], ["の.く"]),
  );
  const patternOf = (kanjiForm: string, kanaForm: string) =>
    classifyReaderReadingPattern({ kanjiForm, kanaForm, kanjiByLiteral: KANJI });

  it.each([
    ["部屋", "へや"],
    ["一人", "ひとり"],
    ["一人で", "ひとりで"],
    ["友達", "ともだち"],
    ["上手", "じょうず"],
    ["平仮名", "ひらがな"],
    ["立退く", "たちのく"],
  ])("knows %s (%s) for a special reading", (kanjiForm, kanaForm) => {
    expect(patternOf(kanjiForm, kanaForm)).toBe("irregular");
  });

  it.each([
    ["自転車", "じてんしゃ", "mostly_onyomi"],
    ["心配", "しんぱい", "mostly_onyomi"],
    ["人所", "にんじょ", "mostly_onyomi"],
    ["一配", "いっぱい", "mostly_onyomi"],
    ["一人", "いちにん", "mostly_onyomi"],
    ["最高", "サイコー", "mostly_onyomi"],
    ["ケーキ屋", "ケーキや", "mostly_kunyomi"],
    ["受付", "うけつけ", "mostly_kunyomi"],
    ["物語", "ものがたり", "mostly_kunyomi"],
    ["切手", "きって", "mostly_kunyomi"],
    ["時々", "ときどき", "mostly_kunyomi"],
    ["落し物", "おとしもの", "mostly_kunyomi"],
    ["各々", "おのおの", "mostly_kunyomi"],
    ["チェーン屋", "チェーンや", "mostly_kunyomi"],
    ["ウォール所", "ウォールしょ", "mostly_onyomi"],
    ["メール・所", "メールしょ", "mostly_onyomi"],
  ])("splits %s (%s) among its kanji", (kanjiForm, kanaForm, pattern) => {
    expect(patternOf(kanjiForm, kanaForm)).toBe(pattern);
  });

  it.each([
    ["１月", "いちがつ"],
    ["躑躅", "つつじ"],
  ])("does not judge %s, as it lacks a reading of its parts", (kanjiForm, kanaForm) => {
    expect(patternOf(kanjiForm, kanaForm)).toBe("unknown");
  });
});
