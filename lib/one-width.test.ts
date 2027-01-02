import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DictEntry } from "@/db/types";
import { normalizeQuery } from "@/db/search";
import { normalizeAsOnIPhone } from "@/test/normalize-on-iphone";
import { isHeardAs } from "./heard-word";
import { normalizeWord } from "./japanese-surface";
import { whyNothingFound } from "./nothing-found";
import { inOneWidth } from "./one-width";
import { searchKey } from "./search-key";

const WIDTHS = [
  ["ﾊﾟﾝ", "パン"],
  ["ｶﾞｷﾞｸﾞｹﾞｺﾞ", "ガギグゲゴ"],
  ["ｻﾞｼﾞｽﾞｾﾞｿﾞ", "ザジズゼゾ"],
  ["ﾀﾞﾁﾞﾂﾞﾃﾞﾄﾞ", "ダヂヅデド"],
  ["ﾊﾞﾋﾞﾌﾞﾍﾞﾎﾞ", "バビブベボ"],
  ["ﾊﾟﾋﾟﾌﾟﾍﾟﾎﾟ", "パピプペポ"],
  ["ｳﾞﾜﾞｦﾞ", "ヴヷヺ"],
  ["かﾞ", "が"],
  ["ｔａｂｅｒｕ３", "taberu3"],
  ["カフェ", "カフェ"],
];

const bread: DictEntry = {
  id: 1,
  common: true,
  jlptLevel: null,
  kanji: [],
  kana: [{ text: "パン", common: true, tags: [], romaji: null }],
  senses: [],
  pitchAccents: [],
};

describe.each(["in a browser", "on an iPhone"])("half-width letters %s", (place) => {
  beforeEach(() => {
    if (place === "on an iPhone") normalizeAsOnIPhone();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each(WIDTHS)("%s is %s", (typed, written) => {
    expect(inOneWidth(typed)).toBe(written);
  });

  it("are searched for as the word", () => {
    expect(normalizeQuery("ﾊﾟﾝ")).toBe("パン");
  });

  it("find a title and a name", () => {
    expect(searchKey("ｼﾞｮﾊﾞﾝﾆ")).toBe("ジョバンニ");
  });

  it("are a word that was said", () => {
    expect(isHeardAs("ﾊﾟﾝ", bread)).toBe(true);
  });

  it("are the word that was asked about", () => {
    expect(normalizeWord(" ﾊﾟﾝ ")).toBe("パン");
  });

  it("are Japanese", () => {
    expect(whyNothingFound("ﾊﾟﾝ")).toBe("");
  });
});

it("an iPhone leaves the mark on its own in NFKC alone", () => {
  const spy = normalizeAsOnIPhone();
  const answers = (["NFKC", "NFC", "NFD"] as const).map((form) => "ﾊﾟ".normalize(form));
  const joined = "ハ\u309a".normalize("NFC");
  spy.mockRestore();
  expect(answers).toEqual(["ハ\u309a", "ﾊﾟ", "ﾊﾟ"]);
  expect(joined).toBe("パ");
});
