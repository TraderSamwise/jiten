import Database from "better-sqlite3";
import * as fs from "fs";
import * as path from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DICT_DB_PATH, hasDictDb } from "../../test/dictionary-db";
import { parseCsvLine } from "./jlpt";
import { readWordLevels, setKanjiJlptLevels, setKanjiListLevels } from "./kanji-jlpt";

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
      INSERT INTO kanji SELECT entry_id, text, common FROM built.kanji;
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

describe("the level that a kanji is listed by", () => {
  const listLevels = () =>
    Object.fromEntries(
      db.prepare("SELECT literal, jlpt_list_level FROM kanji_characters").raw().all() as [
        string,
        number | null,
      ][],
    );
  /** Each word with its level, whether it is common, and its spellings, rare ones in brackets. */
  function setLevels(words: [number, 0 | 1, ...string[]][]) {
    const spelling = db.prepare("INSERT INTO kanji VALUES (?, ?, ?)");
    words.forEach(([, common, ...texts], i) => {
      db.prepare("INSERT INTO entries VALUES (?, ?, 1)").run(i, common);
      for (const text of texts)
        spelling.run(i, text.replace(/[()]/g, ""), text.startsWith("(") ? 0 : 1);
    });
    setKanjiListLevels(db, new Map(words.map(([level], i) => [i, level])));
  }
  function addKanji(literals: string, old: number | null, grade: number | null = 8) {
    const insert = db.prepare("INSERT INTO kanji_characters VALUES (?, ?, 1, 4, ?)");
    for (const literal of literals) insert.run(literal, grade, old);
  }
  beforeEach(() => db.exec("ALTER TABLE kanji_characters ADD COLUMN jlpt_old INTEGER"));

  it("is that of the old test, but for its level 2, whatever the words", () => {
    addKanji("日", 4);
    addKanji("英", 3);
    addKanji("椅", 1);
    setLevels([[5, 1, "英語", "椅子"]]);
    expect(listLevels()).toEqual({ 日: 5, 英: 4, 椅: 1 });
  });

  it.each([2, null])("comes from the words for one of old level %s", (old) => {
    addKanji("机辺余湾", old);
    setLevels([
      [5, 1, "机"],
      [3, 1, "辺"],
      [3, 1, "近辺"],
      [4, 1, "周辺"],
      [3, 1, "辺り"],
      [3, 1, "余分"],
      [3, 1, "余計", "余慶"],
      [4, 1, "余る"],
      [2, 1, "湾"],
    ]);
    expect(listLevels()).toEqual({ 机: 3, 辺: 3, 余: 2, 湾: old === 2 ? 2 : 1 });
  });

  it("does not come from a rare word or spelling", () => {
    addKanji("牙嬉", null);
    setLevels([
      [5, 1, "(西班牙語)"],
      [5, 0, "嬉しい"],
    ]);
    expect(listLevels()).toEqual({ 牙: 1, 嬉: 1 });
  });

  it("is only for jouyou kanji", () => {
    addKanji("嬉", null, null);
    addKanji("彦", 1, 9);
    setLevels([[5, 1, "嬉しい", "彦"]]);
    expect(listLevels()).toEqual({ 嬉: null, 彦: null });
  });

  it("leaves the level by words as it is, and can be set again", () => {
    addKanji("日", 4);
    setLevels([]);
    setKanjiListLevels(db, new Map());
    expect(db.prepare("SELECT * FROM kanji_characters").all()).toEqual([
      {
        literal: "日",
        grade: 8,
        frequency_rank: 1,
        jlpt_level: 4,
        jlpt_old: 4,
        jlpt_list_level: 5,
      },
    ]);
  });

  it.skipIf(!hasDictDb)("makes lists of the usual sizes", () => {
    db.exec(`DROP TABLE kanji_characters; ATTACH '${DICT_DB_PATH}' AS built;
      INSERT INTO entries SELECT id, common, NULL FROM built.entries WHERE common;
      INSERT INTO kanji SELECT entry_id, text, common FROM built.kanji;
      CREATE TABLE kanji_characters AS SELECT literal, grade, jlpt_old FROM built.kanji_characters;
      DETACH built;`);
    setKanjiListLevels(db, readWordLevels());
    const sizes = db.prepare(`SELECT jlpt_list_level, count(*) FROM kanji_characters
      WHERE jlpt_list_level IS NOT NULL GROUP BY 1 ORDER BY 1 DESC`);
    expect(sizes.raw().all()).toEqual([
      [5, 103],
      [4, 181],
      [3, 436],
      [2, 361],
      [1, 1055],
    ]);
  });
});
