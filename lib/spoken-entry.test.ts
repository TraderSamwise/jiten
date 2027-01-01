import { expect, it } from "vitest";
import type { DictEntry, KanjiCharacter } from "@/db/types";
import { spokenEntry, spokenKanji } from "./spoken-entry";

const form = (text: string) => ({ text, common: true, tags: [] });
const word = (kanji: string[], kana: string[], glosses: string[], misc: string[] = []) =>
  ({
    id: 1,
    common: true,
    kanji: kanji.map(form),
    kana: kana.map(form),
    senses: [{ glosses: glosses.map((text) => ({ lang: "eng", text })), misc }],
    pitchAccents: [],
  }) as unknown as DictEntry;

it("says a word, its reading and its first meaning", () => {
  expect(spokenEntry(word(["猫"], ["ねこ"], ["cat", "shamisen"]))).toBe("猫, ねこ, cat");
});

it("says a word in kana once", () => {
  expect(spokenEntry(word([], ["いつも"], ["always"]))).toBe("いつも, always");
});

it("says a kanji with a reading of each kind, and the keyword in place of the meaning", () => {
  const kanji = {
    literal: "学",
    readingsOn: ["ガク"],
    readingsKun: ["まな.ぶ"],
    meanings: ["study"],
  };
  const shown = kanji as unknown as KanjiCharacter;
  expect(spokenKanji(shown)).toBe("学, ガク, まなぶ, study");
  expect(spokenKanji(shown, "learning")).toBe("学, ガク, まなぶ, learning");
  expect(spokenKanji({ ...shown, readingsKun: [] })).toBe("学, ガク, study");
});
