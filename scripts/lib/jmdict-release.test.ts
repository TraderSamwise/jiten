import { describe, expect, it } from "vitest";
import { readWordList } from "./jlpt";
import { checkIsOfRelease, checkWordList, type ReleasedWord } from "./jmdict-release";

const word = (id: number, text: string, common = true): ReleasedWord => ({
  id: String(id),
  kanji: [],
  kana: [{ text, common }],
});
const listed = (id: number, reading: string) => ({
  ...readWordList()[0],
  id,
  kanji: "",
  reading,
});

describe("a file of the named release", () => {
  const check = (dictDate?: string) =>
    checkIsOfRelease({ dictDate }, "jmdict.tgz", "3.6.2+20260202123847");

  it("is of its day, or has no date", () => {
    expect(() => check("2026-02-02")).not.toThrow();
    expect(() => check()).not.toThrow();
  });

  it("is of the day before if the release was made just after midnight", () => {
    const atNight = (dictDate: string) => () =>
      checkIsOfRelease({ dictDate }, "jmdict.tgz", "3.6.2+20261201004531");
    expect(atNight("2026-11-30")).not.toThrow();
    expect(atNight("2026-11-29")).toThrow("is of 2026-11-29");
  });

  it("is refused if it is of another day", () => {
    expect(() => check("2026-12-28")).toThrow(
      "jmdict.tgz is of 2026-12-28, but scripts/lib/jmdict-release.ts names release " +
        "3.6.2+20260202123847, which is of 2026-02-02.",
    );
  });
});

describe("the word list", () => {
  it("fits a release in which each common word is listed", () => {
    const words = [word(1, "ねこ"), word(2, "めずらしい", false)];
    expect(() => checkWordList(words, [listed(1, "ねこ")])).not.toThrow();
  });

  it("does not fit one with other words, and each is named", () => {
    const words = [word(1, "ねこ"), word(3, "おとく"), word(4, "おきゃく")];
    const check = () => checkWordList(words, [listed(1, "ねこ"), listed(5, "ついて")]);
    expect(check).toThrow("Common words without a JLPT level (2):\nおとく おきゃく");
    expect(check).toThrow("Words of the list that are not in the release (1):\nついて");
  });
});
