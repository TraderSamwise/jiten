import Database from "better-sqlite3";
import { afterAll, describe, expect, it } from "vitest";

import { resolveFuriganaBatch } from "./furigana";
import { selectionLookup, smartLookupWithOffset } from "./lookup";
import type { LookupResult } from "./types";

/**
 * Spellings, reading, tags and level, in the order of the dictionary. A star marks a common
 * spelling, and a word without a level is not common.
 */
const WORDS: [string, string, string, number | null][] = [
  ["元* 本*", "もと", "n", 3],
  ["本*", "ほん", "n", 5],
  ["僕", "しもべ", "n", null],
  ["僕*", "ぼく", "pn", 4],
  ["字*", "あざ", "n,suf", 1],
  ["字*", "じ", "n", 4],
  ["心*", "しん", "n", 3],
  ["心*", "こころ", "n", 4],
  ["金*", "きん", "n", 3],
  ["金*", "かね", "n", 3],
  ["共*", "ども", "suf", 4],
  ["共*", "とも", "n", 2],
  ["目* 眼*", "め", "n", 5],
  ["眼*", "まなこ", "n", 2],
  ["街*", "がい", "n-suf", 2],
  ["町* 街", "まち", "n", 5],
  ["毎*", "ごと", "n,n-suf,adv", 3],
  ["毎*", "まい", "pref", 4],
  ["各*", "かく", "pref", 4],
  ["各々* 各", "おのおの", "n", 2],
  ["歳*", "さい", "ctr", 3],
  ["年* 歳", "とし", "n", 5],
  ["氏", "うじ", "n", null],
  ["氏*", "し", "suf", 3],
  ["的*", "てき", "suf,adj-na", 3],
  ["的", "まと", "n", null],
  ["四* 肆", "し", "num", 5],
  ["肆", "ほしいまま", "adj-na", null],
];
const KUN: Record<string, string[]> = {
  本: ["もと"],
  僕: ["しもべ"],
  字: ["あざ", "あざな"],
  心: ["こころ", "-ごころ"],
  金: ["かね", "かな-"],
  共: ["とも", "ども"],
  眼: ["まなこ", "め"],
  街: ["まち"],
  毎: ["ごと", "-ごと.に"],
  各: ["おのおの"],
  歳: ["とし", "とせ"],
  氏: ["うじ", "-うじ"],
  的: ["まと"],
  肆: ["ほしいまま"],
};

const db = new Database(":memory:");
afterAll(() => void db.close());
db.exec(`
  CREATE TABLE entries (id INTEGER PRIMARY KEY, common INTEGER, jlpt_level INTEGER);
  CREATE TABLE kanji (id INTEGER PRIMARY KEY, entry_id INTEGER, text TEXT, common INTEGER, tags TEXT);
  CREATE TABLE kana (id INTEGER PRIMARY KEY, entry_id INTEGER, text TEXT, romaji TEXT, common INTEGER, tags TEXT);
  CREATE TABLE senses (id INTEGER PRIMARY KEY, entry_id INTEGER, part_of_speech TEXT, glosses TEXT, field TEXT, misc TEXT, info TEXT);
  CREATE TABLE pitch_accents (entry_id INTEGER, reading TEXT, pitch_number INTEGER);
  CREATE TABLE kanji_characters (literal TEXT, readings_on TEXT, readings_kun TEXT, nanori TEXT);
`);
WORDS.forEach(([spellings, kana, tags, level], id) => {
  db.prepare("INSERT INTO entries VALUES (?, ?, ?)").run(id, Number(level !== null), level);
  for (const spelling of spellings.split(" ")) {
    db.prepare("INSERT INTO kanji VALUES (NULL, ?, ?, ?, NULL)").run(
      id,
      spelling.replace("*", ""),
      Number(spelling.endsWith("*")),
    );
  }
  db.prepare("INSERT INTO kana VALUES (NULL, ?, ?, '', 1, NULL)").run(id, kana);
  db.prepare("INSERT INTO senses VALUES (NULL, ?, ?, '[]', NULL, NULL, NULL)").run(
    id,
    JSON.stringify(tags.split(",")),
  );
});
for (const [literal, kun] of Object.entries(KUN)) {
  db.prepare("INSERT INTO kanji_characters VALUES (?, '[]', ?, '[]')").run(
    literal,
    JSON.stringify(kun),
  );
}
const dict = {
  getAllAsync: async <T>(sql: string, params: unknown[] = []) =>
    db.prepare(sql).all(...params) as T[],
  getFirstAsync: async <T>(sql: string, params: unknown[] = []) =>
    (db.prepare(sql).get(...params) as T) ?? null,
};
const furigana = async (kanji: string) =>
  (await resolveFuriganaBatch([kanji], dict, null))[kanji]?.reading;
