import Database from "better-sqlite3";
import type { SQLiteDatabase } from "expo-sqlite";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { searchNames, type NameFilter } from "./name-search";

let raw: Database.Database;
let db: SQLiteDatabase;

type Name = [kanji: string | null, kana: string, translation: string, freq?: number | null];

function open(names: Name[], { hasFreq = true, category = "person" } = {}) {
  raw = new Database(":memory:");
  raw.exec(`
    CREATE TABLE names (
      id INTEGER PRIMARY KEY, kanji TEXT, kana TEXT NOT NULL, name_type TEXT, translation TEXT,
      category TEXT ${hasFreq ? ", name_freq INTEGER" : ""}
    );
    CREATE VIRTUAL TABLE names_fts USING fts5(translation, content=names, content_rowid=id);
  `);
  const columns = ["kanji", "kana", "translation", "category", ...(hasFreq ? ["name_freq"] : [])];
  const insert = raw.prepare(
    `INSERT INTO names (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`,
  );
  for (const [kanji, kana, translation, freq = null] of names) {
    insert.run(kanji, kana, translation, category, ...(hasFreq ? [freq] : []));
  }
  raw.exec("INSERT INTO names_fts (names_fts) VALUES ('rebuild')");
  db = {
    getAllAsync: async (sql: string, params: unknown[] = []) => raw.prepare(sql).all(...params),
  } as unknown as SQLiteDatabase;
}

const search = async (query: string, filter?: NameFilter, limit?: number) =>
  (await searchNames(db, query, limit, filter)).map((name) => name.kanji ?? name.kana);

/** More spellings of すずき than a page holds. */
const RARE: Name[] = Array.from({ length: 40 }, (_, i) => [`鈴${i}`, "すずき", "Suzuki"]);

afterEach(() => raw.close());

