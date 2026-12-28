import Database from "better-sqlite3";
import type { SQLiteDatabase } from "expo-sqlite";
import { afterEach, beforeEach, expect, test } from "vitest";

import { searchCounters } from "./counter-search";

let raw: Database.Database;
let db: SQLiteDatabase;

type Counter = [id: number, kanji: string, reading: string, gloss: string, three: string];

const COUNTERS: Counter[] = [
  [1, "本立て", "ほんだて", "counter for films in one show", "さんぼんだて"],
  [2, "本", "ほん", "counter for long things", "さんぼん"],
  [3, "頁", "ページ", "counter for pages", "さんページ"],
  [4, "度", "たび", "time", "みたび"],
  [5, "度", "ど", "counter for occurrences", "さんど"],
  [6, "疋", "ひき", "unit of 100 mon", "さんびき"],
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
  db = {
    getAllAsync: async (sql: string, params: unknown[]) => raw.prepare(sql).all(...params),
  } as unknown as SQLiteDatabase;
});

afterEach(() => raw.close());

const search = async (query: string) =>
  (await searchCounters(db, query)).map((counter) => counter.counterId);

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
])("%s lists the whole counter first", async (query, ids) => {
  expect(await search(query)).toEqual(ids);
});
