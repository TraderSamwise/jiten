import Database from "better-sqlite3";
import type { SQLiteDatabase } from "expo-sqlite";
import { afterEach, beforeEach, expect, test } from "vitest";

import { searchCounters } from "./counter-search";

let raw: Database.Database;
let db: SQLiteDatabase;
let dictDb: SQLiteDatabase | null;

type Counter = [id: number, kanji: string, reading: string, gloss: string, three: string];

const COUNTERS: Counter[] = [
  [1, "本立て", "ほんだて", "counter for films in one show", "さんぼんだて"],
  [2, "本", "ほん", "counter for long things", "さんぼん"],
  [3, "頁", "ページ", "counter for pages", "さんページ"],
  [4, "度", "たび", "time", "みたび"],
  [5, "度", "ど", "counter for occurrences", "さんど"],
  [6, "疋", "ひき", "unit of 100 mon", "さんびき"],
  [7, "頭", "とう", "counter for large animals (e.g. head of cattle)", "さんとう"],
  [8, "版", "はん", "counter for editions of a publication", "さんぱん"],
  [9, "匹", "ひき", "counter for small animals", "さんびき"],
  [10, "隻", "せき", "counter for ships", "さんせき"],
  [11, "艘", "そう", "counter for small boats", "さんそう"],
  [12, "時", "じ", "hour; o'clock", "さんじ"],
  [13, "里", "り", "longer distance", "さんり"],
];

beforeEach(() => {
  raw = new Database(":memory:");
  raw.exec(`CREATE TABLE counter_readings (
    counter_id INTEGER NOT NULL, counter_kanji TEXT NOT NULL, counter_reading TEXT NOT NULL,
    counter_gloss TEXT, number TEXT NOT NULL, number_kanji TEXT NOT NULL,
    combined_kanji TEXT NOT NULL, reading TEXT NOT NULL)`);
  const insert = raw.prepare("INSERT INTO counter_readings VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
  for (const [id, kanji, reading, gloss, three] of COUNTERS) {
    insert.run(id, kanji, reading, gloss, "3", "三", `三${kanji}`, three);
  }
  raw.exec(`
    CREATE TABLE entries (id INTEGER PRIMARY KEY, frequency INTEGER);
    CREATE TABLE senses (id INTEGER PRIMARY KEY, entry_id INTEGER, glosses TEXT);
    CREATE TABLE noun_counters (entry_id INTEGER, counter_id INTEGER, place INTEGER);
    INSERT INTO entries VALUES (1, 50), (2, 40), (3, 30), (4, 20);
    INSERT INTO senses VALUES
      (1, 1, '[{"text":"cat (esp. the domestic cat, Felis catus)"},{"text":"feline"}]'),
      (2, 1, '[{"text":"wheelbarrow"}]'),
      (3, 2, '[{"text":"ship"},{"text":"boat"}]'),
      (4, 3, '[{"text":"catfish"}]'),
      (5, 4, '[{"text":"dog (Canis (lupus) familiaris)"}]');
    INSERT INTO noun_counters VALUES (1, 9, 1), (2, 11, 2), (2, 10, 1), (3, 2, 1), (4, 9, 1);`);
  db = {
    getAllAsync: async (sql: string, params: unknown[]) => raw.prepare(sql).all(...params),
  } as unknown as SQLiteDatabase;
  dictDb = db;
});

afterEach(() => raw.close());

const search = async (query: string) =>
  (await searchCounters(db, dictDb, query)).map((counter) => counter.counterId);

test.each([
  ["本", [2, 1]],
  ["ほん", [2, 1]],
  ["hon", [2, 1]],
  ["三本", [2, 1]],
  ["3本", [2, 1]],
  ["３本", [2, 1]],
  ["3 本", [2, 1]],
  ["100 mon", [6]],
  ["さんぼん", [2, 1]],
  ["ど", [5]],
  ["ページ", [3]],
  ["ぺーじ", [3]],
  ["さんページ", [3]],
  ["%", []],
  ["cat", [9, 7]], // by 猫, and then by the beginning of "cattle", but not by "publication"
  ["Cats", [9]],
  ["feline", [9]],
  ["dog", [9]],
  ["wheelbarrow", []], // not what 猫 means first of all
  ["boat", [10, 11]], // the usual one of 船 first, though only the other is described so
  ["o'clock", [12]],
  ["(e.g.", [7]],
  ["film", [1]],
  ["pub", [8]],
  ["long", [2, 13]], // the word before what only begins so
])("%s lists the whole counter first", async (query, ids) => {
  expect(await search(query)).toEqual(ids);
});

test.each([null, "a dictionary before version 33"])(
  "goes by the descriptions with %s",
  async (old) => {
    if (old) raw.exec("DROP TABLE noun_counters");
    else dictDb = null;
    expect(await search("cat")).toEqual([7]);
    expect(await search("boat")).toEqual([11]);
  },
);
