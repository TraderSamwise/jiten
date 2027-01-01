import Database from "better-sqlite3";
import { expect, it } from "vitest";
import { makeFinder } from "./build-word-counts";

it("finds the entry that a word of the index is", () => {
  const db = new Database(":memory:");
  db.exec(`CREATE TABLE kanji (id INTEGER PRIMARY KEY, entry_id INTEGER, text TEXT);
    CREATE TABLE kana (id INTEGER PRIMARY KEY, entry_id INTEGER, text TEXT);
    INSERT INTO kanji (entry_id, text) VALUES (1, '市場'), (2, '市場'), (3, '葉'), (6, '箸'), (7, '橋');
    INSERT INTO kana (entry_id, text) VALUES
      (1, 'しじょう'), (2, 'いちば'), (3, 'は'), (4, 'は'), (6, 'はし'), (7, 'はし'), (8, 'コップ'), (9, 'はし');`);
  const find = makeFinder(db, [
    { id: 1, level: 3, frequencyRank: 10 },
    { id: 2, level: 4, frequencyRank: 20 },
    { id: 3, level: 5, frequencyRank: 30 },
    { id: 4, level: 5, frequencyRank: 1 },
    { id: 6, level: 4, frequencyRank: 90 },
    { id: 7, level: 4, frequencyRank: 80 },
  ]);
  expect(find({ word: "市場", reading: "しじょう" })).toBe(1);
  // The easiest, if nothing says which.
  expect(find({ word: "市場" })).toBe(2);
  // In kana rather the word that has no kanji, and of two alike the more frequent.
  expect(find({ word: "は" })).toBe(4);
  // But not one that is not in the list.
  expect(find({ word: "はし" })).toBe(7);
  expect(find({ word: "は", reading: "#3" })).toBe(3);
  expect(find({ word: "コップ" })).toBe(8);
  expect(find({ word: "にコップ" })).toBe(8);
  expect(find({ word: "ない" })).toBeUndefined();
  expect(find({ word: "に" })).toBeUndefined();
  db.close();
});
