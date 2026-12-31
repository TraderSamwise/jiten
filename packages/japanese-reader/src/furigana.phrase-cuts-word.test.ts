import Database from "better-sqlite3";
import { afterAll, describe, expect, it } from "vitest";

import { applyFuriganaToHtml, extractSurfacesFromHtml, resolveFuriganaBatch } from "./furigana";
import { defaultReaderFuriganaSettings } from "./furigana-types";

/** Spelling, reading, tags, level. All are common words. */
const WORDS: [string, string, string, number | null][] = [
  ["その事", "そのこと", "exp", null],
  ["事故", "じこ", "n", 3],
  ["その手", "そのて", "exp", null],
  ["手紙", "てがみ", "n", 5],
  ["その時", "そのとき", "exp", null],
  ["時計", "とけい", "n", 5],
  ["計画", "けいかく", "n", 3],
  ["な行", "なぎょう", "n", null],
  ["行動", "こうどう", "n", 3],
  ["画", "が", "n", null],
  ["故", "ゆえ", "n", null],
  ["お昼", "おひる", "n", 5],
  ["昼食", "ちゅうしょく", "n,vs", 3],
  ["食べる", "たべる", "v1", 5],
  ["お腹", "おなか", "n", 5],
  ["腹痛", "ふくつう", "n", 1],
  ["痛い", "いたい", "adj-i", 5],
  ["痛く", "いたく", "adv", null],
];

const db = new Database(":memory:");
afterAll(() => void db.close());
db.exec(`
  CREATE TABLE entries (id INTEGER PRIMARY KEY, common INTEGER, jlpt_level INTEGER);
  CREATE TABLE kanji (id INTEGER PRIMARY KEY, entry_id INTEGER, text TEXT, common INTEGER, tags TEXT);
  CREATE TABLE kana (id INTEGER PRIMARY KEY, entry_id INTEGER, text TEXT, tags TEXT);
  CREATE TABLE senses (id INTEGER PRIMARY KEY, entry_id INTEGER, part_of_speech TEXT, misc TEXT);
  CREATE TABLE kanji_characters (literal TEXT, readings_on TEXT, readings_kun TEXT, nanori TEXT);
`);
WORDS.forEach(([kanji, kana, tags, level], i) => {
  db.prepare("INSERT INTO entries VALUES (?, 1, ?)").run(i, level);
  db.prepare("INSERT INTO kanji VALUES (NULL, ?, ?, 1, NULL)").run(i, kanji);
  db.prepare("INSERT INTO kana VALUES (NULL, ?, ?, NULL)").run(i, kana);
  db.prepare("INSERT INTO senses VALUES (NULL, ?, ?, NULL)").run(
    i,
    JSON.stringify(tags.split(",")),
  );
});
const dict = {
  getAllAsync: async <T>(sql: string, params: unknown[] = []) =>
    db.prepare(sql).all(...params) as T[],
  getFirstAsync: async <T>(sql: string, params: unknown[] = []) =>
    (db.prepare(sql).get(...params) as T) ?? null,
};

const kanji = { all: true, chars: new Set<string>() };
const levels = { n5: true, n4: true, n3: true, n2: true, n1: true, nonJouyou: true };
const settings = {
  ...defaultReaderFuriganaSettings,
  ruleLevels: { ...defaultReaderFuriganaSettings.ruleLevels, matchAnyKanji: levels },
};

/** The page with the reading of each word in brackets behind its kanji. */
async function page(html: string) {
  const readings = await resolveFuriganaBatch(extractSurfacesFromHtml(html, kanji), dict, null);
  return applyFuriganaToHtml(html, new Map(Object.entries(readings)), kanji, settings).replace(
    /<ruby(?: data-front="(.*?)")?>(.*?)<rt>(.*?)<\/rt><\/ruby>/g,
    (_ruby, front = "", kanji, reading) => `${kanji}(${front}${reading})`,
  );
}

describe("the furigana of a word behind その, な and お", () => {
  it.each([
    ["その事故", "その事故(じこ)"],
    ["その手紙", "その手紙(てがみ)"],
    ["大胆な行動", "大胆な行動(こうどう)"],
    ["<b>その</b>手紙", "<b>その</b>手紙(てがみ)"],
  ])("%s has the word whole", async (text, expected) => {
    expect(await page(text)).toBe(expected);
  });

  it.each([
    ["その事は", "その事(そのこと)は"],
    ["お昼食べた", "お昼(おひる)食(た)べた"],
    ["お昼食は", "お昼食(ちゅうしょく)は"],
    ["お腹痛い", "お腹(おなか)痛(いた)い"],
    ["お腹痛くなる", "お腹(おなか)痛(いた)くなる"],
    ["その時計画を", "その時(そのとき)計画(けいかく)を"],
  ])("%s is read as it is meant", async (text, expected) => {
    expect(await page(text)).toBe(expected);
  });
});
