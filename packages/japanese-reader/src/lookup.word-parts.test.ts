/** The Word Parts of a word's page, over a dictionary of a few real entries. */
import Database from "better-sqlite3";
import { afterAll, describe, expect, it } from "vitest";
import { decomposeWord } from "./lookup";
import { lookupEntriesByIds } from "./lookup-db";

/** Spellings, readings, part of speech; in the order the dictionary ranks them. */
const WORDS: [kanji: string, kana: string, pos: string][] = [
  ["食べる", "たべる", "v1"],
  ["食", "しょく", "n"],
  ["", "べる", "n"],
  ["助かる", "たすかる", "v5r"],
  ["助", "じょ", "n"],
  ["", "かる", "v5r"],
  ["悪い", "わるい", "adj-i"],
  ["悪", "わる", "n"],
  ["", "い", "n"],
  ["笑い", "わらい", "n"],
  ["笑う", "わらう", "v5u"],
  ["笑", "わら", "n"],
  ["耐久性", "たいきゅうせい", "n"],
  ["耐久", "たいきゅう", "n"],
  ["性", "さが", "n"],
  ["性", "しょう,せい", "n"],
  ["円盤", "えんばん", "n"],
  ["円", "えん", "n"],
  ["盤", "さら", "n"],
  ["盤", "ばん", "n"],
  ["本箱", "ほんばこ", "n"],
  ["本", "もと", "n"],
  ["本", "ほん", "n"],
  ["箱", "そう", "n"],
  ["箱", "はこ", "n"],
  ["日課", "にっか", "n"],
  ["日", "ひ", "n"],
  ["日", "にち", "n"],
  ["課", "か", "n"],
  ["取り出す", "とりだす", "v5s"],
  ["取る", "とる", "v5r"],
  ["出す", "だす", "v5s"],
  ["愛する", "あいする", "vs-s"],
  ["愛", "あい", "n"],
  ["", "する", "vs-i"],
  ["揺する", "ゆする", "v5r"],
  ["揺", "ゆり", "n"],
  ["人たち", "ひとたち", "n"],
  ["人", "じん", "n"],
  ["人", "ひと", "n"],
  ["", "たち", "suf"],
  ["恋人", "こいびと", "n"],
  ["恋", "こい", "n"],
  ["人", "と", "suf"],
  ["一匹", "いっぴき", "n"],
  ["一", "いっち", "n"],
  ["一", "いち", "n"],
  ["匹", "き", "n"],
  ["匹", "ひき", "ctr"],
  ["三つ", "みっつ", "n"],
  ["三", "さん,み", "n"],
  ["", "つ", "suf"],
  ["安っぽい", "やすっぽい", "adj-i"],
  ["安", "やす", "n"],
  ["", "っぽい", "suf"],
  ["広がる", "ひろがる", "v5r"],
  ["広", "ひろ", "n"],
  ["", "がる", "suf"],
  ["Ｔシャツ", "ティーシャツ", "n"],
  ["Ｔ", "ティー", "n"],
  ["", "シャツ", "n"],
  ["取っとき", "とっとき", "n"],
  ["取っ", "とっ", "pref"],
  ["", "とき", "n"],
  ["ンンンンンンンンンン", "ンンンンンンンンンア", "n"],
  ...Array.from({ length: 6 }, (): [string, string, string] => ["", "ン", "n"]),
  ["多く", "おおく", "n"],
  ["多", "た", "n"],
  ["", "く", "suf"],
  ["気がつく", "きがつく", "exp,v5k"],
  ["気", "き", "n"],
  ["", "が", "prt"],
  ["", "つく", "v5k"],
];

