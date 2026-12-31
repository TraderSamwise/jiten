import Database from "better-sqlite3";
import { afterAll, describe, expect, it } from "vitest";

import {
  analyseHtmlForBookmarks,
  bookmarksInsideSpan,
  matchAnalysedBookmarks,
  matchBookmarksInHtml,
} from "./bookmarks";

/**
 * Spellings, reading, tags and level, in the order of the dictionary. A star marks a common
 * spelling, and a word without a level is not common.
 */
const WORDS: [string, string, string, number | null, string?][] = [
  ["彼", "あれ", "pn", 5, "uk"],
  ["彼の", "あの", "adj-pn", 5, "uk"],
  ["彼*", "かれ", "pn", 4],
  ["", "の", "prt", 5],
  ["", "を", "prt", 5],
  ["", "が", "prt", 5],
  ["本*", "ほん", "n", 5],
  ["元* 本*", "もと", "n", 3],
  ["方*", "かた", "n", 5],
  ["方*", "ほう", "n", 5],
  ["中*", "なか", "n", 5],
  ["中*", "ちゅう", "n-suf", 3],
  ["休暇*", "きゅうか", "n", 3],
  ["町* 街", "まち", "n", 5],
  ["街*", "がい", "n-suf", 2],
  ["行く*", "いく", "v5k-s", 5],
  ["行う*", "おこなう", "v5u", 4],
  ["開く*", "ひらく", "v5k", 4],
  ["開く*", "あく", "v5k", 5],
  ["居る", "いる", "v1", 5, "uk"],
  ["居る*", "おる", "v5r", 3],
  ["的*", "てき", "suf,adj-na", 3],
  ["的", "まと", "n", null],
  ["歳*", "さい", "ctr", 3],
  ["年* 歳", "とし", "n", 5],
  ["人*", "ひと", "n", 5],
  ["人*", "にん", "ctr", 5],
  ["人々*", "ひとびと", "n", 5],
  ["家*", "いえ", "n", 5],
  ["家*", "うち", "n", 5],
  ["良い* 好い", "よい", "adj-i", 5],
  ["雨*", "あめ", "n", 5],
  ["降る*", "ふる", "v5r", 5],
  ["雨が降る*", "あめがふる", "exp,v5r", null],
  ["", "それ", "pn", 5],
  ["", "それは", "exp", null],
  ["", "それを", "conj", null],
  ["", "もっと", "adv", 5],
  ["", "も", "prt", 5],
  ["", "もっとも", "exp,adv,conj", 3],
  ["今日*", "きょう", "n", 5],
  ["今日は*", "こんにちは", "int", 5],
  ["手*", "て", "n", 5],
  ["取る*", "とる", "v5r", 5],
  ["手に取る*", "てにとる", "v5r", null],
  ["菓子*", "かし", "n", 4],
  ["茶や菓子*", "ちゃやかし", "exp", null],
  ["", "か", "prt", 5],
  ["", "かも", "exp", null],
  ["", "ね", "prt", 5],
  ["雨がね*", "あめがね", "exp", null],
  ["茶*", "ちゃ", "n", 5],
  ["間*", "ま", "n", 4],
  ["茶の間*", "ちゃのま", "n", null],
  ["子*", "こ", "n", 4],
  ["子供*", "こども", "n", 5],
  ["女の子*", "おんなのこ", "exp,n", null],
  ["電話*", "でんわ", "n,vs", 5],
  ["話*", "はなし", "n", 5],
  ["話をする*", "はなしをする", "exp,vs-i", null],
  ["する", "する", "vs-i", 5],
  ["間*", "あいだ", "n", 4],
  ["合う*", "あう", "v5u", 3],
  ["間に合う*", "まにあう", "exp,v5u", 4],
  ["", "いつ", "pn", 5],
  ["", "いつも", "adv", 5],
  ["芋*", "いも", "n", 2],
  ["鋳物*", "いもの", "n", null],
  ["日*", "ひ", "n", 5],
  ["入る*", "いる", "v5r", 3],
  ["日の入り*", "ひのいり", "n", null],
  ["向こう* 向う*", "むこう", "n", 4],
  ["事*", "こと", "n", 5, "uk"],
  ["", "に", "prt", 5],
  ["", "は", "prt", 5],
  ["殊に*", "ことに", "adv", 1],
  ["此処", "ここ", "pn", 5, "uk"],
  ["個々に", "ここに", "adv", null],
  ["餓虎", "がこ", "n", null],
  ["向かう* 向う*", "むかう", "v5u", 4],
];
const KUN: Record<string, string[]> = {
  彼: ["かれ", "かの"],
  本: ["もと"],
  方: ["かた", "-かた"],
  中: ["なか", "うち"],
  街: ["まち"],
  的: ["まと"],
  歳: ["とし", "とせ"],
  人: ["ひと"],
  家: ["いえ", "や", "うち"],
};