describe("searchNames", () => {
  beforeEach(() => {
    open([
      ...RARE,
      ["鈴木", "すずき", "Suzuki", 1569],
      ["鈴樹", "すずき", "Suzuki", 5],
      ["鈴木田", "すずきだ", "Suzukida", 900],
      [null, "スズキ", "Suzuki (company)"],
      [null, "ジョン", "John"],
      [null, "オブライエン", "O'Brien"],
      [null, "シンプソン", "Simpson"],
      ["𠮷倉", "よしくら", "Yoshikura"],
      ["山﨑", "やまざき", "Yamazaki"],
    ]);
  });

  test.each([
    ["𠮷", "𠮷倉"],
    ["山﨑", "山﨑"],
  ])("finds the names that begin with %s", async (query, name) => {
    expect((await searchNames(db, query)).map(({ kanji }) => kanji)).toEqual([name]);
  });

  test.each(["すずき", "suzuki", "SUZUKI"])(
    "%s lists the names most people have first",
    async (query) => {
      const found = await search(query, "all", 50);
      expect(found.slice(0, 2)).toEqual(["鈴木", "鈴樹"]);
      // The longer name comes after every whole one, however many people have it.
      expect(found.at(-1)).toBe("鈴木田");
    },
  );

  test("keeps the most frequent when there is no room for all", async () => {
    expect(await search("すずき")).toHaveLength(30);
    expect((await search("すずき"))[0]).toBe("鈴木");
  });

  test("finds a name in katakana, before the same in hiragana", async () => {
    expect(await search("ジョン")).toEqual(["ジョン"]);
    expect((await search("スズキ")).slice(0, 2)).toEqual(["スズキ", "鈴木"]);
  });

  test("finds a name in katakana that is typed in hiragana or romaji", async () => {
    expect(await search("じょん")).toEqual(["ジョン"]);
    expect(await search("jon")).toEqual(["ジョン"]);
  });

  test.each(["すずき", "suzuki"])("%s has room for the name in katakana", async (query) => {
    expect((await search(query)).slice(0, 3)).toEqual(["鈴木", "鈴樹", "スズキ"]);
  });

  test("finds the beginning of a name in kanji", async () => {
    expect(await search("鈴木")).toEqual(["鈴木", "鈴木田"]);
  });

  test("finds a translation with an apostrophe", async () => {
    expect(await search("O'Brien")).toEqual(["オブライエン"]);
  });

  test("% and _ are not wildcards", async () => {
    expect(await search("鈴_")).toEqual([]);
    expect(await search("す%")).toEqual([]);
  });

  test("keeps to the filter", async () => {
    expect(await search("ジョン", "person")).toEqual(["ジョン"]);
    expect(await search("ジョン", "place")).toEqual([]);
  });

  test("a place that is also a surname is found as both, and in its place", async () => {
    raw.close();
    open([]);
    const add = raw.prepare(
      `INSERT INTO names (kanji, kana, name_type, translation, category, name_freq)
       VALUES (?, ?, ?, ?, ?, ?)`,
    );
    add.run("東京", "とうきょう", "place,surname", "Tokyo", "person", 1);
    add.run("東京駅", "とうきょうえき", "station", "Tokyo Station", "place", null);
    add.run("東郷", "とうきょう", "surname", "Toukyou", "person", 30);
    raw.exec("INSERT INTO names_fts (names_fts) VALUES ('rebuild')");
    for (const query of ["tokyo", "とうきょう"]) {
      expect(await search(query, "place")).toEqual(["東京", "東京駅"]);
      expect(await search(query, "person")).toEqual(["東郷", "東京"]);
      expect(await search(query)).toEqual(["東郷", "東京", "東京駅"]);
    }
    expect(await search("東京", "place")).toEqual(["東京", "東京駅"]);
  });

  describe("under places, known ones come first", () => {
    type Place = [kanji: string | null, kana: string, translation: string, freq?: number];
    const openPlaces = (...places: Place[]) => {
      raw.close();
      open([]);
      const add = raw.prepare(
        `INSERT INTO names (kanji, kana, name_type, translation, category, name_freq)
         VALUES (?, ?, 'place,surname', ?, 'person', ?)`,
      );
      for (const [kanji, kana, translation, freq = null] of places)
        add.run(kanji, kana, translation, freq);
      raw.exec("INSERT INTO names_fts (names_fts) VALUES ('rebuild')");
    };

    test("a prefecture, then a city, a ward, and one with a station", async () => {
      openPlaces(
        ["茨野", "いばらき", "Ibaraki", 90],
        ["茨木", "いばらき", "Ibaraki", 50],
        ["荊木", "いばらき", "Ibaraki", 40],
        ["伊原木", "いばらき", "Ibaraki", 30],
        ["茨城", "いばらき", "Ibaraki"],
        [null, "いばらき", "Ibaraki"],
        ["伊原木駅", "いばらきえき", "Ibaraki Station"],
        ["荊木区", "いばらきく", "Ibaraki (ward)"],
        // A city and a station are less than a prefecture.
        ["茨木市", "いばらきし", "Ibaraki (city)"],
        ["茨木駅", "いばらきえき", "Ibaraki Station"],
        ["茨城県", "いばらきけん", "Ibaraki Prefecture"],
      );
      for (const query of ["ibaraki", "いばらき"]) {
        const found = await search(query, "place");
        expect(found.slice(0, 6)).toEqual(["茨城", "茨木", "荊木", "伊原木", "茨野", "いばらき"]);
        // None is lost.
        expect(found).toHaveLength(11);
        expect((await search(query)).slice(0, 2)).toEqual(["茨野", "茨木"]);
        expect((await search(query, "person")).slice(0, 2)).toEqual(["茨野", "茨木"]);
      }
    });

    test("only by a longer name that is read alike", async () => {
      openPlaces(
        ["神戸", "こうべ", "Kōbe"],
        ["河辺", "こうべ", "Kōbe"],
        ["河辺駅", "かべえき", "Kabe Station"],
        ["五日市", "いつかいち", "Itsukaichi", 2],
        ["五日", "いつかいち", "Itsukaichi"],
        ["本所", "ほんじょ", "Honjo", 2],
        ["本庄", "ほんじょ", "Honjo"],
        ["本庄駅", "ほんじょうえき", "Honjou Station"],
      );
      expect((await search("こうべ", "place"))[0]).toBe("神戸");
      expect((await search("いつかいち", "place"))[0]).toBe("五日市");
      expect((await search("ほんじょ", "place"))[0]).toBe("本所");
    });

    test("not for what is typed in kanji or in katakana", async () => {
      openPlaces(
        ["金田", "かなだ", "Kanada"],
        ["金田駅", "かなだえき", "Kanada Station"],
        [null, "カナダ", "Canada"],
        ["津", "しん", "Shin", 5],
        ["津", "つ", "Tsu"],
        ["津市", "つし", "Tsu (city)"],
      );
      expect((await search("カナダ", "place")).slice(0, 2)).toEqual(["カナダ", "金田"]);
      expect((await search("かなだ", "place"))[0]).toBe("金田");
      const readings = (await searchNames(db, "津", 30, "place")).map(({ kana }) => kana);
      expect(readings.slice(0, 2)).toEqual(["しん", "つ"]);
    });
  });

  test("a filter does not read all the names of its category", async () => {
    raw.exec(`CREATE INDEX by_kanji ON names(kanji); CREATE INDEX by_kana ON names(kana);
      CREATE INDEX by_category ON names(category);`);
    const getAll = vi.spyOn(db, "getAllAsync");
    await search("すずき", "person");
    const [sql, params] = getAll.mock.calls.at(-1)!;
    const plan = raw.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(params) as { detail: string }[];
    const details = plan.map((step) => step.detail).join("\n");
    expect(details).toContain("by_kana");
    expect(details).not.toMatch(/by_category|SCAN names/);
  });
});

