import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import Database from "better-sqlite3";
import path from "path";
import type { SQLiteDatabase } from "expo-sqlite";
import {
  applyFuriganaPinsToSourceRuby,
  applyFuriganaToHtml,
  defaultReaderFuriganaSettings,
  injectRubySpacers,
  extractSurfacesFromHtml,
  resolveFuriganaBatch,
  type FuriganaEntry,
  type FuriganaKanjiSet,
  type FuriganaMatchLevel,
  type ReaderFuriganaSettings,
} from "../packages/japanese-reader/src/furigana";
import { hasBothDbs } from "../test/dictionary-db";

const allKanji: FuriganaKanjiSet = { all: true, chars: new Set() };
const allLevelsDisabled: Record<FuriganaMatchLevel, boolean> = {
  n5: false,
  n4: false,
  n3: false,
  n2: false,
  n1: false,
  nonJouyou: false,
};
const DB_PATH = path.resolve(__dirname, "..", "assets", "dictionary.db");
const EXT_DB_PATH = path.resolve(__dirname, "..", "assets", "dictionary-extended.db");

function wrapBetterSqlite(db: Database.Database): SQLiteDatabase {
  return {
    getAllAsync: async <T>(sql: string, params?: unknown[]) => {
      const stmt = db.prepare(sql);
      return (params ? stmt.all(...params) : stmt.all()) as T[];
    },
    getFirstAsync: async <T>(sql: string, params?: unknown[]) => {
      const stmt = db.prepare(sql);
      return (params ? stmt.get(...params) : stmt.get()) as T | null;
    },
  } as unknown as SQLiteDatabase;
}

function makeMap(entries: [string, string, string][]): Map<string, FuriganaEntry> {
  const map = new Map<string, FuriganaEntry>();
  for (const [surface, kanjiPart, reading] of entries) {
    map.set(surface, {
      kanjiPart,
      reading,
      kanjiPartLen: [...kanjiPart].length,
    });
  }
  return map;
}

describe("applyFuriganaToHtml", () => {
  it("should not match across </p><p> boundaries", () => {
    // Surface "男が" exists in the map. Input has "男" at end of one <p>
    // and "が" at start of the next. Should NOT match across the boundary.
    const map = makeMap([["男が傘", "男が傘", "おとこがかさ"]]);
    const html = "<p>花</p><p>男が傘に</p>";
    const result = applyFuriganaToHtml(html, map, allKanji, alwaysShowInjectedFurigana);
    // The match should still work within the same <p>
    expect(result).toContain("<ruby>男が傘<rt>おとこがかさ</rt></ruby>");
    expect(result).toContain("<p>花</p>");
  });

  it("should not consume characters from the next paragraph", () => {
    const map = makeMap([
      ["花屋", "花屋", "はなや"],
      ["男", "男", "おとこ"],
    ]);
    const html = "<p>花</p><p>や</p><p>男が傘に</p>";
    const result = applyFuriganaToHtml(html, map, allKanji, alwaysShowInjectedFurigana);
    // "花" should NOT match "花屋" across the </p><p> boundary
    expect(result).toContain("<p>花</p>");
    expect(result).toContain("<p>や</p>");
    expect(result).toContain("<ruby>男<rt>おとこ</rt></ruby>が傘に");
  });

  it("should not match surface across paragraph boundary (real case)", () => {
    const map = makeMap([
      ["花", "花", "はな"],
      ["傘", "傘", "かさ"],
      ["男が傘", "男が傘", "おとこがかさ"],
    ]);
    const html = "<p>おめでとう。花」</p><p>はな</p><p>や</p><p>男が傘にわたしを入れて</p>";
    const result = applyFuriganaToHtml(html, map, allKanji, alwaysShowInjectedFurigana);
    // All paragraphs must be preserved intact
    expect(result).toContain("<p>はな</p>");
    expect(result).toContain("<p>や</p>");
    // 男が傘 should match within its own <p>
    expect(result).toContain("<ruby>男が傘<rt>おとこがかさ</rt></ruby>にわたしを入れて");
  });

  it("should not match across boundaries with ruby spacers injected", () => {
    const map = makeMap([
      ["花", "花", "はな"],
      ["傘", "傘", "かさ"],
      ["男が傘", "男が傘", "おとこがかさ"],
    ]);
    const rawHtml = "<p>おめでとう。花」</p><p>はな</p><p>や</p><p>男が傘にわたしを入れて</p>";
    const withSpacers = injectRubySpacers(rawHtml);
    const result = applyFuriganaToHtml(withSpacers, map, allKanji, alwaysShowInjectedFurigana);
    expect(result).toContain("はな</p>");
    expect(result).toContain("や</p>");
    expect(result).toContain("男が傘");
  });

  it("real book text: や paragraph and 男が傘 must be preserved", () => {
    // From 私の男: line 8=はな, line 9=や, line 10=男が傘にわたしを入れて...
    const map = makeMap([
      ["男", "男", "おとこ"],
      ["傘", "傘", "かさ"],
      ["肩", "肩", "かた"],
      ["引", "引", "ひ"],
      ["言", "言", "い"],
      ["入", "入", "い"],
      ["男が傘", "男が傘", "おとこがかさ"],
    ]);
    const html =
      "<p>「けっこん、おめでとう。花」</p><p>はな</p><p>や</p><p>男が傘にわたしを入れて、肩を引きよせながら言った。</p>";
    const result = applyFuriganaToHtml(html, map, allKanji, alwaysShowInjectedFurigana);
    console.log("REAL BOOK:", result);
    expect(result).toContain("はな</p>");
    expect(result).toContain("<p>や</p>");
    expect(result).toContain("男が傘");
  });

  it("partial level filter: whole word gets furigana if any kanji matches", () => {
    // 反省会: 反=N5, 省=N3, 会=N5. With only N3 selected, 省 matches.
    // The whole word 反省会 should get furigana (はんせいかい), not just 省 alone.
    const n3Only: FuriganaKanjiSet = { all: false, chars: new Set(["省"]) };
    const map = makeMap([
      ["反省会", "反省会", "はんせいかい"],
      ["省", "省", "しょう"],
    ]);
    const html = "<p>反省会をする</p>";
    const result = applyFuriganaToHtml(
      html,
      map,
      n3Only,
      withRuleLevels({ matchAnyKanji: { ...allLevelsDisabled, n3: true } }),
    );
    expect(result).toContain("<ruby>反省会<rt>はんせいかい</rt></ruby>");
    expect(result).not.toContain("<ruby>省<rt>しょう</rt></ruby>");
  });

  it("partial level filter: extractSurfacesFromHtml includes words containing filtered kanji", () => {
    // With N3 filter where only 省 matches, we still need to extract "反省会"
    // as a surface so the dictionary lookup can find the whole word.
    const n3Only: FuriganaKanjiSet = { all: false, chars: new Set(["省"]) };
    const html = "<p>反省会をする</p>";
    const surfaces = extractSurfacesFromHtml(html, n3Only);
    // Must include surfaces starting from 反 (because 省 is nearby and matches)
    expect(surfaces).toContain("反省会");
  });

  it("partial level filter: single kanji word still works", () => {
    // If only the matching kanji appears alone, it should still get furigana
    const n3Only: FuriganaKanjiSet = { all: false, chars: new Set(["省"]) };
    const map = makeMap([["省", "省", "しょう"]]);
    const html = "<p>省の</p>";
    const result = applyFuriganaToHtml(
      html,
      map,
      n3Only,
      withRuleLevels({ matchAnyKanji: { ...allLevelsDisabled, n3: true } }),
    );
    expect(result).toContain("<ruby>省<rt>しょう</rt></ruby>");
  });

  it("partial level filter: no furigana when no kanji in word matches filter", () => {
    // 反対 — neither 反(N5) nor 対(N4) matches N3 filter
    const n3Only: FuriganaKanjiSet = { all: false, chars: new Set(["省"]) };
    const map = makeMap([["反対", "反対", "はんたい"]]);
    const html = "<p>反対する</p>";
    const result = applyFuriganaToHtml(html, map, n3Only);
    expect(result).not.toContain("<ruby>");
  });

  it("mixed kana-kanji word: しょう油 gets furigana, not 油=あぶら", () => {
    const map = makeMap([
      ["しょう油", "しょう油", "しょうゆ"],
      ["油", "油", "あぶら"],
    ]);
    const html = "<p>しょう油をかける</p>";
    const result = applyFuriganaToHtml(html, map, allKanji, alwaysShowInjectedFurigana);
    // Should match しょう油 (longest match), not just 油=あぶら
    expect(result).toContain('しょう<ruby data-front="しょう">油<rt>ゆ</rt></ruby>を');
    expect(result).not.toContain("あぶら");
  });

  it("mixed kana-kanji: お寺 gets furigana", () => {
    const map = makeMap([
      ["お寺", "お寺", "おてら"],
      ["寺", "寺", "てら"],
    ]);
    const html = "<p>お寺に行く</p>";
    const result = applyFuriganaToHtml(html, map, allKanji, alwaysShowInjectedFurigana);
    expect(result).toContain('お<ruby data-front="お">寺<rt>てら</rt></ruby>に');
  });

  it.each([
    ["その時に", "その時", "そのとき", 'その<ruby data-front="その">時<rt>とき</rt></ruby>に'],
    ["って言う", "って言", "ってい", 'って<ruby data-front="って">言<rt>い</rt></ruby>う'],
    ["ドイツ語", "ドイツ語", "ドイツご", 'ドイツ<ruby data-front="ドイツ">語<rt>ご</rt></ruby>'],
    // The kana between two kanji stay under the reading.
    [
      "お茶を入れ",
      "お茶を入",
      "おちゃをい",
      'お<ruby data-front="お">茶を入<rt>ちゃをい</rt></ruby>れ',
    ],
    // The reading does not begin with the kana as they are printed.
    ["カ所で", "カ所", "かしょ", "<ruby>カ所<rt>かしょ</rt></ruby>で"],
    ["ユーザ名", "ユーザ名", "ユーザーめい", "<ruby>ユーザ名<rt>ユーザーめい</rt></ruby>"],
    ["をかし気", "をかし気", "おかしげ", "<ruby>をかし気<rt>おかしげ</rt></ruby>"],
  ])("puts the reading over the kanji only, as in print: %s", (text, kanjiPart, reading, page) => {
    const map = makeMap([[kanjiPart, kanjiPart, reading]]);
    expect(applyFuriganaToHtml(text, map, allKanji, alwaysShowInjectedFurigana)).toBe(page);
  });

  it("puts a pinned reading in the same place, and reads the word by it", () => {
    const map = makeMap([["その後", "その後", "そのあと"]]);
    const pins = new Map([["その後", "そのご"]]);
    const settings = { ...alwaysShowInjectedFurigana, pins };
    expect(applyFuriganaToHtml("その後は", map, allKanji, settings)).toBe(
      'その<ruby data-front="その">後<rt>ご</rt></ruby>は',
    );
  });

  it("mixed kana-kanji: kana before kanji without match falls through", () => {
    // Random kana before kanji should NOT cause issues if no dictionary match
    const map = makeMap([["油", "油", "あぶら"]]);
    const html = "<p>ます油がある</p>";
    const result = applyFuriganaToHtml(html, map, allKanji, alwaysShowInjectedFurigana);
    // 油 should still get its own furigana (ます油 not in map)
    expect(result).toContain("<ruby>油<rt>あぶら</rt></ruby>");
  });

  it("never substitutes dictionary spelling into the visible base text", () => {
    const map = new Map<string, FuriganaEntry>([
      [
        "しょう油",
        {
          kanjiPart: "醤油",
          reading: "しょうゆ",
          kanjiPartLen: 4,
        },
      ],
    ]);
    const html = "<p>しょう油</p>";
    const result = applyFuriganaToHtml(html, map, allKanji, alwaysShowInjectedFurigana);
    expect(result).not.toContain("醤油");
    expect(result).toContain('しょう<ruby data-front="しょう">油<rt>ゆ</rt></ruby>');
  });

  it("cross-boundary: long surface consumes chars from next paragraph", () => {
    // If the dictionary has surface "花屋" and HTML has "花</p><p>屋根",
    // getVisibleCharsFrom skips the </p><p> and sees "花屋根".
    // It matches "花屋", then advanceHtmlPastChars consumes past the boundary.
    const map = makeMap([["花屋", "花屋", "はなや"]]);
    const html = "<p>花</p><p>屋根が</p>";
    const result = applyFuriganaToHtml(html, map, allKanji, alwaysShowInjectedFurigana);

    // Should NOT match across boundary — "花" stays in its <p>, "屋根が" stays intact
    expect(result).toContain("<p>花</p>");
    expect(result).toContain("屋根が");
  });
});