const db = new Database(":memory:");
afterAll(() => void db.close());
db.exec(`
  CREATE TABLE entries (id INTEGER PRIMARY KEY, common INTEGER, jlpt_level INTEGER);
  CREATE TABLE kanji (id INTEGER PRIMARY KEY, entry_id INTEGER, text TEXT, common INTEGER, tags TEXT);
  CREATE TABLE kana (id INTEGER PRIMARY KEY, entry_id INTEGER, text TEXT);
  CREATE TABLE senses (id INTEGER PRIMARY KEY, entry_id INTEGER, part_of_speech TEXT, misc TEXT);
  CREATE TABLE kanji_characters (literal TEXT, readings_on TEXT, readings_kun TEXT, nanori TEXT);
`);
WORDS.forEach(([spellings, kana, tags, level, misc], id) => {
  db.prepare("INSERT INTO entries VALUES (?, ?, ?)").run(id, Number(level !== null), level);
  for (const spelling of spellings.split(" ").filter(Boolean)) {
    const common = Number(spelling.endsWith("*"));
    db.prepare("INSERT INTO kanji VALUES (NULL, ?, ?, ?, NULL)").run(
      id,
      spelling.replace("*", ""),
      common,
    );
  }
  db.prepare("INSERT INTO kana VALUES (NULL, ?, ?)").run(id, kana);
  db.prepare("INSERT INTO senses VALUES (NULL, ?, ?, ?)").run(
    id,
    JSON.stringify(tags.split(",")),
    misc ?? null,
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

const idOf = (reading: string) => WORDS.findIndex(([, kana]) => kana === reading);
const saved = (...readings: string[]) => ({
  version: "test",
  hasEntryId: (id: number) => readings.map(idOf).includes(id),
});
/** What is marked on the page with one word saved, named by its reading. */
const marked = async (html: string, ...readings: string[]) => {
  const { placements } = await matchBookmarksInHtml(dict, `<p>${html}</p>`, saved(...readings));
  return placements.flatMap(({ run, spans }) =>
    spans.map(([start, length]) => run.slice(start, start + length)),
  );
};

describe("a saved word is marked where its spelling means it", () => {
  it.each([
    ["彼を", "かれ", "あれ"],
    ["本を", "ほん", "もと"],
    ["中を", "なか", "ちゅう"],
    ["街を", "まち", "がい"],
    ["的を", "まと", "てき"],
    ["歳を", "とし", "さい"],
    ["人を", "ひと", "にん"],
    ["行った", "いく", "おこなう"],
    ["居る", "いる", "おる"],
  ])("%s is %s, and not %s", async (text, usual, other) => {
    expect(await marked(text, usual)).toHaveLength(1);
    expect(await marked(text, other)).toEqual([]);
  });

  it("is marked beside a particle that only looks like part of a word", async () => {
    expect(await marked("彼の本", "かれ")).toEqual(["彼"]);
    expect(await marked("彼の本", "あの")).toEqual([]);
  });

  it.each([
    ["two words that own a kanji on one level", "方を", "かた", "ほう"],
    ["two verbs that only the number of senses tells apart", "開いた", "ひらく", "あく"],
  ])("keeps both of %s", async (_, text, one, other) => {
    expect(await marked(text, one)).toEqual(await marked(text, other));
    expect(await marked(text, one)).toHaveLength(1);
  });

  it("does not choose for a kanji behind a noun or a number", async () => {
    for (const before of ["休暇", "ダイエット", "3"]) {
      expect(await marked(`${before}中を`, "ちゅう")).toEqual(["中"]);
    }
    expect(await marked("・中を", "ちゅう")).toEqual([]);
    expect(await marked("12人を", "にん")).toEqual(["人"]);
  });

  it("marks a word with 々 whole, and not the kanji in it", async () => {
    expect(await marked("人々が", "ひとびと")).toEqual(["人々"]);
    expect(await marked("人々が", "ひと")).toEqual([]);
  });
});

describe("a saved word is marked inside a phrase of the dictionary", () => {
  it.each([
    ["雨が降った。", "あめ", "雨"],
    ["雨が降った。", "ふる", "降った"],
    ["それは", "それ", "それ"],
    ["それを", "それ", "それ"],
    ["女の子が", "こ", "子"],
    ["茶や菓子", "ちゃ", "茶"],
    ["手に取る", "て", "手"],
    ["今日は", "きょう", "今日"],
  ])("%s with %s saved", async (text, word, painted) => {
    expect(await marked(text, word)).toEqual([painted]);
  });

  it.each([
    ["殊に美しい。生活のことに触れる。", "ことに", ["殊に"]],
    ["個々に話す。ここに来る。", "ここに", ["個々に"]],
    ["ここに来る。", "ここ", ["ここ"]],
    ["本がここにある。", "ここ", ["ここ"]],
    ["今日は雨だ。", "こんにちは", []],
    ["「今日は。」", "こんにちは", ["今日は"]],
    ["（今日は）", "こんにちは", ["今日は"]],
    ["今日は<br>と彼を", "こんにちは", ["今日は"]],
    ["今日は、雨だ。", "こんにちは", []],
    ["今日は ", "こんにちは", ["今日は"]],
    ["今日は 雨だ。", "こんにちは", []],
    ["「今日は。」と今日は、雨だ。", "こんにちは", ["今日は"]],
    // The page is painted by the text of a run, which is the same in both.
    ["「今日は。」「今日は、雨だ。」", "こんにちは", []],
  ])("%s with %s saved, which in kana is several words", async (text, word, painted) => {
    expect(await marked(text, word)).toEqual(painted);
  });

  it("is the word that the page shows, whatever the phrase is read as", async () => {
    expect(await marked("<ruby>間<rt>あいだ</rt></ruby>に合う", "あいだ")).toEqual(["間"]);
  });

  it("is not painted under the phrase where that is saved too", async () => {
    expect(await marked("雨が降った。", "あめ", "ふる", "あめがふる")).toEqual(["雨が降った"]);
  });

  it.each([
    ["an adverb or conjunction in kana", "もっとも", "もっと"],
    ["a compound", "茶の間に", "ちゃ"],
    ["a phrase that is cut out of a longer word", "女の子供", "こ"],
    ["one whose first word goes on in front", "友達に電話をする", "はなし"],
    ["one that is read otherwise", "間に合う", "あいだ"],
    ["an adverb that begins with a pronoun", "いつもの", "いつ"],
    ["a noun in kana that looks like one", "いもの", "いも"],
    ["a compound that ends like a verb", "日の入り", "いる"],
    ["one that begins with a single kana", "かも", "か"],
    ["one that ends with a second particle", "雨がね", "あめ"],
  ])("but not in %s", async (_, text, word) => {
    expect(await marked(text, word)).toEqual([]);
  });
});

describe("a mark does not contradict the reading beside it", () => {
  const ruby = (kanji: string, reading: string) => `<ruby>${kanji}<rt>${reading}</rt></ruby>`;

  it("follows it, whichever word is the usual one", async () => {
    expect(await marked(`${ruby("本", "もと")}を`, "もと")).toEqual(["本"]);
    expect(await marked(`${ruby("本", "もと")}を`, "ほん")).toEqual([]);
    expect(await marked(`${ruby("家", "うち")}を`, "うち")).toEqual(["家"]);
    expect(await marked(`${ruby("家", "うち")}を`, "いえ")).toEqual([]);
  });

  it("reads an inflected word with its ending, and katakana as hiragana", async () => {
    expect(await marked(`${ruby("行", "おこな")}った`, "おこなう")).toEqual(["行った"]);
    expect(await marked(`${ruby("行", "おこな")}った`, "いく")).toEqual([]);
    expect(await marked(`${ruby("開", "ア")}いた`, "あく")).toEqual(["開いた"]);
  });

  it("does not take the brackets of <rp> for a part of it", async () => {
    const html = "<ruby><rb>本</rb><rp>（</rp><rt>もと</rt><rp>）</rp></ruby>を";
    expect(await marked(html, "もと")).toEqual(["本"]);
  });

  it("decides by the spelling where only a part has a reading", async () => {
    expect(await marked(`${ruby("人", "ひと")}々が`, "ひとびと")).toEqual(["人々"]);
  });

  it("decides each place by its own reading, and offers a tap only that word", async () => {
    const html = `<p>${ruby("本", "もと")}を</p><p>${ruby("本", "ほん")}が</p>`;
    const { placements } = await matchBookmarksInHtml(dict, html, saved("もと", "ほん"));
    const offered = (run: string) =>
      bookmarksInsideSpan(run, 0, 1, placements).flatMap(({ entryIds }) => entryIds);
    expect(offered("本を")).toEqual([idOf("もと")]);
    expect(offered("本が")).toEqual([idOf("ほん")]);
  });

  it("fits every reading that one text has on the page", async () => {
    const twice = `${ruby("本", "もと")}を</p><p>${ruby("本", "ほん")}を`;
    expect(await marked(twice, "ほん")).toEqual([]);
    expect(await marked(twice, "もと")).toEqual([]);
    const onlyFirst = `${ruby("本", "もと")}を</p><p>本を`;
    expect(await marked(onlyFirst, "ほん")).toEqual([]);
    expect(await marked(onlyFirst, "もと")).toEqual(["本"]);
  });

  it("reads the kana of old books", async () => {
    expect(await marked(`${ruby("休暇", "きうか")}を`, "きゅうか")).toEqual(["休暇"]);
    expect(await marked(`${ruby("休暇", "やすみ")}を`, "きゅうか")).toEqual([]);
  });

  it("takes old kana only for a reading that is none of today's", async () => {
    expect(await marked(`${ruby("向", "むこ")}うに`, "むこう")).toEqual(["向う"]);
    expect(await marked(`${ruby("向", "むこ")}うに`, "むかう")).toEqual([]);
  });

  it("takes いい for よい, which is all that the dictionary lists", async () => {
    expect(await marked(`${ruby("好", "い")}いから`, "よい")).toEqual(["好い"]);
  });

  it("decides by the spelling where dots are over the word", async () => {
    expect(await marked(`${ruby("本", "・")}を`, "ほん")).toEqual(["本"]);
    expect(await marked(`${ruby("本", "ヽ")}を`, "もと")).toEqual([]);
  });

  it("takes several readings in one ruby together", async () => {
    const html = "<ruby><rb>休</rb><rb>暇</rb><rt>きゅう</rt><rt> &#x304b; </rt></ruby>を";
    expect(await marked(html, "きゅうか")).toEqual(["休暇"]);
  });
});

it("saving and removing a word asks the dictionary nothing", async () => {
  let queries = 0;
  const counting = {
    ...dict,
    getAllAsync: <T>(sql: string, params?: unknown[]) => {
      queries++;
      return dict.getAllAsync<T>(sql, params);
    },
  };
  const analysis = await analyseHtmlForBookmarks(counting, "<p>彼の本を</p>");
  const asked = queries;
  for (const word of ["かれ", "あの", "ほん"]) matchAnalysedBookmarks(analysis, saved(word));
  expect(queries).toBe(asked);
});
