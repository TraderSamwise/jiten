import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DICT_DB_PATH, hasDictDb } from "../../../test/dictionary-db";
import { readWordLevels } from "../../lib/kanji-jlpt";
import step22 from "../022-jlpt-audit-update";
import migration from "../030-levels-of-the-list";

const CHINESE = 1424290;
const TROOPS = 1499430;
const LEFT_OUT = 2216120;

describe("the levels of the corrected list", () => {
  let db: Database.Database;
  const levels = (table: string) =>
    new Map(
      db.prepare(`SELECT * FROM ${table} WHERE jlpt_level IS NOT NULL`).raw().all() as [
        number | string,
        number,
      ][],
    );

  beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    db = new Database(":memory:");
    db.exec(`
      CREATE TABLE entries (id INTEGER PRIMARY KEY, jlpt_level INTEGER, common INTEGER);
      CREATE TABLE kanji (entry_id INTEGER, text TEXT, common INTEGER);
      CREATE TABLE kanji_characters
        (literal TEXT PRIMARY KEY, jlpt_level INTEGER, grade INTEGER, frequency_rank INTEGER);
    `);
  });
  afterEach(() => {
    db.close();
    vi.restoreAllMocks();
  });

  it("are given to the words, and by them to the kanji", async () => {
    db.exec(`
      INSERT INTO entries VALUES (${CHINESE}, 1, 1), (${TROOPS}, 5, 1), (${LEFT_OUT}, 5, 1);
      INSERT INTO kanji VALUES (${CHINESE}, '中国語', 1), (${TROOPS}, '部隊', 1);
      INSERT INTO kanji_characters VALUES ('国', 1, 2, 3), ('隊', 5, 4, 300);
    `);
    await migration.migrate(db);
    expect(levels("entries")).toEqual(
      new Map([
        [CHINESE, 5],
        [TROOPS, 2],
      ]),
    );
    expect(levels("kanji_characters")).toEqual(
      new Map([
        ["国", 5],
        ["隊", 2],
      ]),
    );
  });

  it.skipIf(!hasDictDb)(
    "are in the whole dictionary those of the list, as by step 22",
    async () => {
      db.exec(`ATTACH '${DICT_DB_PATH}' AS built;
      INSERT INTO entries SELECT id, 5, common FROM built.entries;
      INSERT INTO kanji SELECT entry_id, text, common FROM built.kanji;
      INSERT INTO kanji_characters
        SELECT literal, 5, grade, frequency_rank FROM built.kanji_characters;
      DETACH built;`);
      await migration.migrate(db);
      const words = levels("entries");
      const list = readWordLevels();
      // Not the two as a whole: to print how they differ would take minutes.
      const differ = (a: Map<unknown, number>, b: Map<unknown, number>) =>
        [...a].filter(([key, level]) => b.get(key) !== level);
      expect([differ(words, list), differ(list, words)]).toEqual([[], []]);
      const sizes = [5, 4, 3, 2, 1].map((n) => [...words.values()].filter((l) => l === n).length);
      expect(sizes).toEqual([757, 957, 4490, 6077, 10309]);
      const kanji = levels("kanji_characters");
      await step22.migrate(db);
      const by22 = [levels("entries"), levels("kanji_characters")];
      expect([by22[0].size, by22[1].size]).toEqual([words.size, kanji.size]);
      expect([differ(words, by22[0]), differ(kanji, by22[1])]).toEqual([[], []]);
    },
  );
});