// ─── Word-level JLPT filtering tests ───
// These test the algorithm for three categories of words, using mock JLPT data.
// The kanji JLPT levels in the mock kanjiSets and word JLPT levels in the map
// entries are fabricated to exercise each category. When the real DB JLPT data
// is rederived (e.g. from a better corpus), these tests should be revisited
// to ensure the mock values still represent realistic scenarios.

function makeMapWithJlpt(
  entries: [string, string, string, number | null, FuriganaEntry["readingPattern"]?][],
): Map<string, FuriganaEntry> {
  const map = new Map<string, FuriganaEntry>();
  for (const [surface, kanjiPart, reading, wordJlpt, readingPattern] of entries) {
    map.set(surface, {
      kanjiPart,
      reading,
      kanjiPartLen: [...kanjiPart].length,
      wordJlpt: wordJlpt ?? undefined,
      readingPattern,
    });
  }
  return map;
}

function withRuleLevels(
  ruleLevels: Partial<ReaderFuriganaSettings["ruleLevels"]>,
  overrides: Partial<ReaderFuriganaSettings> = {},
): ReaderFuriganaSettings {
  return {
    sourceDefault: defaultReaderFuriganaSettings.sourceDefault,
    showNames: defaultReaderFuriganaSettings.showNames,
    showCounters: defaultReaderFuriganaSettings.showCounters,
    ruleLevels: {
      matchAnyKanji: { n5: false, n4: false, n3: false, n2: false, n1: false, nonJouyou: false },
      matchWordLevel: { n5: false, n4: false, n3: false, n2: false, n1: false, nonJouyou: false },
      matchIrregularReading: {
        n5: false,
        n4: false,
        n3: false,
        n2: false,
        n1: false,
        nonJouyou: false,
      },
      matchMostlyKunyomi: {
        n5: false,
        n4: false,
        n3: false,
        n2: false,
        n1: false,
        nonJouyou: false,
      },
      matchMostlyOnyomi: {
        n5: false,
        n4: false,
        n3: false,
        n2: false,
        n1: false,
        nonJouyou: false,
      },
      matchMixedOnKun: {
        n5: false,
        n4: false,
        n3: false,
        n2: false,
        n1: false,
        nonJouyou: false,
      },
      ...ruleLevels,
    },
    ...overrides,
  };
}

const allVisibleLevels = {
  n5: true,
  n4: true,
  n3: true,
  n2: true,
  n1: true,
  nonJouyou: true,
} satisfies Record<FuriganaMatchLevel, boolean>;

const alwaysShowInjectedFurigana = withRuleLevels(
  {
    matchAnyKanji: { ...allVisibleLevels },
  },
  {
    showNames: true,
    showCounters: true,
  },
);