const db = new Database(":memory:");
afterAll(() => void db.close());
db.exec(`
  CREATE TABLE entries (id INTEGER PRIMARY KEY, common INTEGER, priority INTEGER, jlpt_level INTEGER);
  CREATE TABLE kanji (id INTEGER PRIMARY KEY, entry_id INTEGER, text TEXT, common INTEGER, tags TEXT);
  CREATE TABLE kana (id INTEGER PRIMARY KEY, entry_id INTEGER, text TEXT, romaji TEXT, common INTEGER, tags TEXT);
  CREATE TABLE senses (id INTEGER PRIMARY KEY, entry_id INTEGER, part_of_speech TEXT, glosses TEXT, field TEXT, misc TEXT, info TEXT);
  CREATE TABLE pitch_accents (id INTEGER PRIMARY KEY, entry_id INTEGER, reading TEXT, pitch_number INTEGER);
`);
WORDS.forEach(([kanji, kana, pos], i) => {
  const id = i + 1;
  db.prepare("INSERT INTO entries VALUES (?, 1, 0, NULL)").run(id);
  if (kanji) db.prepare("INSERT INTO kanji VALUES (NULL, ?, ?, 1, NULL)").run(id, kanji);
  for (const text of kana.split(","))
    db.prepare("INSERT INTO kana VALUES (NULL, ?, ?, NULL, 1, NULL)").run(id, text);
  db.prepare("INSERT INTO senses VALUES (NULL, ?, ?, ?, NULL, NULL, NULL)").run(
    id,
    JSON.stringify(pos.split(",")),
    JSON.stringify([{ lang: "eng", text: kana }]),
  );
});
const dict = {
  getAllAsync: async <T>(sql: string, params: unknown[] = []) =>
    db.prepare(sql).all(...params) as T[],
  getFirstAsync: async <T>(sql: string, params: unknown[] = []) =>
    (db.prepare(sql).get(...params) as T) ?? null,
};

/** What the page shows for a word: each part with the reading below it. */
async function parts(word: string) {
  const [entry] = await lookupEntriesByIds(dict, [
    WORDS.findIndex(([kanji]) => kanji === word) + 1,
  ]);
  const found = await decomposeWord(entry, dict);
  return found.map((part) => `${part.matchedText} ${part.entries[0].kana[0].text}`);
}

describe("the parts of a word", () => {
  it.each(["食べる", "助かる", "悪い", "揺する", "広がる"])(
    "leave out the kana ending of %s",
    async (word) => {
      expect(await parts(word)).toEqual([]);
    },
  );

  it("leave out the kana ending of a noun made from a verb, or read in another way", async () => {
    expect(await parts("笑い")).toEqual([]);
    expect(await parts("多く")).toEqual([]);
  });

  it("keep kana that is a word", async () => {
    expect(await parts("人たち")).toEqual(["人 ひと", "たち たち"]);
    expect(await parts("愛する")).toEqual(["愛 あい", "する する"]);
    expect(await parts("安っぽい")).toEqual(["安 やす", "っぽい っぽい"]);
    expect(await parts("三つ")).toEqual(["三 み", "つ つ"]);
    expect(await parts("取っとき")).toEqual(["取っ とっ", "とき とき"]);
    expect(await parts("気がつく")).toEqual(["気 き", "が が", "つく つく"]);
  });

  it("are read as they are in the word", async () => {
    expect(await parts("耐久性")).toEqual(["耐久 たいきゅう", "性 せい"]);
    expect(await parts("円盤")).toEqual(["円 えん", "盤 ばん"]);
  });

  it("are read so that they make up the word together", async () => {
    expect(await parts("恋人")).toEqual(["恋 こい", "人 ひと"]);
    expect(await parts("一匹")).toEqual(["一 いち", "匹 ひき"]);
    expect(await parts("Ｔシャツ")).toEqual(["Ｔ ティー", "シャツ シャツ"]);
  });

  it("are found at once in a long word whose parts have many homophones", async () => {
    const started = performance.now();
    expect(await parts("ン".repeat(10))).toHaveLength(10);
    // Milliseconds; many seconds if each homophone searches the rest of the word.
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it("are found through a change of sound", async () => {
    expect(await parts("本箱")).toEqual(["本 ほん", "箱 はこ"]);
    expect(await parts("日課")).toEqual(["日 にち", "課 か"]);
  });

  it("lead to the dictionary form of a part that is inflected", async () => {
    expect(await parts("取り出す")).toEqual(["取り とる", "出す だす"]);
  });
});
