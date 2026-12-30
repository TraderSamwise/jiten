import { describe, expect, it } from "vitest";
import { inNewForms, wordInNewForms } from "./old-forms";

describe("the forms of today", () => {
  it("keeps a text as long as it is, in characters", () => {
    expect(inNewForms("讀者と𢌞轉、學校。")).toBe("読者と廻転、学校。");
    expect(inNewForms("読者")).toBe("読者");
  });

  it("is reached in one step, so that no form is both old and new", () => {
    for (let code = 0x3400; code < 0x9fff; code++) {
      const once = inNewForms(String.fromCharCode(code));
      expect(inNewForms(once)).toBe(once);
    }
  });

  it.each([
    ["讀者", "読者"],
    ["引繼ぐ", "引継ぐ"],
    ["樣々", "様々"],
    ["読者", null],
    ["眞", null],
    ["觸れる", null],
    ["です", null],
  ])("a word is one of two kanji or more: %s", (word, expected) => {
    expect(wordInNewForms(word)).toBe(expected);
  });
});
