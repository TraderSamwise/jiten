import Database from "better-sqlite3";
import type { SQLiteDatabase } from "expo-sqlite";
import { afterEach, beforeEach, describe, it, expect, beforeAll, afterAll } from "vitest";
import { normalizeAsOnIPhone } from "../test/normalize-on-iphone";
import { getKanji, getSimilarKanji, searchKanjiAsync, getSimilarByMeaning } from "./kanji-search";

let db: Database.Database;

/** Minimal schema matching the build script's output. */
function setupTestDb(d: Database.Database) {
  d.exec(`
    CREATE TABLE kanji_characters (
      literal TEXT PRIMARY KEY,
      grade INTEGER,
      stroke_count INTEGER NOT NULL,
      frequency_rank INTEGER,
      jlpt_old INTEGER,
      jlpt_level INTEGER,
      readings_on TEXT,
      readings_kun TEXT,
      meanings TEXT,
      nanori TEXT,
      radical_classical INTEGER,
      radical_nelson INTEGER,
      heisig_index INTEGER,
      unicode_codepoint TEXT NOT NULL,
      stroke_paths TEXT
    );

    CREATE TABLE kanji_similarity (
      literal TEXT NOT NULL,
      similar TEXT NOT NULL,
      score REAL NOT NULL,
      rank INTEGER NOT NULL,
      PRIMARY KEY (literal, similar)
    );

    CREATE VIRTUAL TABLE kanji_meanings_fts USING fts5(
      meanings, literal UNINDEXED,
      tokenize='porter unicode61'
    );
  `);

  const insert = d.prepare(`
    INSERT INTO kanji_characters
    (literal, stroke_count, frequency_rank, meanings, readings_on, readings_kun, nanori, unicode_codepoint)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);

  // Test kanji with overlapping meanings
  insert.run("火", 4, 574, '["fire"]', '["カ"]', '["ひ"]', "[]", "U+706B");
  insert.run(
    "炎",
    8,
    1816,
    '["inflammation","flame","blaze"]',
    '["エン"]',
    '["ほのお"]',
    "[]",
    "U+708E",
  );
  insert.run("燃", 16, 1028, '["burn","blaze","glow"]', '["ネン"]', '["も.える"]', "[]", "U+71C3");
  insert.run(
    "灯",
    6,
    1557,
    '["lamp","light","counter for lights"]',
    '["トウ"]',
    '["ひ"]',
    "[]",
    "U+706F",
  );
  insert.run(
    "穏",
    16,
    1535,
    '["calm","quiet","moderation"]',
    '["オン"]',
    '["おだ.やか"]',
    "[]",
    "U+7A4F",
  );
  insert.run("静", 14, 762, '["quiet","calm"]', '["セイ"]', '["しず.か"]', "[]", "U+9759");
  insert.run(
    "安",
    6,
    144,
    '["relax","cheap","low","quiet","rested"]',
    '["アン"]',
    '["やす.い"]',
    "[]",
    "U+5B89",
  );
  insert.run("温", 12, 755, '["warm","moderation"]', '["オン"]', '["あたた.かい"]', "[]", "U+6E29");
  insert.run("水", 4, 223, '["water"]', '["スイ"]', '["みず"]', "[]", "U+6C34");
  insert.run("山", 3, 131, '["mountain"]', '["サン"]', '["やま"]', "[]", "U+5C71");

  insert.run(
    "占",
    5,
    1000,
    '["fortune-telling","divining (by lot)"]',
    '["セン"]',
    '["し.める"]',
    "[]",
    "U+5360",
  );
  insert.run("緯", 16, 1700, '["left & right"]', '["イ"]', "[]", "[]", "U+7DEF");
  insert.run("戯", 15, 1400, '["child\'s play"]', '["ギ"]', '["たわむ.れる"]', "[]", "U+622F");
  insert.run("藻", 19, 1900, '["seaweed"]', '["ソウ"]', '["も"]', "[]", "U+85FB");
  insert.run("亜", 7, 1500, '["Asia"]', '["ア"]', '["つ.ぐ"]', "[]", "U+4E9C");
  insert.run("吾", 7, 1300, '["I"]', '["ゴ"]', '["あ-"]', "[]", "U+543E");
  insert.run("日", 4, 1, '["sun"]', '["ニチ"]', '["ひ"]', "[]", "U+65E5");
  insert.run("寸", 3, 1200, '["measurement"]', '["スン"]', "[]", "[]", "U+5BF8");
  insert.run("龕", 22, null, '["niche"]', '["ガン"]', "[]", "[]", "U+9F95");

  // The published database has no value where a kanji has no reading of a kind.
  insert.run("畑", 9, 800, '["field"]', null, '["はた","はたけ"]', "[]", "U+7551");
  insert.run("畠", 10, 1950, '["field"]', '["ハク"]', '["はたけ"]', "[]", "U+7560");
  insert.run("里", 7, 1100, '["ri","village"]', '["リ"]', '["さと"]', "[]", "U+91CC");
  insert.run("将", 10, 600, '["commander"]', '["ショウ"]', null, "[]", "U+5C06");
  insert.run("続", 13, 300, '["continue"]', '["ゾク"]', '["つづ.く"]', "[]", "U+7D9A");
  insert.run("龢", 22, null, '["continue"]', '["ワ"]', "[]", "[]", "U+9FA2");
  for (let i = 0; i < 60; i++) {
    insert.run(`甲${i}`, 5, 2000 + i, '["shell"]', '["コウ"]', "[]", "[]", "U+7532");
  }

  // Similarity data
  const insertSim = d.prepare(
    "INSERT INTO kanji_similarity (literal, similar, score, rank) VALUES (?, ?, ?, ?)",
  );
  insertSim.run("火", "炎", 0.72, 1);
  insertSim.run("火", "灯", 0.65, 2);

  // Populate FTS
  d.exec(`
    INSERT INTO kanji_meanings_fts (meanings, literal)
    SELECT meanings, literal FROM kanji_characters WHERE meanings IS NOT NULL
  `);
}

beforeAll(() => {
  db = new Database(":memory:");
  setupTestDb(db);
});

afterAll(() => {
  db.close();
});

describe("getKanji", () => {
  it("returns a kanji by literal", () => {
    const k = getKanji(db as unknown as Parameters<typeof getKanji>[0], "火");
    expect(k).not.toBeNull();
    expect(k!.literal).toBe("火");
    expect(k!.meanings).toContain("fire");
    expect(k!.strokeCount).toBe(4);
  });

  it("returns null for unknown kanji", () => {
    const k = getKanji(db as unknown as Parameters<typeof getKanji>[0], "🚀");
    expect(k).toBeNull();
  });
});

describe("getSimilarKanji", () => {
  it("returns visually similar kanji ordered by rank", () => {
    const results = getSimilarKanji(db as unknown as Parameters<typeof getSimilarKanji>[0], "火");
    expect(results).toHaveLength(2);
    expect(results[0].literal).toBe("炎");
    expect(results[0].score).toBeCloseTo(0.72);
    expect(results[1].literal).toBe("灯");
  });

  it("returns empty array for kanji with no similarity data", () => {
    const results = getSimilarKanji(db as unknown as Parameters<typeof getSimilarKanji>[0], "水");
    expect(results).toHaveLength(0);
  });
});

describe("searchKanjiAsync", () => {
  let hasFts = true;
  afterEach(() => {
    hasFts = true;
  });
  const search = async (query: string) => {
    const wrapped = {
      getAllAsync: async (sql: string, params: unknown[]) => {
        if (!hasFts && sql.includes("MATCH")) throw new Error("no such module: fts5");
        return db.prepare(sql).all(...params);
      },
    } as unknown as SQLiteDatabase;
    return (await searchKanjiAsync(wrapped, query)).map((k) => k.literal);
  };

  it("finds kanji by English meaning, the most frequent first", async () => {
    expect(await search("quiet")).toEqual(["安", "静", "穏"]);
  });

  it("uses porter stemming (e.g. 'burning' matches 'burn')", async () => {
    expect(await search("burning")).toEqual(["燃"]);
  });

  it.each([
    ["fortune-telling", "占"],
    ["divining (by lot)", "占"],
    ["left & right", "緯"],
    ["child's play", "戯"],
    ['"warm"', "温"],
  ])("takes the punctuation in %s for text", async (query, expected) => {
    expect(await search(query)).toEqual([expected]);
  });

  it.each(["AND", "NOT", '"', "-", "(", "*"])("%s alone is no error", async (query) => {
    expect(await search(query)).toEqual([]);
  });

  it.each([
    ["スイ", ["水"]],
    ["すい", ["水"]],
    ["sui", ["水"]],
    ["みず", ["水"]],
    ["もえる", ["燃"]],
    ["moeru", ["燃"]],
    ["モエル", ["燃"]],
    ["やすい", ["安"]],
    ["しょう", ["将"]],
    ["やす.い", ["安"]],
    ["SUI", ["水"]],
    ["tsuzuku", ["続"]],
    // 畑 has no on-reading, and is the more frequent.
    ["はたけ", ["畑", "畠"]],
  ])("finds the reading %s", async (query, expected) => {
    expect(await search(query)).toEqual(expected);
  });

  it.each([
    ["ｽｲ", ["水"]],
    ["ﾂﾂﾞｸ", ["続"]],
    ["ｓｕｉ", ["水"]],
    ["ｗａｒｍ", ["温"]],
  ])("finds %s, in letters of another width", async (query, expected) => {
    expect(await search(query)).toEqual(expected);
    const spy = normalizeAsOnIPhone();
    const onIPhone = await search(query).finally(() => spy.mockRestore());
    expect(onIPhone).toEqual(expected);
  });

  it("lists whole readings above the stem of a longer one", async () => {
    expect(await search("も")).toEqual(["藻", "燃"]);
  });

  it("lists on-readings first for katakana, and by frequency for the rest", async () => {
    expect(await search("ア")).toEqual(["亜", "吾"]);
    expect(await search("あ")).toEqual(["吾", "亜"]);
  });

  it("lists a meaning above a reading in romaji", async () => {
    expect(await search("sun")).toEqual(["日", "寸"]);
  });

  it("lists a kanji once that has both the meaning and the reading", async () => {
    expect(await search("ri")).toEqual(["里"]);
  });

  it("lists every kanji of a reading that many share", async () => {
    expect(await search("こう")).toHaveLength(60);
  });

  describe("on web, which has no full-text search", () => {
    beforeEach(() => {
      hasFts = false;
    });

    it.each([
      ["quiet", ["安", "静", "穏"]],
      ["light", ["灯"]],
      ["counter for lights", ["灯"]],
      ["left & right", ["緯"]],
      ["low", ["安"]],
      ["sui", ["水"]],
      ["sun", ["日", "寸"]],
      ["100%", []],
      ["&", []],
    ])("finds %s", async (query, expected) => {
      expect(await search(query)).toEqual(expected);
    });
  });

  it("leaves out kanji that are in no list", async () => {
    expect(await search("ガン")).toEqual([]);
    expect(await search("continue")).toEqual(["続"]);
  });
});

describe("getSimilarByMeaning", () => {
  it("returns kanji with similar meanings, excluding the target", () => {
    const results = getSimilarByMeaning(
      db as unknown as Parameters<typeof getSimilarByMeaning>[0],
      "穏",
    );
    const literals = results.map((k) => k.literal);
    expect(literals).not.toContain("穏");
    // 静 has "quiet" and "calm", 安 has "quiet", 温 has "moderation"
    expect(literals).toContain("静");
    expect(literals).toContain("安");
    expect(literals).toContain("温");
  });

  it("orders results by frequency rank", () => {
    const results = getSimilarByMeaning(
      db as unknown as Parameters<typeof getSimilarByMeaning>[0],
      "穏",
    );
    // All results should have ascending frequency_rank (lower = more common)
    const ranks = results.map((k) => k.frequencyRank).filter((r) => r != null) as number[];
    for (let i = 1; i < ranks.length; i++) {
      expect(ranks[i]).toBeGreaterThanOrEqual(ranks[i - 1]);
    }
  });

  it("returns empty array for kanji with no meanings", () => {
    // Insert a kanji with no meanings
    (db as Database.Database).exec(`
      INSERT INTO kanji_characters (literal, stroke_count, unicode_codepoint)
      VALUES ('〇', 1, 'U+3007')
    `);
    const results = getSimilarByMeaning(
      db as unknown as Parameters<typeof getSimilarByMeaning>[0],
      "〇",
    );
    expect(results).toHaveLength(0);
  });

  it("returns empty array for unknown kanji", () => {
    const results = getSimilarByMeaning(
      db as unknown as Parameters<typeof getSimilarByMeaning>[0],
      "🚀",
    );
    expect(results).toHaveLength(0);
  });

  it("respects the limit parameter", () => {
    const results = getSimilarByMeaning(
      db as unknown as Parameters<typeof getSimilarByMeaning>[0],
      "穏",
      2,
    );
    expect(results.length).toBeLessThanOrEqual(2);
  });

  it("finds kanji sharing blaze meaning for 炎", () => {
    const results = getSimilarByMeaning(
      db as unknown as Parameters<typeof getSimilarByMeaning>[0],
      "炎",
    );
    const literals = results.map((k) => k.literal);
    // 燃 has "blaze"
    expect(literals).toContain("燃");
    expect(literals).not.toContain("炎");
  });
});
