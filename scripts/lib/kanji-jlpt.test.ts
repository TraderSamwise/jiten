import Database from "better-sqlite3";
import * as fs from "fs";
import * as path from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DICT_DB_PATH, hasDictDb } from "../../test/dictionary-db";
import { parseCsvLine } from "./jlpt";
import { setKanjiJlptLevels } from "./kanji-jlpt";

const SCHEMA = `
  CREATE TABLE entries (id INTEGER PRIMARY KEY, common INTEGER, jlpt_level INTEGER);
  CREATE TABLE kanji (entry_id INTEGER, text TEXT, common INTEGER);
  CREATE TABLE kanji_characters
    (literal TEXT PRIMARY KEY, grade INTEGER, frequency_rank INTEGER, jlpt_level INTEGER);
`;

let db: Database.Database;
beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  db = new Database(":memory:");
  db.exec(SCHEMA);
});
afterEach(() => {
  db.close();
  vi.restoreAllMocks();
});

const levels = () =>
  Object.fromEntries(
    db.prepare("SELECT literal, jlpt_level FROM kanji_characters").raw().all() as [
      string,
      number | null,
    ][],
  );

describe("the JLPT level of a kanji", () => {
  function add(level: number, isCommon: 0 | 1, spellings: Record<string, 0 | 1>) {
    const { lastInsertRowid } = db
      .prepare("INSERT INTO entries (common, jlpt_level) VALUES (?, ?)")
      .run(isCommon, level);
    const insert = db.prepare("INSERT INTO kanji VALUES (?, ?, ?)");
    for (const [text, common] of Object.entries(spellings))
      insert.run(lastInsertRowid, text, common);
  }
  function addKanji(literals: string, grade: number | null, rank: number | null = null) {
    const insert = db.prepare("INSERT INTO kanji_characters VALUES (?, ?, ?, 4)");
    for (const literal of literals) insert.run(literal, grade, rank);
  }

  it("is that of its easiest word in a common spelling, not in a rare one", () => {
    add(5, 1, { 西班牙語: 0 });
    add(5, 1, { 独逸語: 0, 独乙語: 0 });
    add(5, 1, { 英語: 1 });
    add(4, 1, { 仏蘭西: 0 });
    add(3, 1, { 仏: 1 });
    add(5, 1, { 独り: 1 });
    add(2, 1, { 班: 1 });
    add(1, 1, { 象牙: 1 });
    add(1, 1, { 英霊: 1 });
    addKanji("牙班英独仏", 8);
    setKanjiJlptLevels(db);
    expect(levels()).toEqual({ 牙: 1, 班: 2, 英: 5, 独: 5, 仏: 3 });
  });

  it("does not come from a word that is not common", () => {
    add(5, 0, { 象牙: 1 });
    addKanji("牙", 8);
    setKanjiJlptLevels(db);
    expect(levels()).toEqual({ 牙: 1 });
  });

  it("goes by frequency without a common spelling, and is never missing", () => {
    add(5, 1, { 弐: 0 });
    addKanji("弐", 8);
    addKanji("曽", 8, 1320);
    addKanji("藤", 8, 1000);
    addKanji("茨", 4, 1501);
    setKanjiJlptLevels(db);
    expect(levels()).toEqual({ 弐: 1, 曽: 2, 藤: 3, 茨: 1 });
  });

  it("is only for jouyou kanji", () => {
    add(5, 1, { 嬉しい: 1 });
    addKanji("嬉", null);
    addKanji("彦", 9);
    setKanjiJlptLevels(db);
    expect(levels()).toEqual({ 嬉: null, 彦: null });
  });
});

describe.skipIf(!hasDictDb)("the JLPT levels of the kanji in the dictionary, with the list", () => {
  it("come from words that are written so", () => {
    db.exec(`ATTACH '${DICT_DB_PATH}' AS built;
      INSERT INTO entries SELECT id, common, NULL FROM built.entries WHERE common;
      INSERT INTO kanji SELECT entry_id, text, common FROM built.kanji WHERE common;
      INSERT INTO kanji_characters SELECT literal, grade, frequency_rank, NULL FROM built.kanji_characters;
      DETACH built;`);
    const list = fs.readFileSync(path.resolve(__dirname, "../../data/jlpt-words.csv"), "utf-8");
    const update = db.prepare("UPDATE entries SET jlpt_level = ? WHERE id = ?");
    db.transaction(() => {
      for (const [id, , , level] of list.trim().split("\n").slice(1).map(parseCsvLine)) {
        update.run(Number(level), Number(id));
      }
    })();
    setKanjiJlptLevels(db);

    const set = levels();
    const of = (literals: string) => [...literals].map((literal) => set[literal]).join("");
    expect(of("牙班英独仏")).toBe("12553");
    expect(of("日食書犬猫")).toBe("55555");
    const jouyou = db.prepare(
      "SELECT jlpt_level FROM kanji_characters WHERE grade BETWEEN 1 AND 8",
    );
    expect(jouyou.pluck().all()).not.toContain(null);
  });
});
