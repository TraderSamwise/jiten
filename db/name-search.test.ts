import Database from "better-sqlite3";
import type { SQLiteDatabase } from "expo-sqlite";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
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
    ]);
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
});

test("an extended database from before the counts lists the names all the same", async () => {
  open([...RARE.slice(0, 2), ["鈴木田", "すずきだ", "Suzukida"]], { hasFreq: false });
  expect(await search("すずき")).toEqual(["鈴0", "鈴1", "鈴木田"]);
});
