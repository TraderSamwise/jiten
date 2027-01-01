import Database from "better-sqlite3";
import * as fs from "fs";
import { tmpdir } from "os";
import * as path from "path";
import { expect, it, vi } from "vitest";
import { buildMiniDb } from "./build-mini";

it("takes both levels of a kanji and the frequency of a word into the small dictionary", () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  const dir = fs.mkdtempSync(path.join(tmpdir(), "mini-"));
  const [full, mini] = ["full.db", "mini.db"].map((file) => path.join(dir, file));
  new Database(full)
    .exec(
      `CREATE TABLE entries (id, common, priority, jlpt_level, frequency INTEGER);
       INSERT INTO entries VALUES
         (1212250, 1, 60, 3, 427), (1, 0, 60, NULL, NULL), (1329015, 0, 60, 5, 420);
       CREATE TABLE kanji (id, entry_id, text, common, tags);
       CREATE TABLE kana (id, entry_id, text, romaji, common, tags);
       CREATE TABLE senses (id, entry_id, part_of_speech, glosses, field, misc, info);
       CREATE TABLE pitch_accents (id, entry_id, reading, pitch_number);
       CREATE TABLE kanji_characters
         (literal, stroke_count, unicode_codepoint, jlpt_level, jlpt_list_level);
       CREATE TABLE kanji_radicals (literal, radical);
       CREATE TABLE kanji_similarity (literal, similar, score, rank);
       CREATE TABLE dict_meta (key, value);
       INSERT INTO kanji_characters VALUES ('椅', 12, 'U+6905', 5, 3);`,
    )
    .close();
  buildMiniDb(full, mini);
  const built = new Database(mini, { readonly: true });
  expect(
    built.prepare("SELECT literal, jlpt_level, jlpt_list_level FROM kanji_characters").all(),
  ).toEqual([{ literal: "椅", jlpt_level: 5, jlpt_list_level: 3 }]);
  expect(built.prepare("SELECT * FROM entries").all()).toEqual([
    { id: 1212250, common: 1, priority: 60, jlpt_level: 3, frequency: 427 },
    // お酒 is not marked as common and has a level.
    { id: 1329015, common: 0, priority: 60, jlpt_level: 5, frequency: 420 },
  ]);
  built.close();
  fs.rmSync(dir, { recursive: true });
  vi.restoreAllMocks();
});