describe("whole names come first in letters", () => {
  const TOKYO: Name[] = [
    [null, "テプコ", "Tokyo Electric Power Company; TEPCO"],
    ["東京", "とうきょう", "Tokyo", 1],
    ["東京ガス", "とうきょうガス", "Tokyo Gas"],
  ];

  test.each([
    // The short vowel stands for the long one, and the commoner name comes first.
    ["tokyo", ["東京", "東京ガス", "テプコ"]],
    ["ota", ["太田", "小田", "織田作"]],
    ["sato", ["佐藤", "里", "里美"]],
    // Typed long, it is only that.
    ["satou", ["佐藤"]],
    ["oota", ["太田"]],
    // 広岡 is Hirooka, and only on signs Hiroka.
    ["hiroka", ["広香", "広岡"]],
    ["ouchi", ["大内"]],
    // A translation that is the text, also one of several or with a country, before a longer one.
    ["London", ["ロンドン", "ロンドーニョ"]],
    ["Paris", ["パリ", "パリーゼ"]],
    ["Korea", ["コリア", "これあや"]],
  ])("%s", async (query, names) => {
    open([
      ...TOKYO,
      ["織田作", "おたさく", "Otasaku", 900],
      ["小田", "おた", "Ota", 1],
      ["太田", "おおた", "Oota", 371],
      ["里美", "さとみ", "Satomi", 2000],
      ["里", "さと", "Sato", 18],
      ["佐藤", "さとう", "Satō", 1582],
      ["大内", "おおうち", "Oouchi", 178],
      ["広岡", "ひろおか", "Hirooka", 30],
      ["広香", "ひろか", "Hiroka"],
      [null, "ロンドーニョ", "Londono; London Bridge"],
      [null, "ロンドン", "Greater London; London"],
      [null, "パリーゼ", "Parise"],
      [null, "パリ", "Paris (France)"],
      [null, "これあや", "Koreaya"],
      [null, "コリア", "Korea; Corea"],
    ]);
    expect(await search(query)).toEqual(names);
    // As on the web, which has no full-text search.
    vi.resetModules();
    const web = await import("./name-search");
    const withoutFts = {
      getAllAsync: async (sql: string, params: unknown[] = []) => {
        if (sql.includes("MATCH")) throw new Error("no such module: fts5");
        return raw.prepare(sql).all(...params);
      },
    } as unknown as SQLiteDatabase;
    const found = (await web.searchNames(withoutFts, query)).map((name) => name.kanji ?? name.kana);
    expect(found).toEqual(expect.arrayContaining(names));
    expect(found[0]).toBe(names[0]);
    if (query !== "London" && query !== "Paris") return;
    // It also comes first where there is no room for all.
    expect(await search(query, "all", 1)).toEqual([names[0]]);
    const [only] = await web.searchNames(withoutFts, query, 1);
    expect(only.kana).toBe(names[0]);
  });
});

