import Database from "better-sqlite3";
import { afterAll, describe, expect, it } from "vitest";

import { DICT_DB_PATH, hasDictDb } from "../../../test/dictionary-db";
import type { ReaderSqlDb } from "./backend";
import { resolveFuriganaBatch } from "./furigana";

const wrap = (db: Database.Database): ReaderSqlDb => ({
  getAllAsync: async <T>(sql: string, params: unknown[] = []) =>
    db.prepare(sql).all(...params) as T[],
  getFirstAsync: async <T>(sql: string, params: unknown[] = []) =>
    (db.prepare(sql).get(...params) as T) ?? null,
});

/** Spellings, reading and tags of common words, in the order of the dictionary. */
const WORDS: [string, string, string][] = [
  ["向こう 向う", "むこう", "n"],
  ["向かう 向う", "むかう", "v5u"],
  ["居る", "いる", "v1"],
  ["居る", "おる", "v5r"],
  ["勝る", "まさる", "v5r"],
  ["勝つ", "かつ", "v5t"],
  ["話", "はなし", "n"],
  ["話す", "はなす", "v5s"],
  ["仲良く", "なかよく", "adv"],
  ["仲良い", "なかいい", "adj-i"],
  ["野球", "やきゅう", "n"],
  ["胡座", "あぐら", "n"],
  ["胡座", "こざ", "n,vs"],
  ["来る", "くる", "vk"],
  ["来る", "きたる", "v5r"],
];
const small = new Database(":memory:");
afterAll(() => void small.close());
small.exec(`
  CREATE TABLE entries (id INTEGER PRIMARY KEY, common INTEGER, jlpt_level INTEGER);
  CREATE TABLE kanji (id INTEGER PRIMARY KEY, entry_id INTEGER, text TEXT, common INTEGER, tags TEXT);
  CREATE TABLE kana (id INTEGER PRIMARY KEY, entry_id INTEGER, text TEXT, tags TEXT);
  CREATE TABLE senses (id INTEGER PRIMARY KEY, entry_id INTEGER, part_of_speech TEXT, misc TEXT);
  CREATE TABLE kanji_characters (literal TEXT, readings_on TEXT, readings_kun TEXT, nanori TEXT);
`);
WORDS.forEach(([spellings, kana, tags], id) => {
  small.prepare("INSERT INTO entries VALUES (?, 1, 4)").run(id);
  for (const spelling of spellings.split(" ")) {
    small.prepare("INSERT INTO kanji VALUES (NULL, ?, ?, 1, NULL)").run(id, spelling);
  }
  small.prepare("INSERT INTO kana VALUES (NULL, ?, ?, NULL)").run(id, kana);
  small
    .prepare("INSERT INTO senses VALUES (NULL, ?, ?, NULL)")
    .run(id, JSON.stringify(tags.split(",")));
});

describe("the furigana of a form is of a word that has it", () => {
  it.each([
    ["向う", "むこ"],
    ["向って", "むか"],
    ["居ります", "お"],
    ["居ます", "い"],
    ["勝てない", "か"],
    ["話している", "はな"],
    ["仲良くしよう", "なかよ"],
    ["野球して", "やきゅう"],
    ["胡座する", "あぐら"],
    ["来れてない", "こ"],
    ["来って", "きた"],
  ])("%s is %s", async (surface, reading) => {
    const furigana = await resolveFuriganaBatch([surface], wrap(small));
    expect(furigana[surface]?.reading).toBe(reading);
  });
});

describe.skipIf(!hasDictDb)("the same with the dictionary", () => {
  it.each([
    ["向った", "むか"],
    ["居った", "お"],
    ["好かれる", "す"],
    ["理解させる", "りかい"],
    ["祝して", "しゅく"],
    ["暮している", "くら"],
    ["止まなければ", "や"],
    ["切なかった", "せつ"],
    ["細かった", "ほそ"],
    ["相対して", "あいたい"],
    ["極まってる", "き"],
  ])("%s is %s", async (surface, reading) => {
    const dict = new Database(DICT_DB_PATH, { readonly: true });
    const furigana = await resolveFuriganaBatch([surface], wrap(dict));
    dict.close();
    expect(furigana[surface]?.reading).toBe(reading);
  });
});
