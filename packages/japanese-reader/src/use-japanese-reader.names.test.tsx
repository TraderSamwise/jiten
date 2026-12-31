/**
 * @vitest-environment jsdom
 *
 * JTN-250: with names on, a name that is there only by chance gives way to the word it ends in.
 * Through the reader, which decides what it asks the databases for.
 */
import Database from "better-sqlite3";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("react-native", async () => ({
  ...(await vi.importActual<object>("../../../test/__mocks__/react-native")),
  Dimensions: { get: () => ({ width: 390, height: 844 }) },
}));

import type { ReaderSqlDb } from "./backend";
import { useJapaneseReader, type JapaneseReaderSettings } from "./use-japanese-reader";

const levels = (on: boolean) => ({ n5: on, n4: on, n3: on, n2: on, n1: on, nonJouyou: on });
const settings = (names: boolean, words: boolean): JapaneseReaderSettings => ({
  pageAnimations: false,
  sourceFuriganaEnabled: true,
  readerCounterFurigana: false,
  readerNameFurigana: names,
  readerBookmarkHighlights: false,
  furiganaRuleLevels: {
    matchAnyKanji: levels(words),
    matchWordLevel: levels(false),
    matchIrregularReading: levels(false),
    matchMostlyKunyomi: levels(false),
    matchMostlyOnyomi: levels(false),
    matchMixedOnKun: levels(false),
  },
});
const ACTIONS = {
  setPageAnimations: () => {},
  setSourceFuriganaEnabled: () => {},
  setReaderCounterFurigana: () => {},
  setReaderNameFurigana: () => {},
  setReaderBookmarkHighlights: () => {},
  setFuriganaRuleLevels: () => {},
};

/** Spelling, reading and part of speech. All are common words. */
const WORDS = [
  ["今", "いま", "n"],
  ["出", "で", "n"],
  ["出発", "しゅっぱつ", "n"],
  ["部長", "ぶちょう", "n"],
  ["中部", "ちゅうぶ", "n"],
  ["本家", "ほんけ", "n"],
  ["家", "いえ", "n"],
  ["見る", "みる", "v1"],
  ["市中", "しちゅう", "n"],
  ["市民", "しみん", "n"],
  ["区役所", "くやくしょ", "n"],
  ["役所", "やくしょ", "n"],
  ["川下", "かわしも", "n"],
  ["下流", "かりゅう", "n"],
  ["流域", "りゅういき", "n"],
  ["川沿い", "かわぞい", "n"],
  ["沿い", "ぞい", "suf"],
  ["吉い", "よい", "adj-i"],
];
/** Spelling, reading and how many people were seen with it. */
const NAMES: [string, string, number | null][] = [
  ["今出", "いまで", 2],
  ["今見", "いまみ", null],
  ["田中", "たなか", 1392],
  ["宮本", "みやもと", 461],
  ["純吉", "じゅんきち", 2],
  ["横浜", "よこはま", null],
  ["横浜市", "よこはまし", null],
  ["中区", "なかく", null],
  ["豊島", "とよしま", 1],
  ["豊島区", "としまく", null],
  ["養老川", "ようろうがわ", null],
];

const wrap = (db: Database.Database): ReaderSqlDb => ({
  getAllAsync: async <T,>(sql: string, params: unknown[] = []) =>
    db.prepare(sql).all(...params) as T[],
  getFirstAsync: async <T,>(sql: string, params: unknown[] = []) =>
    (db.prepare(sql).get(...params) as T) ?? null,
});