describe("reader furigana rule levels", () => {
  it("matchAnyKanji shows the whole word when any kanji matches", () => {
    const n3Only: FuriganaKanjiSet = { all: false, chars: new Set(["省"]) };
    const map = makeMapWithJlpt([["反省会", "反省会", "はんせいかい", 3]]);
    const html = "<p>反省会をする</p>";
    const result = applyFuriganaToHtml(
      html,
      map,
      n3Only,
      withRuleLevels({
        matchAnyKanji: { n5: false, n4: false, n3: true, n2: false, n1: false, nonJouyou: false },
      }),
    );
    expect(result).toContain("<ruby>反省会<rt>はんせいかい</rt></ruby>");
  });

  it("matchWordLevel shows words whose JLPT level is selected even when kanji do not match", () => {
    const n4Only: FuriganaKanjiSet = { all: false, chars: new Set(["昨"]) };
    const map = makeMapWithJlpt([["左右", "左右", "さゆう", 4]]);
    const html = "<p>左右を見る</p>";
    const result = applyFuriganaToHtml(
      html,
      map,
      n4Only,
      withRuleLevels({
        matchWordLevel: { n5: false, n4: true, n3: false, n2: false, n1: false, nonJouyou: false },
      }),
    );
    expect(result).toContain("<ruby>左右<rt>さゆう</rt></ruby>");
  });

  it("matchWordLevel treats Other as unbucketed JLPT words", () => {
    const n4Only: FuriganaKanjiSet = { all: false, chars: new Set(["昨"]) };
    const map = makeMapWithJlpt([["語彙", "語彙", "ごい", null]]);
    const html = "<p>語彙を増やす</p>";
    const result = applyFuriganaToHtml(
      html,
      map,
      n4Only,
      withRuleLevels({
        matchWordLevel: { n5: false, n4: false, n3: false, n2: false, n1: false, nonJouyou: true },
      }),
    );
    expect(result).toContain("<ruby>語彙<rt>ごい</rt></ruby>");
  });

  it("matchIrregularReading shows irregular readings when the word level matches", () => {
    const n4Only: FuriganaKanjiSet = { all: false, chars: new Set(["昨"]) };
    const map = makeMapWithJlpt([["左右", "左右", "さゆう", 4, "irregular"]]);
    const html = "<p>左右を見る</p>";
    const result = applyFuriganaToHtml(
      html,
      map,
      n4Only,
      withRuleLevels({
        matchIrregularReading: {
          n5: false,
          n4: true,
          n3: false,
          n2: false,
          n1: false,
          nonJouyou: false,
        },
      }),
    );
    expect(result).toContain("<ruby>左右<rt>さゆう</rt></ruby>");
  });

  it("does not show irregular readings when the word level is not selected", () => {
    const n4Only: FuriganaKanjiSet = { all: false, chars: new Set(["昨"]) };
    const map = makeMapWithJlpt([["左右", "左右", "さゆう", 5, "irregular"]]);
    const html = "<p>左右を見る</p>";
    const result = applyFuriganaToHtml(
      html,
      map,
      n4Only,
      withRuleLevels({
        matchIrregularReading: {
          n5: false,
          n4: true,
          n3: false,
          n2: false,
          n1: false,
          nonJouyou: false,
        },
      }),
    );
    expect(result).not.toContain("<ruby>");
  });

  it("matchMostlyKunyomi shows kunyomi words when the word level matches", () => {
    const n4Only: FuriganaKanjiSet = { all: false, chars: new Set(["昨"]) };
    const map = new Map<string, FuriganaEntry>([
      [
        "食べる",
        {
          kanjiPart: "食",
          reading: "た",
          kanjiPartLen: 1,
          wordJlpt: 4,
          readingPattern: "mostly_kunyomi",
        },
      ],
    ]);
    const result = applyFuriganaToHtml(
      "<p>食べる</p>",
      map,
      n4Only,
      withRuleLevels({
        matchMostlyKunyomi: {
          n5: false,
          n4: true,
          n3: false,
          n2: false,
          n1: false,
          nonJouyou: false,
        },
      }),
    );
    expect(result).toContain("<ruby>食<rt>た</rt></ruby>べる");
  });

  it("matchMostlyOnyomi shows onyomi compounds when the word level matches", () => {
    const n4Only: FuriganaKanjiSet = { all: false, chars: new Set(["昨"]) };
    const map = new Map<string, FuriganaEntry>([
      [
        "学校",
        {
          kanjiPart: "学校",
          reading: "がっこう",
          kanjiPartLen: 2,
          wordJlpt: 4,
          readingPattern: "mostly_onyomi",
        },
      ],
    ]);
    const result = applyFuriganaToHtml(
      "<p>学校</p>",
      map,
      n4Only,
      withRuleLevels({
        matchMostlyOnyomi: {
          n5: false,
          n4: true,
          n3: false,
          n2: false,
          n1: false,
          nonJouyou: false,
        },
      }),
    );
    expect(result).toContain("<ruby>学校<rt>がっこう</rt></ruby>");
  });

  it("matchMixedOnKun shows mixed compounds when the word level matches", () => {
    const n4Only: FuriganaKanjiSet = { all: false, chars: new Set(["昨"]) };
    const map = new Map<string, FuriganaEntry>([
      [
        "重箱",
        {
          kanjiPart: "重箱",
          reading: "じゅうばこ",
          kanjiPartLen: 2,
          wordJlpt: 4,
          readingPattern: "mixed_on_kun",
        },
      ],
    ]);
    const result = applyFuriganaToHtml(
      "<p>重箱</p>",
      map,
      n4Only,
      withRuleLevels({
        matchMixedOnKun: {
          n5: false,
          n4: true,
          n3: false,
          n2: false,
          n1: false,
          nonJouyou: false,
        },
      }),
    );
    expect(result).toContain("<ruby>重箱<rt>じゅうばこ</rt></ruby>");
  });

  it("uses union semantics across rule-specific level filters", () => {
    const partialSet: FuriganaKanjiSet = { all: false, chars: new Set(["省"]) };
    const map = makeMapWithJlpt([["左右", "左右", "さゆう", 4]]);
    const html = "<p>左右を見る</p>";
    const result = applyFuriganaToHtml(
      html,
      map,
      partialSet,
      withRuleLevels({
        matchAnyKanji: { n5: false, n4: false, n3: true, n2: false, n1: false, nonJouyou: false },
        matchWordLevel: { n5: false, n4: true, n3: false, n2: false, n1: false, nonJouyou: false },
      }),
    );
    expect(result).toContain("<ruby>左右<rt>さゆう</rt></ruby>");
  });

  it("shows a word when any-kanji and word-level use different level sets", () => {
    const partialSet: FuriganaKanjiSet = { all: false, chars: new Set(["昨"]) };
    const map = makeMapWithJlpt([["左右", "左右", "さゆう", 1]]);
    const html = "<p>左右を見る</p>";
    const result = applyFuriganaToHtml(
      html,
      map,
      partialSet,
      withRuleLevels({
        matchAnyKanji: { n5: false, n4: false, n3: true, n2: true, n1: false, nonJouyou: false },
        matchWordLevel: { n5: false, n4: false, n3: false, n2: false, n1: true, nonJouyou: false },
      }),
    );
    expect(result).toContain("<ruby>左右<rt>さゆう</rt></ruby>");
  });

  it("shows nothing when no rule levels are enabled", () => {
    const n3Only: FuriganaKanjiSet = { all: false, chars: new Set(["省"]) };
    const map = makeMapWithJlpt([["反省会", "反省会", "はんせいかい", 3]]);
    const html = "<p>反省会をする</p>";
    const result = applyFuriganaToHtml(html, map, n3Only, withRuleLevels({}));
    expect(result).not.toContain("<ruby>");
  });

  it("does not show an embedded subword when the whole containing word fails the filter", () => {
    const noKanjiMatches: FuriganaKanjiSet = { all: false, chars: new Set() };
    const map = new Map<string, FuriganaEntry>([
      [
        "居心地",
        {
          kanjiPart: "居心地",
          reading: "いごこち",
          kanjiPartLen: 3,
          wordJlpt: 3,
        },
      ],
      [
        "心地",
        {
          kanjiPart: "心地",
          reading: "ここち",
          kanjiPartLen: 2,
          wordJlpt: 1,
        },
      ],
    ]);
    const html = "<p>居心地の悪さ</p>";
    const result = applyFuriganaToHtml(
      html,
      map,
      noKanjiMatches,
      withRuleLevels({
        matchWordLevel: { n5: false, n4: false, n3: false, n2: false, n1: true, nonJouyou: false },
      }),
    );
    expect(result).not.toContain("<ruby>");
  });

  it("does not show a leading kanji subword when the full compound fails the filter", () => {
    const noKanjiMatches: FuriganaKanjiSet = { all: false, chars: new Set() };
    const map = new Map<string, FuriganaEntry>([
      [
        "場所",
        {
          kanjiPart: "場所",
          reading: "ばしょ",
          kanjiPartLen: 2,
          wordJlpt: 4,
        },
      ],
      [
        "場",
        {
          kanjiPart: "場",
          reading: "ば",
          kanjiPartLen: 1,
          wordJlpt: 3,
        },
      ],
    ]);
    const html = "<p>場所のない</p>";
    const result = applyFuriganaToHtml(
      html,
      map,
      noKanjiMatches,
      withRuleLevels({
        matchWordLevel: { n5: false, n4: false, n3: true, n2: false, n1: false, nonJouyou: false },
      }),
    );
    expect(result).not.toContain("<ruby>");
  });

  it("does not leak a stem word into 覚えない when only N2 word-level is enabled", () => {
    const noKanjiMatches: FuriganaKanjiSet = { all: false, chars: new Set() };
    const map = new Map<string, FuriganaEntry>([
      [
        "覚えない",
        {
          kanjiPart: "覚",
          reading: "おぼ",
          kanjiPartLen: 1,
          wordJlpt: 5,
          fullKanjiForm: "覚える",
          fullKanaForm: "おぼえる",
        },
      ],
      [
        "覚え",
        {
          kanjiPart: "覚",
          reading: "おぼ",
          kanjiPartLen: 1,
          wordJlpt: 2,
          fullKanjiForm: "覚え",
          fullKanaForm: "おぼえ",
        },
      ],
    ]);
    const html = "<p>覚えない</p>";
    const result = applyFuriganaToHtml(
      html,
      map,
      noKanjiMatches,
      withRuleLevels({
        matchWordLevel: { n5: false, n4: false, n3: false, n2: true, n1: false, nonJouyou: false },
      }),
    );
    expect(result).not.toContain("<ruby>");
  });

  it("shows 悪さ when it directly matches the selected N2 word level", () => {
    const noKanjiMatches: FuriganaKanjiSet = { all: false, chars: new Set() };
    const map = new Map<string, FuriganaEntry>([
      [
        "悪さ",
        {
          kanjiPart: "悪",
          reading: "わる",
          kanjiPartLen: 1,
          wordJlpt: 2,
          fullKanjiForm: "悪い",
          fullKanaForm: "わるい",
        },
      ],
      [
        "悪",
        {
          kanjiPart: "悪",
          reading: "あく",
          kanjiPartLen: 1,
          wordJlpt: 2,
          fullKanjiForm: "悪",
          fullKanaForm: "あく",
        },
      ],
    ]);
    const html = "<p>悪さ</p>";
    const result = applyFuriganaToHtml(
      html,
      map,
      noKanjiMatches,
      withRuleLevels({
        matchWordLevel: { n5: false, n4: false, n3: false, n2: true, n1: false, nonJouyou: false },
      }),
    );
    expect(result).toContain("<ruby>悪<rt>わる</rt></ruby>さ");
  });
});

