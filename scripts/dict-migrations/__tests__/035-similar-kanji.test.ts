import Database from "better-sqlite3";
import { expect, it } from "vitest";
import migration from "../035-similar-kanji";

it("leaves only kanji among the similar kanji, in their order", async () => {
  const db = new Database(":memory:");
  db.exec(`CREATE TABLE kanji_similarity (literal TEXT, similar TEXT, score REAL, rank INTEGER);
    INSERT INTO kanji_similarity VALUES
      ('々', '宛', 0.53, 1), ('々', '⺍', 0.47, 2), ('ロ', '口', 0.82, 1), ('!', 'i', 0.9, 1),
      ('口', 'ロ', 0.82, 1), ('口', '囗', 0.8, 2), ('口', '回', 0.7, 3), ('𠮟', '叱', 0.9, 1)`);
  await migration.migrate(db);
  expect(db.prepare("SELECT literal, similar FROM kanji_similarity").raw().all()).toEqual([
    ["口", "囗"],
    ["口", "回"],
    ["𠮟", "叱"],
  ]);
  db.close();
});
