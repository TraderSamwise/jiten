import { describe, expect, it } from "vitest";
import { readingAsWritten } from "./reading-as-written";

describe("the reading of an entry for one of its spellings", () => {
  it.each([
    ["いい天気", ["よいてんき", "いいてんき"], "いいてんき"],
    ["よい天気", ["よいてんき", "いいてんき"], "よいてんき"],
    ["良い天気", ["よいてんき", "いいてんき"], "よいてんき"],
    ["調子がよい", ["ちょうしがいい", "ちょうしがよい"], "ちょうしがよい"],
    ["調子が良い", ["ちょうしがいい", "ちょうしがよい"], "ちょうしがいい"],
    ["行かなくちゃ", ["いかなくては", "いかなくちゃ"], "いかなくちゃ"],
    ["ひと度", ["いちど", "ひとたび"], "ひとたび"],
    ["回転ずし", ["かいてんずし", "かいてんすし"], "かいてんずし"],
    ["ユーザー名", ["ユーザーめい", "ゆーざめい"], "ユーザーめい"],
    ["バラ色", ["ばらいろ", "そうびしょく"], "ばらいろ"],
  ])("%s of %j", (spelling, readings, expected) => {
    expect(readingAsWritten(spelling, readings)).toBe(expected);
  });

  it("stays the first where none has the kana, or the spelling has none", () => {
    expect(readingAsWritten("カ所", ["かしょ", "がしょ"])).toBe("かしょ");
    expect(readingAsWritten("一ヶ月", ["いっかげつ", "ひとつき"])).toBe("いっかげつ");
    expect(readingAsWritten("赤とんぼ", ["あきつ", "せいれい"])).toBe("あきつ");
    expect(readingAsWritten("天気", ["てんき", "てんけ"])).toBe("てんき");
    expect(readingAsWritten("天気", [])).toBeUndefined();
  });

  it("has よい and not いい in a form", () => {
    const readings = ["からだにいい", "からだによい"];
    expect(readingAsWritten("体に良い", readings)).toBe("からだにいい");
    expect(readingAsWritten("体に良い", readings, true)).toBe("からだによい");
    expect(readingAsWritten("格好いい", ["かっこいい", "かっこういい"], true)).toBe("かっこいい");
  });
});
