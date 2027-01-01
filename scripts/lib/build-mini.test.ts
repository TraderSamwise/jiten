import Database from "better-sqlite3";
import * as fs from "fs";
import { tmpdir } from "os";
import * as path from "path";
import { expect, it, vi } from "vitest";
import { hasAllEntries } from "../../db/search";
import { buildMiniDb } from "./build-mini";

it("takes both levels of a kanji, and the words with a level, their places and their frequency, and is not taken for the full one", async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  const dir = fs.mkdtempSync(path.join(tmpdir(), "mini-"));
  const [full, mini] = ["full.db", "mini.db"].map((file) => path.join(dir, file));
  new Database(full)
    .exec(
      `CREATE TABLE entries (id INTEGER PRIMARY KEY, common, priority, jlpt_level);
       ALTER TABLE entries ADD COLUMN list_rank INTEGER;
       ALTER TABLE entries ADD COLUMN frequency INTEGER;
       CREATE TABLE kanji (id, entry_id, text, common, tags);
       CREATE TABLE kana (id, entry_id, text, romaji, common, tags);
       CREATE TABLE senses (id, entry_id, part_of_speech, glosses, field, misc, info);
       CREATE TABLE pitch_accents (id, entry_id, reading, pitch_number);
       CREATE TABLE kanji_characters
         (literal, stroke_count, unicode_codepoint, jlpt_level, jlpt_list_level);
       CREATE TABLE kanji_radicals (literal, radical);
       CREATE TABLE kanji_similarity (literal, similar, score, rank);
       CREATE TABLE dict_meta (key, value);
       INSERT INTO entries VALUES 
         (1, 1, 50, 5, 12, 510), (2, 0, 1, 5, 7, 620), (3, 0, 1, NULL, NULL, NULL);
       INSERT INTO kanji_characters VALUES ('椅', 12, 'U+6905', 5, 3);`,
    )
    .close();
  buildMiniDb(full, mini);
  const built = new Database(mini, { readonly: true });
  expect(
    built.prepare("SELECT literal, jlpt_level, jlpt_list_level FROM kanji_characters").all(),
  ).toEqual([{ literal: "椅", jlpt_level: 5, jlpt_list_level: 3 }]);
  expect(built.prepare("SELECT id, common, list_rank, frequency FROM entries").raw().all()).toEqual(
    [
      [1, 1, 12, 510],
      [2, 1, 7, 620],
    ],
  );
  const source = new Database(full, { readonly: true });
  const isFull = (db: Database.Database) =>
    hasAllEntries({ getFirstAsync: async (sql: string) => db.prepare(sql).get() } as never);
  expect([await isFull(built), await isFull(source)]).toEqual([false, true]);
  source.close();
  built.close();
  fs.rmSync(dir, { recursive: true });
  vi.restoreAllMocks();
});
