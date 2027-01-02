/** The list of the words on a page, cut as the marks are and read as the furigana. */
import Database from "better-sqlite3";
import { afterAll, describe, expect, it } from "vitest";
import { isJapaneseTextAt } from "@tradersamwise/jiten-reader-core";
import { DICT_DB_PATH, EXT_DB_PATH, hasBothDbs } from "../../../test/dictionary-db";
import type { ReaderSqlDb } from "./backend";
import { wordsOnPage, type RunOnPage } from "./page-words";

const asked = (db: Database.Database): ReaderSqlDb => ({
  getAllAsync: async <T>(sql: string, params: unknown[] = []) => {
    return db.prepare(sql).all(...params) as T[];
  },
  getFirstAsync: async <T>(sql: string, params: unknown[] = []) =>
    (db.prepare(sql).get(...params) as T) ?? null,
});

const small = new Database(":memory:");
small.exec(`
  CREATE TABLE entries (id INTEGER PRIMARY KEY, common INTEGER DEFAULT 1,
    priority INTEGER DEFAULT 0, jlpt_level INTEGER);
  CREATE TABLE kanji (id INTEGER PRIMARY KEY, entry_id INTEGER, text TEXT,
    common INTEGER DEFAULT 1, tags TEXT);
  CREATE TABLE kana (id INTEGER PRIMARY KEY, entry_id INTEGER, text TEXT, romaji TEXT,
    common INTEGER DEFAULT 1, tags TEXT);
  CREATE TABLE senses (id INTEGER PRIMARY KEY, entry_id INTEGER, part_of_speech TEXT,
    glosses TEXT, field TEXT, misc TEXT, info TEXT);
  CREATE TABLE kanji_characters (literal TEXT PRIMARY KEY, jlpt_level INTEGER, readings_on TEXT,
    readings_kun TEXT, nanori TEXT, grade INTEGER);
`);
[
  ["猫", "ねこ", "n"],
  ["魚", "さかな", "n"],
  ["食べる", "たべる", "v1"],
  [null, "が", "prt"],
  [null, "を", "prt"],
  [null, "ハ", "n"],
  [null, "ニー", "n"],
].forEach(([kanji, kana, pos], i) => {
  small.prepare("INSERT INTO entries (id) VALUES (?)").run(i);
  if (kanji) small.prepare("INSERT INTO kanji (entry_id, text) VALUES (?, ?)").run(i, kanji);
  small.prepare("INSERT INTO kana (entry_id, text) VALUES (?, ?)").run(i, kana);
  small
    .prepare("INSERT INTO senses (entry_id, part_of_speech, glosses) VALUES (?, ?, '[]')")
    .run(i, JSON.stringify([pos]));
});

const real = hasBothDbs
  ? [DICT_DB_PATH, EXT_DB_PATH].map((path) => new Database(path, { readonly: true }))
  : [];
afterAll(() => [small, ...real].forEach((db) => db.close()));

/** The runs of one paragraph, all of them on the page. */
function runsOf(text: string): RunOnPage[] {
  const runs: RunOnPage[] = [];
  for (let i = 0; i < text.length; i++) {
    const start = i;
    while (i < text.length && isJapaneseTextAt(text, i)) i++;
    if (i > start) runs.push({ text: text.slice(start, i), place: start, from: 0, to: i - start });
  }
  return runs;
}
const list = (html: string, runs: RunOnPage[], dbs = [small]) =>
  wordsOnPage({ html, runs }, asked(dbs[0]), dbs[1] ? asked(dbs[1]) : null);
const told = (words: Awaited<ReturnType<typeof list>>) =>
  words.map(({ text, reading }) => (reading ? `${text} ${reading}` : text));

describe("the words on a page", () => {
  it("are in their order, each with its reading and where a tap on it would be", async () => {
    const text = "猫が、魚を食べた。猫。";
    expect(await list(`<p>${text}</p>`, runsOf(text))).toEqual([
      { text: "猫", reading: "ねこ", place: 0, offset: 0 },
      { text: "が", reading: null, place: 0, offset: 1 },
      { text: "魚", reading: "さかな", place: 3, offset: 0 },
      { text: "を", reading: null, place: 3, offset: 1 },
      { text: "食べた", reading: "たべた", place: 3, offset: 2 },
      { text: "猫", reading: "ねこ", place: 9, offset: 0 },
    ]);
  });

  it("have the reading that the page shows, and are whole under a mark", async () => {
    const html =
      '<p><ruby>猫<rt>にゃんこ</rt></ruby>が<span class="bookmarked-word">食</span>べた</p>';
    expect(told(await list(html, runsOf("猫が食べた")))).toEqual([
      "猫 にゃんこ",
      "が",
      "食べた たべた",
    ]);
  });

  it("have the reading of their own place where the same text has two", async () => {
    const html = "<p><ruby>猫<rt>にゃんこ</rt></ruby>、<ruby>猫<rt>ねこ</rt></ruby></p>";
    expect(told(await list(html, runsOf("猫、猫")))).toEqual(["猫 にゃんこ", "猫 ねこ"]);
  });

  it("are those of which something is on the page, each from there on", async () => {
    const run = { text: "猫が魚を食べた", place: 40, from: 1, to: 5 };
    const words = await list("<p>猫が魚を食べた</p>", [run]);
    expect(words.map(({ text, offset }) => [text, offset])).toEqual([
      ["が", 1],
      ["魚", 2],
      ["を", 3],
      ["食べた", 4],
    ]);
    const rest = await list("<p>猫が魚を食べた</p>", [{ ...run, from: 5, to: 7 }]);
    expect(rest).toEqual([{ text: "食べた", reading: "たべた", place: 40, offset: 5 }]);
  });

  it("do not have a name in katakana or under one reading in pieces", async () => {
    const html = "<p>ハーマイオニーが<ruby>田魚<rt>たうお</rt></ruby>を食べた</p>";
    expect(told(await list(html, runsOf("ハーマイオニーが田魚を食べた")))).toEqual([
      "ハーマイオニー",
      "が",
      "田魚 たうお",
      "を",
      "食べた たべた",
    ]);
  });

  it.skipIf(!hasBothDbs)("of a real book are those a reader would name", async () => {
    const text =
      "佐藤さんは１０人の友達と東京へ行きたくなかった。今日は、いい天気ですね。ゴルキだ。";
    expect(told(await list(`<p>${text}</p>`, runsOf(text), real))).toEqual([
      "佐藤 さとう",
      "さん",
      "は",
      "１０人 じゅうにん",
      "の",
      "友達 ともだち",
      "と",
      "東京 とうきょう",
      "へ",
      "行きたくなかった いきたくなかった",
      "今日 きょう",
      "は",
      "いい天気 いいてんき",
      "です",
      "ね",
      "ゴルキ",
      "だ",
    ]);
  });
});