function databases() {
  const dict = new Database(":memory:");
  dict.exec(`
    CREATE TABLE entries (id INTEGER PRIMARY KEY, common INTEGER, jlpt_level INTEGER);
    CREATE TABLE kanji (id INTEGER PRIMARY KEY, entry_id INTEGER, text TEXT, tags TEXT, common INTEGER);
    CREATE TABLE kana (id INTEGER PRIMARY KEY, entry_id INTEGER, text TEXT, tags TEXT, common INTEGER);
    CREATE TABLE senses (id INTEGER PRIMARY KEY, entry_id INTEGER, part_of_speech TEXT, misc TEXT);
    CREATE TABLE kanji_characters (
      literal TEXT, readings_on TEXT, readings_kun TEXT, nanori TEXT, jlpt_level INTEGER
    );
  `);
  WORDS.forEach(([kanji, kana, tag], id) => {
    dict.prepare("INSERT INTO entries VALUES (?, 1, 5)").run(id);
    dict.prepare("INSERT INTO kanji VALUES (NULL, ?, ?, '[]', 1)").run(id, kanji);
    dict.prepare("INSERT INTO kana VALUES (NULL, ?, ?, '[]', 1)").run(id, kana);
    dict.prepare("INSERT INTO senses VALUES (NULL, ?, ?, '[]')").run(id, JSON.stringify([tag]));
  });
  const kanji = new Set([...WORDS, ...NAMES].flatMap(([spelling]) => [...String(spelling)]));
  for (const literal of kanji)
    dict.prepare("INSERT INTO kanji_characters VALUES (?, '[]', '[]', '[]', 5)").run(literal);
  const ext = new Database(":memory:");
  ext.exec(`
    CREATE TABLE names (
      kanji TEXT, kana TEXT, name_type TEXT, translation TEXT, category TEXT, name_freq INTEGER
    );
    CREATE TABLE counter_readings (
      counter_kanji TEXT, counter_reading TEXT, number_kanji TEXT, combined_kanji TEXT, reading TEXT
    );
  `);
  for (const [kanji, kana, seen] of NAMES)
    ext
      .prepare("INSERT INTO names VALUES (?, ?, 'surname', '', 'person', ?)")
      .run(kanji, kana, seen);
  return { dictDb: wrap(dict), extendedDb: wrap(ext) };
}

afterEach(cleanup);

/** Each ruby of the page that the reader builds. */
async function rubyOn(text: string, using: JapaneseReaderSettings): Promise<string> {
  const book = { id: "b", title: "t", source: "import" as const, rawContent: text };
  const bookSource = {
    loadBook: async () => ({ ...book, charOffset: 0, totalChars: text.length, fontSize: 18 }),
    saveProgress: async () => {},
  };
  const backend = databases();
  const onMissingCapabilityWarning = () => {};
  const { result } = renderHook(() =>
    useJapaneseReader({
      bookId: "b",
      bookSource,
      backend,
      settings: using,
      settingsActions: ACTIONS,
      isDark: true,
      onMissingCapabilityWarning,
    }),
  );
  await waitFor(() => expect(result.current.html).toContain("</html>"));
  return [...result.current.html!.matchAll(/<ruby[^>]*>([^<]*)<rt[^>]*>([^<]*)<\/rt>/g)]
    .map(([, base, reading]) => `${base} ${reading}`)
    .join(", ");
}

describe("the furigana of names in the reader", () => {
  it.each([
    ["今出発して", "今 いま, 出発 しゅっぱつ"],
    ["今見ると", "今 いま, 見 み"],
    ["横浜市民は", "横浜 よこはま, 市民 しみん"],
  ])("a name gives way to a word that it ends in, %s", async (text, ruby) => {
    expect(await rubyOn(text, settings(true, true))).toBe(ruby);
  });

  it.each([
    ["今出さんは", "今出 いまで"],
    ["今出は", "今出 いまで"],
    ["純吉さんは", "純吉 じゅんきち"],
    // 部長 cuts 中部, so that is no word here.
    ["田中部長は", "田中 たなか, 部長 ぶちょう"],
    // 本家 is a word, but 宮本 is seen often.
    ["宮本家は", "宮本 みやもと, 家 いえ"],
    ["横浜市中区は", "横浜市 よこはまし, 中区 なかく"],
    ["豊島区役所は", "豊島区 としまく, 役所 やくしょ"],
    ["養老川下流域は", "養老川 ようろうがわ, 下流 かりゅう"],
    ["養老川沿いは", "養老川 ようろうがわ, 沿 ぞ"],
  ])("a right name stays, %s", async (text, ruby) => {
    expect(await rubyOn(text, settings(true, true))).toBe(ruby);
  });

  it("shows neither the name nor the word if only names are on", async () => {
    expect(await rubyOn("今出発して、今出さんは", settings(true, false))).toBe("今出 いまで");
  });

  it("says nothing of it with names off", async () => {
    expect(await rubyOn("今出発して", settings(false, true))).toBe("今 いま, 出発 しゅっぱつ");
  });
});