describe.skipIf(!hasBothDbs)("resolveFuriganaBatch compound resolution", () => {
  let rawDb: Database.Database;
  let dictDb: SQLiteDatabase;
  let rawExtDb: Database.Database;
  let extDb: SQLiteDatabase;

  beforeAll(() => {
    rawDb = new Database(DB_PATH, { readonly: true });
    dictDb = wrapBetterSqlite(rawDb);
    rawExtDb = new Database(EXT_DB_PATH, { readonly: true });
    extDb = wrapBetterSqlite(rawExtDb);
  });

  afterAll(() => {
    rawDb.close();
    rawExtDb.close();
  });

  /**
   * 二度 is にど's headword spelling but only a second spelling of ふたたび,
   * whose headword is 再び. Both entries are common, so without a headword
   * term the tie fell to whichever came back first and the page read ふたたび
   * in 二度くらいのペースで.
   */
  it("reads 二度 as にど, the entry it heads", async () => {
    const result = await resolveFuriganaBatch(["二度"], dictDb, extDb);
    expect(result["二度"]?.reading).toBe("にど");
  });

  /**
   * JMdict stops carrying numbers long before prose does, and JMnedict picks up
   * where it stops: 四十三 and 五十八 are real given names, and a sentence
   * counting someone's age was furigana'd よそぞう.
   */
  it("reads a number no dictionary holds, instead of a name", async () => {
    const result = await resolveFuriganaBatch(["四十三", "五十八", "九十四"], dictDb, extDb);
    expect(result["四十三"]?.reading).toBe("よんじゅうさん");
    expect(result["四十三"]?.isName).toBeFalsy();
    expect(result["五十八"]?.reading).toBe("ごじゅうはち");
    expect(result["九十四"]?.reading).toBe("きゅうじゅうよん");
  });

  it("leaves a number that is an entry to its entry", async () => {
    const result = await resolveFuriganaBatch(["四十", "十三"], dictDb, extDb);
    expect(result["四十"]?.reading).toBe("よんじゅう");
    expect(result["十三"]?.reading).toBe("じゅうさん");
  });

  /** 五十嵐 carries a non-numeral, so it is still a surname. */
  it("still reads a name that only looks numeric", async () => {
    const result = await resolveFuriganaBatch(["五十嵐"], dictDb, extDb);
    expect(result["五十嵐"]?.isName).toBe(true);
  });

  it("resolves 一軒 as いっけん, not 軒=のき", async () => {
    const result = await resolveFuriganaBatch(["一軒"], dictDb, extDb);
    expect(result["一軒"]?.reading).toBe("いっけん");
    expect(result["一軒"]?.fullKanjiForm).toBe("一軒");
  });

  it("resolves 三日 as みっか, not さんにち", async () => {
    const result = await resolveFuriganaBatch(["三日"], dictDb, extDb);
    expect(result["三日"]?.reading).toBe("みっか");
    expect(result["三日"]?.fullKanjiForm).toBe("三日");
  });

  it("resolves 乾杯 as かんぱい, not 杯=さかずき/はい", async () => {
    const result = await resolveFuriganaBatch(["乾杯"], dictDb);
    expect(result["乾杯"]?.reading).toBe("かんぱい");
    expect(result["乾杯"]?.fullKanjiForm).toBe("乾杯");
  });

  it("resolves 絶品 as ぜっぴん, not 品=しな", async () => {
    const result = await resolveFuriganaBatch(["絶品"], dictDb);
    expect(result["絶品"]?.reading).toBe("ぜっぴん");
    expect(result["絶品"]?.fullKanjiForm).toBe("絶品");
  });

  it("resolves 持ち主 as もちぬし as a whole word", async () => {
    const result = await resolveFuriganaBatch(["持ち主"], dictDb);
    expect(result["持ち主"]?.reading).toBe("もちぬし");
    expect(result["持ち主"]?.fullKanjiForm).toBe("持ち主");
  });

  it("resolves 大勢 as おおぜい, not 勢=いきおい", async () => {
    const result = await resolveFuriganaBatch(["大勢"], dictDb);
    expect(result["大勢"]?.reading).toBe("おおぜい");
    expect(result["大勢"]?.fullKanjiForm).toBe("大勢");
  });

  it("prefers the word reading for 第一 over competing name readings", async () => {
    const result = await resolveFuriganaBatch(["第一"], dictDb, extDb);
    expect(result["第一"]?.reading).toBe("だいいち");
    expect(result["第一"]?.fullKanjiForm).toBe("第一");
  });

  it("resolves name-only surfaces like 一の上 when names are available", async () => {
    const result = await resolveFuriganaBatch(["一の上"], dictDb, extDb);
    expect(result["一の上"]?.reading).toBe("いちのうえ");
    expect(result["一の上"]?.fullKanjiForm).toBe("一の上");
    expect(result["一の上"]?.isName).toBe(true);
  });

  it("skips name table lookups entirely when names are disabled", async () => {
    const fakeExtDb = {
      getAllAsync: vi.fn(async (sql: string) => {
        if (sql.includes("FROM counter_readings")) return [];
        if (sql.includes("FROM names")) throw new Error("name lookup should be skipped");
        return [];
      }),
    } as unknown as SQLiteDatabase;

    await expect(
      resolveFuriganaBatch(["第一"], dictDb, fakeExtDb, { includeNames: false }),
    ).resolves.toBeTruthy();

    expect(
      vi
        .mocked(fakeExtDb.getAllAsync)
        .mock.calls.some(([sql]) => String(sql).includes("FROM names")),
    ).toBe(false);
  });

  it("full pipeline keeps 一軒 as one ruby match, not 軒", async () => {
    const html = "<p>三軒横に並んだ海の家を見やる。</p>";
    const surfaces = extractSurfacesFromHtml(html, allKanji);
    const readings = await resolveFuriganaBatch(surfaces, dictDb, extDb);
    const fMap = new Map<string, FuriganaEntry>(Object.entries(readings));
    const result = applyFuriganaToHtml(html, fMap, allKanji, alwaysShowInjectedFurigana);
    expect(result).toContain("<ruby>三軒<rt>さんげん</rt></ruby>");
    expect(result).not.toContain("<ruby>軒<rt>のき</rt></ruby>");
  });

  it("full pipeline keeps 三日 as one ruby match with みっか", async () => {
    const html = "<p>三日目の朝だった。</p>";
    const surfaces = extractSurfacesFromHtml(html, allKanji);
    const readings = await resolveFuriganaBatch(surfaces, dictDb, extDb);
    const fMap = new Map<string, FuriganaEntry>(Object.entries(readings));
    const result = applyFuriganaToHtml(html, fMap, allKanji, alwaysShowInjectedFurigana);
    expect(result).toContain("<ruby>三日<rt>みっか</rt></ruby>");
  });

  it("full pipeline keeps 絶品 as one ruby match, not 品", async () => {
    const html = "<p>絶品の干物も宿泊無料。</p>";
    const surfaces = extractSurfacesFromHtml(html, allKanji);
    const readings = await resolveFuriganaBatch(surfaces, dictDb);
    const fMap = new Map<string, FuriganaEntry>(Object.entries(readings));
    const result = applyFuriganaToHtml(html, fMap, allKanji, alwaysShowInjectedFurigana);
    expect(result).toContain("<ruby>絶品<rt>ぜっぴん</rt></ruby>");
    expect(result).not.toContain("<ruby>品<rt>しな</rt></ruby>");
  });

  it("full pipeline keeps 持ち主 as one ruby match, not 主", async () => {
    const html = "<p>別荘の持ち主も誘う。</p>";
    const surfaces = extractSurfacesFromHtml(html, allKanji);
    const readings = await resolveFuriganaBatch(surfaces, dictDb);
    const fMap = new Map<string, FuriganaEntry>(Object.entries(readings));
    const result = applyFuriganaToHtml(html, fMap, allKanji, alwaysShowInjectedFurigana);
    expect(result).toContain("<ruby>持ち主<rt>もちぬし</rt></ruby>");
    expect(result).not.toContain("<ruby>主<rt>");
  });

  it("full pipeline keeps 大勢 as おおぜい, not 勢=いきおい", async () => {
    const html = "<p>そしたら大勢でたいへん。</p>";
    const surfaces = extractSurfacesFromHtml(html, allKanji);
    const readings = await resolveFuriganaBatch(surfaces, dictDb);
    const fMap = new Map<string, FuriganaEntry>(Object.entries(readings));
    const result = applyFuriganaToHtml(html, fMap, allKanji, alwaysShowInjectedFurigana);
    expect(result).toContain("<ruby>大勢<rt>おおぜい</rt></ruby>");
    expect(result).not.toContain("<ruby>勢<rt>いきおい</rt></ruby>");
  });

  it("full pipeline can suppress name furigana when name display is off", async () => {
    const html = "<p>一の上が来た</p>";
    const surfaces = extractSurfacesFromHtml(html, allKanji);
    const readings = await resolveFuriganaBatch(surfaces, dictDb, extDb);
    const fMap = new Map<string, FuriganaEntry>(Object.entries(readings));
    const result = applyFuriganaToHtml(html, fMap, allKanji, {
      ...defaultReaderFuriganaSettings,
      showNames: false,
    });
    expect(result).not.toContain("<ruby>一の上<rt>いちのうえ</rt></ruby>");
  });

  it("full pipeline does not promote ambiguous name furigana over a normal word match", async () => {
    const html = "<p>最初に会ったのは</p>";
    const surfaces = extractSurfacesFromHtml(html, allKanji);
    const readings = await resolveFuriganaBatch(surfaces, dictDb, extDb, { includeNames: true });
    const fMap = new Map<string, FuriganaEntry>(Object.entries(readings));
    const result = applyFuriganaToHtml(
      html,
      fMap,
      allKanji,
      withRuleLevels({}, { showNames: true, showCounters: false, sourceDefault: false }),
    );
    expect(result).not.toContain("<ruby>最初<rt>");
  });

  it("full pipeline does not leak name furigana into passive verb stems", async () => {
    const html = "<p>照らされながら</p>";
    const surfaces = extractSurfacesFromHtml(html, allKanji);
    const readings = await resolveFuriganaBatch(surfaces, dictDb, extDb, { includeNames: true });
    expect(readings["照らされ"]?.fullKanjiForm).toBe("照らす");

    const fMap = new Map<string, FuriganaEntry>(Object.entries(readings));
    const result = applyFuriganaToHtml(
      html,
      fMap,
      allKanji,
      withRuleLevels({}, { showNames: true, showCounters: false, sourceDefault: false }),
    );
    expect(result).toContain("照らされながら");
    expect(result).not.toContain("<ruby>照<rt>");
    expect(result).not.toContain("あき");
    expect(result).not.toContain("あきら");
  });

  it("full pipeline does not leak shorter readings into negative conditional verb forms", async () => {
    const html = "<p>終わらなければいいのに</p>";
    const surfaces = extractSurfacesFromHtml(html, allKanji);
    const readings = await resolveFuriganaBatch(surfaces, dictDb, extDb, { includeNames: true });
    expect(readings["終わらなければ"]?.fullKanjiForm).toBe("終わる");

    const fMap = new Map<string, FuriganaEntry>(Object.entries(readings));
    const result = applyFuriganaToHtml(html, fMap, allKanji, alwaysShowInjectedFurigana);
    expect(result).toContain("<ruby>終<rt>お</rt></ruby>わらなければ");
    expect(result).not.toContain("<ruby>終<rt>つい</rt></ruby>");
  });

  it("full pipeline never rewrites kana prose into alternate-kanji name spellings", async () => {
    const html = "<p>うーと言ったのは、イギリスの劇作家マーローだ。</p>";
    const surfaces = extractSurfacesFromHtml(html, allKanji);
    const readings = await resolveFuriganaBatch(surfaces, dictDb, extDb, { includeNames: true });
    const fMap = new Map<string, FuriganaEntry>(Object.entries(readings));
    const result = applyFuriganaToHtml(
      html,
      fMap,
      allKanji,
      withRuleLevels({}, { showNames: true, showCounters: false, sourceDefault: false }),
    );
    expect(result).toContain("イギリス");
    expect(result).toContain("の");
    expect(result).not.toContain("英吉利");
    expect(result).not.toContain("徐");
    expect(result).not.toContain("寿野");
  });

  it("full pipeline does not leak 心地 furigana into 居心地 when only N1 word-level is enabled", async () => {
    const html = "<p>居心地の悪さ</p>";
    const surfaces = extractSurfacesFromHtml(html, allKanji);
    const readings = await resolveFuriganaBatch(surfaces, dictDb);
    const fMap = new Map<string, FuriganaEntry>(Object.entries(readings));
    const result = applyFuriganaToHtml(
      html,
      fMap,
      { all: false, chars: new Set() },
      withRuleLevels({
        matchWordLevel: { n5: false, n4: false, n3: false, n2: false, n1: true, nonJouyou: false },
      }),
    );
    expect(result).not.toContain("<ruby>");
  });

  it("full pipeline does not leak 場 furigana into 場所 when only N3 word-level is enabled", async () => {
    const html = "<p>場所のない</p>";
    const surfaces = extractSurfacesFromHtml(html, allKanji);
    const readings = await resolveFuriganaBatch(surfaces, dictDb);
    const fMap = new Map<string, FuriganaEntry>(Object.entries(readings));
    const result = applyFuriganaToHtml(
      html,
      fMap,
      { all: false, chars: new Set() },
      withRuleLevels({
        matchWordLevel: { n5: false, n4: false, n3: true, n2: false, n1: false, nonJouyou: false },
      }),
    );
    expect(result).not.toContain("<ruby>");
  });

  it("full pipeline does not leak 覚え into 覚えない when only N2 word-level is enabled", async () => {
    const html = "<p>覚えない</p>";
    const surfaces = extractSurfacesFromHtml(html, allKanji);
    const readings = await resolveFuriganaBatch(surfaces, dictDb);
    const fMap = new Map<string, FuriganaEntry>(Object.entries(readings));
    const result = applyFuriganaToHtml(
      html,
      fMap,
      { all: false, chars: new Set() },
      withRuleLevels({
        matchWordLevel: { n5: false, n4: false, n3: false, n2: true, n1: false, nonJouyou: false },
      }),
    );
    expect(result).not.toContain("<ruby>");
  });

  it("full pipeline keeps 悪さ when it directly matches the selected N2 word level", async () => {
    const html = "<p>悪さ</p>";
    const surfaces = extractSurfacesFromHtml(html, allKanji);
    const readings = await resolveFuriganaBatch(surfaces, dictDb);
    const fMap = new Map<string, FuriganaEntry>(Object.entries(readings));
    const result = applyFuriganaToHtml(
      html,
      fMap,
      { all: false, chars: new Set() },
      withRuleLevels({
        matchWordLevel: { n5: false, n4: false, n3: false, n2: true, n1: false, nonJouyou: false },
      }),
    );
    expect(result).toContain("<ruby>悪<rt>わる</rt></ruby>さ");
  });

  it("full pipeline does not treat kana-prefixed lexical words like と言った as Other", async () => {
    const html = "<p>うーと言ったのは</p>";
    const surfaces = extractSurfacesFromHtml(html, allKanji);
    const readings = await resolveFuriganaBatch(surfaces, dictDb);
    const fMap = new Map<string, FuriganaEntry>(Object.entries(readings));
    const result = applyFuriganaToHtml(
      html,
      fMap,
      { all: false, chars: new Set() },
      withRuleLevels({
        matchWordLevel: { n5: false, n4: false, n3: false, n2: false, n1: false, nonJouyou: true },
      }),
    );
    expect(result).not.toContain("<ruby>と言<rt>とい</rt></ruby>った");
  });

  it("full pipeline does not treat kanji words with trailing kana particles like 最後まで as Other", async () => {
    const html = "<p>最後まで</p>";
    const surfaces = extractSurfacesFromHtml(html, allKanji);
    const readings = await resolveFuriganaBatch(surfaces, dictDb);
    const fMap = new Map<string, FuriganaEntry>(Object.entries(readings));
    const result = applyFuriganaToHtml(
      html,
      fMap,
      { all: false, chars: new Set() },
      withRuleLevels({
        matchWordLevel: { n5: false, n4: false, n3: false, n2: false, n1: false, nonJouyou: true },
      }),
    );
    expect(result).not.toContain("<ruby>最後<rt>さいご</rt></ruby>まで");
  });

  it("full pipeline does not leak kana-prefixed irregular readings into longer words", async () => {
    const html = "<p>お母さんがみえましたよ</p>";
    const surfaces = extractSurfacesFromHtml(html, allKanji);
    const readings = await resolveFuriganaBatch(surfaces, dictDb);
    expect(readings["お母さん"]?.reading).toBe("おかあ");
    expect(readings["お母"]?.reading).toBe("おふくろ");

    const fMap = new Map<string, FuriganaEntry>(Object.entries(readings));
    const result = applyFuriganaToHtml(
      html,
      fMap,
      { all: false, chars: new Set() },
      withRuleLevels({
        matchIrregularReading: {
          n5: false,
          n4: false,
          n3: false,
          n2: true,
          n1: false,
          nonJouyou: false,
        },
      }),
    );
    expect(result).toContain("お母さん");
    expect(result).not.toContain("おふくろ");
    expect(result).not.toContain("<ruby>");
  });
});

