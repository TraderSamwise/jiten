import Database from "better-sqlite3";
import { afterAll, describe, expect, it } from "vitest";

import { DICT_DB_PATH, hasDictDb } from "@/test/dictionary-db";
import { readTwinReadings } from "./same-meaning";

const adapt = (db: Database.Database) =>
  ({
    getAllAsync: async (sql: string, params: unknown[] = []) => db.prepare(sql).all(...params),
  }) as unknown as Parameters<typeof readTwinReadings>[0];

describe("the words of a list with the same meaning", () => {
  const db = new Database(":memory:");
  db.exec(`
    CREATE TABLE entries (id INTEGER PRIMARY KEY, common INTEGER, jlpt_level INTEGER);
    CREATE TABLE kanji (entry_id INTEGER, text TEXT, common INTEGER, tags TEXT);
    CREATE TABLE kana (entry_id INTEGER, text TEXT, romaji TEXT, common INTEGER, tags TEXT);
    CREATE TABLE senses (id INTEGER PRIMARY KEY, entry_id INTEGER, part_of_speech TEXT,
      glosses TEXT, field TEXT, misc TEXT, info TEXT);
    CREATE TABLE pitch_accents (entry_id INTEGER, reading TEXT, pitch_number INTEGER);`);
  afterAll(() => db.close());
  const add = (id: number, kana: string[], ...meanings: string[]) => {
    db.prepare("INSERT INTO entries VALUES (?, 1, 5)").run(id);
    for (const text of kana)
      db.prepare("INSERT INTO kana (entry_id, text, common) VALUES (?, ?, 1)").run(id, text);
    for (const text of meanings)
      db.prepare("INSERT INTO senses (entry_id, glosses) VALUES (?, ?)").run(
        id,
        JSON.stringify([{ lang: "eng", text }]),
      );
  };
  add(1, ["どなた"], "who");
  add(2, ["だれ", "たれ"], "who");
  db.exec("INSERT INTO kanji (entry_id, text, common) VALUES (2, '誰', 1)");
  add(3, ["プレゼント"], "present", "gift");
  add(4, ["おくりもの"], "present", "gift");
  add(5, ["いま"], "present");
  add(6, ["ぎふと"], "gift", "present");

  it("have the readings and the kanji of each other, by all their meanings in their order", async () => {
    expect(await readTwinReadings(adapt(db), [1, 2, 3, 4, 5, 6])).toEqual(
      new Map([
        [1, ["だれ", "たれ", "誰"]],
        [2, ["どなた"]],
        [3, ["おくりもの"]],
        [4, ["プレゼント"]],
      ]),
    );
  });

  it("are looked for in the list alone", async () => {
    expect(await readTwinReadings(adapt(db), [1, 3, 5])).toEqual(new Map());
    expect(await readTwinReadings(adapt(db), [])).toEqual(new Map());
  });
});

it.skipIf(!hasDictDb)("the largest list has its twins from the dictionary", async () => {
  const db = new Database(DICT_DB_PATH, { readonly: true });
  const ids = db.prepare("SELECT id FROM entries WHERE jlpt_level = 1").pluck().all() as number[];
  const twins = await readTwinReadings(adapt(db), ids);
  db.close();
  expect(ids.length).toBeGreaterThan(10_000);
  expect(twins.size).toBeGreaterThan(200);
  expect([...twins.values()].every((readings) => readings.length > 0)).toBe(true);
});
