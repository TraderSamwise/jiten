import Database from "better-sqlite3";
import { afterAll, describe, expect, it } from "vitest";

import { plainTextToHtml } from "@tradersamwise/jiten-reader-core";

import { DICT_DB_PATH, EXT_DB_PATH, hasBothDbs } from "../../../test/dictionary-db";
import {
  applyFuriganaToHtml,
  extractSurfacesFromHtml,
  resolveFuriganaBatch,
  type FuriganaEntry,
} from "./furigana";
import { autoLookupWithOffset, selectionLookup, smartLookupWithOffset } from "./lookup";
import type { LookupResult } from "./types";
import { isNoGreeting, mayBeSeveralWords, withoutWordAndParticle } from "./word-and-particle";

const dict = hasBothDbs ? new Database(DICT_DB_PATH, { readonly: true }) : null;
const ext = hasBothDbs ? new Database(EXT_DB_PATH, { readonly: true }) : null;
afterAll(() => {
  dict?.close();
  ext?.close();
});
const wrap = (db: Database.Database) => ({
  async getAllAsync<T>(sql: string, params?: unknown[]): Promise<T[]> {
    return db.prepare(sql).all(...(params ?? [])) as T[];
  },
  async getFirstAsync<T>(sql: string, params?: unknown[]): Promise<T | null> {
    return (db.prepare(sql).get(...(params ?? [])) as T) ?? null;
  },
});
const word = ({ matchedText, entries: [top] }: LookupResult) =>
  top ? `${matchedText} ${top.kana[0].text}` : `${matchedText} (a name)`;

/** The words that a tap finds on each character in brackets, once each. */
async function taps(sentence: string, lookup = smartLookupWithOffset) {
  const [before, part] = sentence.split(/[[\]]/);
  const text = sentence.replace(/[[\]]/g, "");
  const found = new Set<string>();
  for (let i = 0; i < part.length; i++) {
    const [top] = await lookup(text, before.length + i, wrap(dict!), wrap(ext!));
    found.add(word(top));
  }
  return [...found];
}

async function drag(sentence: string) {
  const [prefix, text, suffix] = sentence.split(/[[\]]/);
  const found: string[] = [];
  await selectionLookup(text, wrap(dict!), (result) => found.push(word(result)), {
    prefix,
    suffix,
    extendedDb: wrap(ext!),
  });
  return found;
}

const EVERY_LEVEL = { n5: true, n4: true, n3: true, n2: true, n1: true, nonJouyou: true };
async function furigana(text: string, html = plainTextToHtml(text)) {
  const kanji = { all: true, chars: new Set<string>() };
  const words = { includeNames: false, includeCounters: false };
  const surfaces = extractSurfacesFromHtml(html, kanji);
  const found = await resolveFuriganaBatch(surfaces, wrap(dict!), wrap(ext!), words);
  const shown = applyFuriganaToHtml(
    html,
    new Map<string, FuriganaEntry>(Object.entries(found)),
    kanji,
    {
      sourceDefault: true,
      showNames: false,
      showCounters: false,
      ruleLevels: {
        matchAnyKanji: EVERY_LEVEL,
        matchWordLevel: EVERY_LEVEL,
        matchIrregularReading: EVERY_LEVEL,
        matchMostlyKunyomi: EVERY_LEVEL,
        matchMostlyOnyomi: EVERY_LEVEL,
        matchMixedOnKun: EVERY_LEVEL,
      },
    },
  );
  return [...shown.matchAll(/<rt>(.*?)<\/rt>/g)].map(([, reading]) => reading);
}

describe("several words in kana that the dictionary has as one", () => {
  it("goes by the kana alone, and leaves the kanji and the longer phrase", () => {
    const entry = {
      common: true,
      kanji: [{ text: "殊に", common: true }],
      kana: [{ text: "ことに" }],
    };
    expect(withoutWordAndParticle("ことに", [entry], () => [])).toEqual([]);
    expect(withoutWordAndParticle("殊に", [entry], () => [])).toEqual([entry]);
    expect(mayBeSeveralWords("ことに")).toBe(true);
    for (const text of ["ことにする", "からだ", "のうち", "ところが"]) {
      expect(mayBeSeveralWords(text)).toBe(false);
    }
  });

  describe.skipIf(!hasBothDbs)("in the dictionary", () => {
    it.each([
      ["日々の生活の[ことに]は触れない。", ["こと こと", "には には"]],
      ["[ここに]犬がいる。", ["ここ ここ", "に に"]],
      ["[それを]やる。", ["それ それ", "を を"]],
      ["ワーナー[さんと]話した。", ["さん さん", "と と"]],
      ["酒が入った[ところから]知恵は出ない。", ["ところ ところ", "から から"]],
    ])("a tap in %s", async (sentence, expected) => {
      expect(await taps(sentence)).toEqual(expected);
      expect(await taps(sentence, autoLookupWithOffset)).toEqual(expected);
    });

    it.each(["日々の生活の[ことに]ついて", "一通[なのか]な", "[ここの]学生は"])(
      "%s is no name either",
      async (sentence) => {
        const found = await taps(sentence, autoLookupWithOffset);
        expect(found.filter((name) => /^(?:ことに|なのか|ここの) /.test(name))).toEqual([]);
      },
    );

    it("a drag over exactly the kana has the words first and the rare word last", async () => {
      expect(await drag("日々の生活の[ことに]。")).toEqual(["こと こと", "に に", "ことに ことに"]);
      expect(await drag("私には[それを]やる")).toEqual(["それ それ", "を を", "それを それを"]);
    });

    it("the word in kanji and the phrase stay", async () => {
      expect(await taps("[殊に]美しい。")).toEqual(["殊に ことに"]);
      expect(await taps("行く[ことにする]。")).toEqual(["ことにする ことにする"]);
    });
  });
});

