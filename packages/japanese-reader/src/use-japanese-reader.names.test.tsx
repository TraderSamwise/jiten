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
  ["発する", "はっする", "vs-s"],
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
  ["太る", "ふとる", "v5r"],
  ["美", "び", "n"],
  ["村", "むら", "n"],
  ["伝える", "つたえる", "v1"],
  ["伝わる", "つたわる", "v5r"],
  // Not the name お七 in お七という.
  ["七つ", "ななつ", "num"],
  ["人達", "ひとたち", "n"],
  ["市内", "しない", "n"],
  ["内", "うち", "n"],
  ["本", "ほん", "n"],
  ["持つ", "もつ", "v5t"],
  ["仙台", "せんだい", "n"],
  ["呉", "ご", "n"],
  ["一", "いち", "n"],
];
/** Spelling, reading, how many people were seen with it, and its class if that is not a surname. */
const NAMES: [string, string, number | null, string?][] = [
  ["今出", "いまで", 2],
  ["今見", "いまみ", null],
  ["田中", "たなか", 1392],
  ["宮本", "みやもと", 461],
  ["江本", "えもと", 17],
  ["純吉", "じゅんきち", 2, "masc"],
  ["颯太", "そうた", null, "unclass"],
  ["悠人", "ゆうと", 11, "given"],
  ["本持", "もともち", null],
  ["美咲", "みさき", 98, "fem"],
  ["と美", "とみ", null, "fem"],
  ["の村", "のむら", null],
  ["で美", "でみ", null, "fem"],
  ["に奈", "にな", null, "fem"],
  ["奈々", "なな", 69, "fem"],
  ["お伝", "おでん", 1, "fem"],
  ["お七", "おしち", null, "given"],
  ["横浜", "よこはま", null, "place"],
  ["横浜市", "よこはまし", null, "place"],
  ["中区", "なかく", null, "place"],
  ["豊島", "とよしま", 1],
  ["豊島区", "としまく", null, "place"],
  ["大分", "だいぶ", null, "place"],
  ["大分市", "おおいたし", null, "place"],
  ["仙台市", "せんだいし", null, "place"],
  ["呉市", "くれし", null, "place"],
  ["一市", "かずいち", null, "given"],
  ["城太", "しろぶと", null],
  ["城太", "じょうた", null, "unclass"],
  ["養老", "ようろう", null, "place"],
  ["養老川", "ようろうがわ", null, "place"],
];

const READ_ON: Record<string, string[]> = { 城: ["ジョウ"], 太: ["タ"] };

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
    dict
      .prepare("INSERT INTO kanji_characters VALUES (?, ?, '[]', '[]', 5)")
      .run(literal, JSON.stringify(READ_ON[literal] ?? []));
  const ext = new Database(":memory:");
  ext.exec(`
    CREATE TABLE names (
      id INTEGER PRIMARY KEY, kanji TEXT, kana TEXT, name_type TEXT, translation TEXT, category TEXT,
      name_freq INTEGER
    );
    CREATE TABLE counter_readings (
      counter_kanji TEXT, counter_reading TEXT, number_kanji TEXT, combined_kanji TEXT, reading TEXT
    );
  `);
  for (const [kanji, kana, seen, type = "surname"] of NAMES)
    ext
      .prepare("INSERT INTO names VALUES (NULL, ?, ?, ?, '', 'person', ?)")
      .run(kanji, kana, type, seen);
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
    ["今出発する", "今 いま, 出発 しゅっぱつ"],
    ["本持ってきた", "本 ほん, 持 も"],
    ["今見ると", "今 いま, 見 み"],
    ["横浜市民は", "横浜 よこはま, 市民 しみん"],
    ["お伝えください", "伝 つた"],
    ["お伝わりです", "伝 つた"],
    ["一市民は", "一 いち, 市民 しみん"],
  ])("a name gives way to a word that it ends in, %s", async (text, ruby) => {
    expect(await rubyOn(text, settings(true, true))).toBe(ruby);
  });

  it.each([
    ["今出さんは", "今出 いまで"],
    ["颯太と美咲は", "颯太 そうた, 美咲 みさき"],
    ["颯太で美咲に", "颯太 そうた, 美咲 みさき"],
    ["颯太に奈々が", "颯太 そうた, 奈々 なな"],
    ["お伝は", "伝 でん"],
    ["お七という", "七 しち"],
    ["今出は", "今出 いまで"],
    ["純吉さんは", "純吉 じゅんきち"],
    ["颯太って誰", "颯太 そうた"],
    // The person and not the surname しろぶと, which would give way before って.
    ["城太って誰", "城太 じょうた"],
    ["悠人達は", "悠人 ゆうと"],
    // 部長 cuts 中部, so that is no word here.
    ["田中部長は", "田中 たなか, 部長 ぶちょう"],
    // 本家 is a word, but 宮本 is seen often.
    ["宮本家は", "宮本 みやもと, 家 いえ"],
    ["横浜市中区は", "横浜市 よこはまし, 中区 なかく"],
    // Without its 市 and 区 the name would have another reading.
    ["豊島区役所は", "豊島区 としまく, 役所 やくしょ"],
    ["大分市内は", "大分市 おおいたし, 内 うち"],
    ["呉市内は", "呉市 くれし, 内 うち"],
    // 本家 is not shown where the book has a reading of its own over 家.
    ["江本｜家《け》は", "江本 えもと, 家 け"],
    ["養老川下流域は", "養老川 ようろうがわ, 下流 かりゅう"],
    ["養老川沿いは", "養老川 ようろうがわ, 沿 ぞ"],
  ])("a right name stays, %s", async (text, ruby) => {
    expect(await rubyOn(text, settings(true, true))).toBe(ruby);
  });

  it("a name of the table does not begin with a particle", async () => {
    expect(await rubyOn("村と美の村", settings(true, true))).toBe("村 むら, 美 び, 村 むら");
  });

  it("shows neither the name nor the word if only names are on", async () => {
    expect(await rubyOn("今出発して、今出さんは", settings(true, false))).toBe("今出 いまで");
  });

  it("keeps a place whole if its name would not be shown without 市", async () => {
    expect(await rubyOn("仙台市内は", settings(true, true))).toBe("仙台 せんだい, 市内 しない");
    expect(await rubyOn("仙台市内は", settings(true, false))).toBe("仙台市 せんだいし");
  });

  it("says nothing of it with names off", async () => {
    expect(await rubyOn("今出発して", settings(false, true))).toBe("今 いま, 出発 しゅっぱつ");
  });
});
