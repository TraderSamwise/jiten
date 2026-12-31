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