/**
 * The counter table is a generated number × counter cross-product, so it holds
 * readings for spellings nobody writes. Where it contradicts a common
 * dictionary entry for the same spelling, the dictionary is the better
 * evidence; everywhere else the counter is left alone.
 */
describe("counter readings vs dictionary words", () => {
  interface DictRow {
    id: number;
    kanji: string;
    kana: string;
    common: number;
  }

  function buildDbs(dictRows: DictRow[], counterRows: [string, string][]) {
    const dict = new Database(":memory:");
    dict.exec(`
      CREATE TABLE entries (id INTEGER PRIMARY KEY, common INTEGER, jlpt_level INTEGER);
      CREATE TABLE kanji (entry_id INTEGER, text TEXT, tags TEXT, common INTEGER);
      CREATE TABLE kana (entry_id INTEGER, text TEXT, tags TEXT);
      CREATE TABLE senses (entry_id INTEGER, part_of_speech TEXT, misc TEXT);
      CREATE TABLE kanji_characters (literal TEXT, readings_on TEXT, readings_kun TEXT, nanori TEXT);
    `);
    for (const r of dictRows) {
      dict
        .prepare("INSERT INTO entries (id, common, jlpt_level) VALUES (?, ?, NULL)")
        .run(r.id, r.common);
      dict
        .prepare("INSERT INTO kanji (entry_id, text, tags, common) VALUES (?, ?, NULL, ?)")
        .run(r.id, r.kanji, r.common);
      dict.prepare("INSERT INTO kana (entry_id, text, tags) VALUES (?, ?, NULL)").run(r.id, r.kana);
    }

    const ext = new Database(":memory:");
    ext.exec(`
      CREATE TABLE counter_readings (
        counter_kanji TEXT, counter_reading TEXT, number_kanji TEXT, combined_kanji TEXT, reading TEXT
      );
      CREATE TABLE names (id INTEGER PRIMARY KEY, kanji TEXT, kana TEXT, name_type TEXT, translation TEXT);
    `);
    for (const [form, reading] of counterRows) {
      ext
        .prepare("INSERT INTO counter_readings (combined_kanji, reading) VALUES (?, ?)")
        .run(form, reading);
    }
    return { dict, ext };
  }

  it("drops a counter reading that contradicts a common entry for the same spelling", async () => {
    const { dict, ext } = buildDbs(
      [{ id: 1, kanji: "一種", kana: "いっしゅ", common: 1 }],
      [["一種", "いっくさ"]],
    );
    const result = await resolveFuriganaBatch(
      ["一種"],
      wrapBetterSqlite(dict),
      wrapBetterSqlite(ext),
    );
    expect(result["一種"]?.reading).toBe("いっしゅ");
    expect(result["一種"]?.isCounter).toBeUndefined();
    dict.close();
    ext.close();
  });

  it("keeps the counter when it agrees with the common entry", async () => {
    const { dict, ext } = buildDbs(
      [{ id: 1, kanji: "一枚", kana: "いちまい", common: 1 }],
      [["一枚", "いちまい"]],
    );
    const result = await resolveFuriganaBatch(
      ["一枚"],
      wrapBetterSqlite(dict),
      wrapBetterSqlite(ext),
    );
    expect(result["一枚"]?.reading).toBe("いちまい");
    expect(result["一枚"]?.isCounter).toBe(true);
    dict.close();
    ext.close();
  });

  it("keeps the counter for a spelling the dictionary does not have", async () => {
    const { dict, ext } = buildDbs([], [["七膳", "ななぜん"]]);
    const result = await resolveFuriganaBatch(
      ["七膳"],
      wrapBetterSqlite(dict),
      wrapBetterSqlite(ext),
    );
    expect(result["七膳"]?.reading).toBe("ななぜん");
    expect(result["七膳"]?.isCounter).toBe(true);
    dict.close();
    ext.close();
  });

  it("keeps the counter when the only dictionary entry is uncommon", async () => {
    const { dict, ext } = buildDbs(
      [{ id: 1, kanji: "三種", kana: "みくさ", common: 0 }],
      [["三種", "さんしゅ"]],
    );
    const result = await resolveFuriganaBatch(
      ["三種"],
      wrapBetterSqlite(dict),
      wrapBetterSqlite(ext),
    );
    expect(result["三種"]?.reading).toBe("さんしゅ");
    expect(result["三種"]?.isCounter).toBe(true);
    dict.close();
    ext.close();
  });
});

