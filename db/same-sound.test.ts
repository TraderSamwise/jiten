import Database from "better-sqlite3";
import { afterAll, describe, expect, it } from "vitest";

import type { DictEntry } from "./types";
import { isSaidLike } from "./same-sound";

const word = (...kana: string[]) =>
  ({ kana: kana.map((text) => ({ text })) }) as unknown as DictEntry;

describe("a transcript of another word", () => {
  const db = new Database(":memory:");
  db.exec(`
    CREATE TABLE kanji (entry_id INTEGER, text TEXT);
    CREATE TABLE kana (entry_id INTEGER, text TEXT, common INTEGER);
    INSERT INTO kanji VALUES (1, '橋'), (2, '生'), (3, '生'), (4, '三日'), (5, '章'), (6, '猫'), (7, 'Ｘ線');
    INSERT INTO kana VALUES (1, 'はし', 1), (2, 'なま', 1), (3, 'き', 0), (4, 'みっか', 1), (5, 'しょう', 1),
      (6, 'ねこ', 1), (7, 'エックスせん', 1);`);
  afterAll(() => db.close());
  const dictionary = {
    getAllAsync: async (sql: string, params: unknown[]) => db.prepare(sql).all(...params),
  } as unknown as Parameters<typeof isSaidLike>[0];

  it.each([
    ["橋", word("はし"), true],
    ["橋。", word("ハシ"), true],
    ["橋", word("はじ", "はし"), true],
    ["3日", word("みっか"), true],
    ["章", word("ショー"), true],
    ["X線", word("エックスせん"), true],
    ["猫", word("いぬ"), false],
    ["生", word("き"), false], // which is a rare reading of it
    ["橋が", word("はし"), false], // which is no word
    ["", word("はし"), false],
  ])("%s", async (heard, entry, isSame) => {
    expect(await isSaidLike(dictionary, heard, entry)).toBe(isSame);
  });
});
