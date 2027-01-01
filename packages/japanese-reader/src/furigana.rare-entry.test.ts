/** A page reads いい天気 with its own kana, and 降って as the common verb, not as an entry that hardly anybody means. */
import Database from "better-sqlite3";
import { afterAll, describe, expect, it } from "vitest";

import { DICT_DB_PATH, EXT_DB_PATH, hasBothDbs } from "../../../test/dictionary-db";
import type { ReaderSqlDb } from "./backend";
import { applyFuriganaToHtml, extractSurfacesFromHtml, resolveFuriganaBatch } from "./furigana";
import { defaultReaderFuriganaSettings } from "./furigana-types";

/** Spelling, readings, tags, level, and whether it is a common word. */
const WORDS: [string, string[], string, number | null, boolean][] = [
  ["いい天気", ["よいてんき", "いいてんき"], "exp,n", null, false],
  ["良い天気", ["よいてんき", "いいてんき"], "exp,n", null, false],
  ["体に良い", ["からだにいい", "からだによい"], "exp,adj-i", null, false],
  ["降って", ["くだって"], "conj", null, false],
  ["降る", ["ふる"], "v5r", 5, true],
  ["下って", ["くだって"], "conj", null, false],
  ["下る", ["くだる"], "v5r", 2, true],
  ["正しく", ["まさしく"], "adv", null, false],
  ["正しい", ["ただしい"], "adj-i", 4, true],
  ["改めて", ["あらためて"], "adv", 2, true],
  ["改む", ["あらたむ"], "v2m-s", null, false],
  ["並べて", ["なべて"], "adv", null, false],
  ["並べる", ["ならべる"], "v1", 5, true],
  ["千切り", ["せんぎり"], "n", null, false],
  ["千切る", ["ちぎる"], "v5r", 2, true],
  ["陥れる", ["おとしいれる"], "v1", null, false],
  ["陥る", ["おちいる"], "v5r", 1, true],
  ["越え", ["ごえ"], "suf", null, false],
  ["越える", ["こえる"], "v1", 3, true],
  ["塗れ", ["まみれ"], "n-suf", null, false],
  ["塗る", ["ぬる"], "v5r", 4, true],
  ["若し", ["もし"], "adv", null, false],
  ["若す", ["わかす"], "v5s", null, false],
];

const db = new Database(":memory:");
db.exec(`
  CREATE TABLE entries (id INTEGER PRIMARY KEY, common INTEGER, jlpt_level INTEGER);
  CREATE TABLE kanji (id INTEGER PRIMARY KEY, entry_id INTEGER, text TEXT, common INTEGER, tags TEXT);
  CREATE TABLE kana (id INTEGER PRIMARY KEY, entry_id INTEGER, text TEXT, tags TEXT);
  CREATE TABLE senses (id INTEGER PRIMARY KEY, entry_id INTEGER, part_of_speech TEXT, misc TEXT);
  CREATE TABLE kanji_characters (literal TEXT, readings_on TEXT, readings_kun TEXT, nanori TEXT);
`);
WORDS.forEach(([kanji, kana, tags, level, common], i) => {
  db.prepare("INSERT INTO entries VALUES (?, ?, ?)").run(i, Number(common), level);
  db.prepare("INSERT INTO kanji VALUES (NULL, ?, ?, ?, NULL)").run(i, kanji, Number(common));
  for (const text of kana) db.prepare("INSERT INTO kana VALUES (NULL, ?, ?, NULL)").run(i, text);
  const partOfSpeech = JSON.stringify(tags.split(","));
  db.prepare("INSERT INTO senses VALUES (NULL, ?, ?, NULL)").run(i, partOfSpeech);
});
const dict = hasBothDbs ? new Database(DICT_DB_PATH, { readonly: true }) : null;
const ext = hasBothDbs ? new Database(EXT_DB_PATH, { readonly: true }) : null;
afterAll(() => {
  for (const each of [db, dict, ext]) each?.close();
});
const wrap = (from: Database.Database): ReaderSqlDb => ({
  getAllAsync: async <T>(sql: string, params: unknown[] = []) =>
    from.prepare(sql).all(...params) as T[],
  getFirstAsync: async <T>(sql: string, params: unknown[] = []) =>
    (from.prepare(sql).get(...params) as T) ?? null,
});