describe.skipIf(!hasBothDbs)("counter readings against the real dictionary", () => {
  let rawDb: Database.Database;
  let rawExtDb: Database.Database;

  beforeAll(() => {
    rawDb = new Database(DB_PATH, { readonly: true });
    rawExtDb = new Database(EXT_DB_PATH, { readonly: true });
  });

  afterAll(() => {
    rawDb.close();
    rawExtDb.close();
  });

  it.each([
    ["一種", "いっしゅ"],
    ["三種", "さんしゅ"],
    ["一度", "いちど"],
    ["三度", "さんど"],
    ["何度", "なんど"],
    ["五日", "いつか"],
    ["一目", "ひとめ"],
    ["何所", "どこ"],
  ])("reads %s as %s rather than its counter reading", async (surface, reading) => {
    const result = await resolveFuriganaBatch(
      [surface],
      wrapBetterSqlite(rawDb),
      wrapBetterSqlite(rawExtDb),
    );
    expect(result[surface]?.reading).toBe(reading);
  });

  it.each([
    ["一枚", "いちまい"],
    ["三枚", "さんまい"],
    ["二人", "ふたり"],
    ["三日", "みっか"],
    ["一本", "いっぽん"],
  ])("still reads %s as the counter %s", async (surface, reading) => {
    const result = await resolveFuriganaBatch(
      [surface],
      wrapBetterSqlite(rawDb),
      wrapBetterSqlite(rawExtDb),
    );
    expect(result[surface]?.reading).toBe(reading);
    expect(result[surface]?.isCounter).toBe(true);
  });
});

