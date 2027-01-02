/**
 * @vitest-environment jsdom
 *
 * JTN-180: the furigana of a count, through the reader. The reader decides what it asks the
 * databases for, so a test of the resolver alone can pass for something no page shows.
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

const levels = (on: boolean, but: object = {}) => ({
  ...{ n5: on, n4: on, n3: on, n2: on, n1: on, nonJouyou: on },
  ...but,
});
const NONE = levels(false);
const settings = (
  names: boolean,
  counters: boolean,
  matchWordLevel = levels(true),
): JapaneseReaderSettings => ({
  pageAnimations: false,
  sourceFuriganaEnabled: false,
  readerCounterFurigana: counters,
  readerNameFurigana: names,
  readerBookmarkHighlights: false,
  furiganaRuleLevels: {
    matchAnyKanji: NONE,
    matchWordLevel,
    matchIrregularReading: NONE,
    matchMostlyKunyomi: NONE,
    matchMostlyOnyomi: NONE,
    matchMixedOnKun: NONE,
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

const wrap = (db: Database.Database): ReaderSqlDb => ({
  getAllAsync: async <T,>(sql: string, params: unknown[] = []) =>
    db.prepare(sql).all(...params) as T[],
  getFirstAsync: async <T,>(sql: string, params: unknown[] = []) =>
    (db.prepare(sql).get(...params) as T) ?? null,
});

const COUNTS: Record<string, string> = {
  "歳 さい":
    "いっさい にさい さんさい よんさい ごさい ろくさい ななさい はっさい きゅうさい じゅっさい",
  "冊 さつ":
    "いっさつ にさつ さんさつ よんさつ ごさつ ろくさつ ななさつ はっさつ きゅうさつ じゅっさつ",
  "年 ねん":
    "いちねん にねん さんねん よねん ごねん ろくねん ななねん はちねん きゅうねん じゅうねん",
  "代 だい":
    "いちだい にだい さんだい よんだい ごだい ろくだい ななだい はちだい きゅうだい じゅうだい",
};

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
  const words: [string, string, string, number][] = [
    ["歳", "さい", "ctr", 3],
    ["冊", "さつ", "ctr", 1],
    ["代", "だい", "ctr", 1],
    ["二十歳", "はたち", "n", 5],
    ["円", "えん", "n", 5],
    ["五", "ご", "num", 5],
    ["年", "ねん", "ctr", 5],
    ["後", "あと", "n", 5],
    ["後ろ", "うしろ", "n", 5],
    ["代目", "だいめ", "suf", 1],
    ["目線", "めせん", "n", 1],
    ["特に", "とくに", "adv", 3],
    ["同一", "どういつ", "adj-no", 1],
    ["冊子", "さっし", "n", 1],
  ];
  words.forEach(([kanji, kana, tag, level], id) => {
    dict.prepare("INSERT INTO entries VALUES (?, 1, ?)").run(id, level);
    dict.prepare("INSERT INTO kanji VALUES (NULL, ?, ?, '[]', 1)").run(id, kanji);
    dict.prepare("INSERT INTO kana VALUES (NULL, ?, ?, '[]', 1)").run(id, kana);
    dict.prepare("INSERT INTO senses VALUES (NULL, ?, ?, '[]')").run(id, JSON.stringify([tag]));
  });
  const ext = new Database(":memory:");
  ext.exec(`
    CREATE TABLE names (
      id INTEGER PRIMARY KEY, kanji TEXT, kana TEXT, name_type TEXT, translation TEXT, category TEXT,
      name_freq INTEGER
    );
    CREATE TABLE counter_readings (
      counter_kanji TEXT, counter_reading TEXT, number_kanji TEXT, combined_kanji TEXT, reading TEXT
    );
    INSERT INTO names VALUES (NULL, '八代', 'やしろ', 'surname', 'Yashiro', 'person', 35);
    INSERT INTO names VALUES (NULL, '九代', 'くしろ', 'surname', 'Kushiro', 'person', 1);
  `);
  for (const [counter, readings] of Object.entries(COUNTS)) {
    readings.split(" ").forEach((reading, i) => {
      const [kanji, kana] = counter.split(" ");
      const number = "一二三四五六七八九十"[i];
      ext
        .prepare("INSERT INTO counter_readings VALUES (?, ?, ?, ?, ?)")
        .run(kanji, kana, number, number + kanji, reading);
    });
  }
  return { dictDb: wrap(dict), extendedDb: wrap(ext) };
}

afterEach(cleanup);

/** Each ruby of the page that the reader builds. */
async function rubyOn(
  text: string,
  using: JapaneseReaderSettings,
  backend = databases(),
): Promise<string[]> {
  const book = { id: "b", title: "t", source: "import" as const, rawContent: text };
  const bookSource = {
    loadBook: async () => ({ ...book, charOffset: 0, totalChars: text.length, fontSize: 18 }),
    saveProgress: async () => {},
  };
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
  return [...result.current.html!.matchAll(/<ruby[^>]*>([^<]*)<rt[^>]*>([^<]*)<\/rt>/g)].map(
    ([, base, reading]) => `${base} ${reading}`,
  );
}