describe("letters as on signs and in passports", () => {
  test.each([
    ["shimbashi", ["新橋", "新橋通"]],
    ["homma", ["本間"]],
    ["junichi", ["純一", "純一郎"]],
    ["Homma", ["本間"]],
    ["hatchobori", ["八丁堀"]],
    ["KENICHI", ["健一"]],
    // The search finds 中央 by its translation too, and that alone would leave it behind 紂王.
    ["chuo", ["中央", "紂王", "中央橋"]],
    // One ん of two that there could be.
    ["uzenyamabe", ["羽前山辺"]],
    // What is read as typed stays before it, however few people have that name.
    ["shinosaka", ["篠坂", "新大阪", "篠坂峠"]],
    ["higashiosaka", ["東小坂", "東大阪"]],
    ["shinya", ["シニヤ", "信也"]],
    // So does an English name.
    ["kenya", ["ケニア", "健也"]],
  ])("%s", async (query, names) => {
    open([
      ["新橋", "しんばし", "Shinbashi"],
      ["新橋通", "しんばしどおり", "Shinbashidoori"],
      ["本間", "ほんま", "Honma", 90],
      ["純一", "じゅんいち", "Jun'ichi", 80],
      ["純一郎", "じゅんいちろう", "Jun'ichirou", 99],
      ["八丁堀", "はっちょうぼり", "Hatchoubori"],
      ["健一", "けんいち", "Ken'ichi", 90],
      ["中央", "ちゅうおう", "Chūō"],
      ["中央橋", "ちゅおうばし", "Chuo Bridge"],
      ["紂王", "ちゅうおう", "King Zhou of Shang"],
      ["羽前山辺", "うぜんやまべ", "Uzen'yamabe"],
      ["篠坂", "しのさか", "Shinosaka"],
      ["篠坂峠", "しのさかとうげ", "Shinosakatouge"],
      ["新大阪", "しんおおさか", "Shin'oosaka", 50],
      ["東小坂", "ひがしおさか", "Higashiosaka"],
      ["東大阪", "ひがしおおさか", "Higashioosaka", 50],
      [null, "シニヤ", "Shinya"],
      ["信也", "しんや", "Shin'ya", 70],
      [null, "ケニア", "Kenya"],
      ["健也", "けんや", "Ken'ya", 70],
    ]);
    expect(await search(query)).toEqual(names);
  });

  test("does not search again where that brings nothing, as in one sign or a long text", async () => {
    open([["加", "か", "Ka"]]);
    const getAll = vi.spyOn(db, "getAllAsync");
    const searches = async (query: string) => {
      getAll.mockClear();
      await search(query);
      return getAll.mock.calls.filter(([sql]) => /kana >= \?/.test(sql)).length;
    };
    expect(await searches("ka")).toBe(1);
    expect(await searches("shi")).toBe(1);
    expect(await searches("kana")).toBe(2);
    expect(await searches("kana".repeat(8))).toBe(1);
  });

  test("under places, one that is known does not go before what is read as typed", async () => {
    open([["篠坂", "しのさか", "Shinosaka"]], { category: "place" });
    const add = raw.prepare(
      "INSERT INTO names (kanji, kana, translation, category) VALUES (?, ?, ?, 'place')",
    );
    add.run("新小坂", "しんおさか", "Shin'osaka");
    add.run("新大阪", "しんおおさか", "Shin'oosaka");
    add.run("新大阪駅", "しんおおさかえき", "Shin'oosaka Station");
    raw.exec("INSERT INTO names_fts (names_fts) VALUES ('rebuild')");
    expect((await search("shinosaka", "place")).slice(0, 3)).toEqual(["篠坂", "新大阪", "新小坂"]);
  });
});

describe("a search that does not end well", () => {
  const PLACES: Name[] = [
    ["大坂", "おおさか", "Osaka"],
    ["大阪", "おおさか", "Ōsaka"],
    ["新大阪", "しんおおさか", "Shin'oosaka"],
    // Two of one sound, as only then the last statement asks which is the better known.
    ["新大坂", "しんおおさか", "Shin'oosaka"],
  ];

  test("says why, and does not pass for one that finds nothing", async () => {
    open(PLACES);
    const broken = { getAllAsync: () => Promise.reject(new Error("disk I/O error")) };
    const searching = searchNames(broken as unknown as SQLiteDatabase, "osaka");
    await expect(searching).rejects.toThrow("disk I/O error");
  });

  test("runs no further statement once nobody waits for it", async () => {
    open(PLACES, { category: "place" });
    let statements = 0;
    const counted = {
      getAllAsync: async (sql: string, params: unknown[] = []) => {
        statements++;
        return raw.prepare(sql).all(...params);
      },
    } as unknown as SQLiteDatabase;
    let wanted = Infinity;
    const find = () => searchNames(counted, "shinosaka", 30, "place", () => statements < wanted);
    expect((await find()).map(({ kanji }) => kanji).sort()).toEqual(["新大坂", "新大阪"]);
    const all = statements;
    expect(all).toBeGreaterThan(2);
    for (wanted = 0; wanted < all; wanted++) {
      statements = 0;
      await expect(find()).rejects.toThrow("The search is outdated");
      expect(statements).toBe(wanted);
    }
  });
});

test("an extended database from before the counts lists the names all the same", async () => {
  open([...RARE.slice(0, 2), ["鈴木田", "すずきだ", "Suzukida"]], { hasFreq: false });
  expect(await search("すずき")).toEqual(["鈴0", "鈴1", "鈴木田"]);
});

test("without full-text search, as on web, two searches at the same time both find names", async () => {
  open([
    [null, "オブライエン", "O'Brien"],
    [null, "シンプソン", "Simpson"],
  ]);
  const withoutFts = {
    getAllAsync: async (sql: string, params: unknown[] = []) => {
      if (sql.includes("MATCH")) throw new Error("no such module: fts5");
      return raw.prepare(sql).all(...params);
    },
  } as unknown as SQLiteDatabase;
  // The search remembers whether there is full-text search.
  vi.resetModules();
  const web = await import("./name-search");
  const found = await Promise.all(
    ["O'Brien", "Simpson"].map((query) => web.searchNames(withoutFts, query)),
  );
  expect(found.flat().map((name) => name.kana)).toEqual(["オブライエン", "シンプソン"]);
});