describe.skipIf(!hasBothDbs)("one reading over a whole count", () => {
  const dict = hasBothDbs ? new Database(DB_PATH, { readonly: true }) : null;
  const ext = hasBothDbs ? new Database(EXT_DB_PATH, { readonly: true }) : null;
  afterAll(() => {
    dict?.close();
    ext?.close();
  });

  it("has the level of its counter, also where the counter is not asked for with it", async () => {
    const dbs = [wrapBetterSqlite(dict!), wrapBetterSqlite(ext!)] as const;
    const alone = await resolveFuriganaBatch(["１８歳"], ...dbs, { includeCounters: false });
    const counter = await resolveFuriganaBatch(["歳"], ...dbs, { includeCounters: false });
    expect(counter["歳"].wordJlpt).toBeTypeOf("number");
    expect(alone["１８歳"].wordJlpt).toBe(counter["歳"].wordJlpt);
  });

  it.each([
    ["１９９５年生まれ", "年生", "[１９９５年 せんきゅうひゃくきゅうじゅうごねん]生まれ"],
    ["三年後半", "後", "[三年 さんねん]後半"],
  ])("gives nothing of a word that the levels hide, %s", async (text, tail, shown) => {
    const html = `<p>${text}</p>`;
    const found = await resolveFuriganaBatch(
      extractSurfacesFromHtml(html, allKanji),
      wrapBetterSqlite(dict!),
      wrapBetterSqlite(ext!),
      { includeNames: false, includeCounters: true },
    );
    const { ruleLevels } = alwaysShowInjectedFurigana;
    const none = { n5: false, n4: false, n3: false, n2: false, n1: false, nonJouyou: false };
    const map = new Map(Object.entries(found));
    // Only the level of what the reading would come from is on, and not that of the word.
    const level = map.get(tail)?.wordJlpt;
    const ofTail = level ? `n${level}` : "nonJouyou";
    const settings = {
      ...alwaysShowInjectedFurigana,
      showNames: false,
      showCounters: true,
      ruleLevels: Object.fromEntries(
        Object.keys(ruleLevels).map((rule) => [
          rule,
          rule === "matchWordLevel" ? { ...none, [ofTail]: true } : none,
        ]),
      ) as typeof ruleLevels,
    };
    const page = applyFuriganaToHtml(html, map, allKanji, settings);
    expect(page.replace(/<ruby>(.*?)<rt>(.*?)<\/rt><\/ruby>/g, "[$1 $2]")).toBe(`<p>${shown}</p>`);
  });

  it("looks behind and in front no further than the paragraph, and past the ruby of a book", async () => {
    expect(await read("<p>二日</p><p>後に</p>")).toBe("<p>[二日 ふつか]</p><p>[後 のち]に</p>");
    expect(await read("<p>十四回</p><p>数え</p>")).toContain("[十四回 じゅうよんかい]");
    const inRuby = await read("<p><ruby>二日<rt>ふつか</rt></ruby>後に</p>");
    expect(inRuby).toContain("[後 ご]に");
  });

  /** As the reader asks for it with counters off. */
  const read = async (html: string) => {
    const surfaces = extractSurfacesFromHtml(html, allKanji);
    const found = await resolveFuriganaBatch(
      surfaces,
      wrapBetterSqlite(dict!),
      wrapBetterSqlite(ext!),
      { includeNames: false, includeCounters: false },
    );
    const map = new Map(Object.entries(found));
    const shown = applyFuriganaToHtml(html, map, allKanji, {
      ...alwaysShowInjectedFurigana,
      showNames: false,
      showCounters: false,
      ruleLevels: {
        ...alwaysShowInjectedFurigana.ruleLevels,
        matchWordLevel: { n5: true, n4: true, n3: true, n2: true, n1: true, nonJouyou: true },
      },
    });
    return shown.replace(/<ruby>(.*?)<rt>(.*?)<\/rt><\/ruby>/g, "[$1 $2]");
  };

  it.each([
    ["１８歳で", "[１８歳 じゅうはっさい]で"],
    ["三冊と", "[三冊 さんさつ]と"],
    ["１２人の", "[１２人 じゅうににん]の"],
    ["一九四五年に", "[一九四五年 せんきゅうひゃくよんじゅうごねん]に"],
    // Words of the dictionary, in digits too.
    ["２０歳の", "[２０歳 はたち]の"],
    ["二時と２時", "[二時 にじ]と[２時 にじ]"],
    ["１時に", "[１時 いちじ]に"],
    ["十分だ", "[十分 じゅうぶん]だ"],
    ["第一夜は", "[第 だい][一夜 いちや]は"],
    ["第十夜", "[第 だい][十夜 じゅうや]"],
    ["二夜の", "[二夜 にや]の"],
    ["２０夜", "[２０夜 にじゅうや]"],
    ["十六夜の", "[十六夜 いざよい]の"],
    ["一夜漬け", "[一夜漬 いちやづ]け"],
    ["今夜と昨夜", "[今夜 こんや]と[昨夜 ゆうべ]"],
    ["万一夜中に", "[万一 まんいち][夜中 よなか]に"],
    ["２４６夜間", "[２４６ にひゃくよんじゅうろく][夜間 やかん]"],
    // 数 is すう before a counter, where the dictionary has no word.
    ["数夜と数台", "[数 すう][夜 や]と[数 すう][台 だい]"],
    ["数は", "[数 かず]は"],
    // What goes on behind a count, and what does not.
    ["６年生の", "[６年 ろくねん][生 せい]の"],
    ["１５分間", "[１５分 じゅうごふん][間 かん]"],
    ["四年後に", "[四年 よねん][後 ご]に"],
    ["１９９５年生まれ", "[１９９５年 せんきゅうひゃくきゅうじゅうごねん][生 う]まれ"],
    ["六人出て", "[六人 ろくにん][出 で]て"],
    ["２０年間", "[２０ にじゅう][年間 ねんかん]"],
    ["２００５年頃", "[２００５年 にせんごねん][頃 ごろ]"],
    // A number that is not read with its counter.
    ["何百人も", "[何百 なんびゃく][人 にん]も"],
    ["四分の一", "[四 よん][分の一 ぶんのいち]"],
    ["４分の３", "[４ よん][分 ぶん]の３"],
    // The end of such a number is read with the counter as it is alone, but not ふたり.
    ["五六匹", "[五 ご][六匹 ろっぴき]"],
    ["十何人", "[十 じゅう][何人 なんにん]"],
    ["十何台", "[十 じゅう][何 なん][台 だい]"],
    ["十一二人", "[十一 じゅういち][二 に][人 にん]"],
    ["三四分の一", "[三 さん][四 よん][分の一 ぶんのいち]"],
    ["２ヶ月と３か月", "[２ヶ月 にかげつ]と[３か月 さんかげつ]"],
    ["紙数五枚", "[紙数 しすう][五枚 ごまい]"],
    // 後 and 間 behind a length of time, and where they are not of it.
    ["六ヶ月間", "[六ヶ月 ろっかげつ][間 かん]"],
    ["六個月で", "[六個月 ろっかげつ]で"],
    ["十日間の", "[十日 とおか][間 かん]の"],
    ["二日後に", "[二日 ふつか][後 ご]に"],
    ["二週間後で", "[二週間 にしゅうかん][後 ご]で"],
    ["五分後から", "[五分 ごふん][後 ご]から"],
    ["一年半後に", "[一年半 いちねんはん][後 ご]に"],
    ["第四分団", "[第四 だいよん][分団 ぶんだん]"],
    ["十數人", "[十數 じゅうすう][人 にん]"],
    ["一番後ろ", "[一番 いちばん][後 うし]ろ"],
    ["十代後半", "[十代 じゅうだい][後半 こうはん]"],
    ["三日間隔", "[三日 みっか][間隔 かんかく]"],
    ["二人の間", "[二人 ふたり]の[間 あいだ]"],
    // The word behind a count, whatever else is on the page.
    ["特に一番長い", "[特 とく]に[一番 いちばん][長 なが]い"],
    ["特に一番人気の", "[特 とく]に[一番 いちばん][人気 にんき]の"],
    ["４５人生徒", "[４５人 よんじゅうごにん][生徒 せいと]"],
    ["５年長い", "[５年 ごねん][長 なが]い"],
    ["２０２０年度", "[２０２０ にせんにじゅう][年度 ねんど]"],
    // A word that ends in 一, and one that a count is besides.
    ["２０２０年度に", "[２０２０ にせんにじゅう][年度 ねんど]に"],
    ["三個所で", "[三 さん][個所 かしょ]で"],
    ["第二本部長", "[第二 だいに][本部長 ほんぶちょう]"],
    ["第二本部", "[第二 だいに][本部 ほんぶ]"],
    // Not 第二, whether 年度 is one word or, as behind any count that is a word, 二十年 is.
    ["第二十年度", "[第 だい][二十年 にじゅうねん][度 ど]"],
    ["第十五年度", "[第 だい][十五 じゅうご][年度 ねんど]"],
    ["今一人前の", "[今 いま][一人前 いちにんまえ]の"],
    ["日本一人気の", "[日本一 にほんいち][人気 にんき]の"],
    ["単一種類", "[単一 たんいつ][種類 しゅるい]"],
    ["５年後日本が", "[５ ご][年後 ねんご][日本 にほん]が"],
    ["１６年間取り引き", "[１６ じゅうろく][年間 ねんかん][取り引 とりひ]き"],
    ["二年間借りて", "[二 に][年間 ねんかん][借 か]りて"],
    [
      "１９９５年後期日程",
      "[１９９５年 せんきゅうひゃくきゅうじゅうごねん][後期 こうき][日程 にってい]",
    ],
    ["３日間東京に", "[３日 みっか][間 かん][東京 とうきょう]に"],
    ["２年後輩出身の", "[２年 にねん][後輩 こうはい][出身 しゅっしん]の"],
    ["半分後で", "[半分 はんぶん][後 あと]で"],
    ["同一種類", "[同一 どういつ][種類 しゅるい]"],
    ["唯一人間", "[唯一 ゆいいつ][人間 にんげん]"],
    ["唯一人の", "[唯 ただ][一人 ひとり]の"],
    ["十八番と第十八番", "[十八番 おはこ]と[第 だい][十八番 じゅうはちばん]"],
    ["八本と８本", "[八本 はっぽん]と[８本 はっぽん]"],
    ["七人", "[七人 しちにん]"],
    ["三三五五", "[三三五五 さんさんごご]"],
    ["數百人", "[數百 すうひゃく][人 にん]"],
    ["第十九階", "[第 だい][十九階 じゅうきゅうかい]"],
    ["二世紀末に", "[二 に][世紀末 せいきまつ]に"],
    ["１２分野", "[１２ じゅうに][分野 ぶんや]"],
    ["１００人中１５人", "[１００人 ひゃくにん][中 なか][１５人 じゅうごにん]"],
    ["第２１回", "[第 だい][２１回 にじゅういっかい]"],
    ["十四、五歳", "[十四 じゅうし]、[五歳 ごさい]"],
    ["十一、二人", "[十一 じゅういち]、[二 に][人 にん]"],
  ])("%s", async (text, shown) => {
    expect(await read(`<p>${text}</p>`)).toBe(`<p>${shown}</p>`);
  });
});

/**
 * An imported EPUB brings its own <ruby>. Injected furigana used to match
 * straight across one — 拍手<ruby>喝采<rt>かっさい</rt></ruby> matched the
 * surface 拍手喝采 — and the character walk skipped the <ruby> open tag while
 * counting, so the replacement swallowed it and left <rt>かっさい</rt></ruby>
 * dangling after. That orphan is what rendered as a stray っさい on the page.
 */
describe.skipIf(!hasBothDbs)("furigana over a book's own ruby", () => {
  let rawDb: Database.Database;
  let dictDb: SQLiteDatabase;
  let rawExtDb: Database.Database;
  let extDb: SQLiteDatabase;

  beforeAll(() => {
    rawDb = new Database(DB_PATH, { readonly: true });
    dictDb = wrapBetterSqlite(rawDb);
    rawExtDb = new Database(EXT_DB_PATH, { readonly: true });
    extDb = wrapBetterSqlite(rawExtDb);
  });

  afterAll(() => {
    rawDb.close();
    rawExtDb.close();
  });

  const render = async (html: string) => {
    const kanjiSet = { all: true, chars: new Set<string>() };
    const surfaces = extractSurfacesFromHtml(html, kanjiSet);
    const map = new Map(Object.entries(await resolveFuriganaBatch(surfaces, dictDb, extDb)));
    const levels = { n5: true, n4: true, n3: true, n2: true, n1: true, nonJouyou: true };
    const off = { n5: false, n4: false, n3: false, n2: false, n1: false, nonJouyou: false };
    return applyFuriganaToHtml(html, map, kanjiSet, {
      sourceDefault: true,
      showNames: true,
      showCounters: true,
      ruleLevels: {
        matchAnyKanji: levels,
        matchWordLevel: off,
        matchIrregularReading: off,
        matchMostlyKunyomi: off,
        matchMostlyOnyomi: off,
        matchMixedOnKun: off,
      },
    });
  };

  it("leaves no orphan <rt> when a word spans the book's ruby", async () => {
    const out = await render("<p>つまみ、拍手<ruby>喝采<rt>かっさい</rt></ruby>に応える</p>");
    expect(out).not.toMatch(/<\/ruby><rt>/);
    expect((out.match(/<ruby>/g) ?? []).length).toBe((out.match(/<\/ruby>/g) ?? []).length);
  });

  it("keeps the book's own reading and annotates around it", async () => {
    const out = await render("<p>つまみ、拍手<ruby>喝采<rt>かっさい</rt></ruby>に応える</p>");
    expect(out).toContain("<ruby>喝采<rt>かっさい</rt></ruby>");
  });

  /** Any inline tag, not just ruby: an EPUB puts <em> and <span> mid-sentence. */
  it("leaves no orphan close tag when a word spans any inline markup", async () => {
    const out = await render("<p>つまみ、拍手<b>喝采</b>に応える</p>");
    // The bold stays wrapped around its own text, each half annotated apart.
    expect(out).toContain("<b><ruby>喝采<rt>かっさい</rt></ruby></b>");
    expect((out.match(/<ruby>/g) ?? []).length).toBe((out.match(/<\/ruby>/g) ?? []).length);
  });

  // What stands behind a word is seen past the markup, as a tap sees it, but no word that goes on over it cuts one.
  it.each([
    ["<p>申請書く<em>ださい</em>。</p>", "申請書", "しんせいしょ"],
    ["<p>申請書<em>ください</em>。</p>", "申請書", "しんせいしょ"],
    ["<p>番長い<b>る</b>？</p>", "番長", "ばんちょう"],
  ])("reads %s as if the markup were not there", async (html, word, reading) => {
    expect(await render(html)).toContain(`<ruby>${word}<rt>${reading}</rt></ruby>`);
  });

  it.each(["<b>て</b>いれば", '<a id="p12"></a>ていれば', "<b>ます</b>", "<b>た</b>"])(
    "reads 今 and 生き in 今生き%s, and no 今生",
    async (behind) => {
      const out = await render(`<p>彼が今生き${behind}。</p>`);
      expect(out).toContain("<ruby>今<rt>いま</rt></ruby><ruby>生<rt>い</rt></ruby>き");
    },
  );

  it("still annotates a compound with no ruby in the way", async () => {
    const out = await render("<p>つまみ、拍手喝采に応える</p>");
    expect(out).toContain("<ruby>拍手喝采<rt>はくしゅかっさい</rt></ruby>");
  });
});