describe("the furigana of a count in the reader", () => {
  const TEXT = "彼は18歳で、二十歳の人に三冊と1,500冊を売った。";
  // A page has its digits in full width.
  const WHOLE = [
    "１８歳 じゅうはっさい",
    "二十歳 はたち",
    "三冊 さんさつ",
    "１,５００冊 せんごひゃくさつ",
  ];

  it.each([
    [false, false],
    [false, true],
    [true, false],
    [true, true],
  ])("is one reading over all of it, names %s and counters %s", async (names, counters) => {
    expect(await rubyOn(TEXT, settings(names, counters))).toEqual(WHOLE);
  });

  it("follows the level of the counter with counters off, and is always there with them on", async () => {
    const onlyN3 = levels(false, { n3: true });
    expect(await rubyOn(TEXT, settings(false, false, onlyN3))).toEqual([WHOLE[0]]);
    // はたち is no reading of the count, but a word.
    const counted = WHOLE.filter((ruby) => !ruby.startsWith("二十歳"));
    expect(await rubyOn(TEXT, settings(false, true, NONE))).toEqual(counted);
  });

  it.each([
    ["十八年後に", ["十八年 じゅうはちねん", "後 ご"]],
    ["十八年後ろ", ["十八年 じゅうはちねん", "後 うし"]],
    ["特に九代目線", ["特 とく", "九代 きゅうだい", "目線 めせん"]],
    ["九代目", ["九代 きゅうだい", "目 め"]],
    ["同一冊子", ["同一 どういつ", "冊子 さっし"]],
  ])("does not touch the word behind it, %s", async (text, rubies) => {
    expect(await rubyOn(text, settings(false, false))).toEqual(rubies);
  });

  it("a book opens without the readings of its counts if their table cannot be read", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { dictDb, extendedDb } = databases();
    const broken: ReaderSqlDb = {
      ...extendedDb,
      getAllAsync: async (sql, params) => {
        if (sql.includes("counter_readings")) throw new Error("database disk image is malformed");
        return extendedDb.getAllAsync(sql, params);
      },
    };
    const shown = await rubyOn("二十歳の人に五冊。", settings(false, false), {
      dictDb,
      extendedDb: broken,
    });
    expect(shown).toEqual(["二十歳 はたち", "五 ご", "冊 さつ"]);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("asks a table again that could not be read once", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { dictDb, extendedDb } = databases();
    let failures = 1;
    const flaky: ReaderSqlDb = {
      ...extendedDb,
      getAllAsync: async (sql, params) => {
        if (sql.includes("counter_readings") && failures-- > 0) throw new Error("disk I/O error");
        return extendedDb.getAllAsync(sql, params);
      },
    };
    const backend = { dictDb, extendedDb: flaky };
    expect(await rubyOn("五冊。", settings(false, false), backend)).toEqual(["五 ご", "冊 さつ"]);
    cleanup();
    expect(await rubyOn("五冊。", settings(false, false), backend)).toEqual(["五冊 ごさつ"]);
    warn.mockRestore();
  });

  it("stays in pieces where the counter has no row, as 円 until the next dictionary", async () => {
    expect(await rubyOn("五円だ。", settings(false, false))).toEqual(["五 ご", "円 えん"]);
  });

  it("leaves a name that people have to the name setting", async () => {
    expect(await rubyOn("八代は", settings(true, false))).toEqual(["八代 やしろ"]);
    expect(await rubyOn("九代は", settings(true, false))).toEqual(["九代 きゅうだい"]);
  });
});