describe("今日は is きょう and は, and only as a clause of its own the greeting", () => {
  it.each([
    ["。", false],
    ["」と", false],
    ["……", false],
    ["", false],
    ["、", true],
    ["雨だ", true],
    [" 雨だ", true],
    ["\nと彼は言った", false],
    ["\r\nと彼は言った", false],
    ["）と", false],
    ["】", false],
  ])("before %j", (after, isNone) => {
    expect(isNoGreeting("今日は", after)).toBe(isNone);
    expect(isNoGreeting("今晩は", after)).toBe(isNone);
    expect(isNoGreeting("明日は", after)).toBe(false);
  });

  describe.skipIf(!hasBothDbs)("in the dictionary", () => {
    it.each([
      ["今日は雨だ。", ["きょう", "あめ"]],
      ["今日は、雨だ。", ["きょう", "あめ"]],
      ["「今日は。」", ["こんにち"]],
      ["「今日は」", ["こんにち"]],
      ["今日は", ["こんにち"]],
      ["今日はする。", ["きょう"]],
      ["今日は行かない。", ["きょう", "い"]],
    ])("the furigana of %s", async (text, expected) => {
      expect(await furigana(text)).toEqual(expected);
    });

    it.each([
      ["<p>今日は</p><p>と言う</p>", "こんにち"],
      ["<p>今日は<br>と言う</p>", "こんにち"],
      ["<h4>今日は</h4>と言う", "こんにち"],
      ["<ul><li>今日は</li><li>と言う</li></ul>", "こんにち"],
      ["<p>（今日は）と言う</p>", "こんにち"],
      ["<p>今日は<b>雨</b>だ</p>", "きょう"],
      ["<p>今日は<ruby>雨<rt>あめ</rt></ruby>だ</p>", "きょう"],
    ])("the furigana in %s", async (html, expected) => {
      expect((await furigana("", html))[0]).toBe(expected);
    });

    it.each([
      ["[今日は]雨だ。", ["今日 きょう", "は は"]],
      ["[今日はしない]。", ["今日 きょう", "は は", "しない する"]],
      ["「[今日は]。」", ["今日は こんにちは"]],
      ["「[今晩は]」", ["今晩は こんばんは"]],
      ["[今晩は]早く寝る。", ["今晩 こんばん", "は は"]],
      ["[今日は]\nと彼は言った。", ["今日は こんにちは"]],
      ["（[今日は]）", ["今日は こんにちは"]],
    ])("a tap in %s", async (sentence, expected) => {
      expect(await taps(sentence)).toEqual(expected);
      expect(await taps(sentence, autoLookupWithOffset)).toEqual(expected);
    });

    it.each([
      ["[今日は]雨だ。", ["今日 きょう", "は は", "今日は こんにちは"]],
      ["[今日は雨]だ。", ["今日 きょう", "は は", "雨 あめ"]],
      ["[今日はする]。", ["今日 きょう", "は は", "する する"]],
      ["[今日]は雨だ。", ["今日 きょう"]],
      ["「[今日は]。」", ["今日は こんにちは"]],
      ["[今日は]\nと彼は言った。", ["今日は こんにちは"]],
      ["（[今日は]）", ["今日は こんにちは"]],
    ])("a drag over %s", async (sentence, expected) => {
      expect(await drag(sentence)).toEqual(expected);
    });
  });
});

describe.skipIf(!hasBothDbs)(
  "は行 is a row of the kana table only before a particle or a mark",
  () => {
    it.each([
      ["私は行かない。", ["わたし", "い"]],
      ["買い物には行けない。", ["かいもの", "い"]],
      ["どっか行きたい。", ["い"]],
      ["とった行動は正しい。", ["こうどう", "ただ"]],
      ["は行の音", ["はぎょう", "おと"]],
      ["か行、さ行", ["かぎょう", "さぎょう"]],
      ["五段のら行", ["ごだん", "らぎょう"]],
    ])("%s", async (text, expected) => {
      expect(await furigana(text)).toEqual(expected);
    });
  },
);
