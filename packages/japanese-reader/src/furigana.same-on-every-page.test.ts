/** A word has one reading, whatever else is on its page: the page asks for all of its words at once. */
import Database from "better-sqlite3";
import { afterAll, describe, expect, it } from "vitest";

import { DICT_DB_PATH, EXT_DB_PATH, hasBothDbs } from "../../../test/dictionary-db";
import type { ReaderSqlDb } from "./backend";
import { resolveFuriganaBatch } from "./furigana";

const wrap = (db: Database.Database): ReaderSqlDb => ({
  getAllAsync: async <T>(sql: string, params: unknown[] = []) =>
    db.prepare(sql).all(...params) as T[],
  getFirstAsync: async <T>(sql: string, params: unknown[] = []) =>
    (db.prepare(sql).get(...params) as T) ?? null,
});

/** Spellings, the usual one first, reading, tags and level. */
const WORDS: [string, string, string, number | null][] = [
  ["手", "て", "n", 4],
  ["共に", "ともに", "adv", 3],
  ["と共に", "とともに", "exp", null],
  ["嫌", "いや", "adj-na", 4],
  ["嫌に", "いやに", "adv", null],
  ["抜け出す 脱出す", "ぬけだす", "v5s", null],
  ["脱出", "だっしゅつ", "n,vs", 2],
];
/** Kanji, kana and kind, in the order of the dictionary. */
const NAMES: [string, string, string][] = [
  ["寄", "たかより", "surname"],
  ["寄", "より", "surname"],
  ["手", "た", "fem"],
  ["手", "て", "surname"],
];
const dict = new Database(":memory:");
const ext = new Database(":memory:");
afterAll(() => [dict, ext].forEach((db) => db.close()));
dict.exec(`
  CREATE TABLE entries (id INTEGER PRIMARY KEY, common INTEGER, jlpt_level INTEGER);
  CREATE TABLE kanji (id INTEGER PRIMARY KEY, entry_id INTEGER, text TEXT, common INTEGER, tags TEXT);
  CREATE TABLE kana (id INTEGER PRIMARY KEY, entry_id INTEGER, text TEXT, tags TEXT);
  CREATE TABLE senses (id INTEGER PRIMARY KEY, entry_id INTEGER, part_of_speech TEXT, misc TEXT);
  CREATE TABLE kanji_characters (literal TEXT, readings_on TEXT, readings_kun TEXT, nanori TEXT);
`);
WORDS.forEach(([spellings, kana, tags, level], id) => {
  dict.prepare("INSERT INTO entries VALUES (?, 1, ?)").run(id, level);
  spellings.split(" ").forEach((spelling, at) => {
    const common = at === 0 ? 1 : 0;
    dict.prepare("INSERT INTO kanji VALUES (NULL, ?, ?, ?, NULL)").run(id, spelling, common);
  });
  dict.prepare("INSERT INTO kana VALUES (NULL, ?, ?, NULL)").run(id, kana);
  const pos = JSON.stringify(tags.split(","));
  dict.prepare("INSERT INTO senses VALUES (NULL, ?, ?, NULL)").run(id, pos);
});
ext.exec(`
  CREATE TABLE names (id INTEGER PRIMARY KEY, kanji TEXT, kana TEXT, name_type TEXT, translation TEXT, name_freq INTEGER);
  CREATE INDEX names_kanji ON names (kanji);
  CREATE INDEX names_kana ON names (kana);
`);
for (const name of NAMES)
  ext.prepare("INSERT INTO names VALUES (NULL, ?, ?, ?, NULL, NULL)").run(...name);

/** More words than one query takes. */
const many = Array.from({ length: 600 }, (_, i) => String.fromCodePoint(0x5000 + i) + "町");

describe("a word and what else is on its page", () => {
  const options = { includeNames: true, includeCounters: false };
  const read = async (surface: string, ...others: string[]) =>
    (await resolveFuriganaBatch([...others, surface], wrap(dict), wrap(ext), options))[surface];

  it("reads a name by the order of the dictionary, though its kana stands before it", async () => {
    expect((await read("寄"))?.reading).toBe("たかより");
    expect((await read("寄", "より", ...many))?.reading).toBe("たかより");
  });

  it("is a surname or none", async () => {
    expect((await read("手"))?.isSurname).toBeUndefined();
    expect((await read("手", "て", ...many))?.isSurname).toBeUndefined();
  });

  it.each([
    ["と共に", 3, "共に"],
    ["嫌に", 4, "嫌"],
  ])("has the level of a part of it: %s is %s", async (surface, level, part) => {
    expect((await read(surface))?.wordJlpt).toBe(level);
    expect((await read(surface, part))?.wordJlpt).toBe(level);
  });

  it("is a verb that may be a noun with する, whether that noun is on the page or not", async () => {
    expect((await read("脱出す"))?.verbLikeNoun).toBe("脱出す");
    expect((await read("脱出す", "脱出"))?.verbLikeNoun).toBe("脱出す");
  });
});

describe.skipIf(!hasBothDbs)("the same with the dictionary", () => {
  it("is so for each word of a page", async () => {
    const [words, names] = [DICT_DB_PATH, EXT_DB_PATH].map(
      (path) => new Database(path, { readonly: true }),
    );
    const page =
      "寄 より 依 担 たん 施 し 廷 てい 河間 余里 手 外 走 と共に 共に 嫌に 嫌 あの子 子 あなた様 様 脱出す 脱出".split(
        " ",
      );
    const together = await resolveFuriganaBatch([...page, ...many], wrap(words), wrap(names));
    for (const word of page) {
      const alone = await resolveFuriganaBatch([word], wrap(words), wrap(names));
      expect(together[word], word).toEqual(alone[word]);
    }
    words.close();
    names.close();
  });
});
