import { describe, expect, it } from "vitest";

import { comparableReading } from "./old-kana";

describe("a reading in the kana of old books", () => {
  it.each([
    ["いんだう", "いんどう"],
    ["いつしやう", "いっしょう"],
    ["べつかふ", "べっこう"],
    ["おやぢ", "おやじ"],
    ["しをれる", "しおれる"],
    ["けふ", "きょう"],
    ["てふ", "ちょう"],
    ["きうくわん", "きゅうかん"],
    ["かは", "かわ"],
    ["ゐる", "いる"],
    ["ヒト", "ひと"],
    ["いい", "よい"],
    ["いろ／＼", "いろいろ"],
    ["わざ〳〵", "わざわざ"],
    ["さま／″＼", "さまざま"],
    ["いっヶげつ", "いっかげつ"],
    ["こゝろ", "こころ"],
    ["かゞみ", "かがみ"],
    ["ばゝ", "ばば"],
    ["いうじん", "ゆうじん"],
    ["いふ", "いう"],
    ["ひつえう", "ひつよう"],
    ["こうえふ", "こうよう"],
    ["たふれる", "たおれる"],
    ["あふぐ", "あおぐ"],
  ])("%s is %s", (old, today) => {
    expect(comparableReading(old)).toBe(comparableReading(today));
  });

  it.each([
    ["もと", "ほん"],
    ["いえ", "うち"],
    ["いく", "おこなう"],
    ["はし", "わし"],
  ])("%s is not %s", (one, other) => {
    expect(comparableReading(one)).not.toBe(comparableReading(other));
  });
});