const readings = ([result]: LookupResult[]) => result?.entries.map(({ kana }) => kana[0].text);
const tap = async (before: string, kanji: string, after: string) =>
  readings(await smartLookupWithOffset(before + kanji + after, before.length, dict));

describe("a kanji with no other kanji beside it", () => {
  it.each([
    ["is the word that it is the headword of", "本", "ほん"],
    ["is a common word before a rare one read kun", "僕", "ぼく"],
    ["is read on where that word is the easier", "字", "じ"],
    ["is read kun where that word is the easier", "心", "こころ"],
    ["is the usual of two words read kun", "眼", "め"],
    ["is a prefix where no word read kun is spelled so", "各", "かく"],
  ])("%s: %s %s", async (_, kanji, reading) => {
    expect(await furigana(kanji)).toBe(reading);
    for (const after of ["が", "。", ""]) {
      expect((await tap("その", kanji, after))?.[0]).toBe(reading);
    }
    expect((await tap("", kanji, "が"))?.[0]).toBe(reading);
    const dragged: LookupResult[] = [];
    await selectionLookup(kanji, dict, (result) => dragged.push(result), { suffix: "が" });
    expect(readings(dragged)?.[0]).toBe(reading);
  });

  it("is no suffix, and no prefix before a word read kun", async () => {
    for (const [kanji, reading] of [
      ["街", "まち"],
      ["毎", "ごと"],
    ]) {
      expect(await furigana(kanji)).toBe(reading);
      expect((await tap("その", kanji, "。"))?.[0]).toBe(reading);
    }
  });

  it("is read kun where the two are equal, and before a stop a tap keeps their order", async () => {
    expect(await furigana("金")).toBe("かね");
    expect((await tap("その", "金", "が"))?.[0]).toBe("かね");
    expect((await tap("その", "金", "。"))?.[0]).toBe("きん");
  });

  it("stays a suffix on a tap where its noun is in front of it", async () => {
    expect((await tap("バカ", "共", "が"))?.[0]).toBe("ども");
    expect((await tap("それと", "共", "に"))?.[0]).toBe("とも");
  });

  it("keeps the other words of a tap in their order", async () => {
    expect(await tap("その", "本", "が")).toEqual(["ほん", "もと"]);
  });

  it("is a counter on a tap only behind a number", async () => {
    expect(await furigana("歳")).toBe("さい");
    expect((await tap("もう７", "歳", "だ"))?.[0]).toBe("さい");
    expect((await tap("もういい", "歳", "だ"))?.[0]).toBe("とし");
  });

  it("is a suffix on a tap only behind a noun", async () => {
    expect((await tap("ブラウン", "氏", "は"))?.[0]).toBe("し");
    expect((await tap("その", "氏", "は"))?.[0]).toBe("うじ");
    expect((await tap("この", "的", "を"))?.[0]).toBe("まと");
  });

  it("is on a tap a rare word before a common one that is mostly spelled otherwise", async () => {
    expect((await tap("その", "肆", "に"))?.[0]).toBe("ほしいまま");
  });

  it("is the same word before another kanji, if the dictionary has no compound of the two", async () => {
    expect((await tap("その", "心", "決めた"))?.[0]).toBe("こころ");
  });
});