/**
 * A pin is the user overruling the resolver for one book: 杏子 is きょうこ in
 * this novel whatever the dictionary says. It wins over every dictionary
 * surface, it shows through the settings filter — a name reading pinned while
 * names are switched off must still appear, or the gesture looks broken — and
 * the empty reading is how "show nothing here" is stored.
 */
describe("pinned readings", () => {
  const pinned = (pins: Record<string, string>): ReaderFuriganaSettings => ({
    ...withRuleLevels({ matchAnyKanji: { ...allVisibleLevels } }),
    pins: new Map(Object.entries(pins)),
  });

  it("writes the pinned reading over the run", () => {
    const out = applyFuriganaToHtml(
      "<p>杏子は帰った</p>",
      new Map(),
      allKanji,
      pinned({ 杏子: "きょうこ" }),
    );
    expect(out).toContain("<ruby>杏子<rt>きょうこ</rt></ruby>");
  });

  it("beats the dictionary reading for the same run", () => {
    const map = makeMap([["杏子", "杏子", "あんず"]]);
    const out = applyFuriganaToHtml(
      "<p>杏子は帰った</p>",
      map,
      allKanji,
      pinned({ 杏子: "きょうこ" }),
    );
    expect(out).toContain("<ruby>杏子<rt>きょうこ</rt></ruby>");
    expect(out).not.toContain("あんず");
  });

  /**
   * Longest-first is how the dictionary resolves its own ambiguity. A pin is
   * not ambiguity — it is an instruction — so it wins even where a longer
   * surface would have matched. Pinning 日本 inside 日本語 therefore splits it,
   * which is the user's to undo.
   */
  it("beats a longer dictionary surface that starts at the same place", () => {
    const map = makeMap([["日本語", "日本語", "にほんご"]]);
    const out = applyFuriganaToHtml(
      "<p>日本語を習う</p>",
      map,
      allKanji,
      pinned({ 日本: "にほん" }),
    );
    expect(out).toContain("<ruby>日本<rt>にほん</rt></ruby>");
    expect(out).not.toContain("にほんご");
  });

  it("shows through a settings filter that hides everything else", () => {
    const map = makeMap([["帰", "帰", "かえ"]]);
    // No rule level is on, so nothing from the dictionary may be annotated.
    const settings: ReaderFuriganaSettings = {
      ...withRuleLevels({}),
      pins: new Map([["杏子", "きょうこ"]]),
    };
    const out = applyFuriganaToHtml("<p>杏子は帰った</p>", map, allKanji, settings);
    expect(out).toContain("<ruby>杏子<rt>きょうこ</rt></ruby>");
    expect(out).not.toContain("かえ");
  });

  it("shows nothing over a run pinned to the empty reading", () => {
    const map = makeMap([["後味", "後味", "ごみ"]]);
    const out = applyFuriganaToHtml("<p>後味が悪い</p>", map, allKanji, pinned({ 後味: "" }));
    expect(out).toContain("後味");
    expect(out).not.toContain("<ruby>後味");
    expect(out).not.toContain("ごみ");
  });

  /** A suppressed run must still be consumed, or a shorter surface fills it. */
  it("stops a shorter surface annotating inside a suppressed run", () => {
    const map = makeMap([["後", "後", "あと"]]);
    const out = applyFuriganaToHtml("<p>後味が悪い</p>", map, allKanji, pinned({ 後味: "" }));
    expect(out).not.toContain("あと");
  });

  /**
   * A rejected longer surface shadows the characters behind it so nothing
   * shorter annotates inside. A pin is not something shorter.
   */
  it("is not swallowed by the shadow of a rejected longer surface", () => {
    const map = makeMapWithJlpt([["反省会", "反省会", "はんせいかい", 3]]);
    const n5Only: FuriganaKanjiSet = { all: false, chars: new Set(["花"]) };
    const settings: ReaderFuriganaSettings = {
      ...withRuleLevels({ matchAnyKanji: { ...allVisibleLevels } }),
      pins: new Map([["省会", "しょうかい"]]),
    };
    const out = applyFuriganaToHtml("<p>反省会をする</p>", new Map(map), n5Only, settings);
    expect(out).toContain("<ruby>省会<rt>しょうかい</rt></ruby>");
  });

  it("refuses a pin that would straddle the book's own markup", () => {
    const out = applyFuriganaToHtml(
      "<p>杏<em>子</em>は帰った</p>",
      new Map(),
      allKanji,
      pinned({ 杏子: "きょうこ" }),
    );
    expect(out).toContain("<p>杏<em>子</em>は");
    expect(out).not.toContain("きょうこ");
  });

  it("escapes what it writes into the page", () => {
    const out = applyFuriganaToHtml(
      "<p>杏子は帰った</p>",
      new Map(),
      allKanji,
      pinned({ 杏子: "<script>x</script>" }),
    );
    expect(out).not.toContain("<script>");
    expect(out).toContain("&lt;script&gt;");
  });

  it("leaves a page with no pins exactly as it was", () => {
    const map = makeMap([["杏子", "杏子", "あんず"]]);
    const html = "<p>杏子は帰った</p>";
    const base = applyFuriganaToHtml(
      html,
      map,
      allKanji,
      withRuleLevels({ matchAnyKanji: { ...allVisibleLevels } }),
    );
    expect(applyFuriganaToHtml(html, map, allKanji, pinned({}))).toBe(base);
  });
});

describe("applyFuriganaPinsToSourceRuby", () => {
  const pins = new Map([
    ["杏子", "きょうこ"],
    ["親方", "おやかた"],
    ["後味", ""],
  ]);

  it("re-reads the ruby a book shipped", () => {
    expect(applyFuriganaPinsToSourceRuby("<p><ruby>杏子<rt>あんず</rt></ruby>は</p>", pins)).toBe(
      "<p><ruby>杏子<rt>きょうこ</rt></ruby>は</p>",
    );
  });

  /** Aozora Bunko's XHTML, which is what an imported book actually contains. */
  it("reads the rb and rp shape", () => {
    const html = "<ruby><rb>親方</rb><rp>（</rp><rt>おや</rt><rp>）</rp></ruby>";
    expect(applyFuriganaPinsToSourceRuby(html, pins)).toBe(
      "<ruby>親方<rp>（</rp><rp>）</rp><rt>おやかた</rt></ruby>",
    );
  });

  it("shows only the pinned readings when the rest are turned off", () => {
    const html = "<ruby>杏子<rt>あんず</rt></ruby>は<ruby>親友<rt>しんゆう</rt></ruby>";
    expect(applyFuriganaPinsToSourceRuby(html, pins, false)).toBe(
      "<ruby>杏子<rt>きょうこ</rt></ruby>は親友",
    );
    expect(applyFuriganaPinsToSourceRuby(html, new Map(), false)).toBe("杏子は親友");
  });

  it("reads a ruby that carries attributes", () => {
    expect(applyFuriganaPinsToSourceRuby('<ruby class="x">杏子<rt>あんず</rt></ruby>', pins)).toBe(
      "<ruby>杏子<rt>きょうこ</rt></ruby>",
    );
  });

  it("drops the ruby entirely where the pin is the empty reading", () => {
    expect(applyFuriganaPinsToSourceRuby("<ruby>後味<rt>ごみ</rt></ruby>が", pins)).toBe("後味が");
  });

  it("escapes what it writes into the page", () => {
    const out = applyFuriganaPinsToSourceRuby(
      "<ruby>親友<rt>しんゆう</rt></ruby>",
      new Map([["親友", "<script>x</script>"]]),
    );
    expect(out).not.toContain("<script>");
    expect(out).toContain("&lt;script&gt;");
  });

  it("leaves a ruby nobody pinned alone", () => {
    const html = "<ruby>親友<rt>しんゆう</rt></ruby>";
    expect(applyFuriganaPinsToSourceRuby(html, pins)).toBe(html);
    expect(applyFuriganaPinsToSourceRuby(html, new Map())).toBe(html);
  });
});
