import Database from "better-sqlite3";
import { afterAll, describe, expect, it } from "vitest";

import { resolveFuriganaBatch } from "./furigana";

/** Spelling, reading, tags, level, in the order of the dictionary. All are common words. */
const WORDS: [string, string, string, number | null][] = [
  ["下手", "したて", "n", 2],
  ["下手", "へた", "adj-na,n", 5],
  ["心中", "しんじゅう", "n,vs", 1],
  ["心中", "しんちゅう", "n", 3],
  ["一行", "いちぎょう", "n", 2],
  ["一行", "いっこう", "n", 3],
  ["通り", "とおり", "n", 3],
  ["通り", "どおり", "n-suf", 4],
  ["向う", "むこう", "n", 1],
  ["向う", "むかう", "v5u", 5],
  ["向う", "むこ", "n", 3],
  ["空う", "からう", "v5u", 1],
  ["空う", "そら", "n", 5],
  ["人前", "にんまえ", "n", null],
  ["人前", "ひとまえ", "n", null],
];

const db = new Database(":memory:");
afterAll(() => void db.close());
db.exec(`
  CREATE TABLE entries (id INTEGER PRIMARY KEY, common INTEGER, jlpt_level INTEGER);
  CREATE TABLE kanji (id INTEGER PRIMARY KEY, entry_id INTEGER, text TEXT, common INTEGER, tags TEXT);
  CREATE TABLE kana (id INTEGER PRIMARY KEY, entry_id INTEGER, text TEXT, tags TEXT);
  CREATE TABLE senses (id INTEGER PRIMARY KEY, entry_id INTEGER, part_of_speech TEXT, misc TEXT);
  CREATE TABLE kanji_characters (literal TEXT, readings_on TEXT, readings_kun TEXT, nanori TEXT);
`);
WORDS.forEach(([kanji, kana, tags, level], i) => {
  db.prepare("INSERT INTO entries VALUES (?, 1, ?)").run(i, level);
  db.prepare("INSERT INTO kanji VALUES (NULL, ?, ?, 1, NULL)").run(i, kanji);
  db.prepare("INSERT INTO kana VALUES (NULL, ?, ?, NULL)").run(i, kana);
  db.prepare("INSERT INTO senses VALUES (NULL, ?, ?, NULL)").run(
    i,
    JSON.stringify(tags.split(",")),
  );
});
const dict = {
  getAllAsync: async <T>(sql: string, params: unknown[] = []) =>
    db.prepare(sql).all(...params) as T[],
  getFirstAsync: async <T>(sql: string, params: unknown[] = []) =>
    (db.prepare(sql).get(...params) as T) ?? null,
};

describe("the furigana of a noun with two readings", () => {
  it.each([
    ["is the usual word", "下手", "へた"],
    ["is a word before an affix", "通り", "とお"],
    ["is the usual word also where the other takes する", "心中", "しんちゅう"],
    ["stays the first with する", "心中する", "しんじゅう"],
    ["is the usual word before で and a word in き, 下手できらい", "下手でき", "へた"],
    ["stays the first with できる", "心中できない", "しんじゅう"],
    ["is the usual word for a number in kanji", "一行", "いっこう"],
    ["stays the first for a number in digits", "1行", "いちぎょう"],
    ["passes over a verb between two nouns", "向う", "むこ"],
    ["does not take the place of a verb", "空う", "から"],
    ["stays the first without levels", "人前", "にんまえ"],
  ])("%s: %s %s", async (_, surface, reading) => {
    const furigana = await resolveFuriganaBatch([surface], dict, null);
    expect(furigana[surface]?.reading).toBe(reading);
  });

  it("shows the level of the word it reads", async () => {
    const furigana = await resolveFuriganaBatch(["下手", "心中する"], dict, null);
    expect([furigana["下手"].wordJlpt, furigana["心中する"].wordJlpt]).toEqual([5, 1]);
  });
});
