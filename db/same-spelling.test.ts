import Database from "better-sqlite3";
import { afterAll, describe, expect, it } from "vitest";

import { DICT_DB_PATH, hasDictDb } from "@/test/dictionary-db";
import { readOtherReadings } from "./same-spelling";
import { getEntries } from "./search";

const adapt = (db: Database.Database) =>
  ({
    getAllAsync: async (sql: string, params: unknown[] = []) => db.prepare(sql).all(...params),
  }) as unknown as Parameters<typeof readOtherReadings>[0];

describe("how other words with the same spelling are read", () => {
  const db = new Database(":memory:");
  db.exec(`
    CREATE TABLE entries (id INTEGER PRIMARY KEY, common INTEGER, jlpt_level INTEGER);
    CREATE TABLE kanji (entry_id INTEGER, text TEXT, common INTEGER, tags TEXT);
    CREATE TABLE kana (entry_id INTEGER, text TEXT, romaji TEXT, common INTEGER, tags TEXT);
    CREATE TABLE senses (id INTEGER PRIMARY KEY, entry_id INTEGER, part_of_speech TEXT,
      glosses TEXT, field TEXT, misc TEXT, info TEXT);
    CREATE TABLE pitch_accents (entry_id INTEGER, reading TEXT, pitch_number INTEGER);`);
  afterAll(() => db.close());
  type Form = [text: string, common?: number, tag?: string];
  const add = (id: number, common: number, kanji: Form[], kana: Form[], misc?: string) => {
    db.prepare("INSERT INTO entries VALUES (?, ?, 5)").run(id, common);
    for (const [table, forms] of Object.entries({ kanji, kana }))
      for (const [text, isCommon = 1, tag] of forms)
        db.prepare(`INSERT INTO ${table} (entry_id, text, common, tags) VALUES (?, ?, ?, ?)`).run(
          id,
          text,
          isCommon,
          tag ? JSON.stringify([tag]) : null,
        );
    db.prepare("INSERT INTO senses (entry_id, glosses, misc) VALUES (?, '[]', ?)").run(
      id,
      misc ?? null,
    );
  };
  add(1, 1, [["人気"]], [["にんき"], ["ジンキ"]]);
  add(
    2,
    0,
    [["人気", 0]],
    [
      ["ひとけ", 0],
      ["じんき", 0],
      ["ひとげ", 0, "ok"],
    ],
  );
  add(7, 1, [["人事"]], [["じんじ"]]);
  add(8, 1, [["人事"], ["他人事"]], [["ひとごと"], ["たにんごと", 0]]);
  add(3, 1, [["市場"]], [["いちば"]]);
  add(4, 1, [["市場"]], [["しじょう"], ["いちば"], ["しば", 0]]);
  add(5, 1, [["為る"]], [["する"]], "uk");
  add(6, 1, [["為る"], ["市場", 1, "oK"]], [["なる"]]);

  const read = async (ids: number[], listIds = ids) =>
    Object.fromEntries(
      await readOtherReadings(adapt(db), await getEntries(adapt(db), ids), listIds),
    );

  it("has those of common words, in the list or not", async () => {
    expect(await read([3])).toEqual({ 3: ["しじょう"] });
    expect(await read([4])).toEqual({ 4: [] });
  });

  it("has those of a rare word only in its list, and none that is the word's own", async () => {
    expect(await read([1])).toEqual({ 1: [] });
    expect(await read([1, 2])).toEqual({ 1: ["ひとけ"], 2: ["にんき"] });
    expect(await read([1], [1, 2])).toEqual({ 1: ["ひとけ"] });
  });

  it("leaves out a rare reading, which may be that of another spelling", async () => {
    expect((await read([7, 8]))[7]).toEqual(["ひとごと"]);
  });

  it("has none for a word that is shown in kana, nor by a spelling of old", async () => {
    expect(await read([5])).toEqual({ 5: [] });
    expect((await read([3]))[3]).not.toContain("なる");
  });
});

it.skipIf(!hasDictDb)("the words of a level have them from the dictionary", async () => {
  const db = new Database(DICT_DB_PATH, { readonly: true });
  const ids = db.prepare("SELECT id FROM entries WHERE jlpt_level = 5").pluck().all() as number[];
  const entries = await getEntries(adapt(db), ids);
  const others = await readOtherReadings(adapt(db), entries, ids);
  db.close();
  const of = (spelling: string, kana: string) =>
    others.get(
      entries.find((e) => e.kanji[0]?.text === spelling && e.kana.some((k) => k.text === kana))!.id,
    );
  expect(of("風", "かぜ")).toContain("ふう");
  expect(of("下手", "へた")).toContain("したて");
  expect(of("山", "やま")).toEqual([]);
  expect([...others.values()].filter((readings) => readings.length > 0).length).toBeGreaterThan(20);
});