const every = { all: true, chars: new Set<string>() };
const levels = { n5: true, n4: true, n3: true, n2: true, n1: true, nonJouyou: true };
const settings = {
  ...defaultReaderFuriganaSettings,
  sourceDefault: true,
  ruleLevels: { ...defaultReaderFuriganaSettings.ruleLevels, matchAnyKanji: levels },
};

/** What the page shows for `text` with its readings in brackets, given so: 降[ふ]って. */
async function painted(text: string, words: ReaderSqlDb, names: ReaderSqlDb | null) {
  const html = `<p>${text.replace(/\[.*?\]/g, "")}</p>`;
  const surfaces = extractSurfacesFromHtml(html, every);
  const found = await resolveFuriganaBatch(surfaces, words, names, { includeNames: false });
  return applyFuriganaToHtml(html, new Map(Object.entries(found)), every, settings)
    .replace(/<ruby[^>]*>(.*?)<rt>(.*?)<\/rt><\/ruby>/g, "$1[$2]")
    .replace(/<[^>]*>/g, "");
}

describe("with a few words", () => {
  it.each([
    "いい天気[てんき]だ。",
    "良い天気[よいてんき]だ。",
    "体に良[からだにい]い。",
    "体に良[からだによ]くない。",
    "降[ふ]って",
    "下[くだ]って",
    "正[ただ]しく",
    "改[あらた]めて",
    "並[なら]べて",
    "千切[せんぎ]り",
    "陥[おとしい]れる",
    "を越[こ]え、",
    "ハワイ越[ご]え、",
    "塗[まみ]れ",
    "若[も]し",
  ])("%s", async (page) => {
    expect(await painted(page, wrap(db), null)).toBe(page);
  });
});

describe.skipIf(!hasBothDbs)("with the dictionary", () => {
  it.each([
    "いい天気[てんき]だ。",
    "雪[ゆき]が降[ふ]ってきた。",
    "皿[さら]を並[なら]べて待[ま]つ。",
    "キャベツを千切[せんぎ]りにする。",
    "彼[かれ]を恐怖[きょうふ]に陥[おとしい]れる。",
    "役立[やくた]たずだ。",
    "支度[したく]はお済[す]みですか。",
    "コンピューター漬[づ]けだ。",
    "火[ひ]に供[きょう]する。",
    "放[ほ]っとく。",
    "若[も]し雨[あめ]なら",
    "ピアノが弾[ひ]ける。",
    "この本[ほん]は難[むずか]しすぎる。",
    "まぬがれ難[がた]し。",
    "多[おお]くの人[ひと]がいくのを見[み]た。",
    "彼[かれ]の方[ほう]がいくらか若[わか]い。",
    "体[からだ]にいくつかの傷[きず]がある。",
    "外[そと]に出[い]ずるとき",
    "声[こえ]も出[で]ず、",
    "爪[つめ]で弾[はじ]き取[と]った。",
    "30％超[ご]え",
    "らっきょう漬[づ]け",
    "水[みず]に漬[つ]けた。",
    "よく漬[つ]け、",
    "何度[なんど]も弾[ひ]きかえた。",
    "少[すこ]し難[むずか]しめだ。",
    "難[むずか]しけりゃ聞[き]け。",
    "らっきょう漬[づ]け、たくあん",
    "にんにく漬[づ]け、たくあん",
    "行[い]けりゃいいな。",
    "怠[なま]けりゃ叱[しか]られる。",
    "人生[じんせい]は辛[つら]く、",
    "紐[ひも]が捻[ねじ]れる。",
    "ギターを弾[ひ]き、歌[うた]う。",
    "正[ただ]しく読[よ]む。",
    "若[わか]くして死[し]んだ。",
    "彼[かれ]を愛[あい]し、",
    "甘[あま]くなる。",
    "山[やま]を下[くだ]って",
    "とても良[よ]く知[し]っている。",
    "もう行[い]かなくちゃ。",
  ])("%s", async (page) => {
    expect(await painted(page, wrap(dict!), wrap(ext!))).toBe(page);
  });
});
