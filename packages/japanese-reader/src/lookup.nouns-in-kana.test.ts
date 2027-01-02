/** Nouns with one reading, in kana: the everyday word goes first (JTN-256). */
import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";

import { DICT_DB_PATH, EXT_DB_PATH, hasBothDbs } from "../../../test/dictionary-db";
import type { ReaderSqlDb } from "./backend";
import { matchBookmarksInHtml } from "./bookmarks";
import { autoLookupWithOffset, selectionLookup, smartLookupWithOffset } from "./lookup";
import type { ReaderDictEntry } from "./types";
import { sortByScoreAndUse } from "./usage";

const word = (text: string, jlptLevel: number | null, misc: string | null = null, pos = "n") => ({
  text,
  common: true,
  jlptLevel,
  kanji: [{ text, common: true }],
  senses: [{ partOfSpeech: [pos], misc }],
});

describe("nouns that score the same", () => {
  const order = (words: ReturnType<typeof word>[], surface: string, score = () => 0) =>
    sortByScoreAndUse(words, surface, score).map(({ text }) => text);

  it("go by how easy they are, in kana only", () => {
    const words = [word("京", 3), word("境", 3), word("今日", 5), word("経", null)];
    expect(order(words, "きょう")).toEqual(["今日", "京", "境", "経"]);
    expect(order(words, "京")).toEqual(["京", "境", "今日", "経"]);
  });

  it("go by how common they are, where the dictionary says it, and by the level in kanji", () => {
    const words = [
      { ...word("漢字", 5), frequency: 334 },
      { ...word("感じ", 3), frequency: 427 },
    ];
    expect(order(words, "かんじ")).toEqual(["感じ", "漢字"]);
    expect(order(words, "漢字")).toEqual(["漢字", "感じ"]);
  });

  it("go by it among verbs too, and trust it for a word whose level is wrong", () => {
    const spring = { ...word("春", 5), frequency: 300 };
    const stretch = { ...word("張る", 3, null, "v5r"), frequency: 400 };
    expect(order([spring, stretch], "はる")).toEqual(["張る", "春"]);
    expect(order([word("春", 5), word("張る", 3, null, "v5r")], "はる")).toEqual(["春", "張る"]);
    const [troop, stage] = [word("部隊", 5), word("舞台", 3)];
    expect(order([troop, stage], "ぶたい")).toEqual(["舞台", "部隊"]);
    const counted = [
      { ...stage, frequency: 300 },
      { ...troop, frequency: 400 },
    ];
    expect(order(counted, "ぶたい")).toEqual(["部隊", "舞台"]);
  });

  it("keep their place where they are as easy, and so does a cry", () => {
    expect(order([word("機会", 4), word("機械", 4)], "きかい")).toEqual(["機会", "機械"]);
    const cry = word("嗚呼", 1, null, "int");
    expect(order([cry, word("ああ", 5, null, "adv")], "ああ")).toEqual(["嗚呼", "ああ"]);
  });

  it("go by which of them takes する, where it is behind them", () => {
    const words = [word("減少", 3), word("現象", 4)];
    words[0].senses[0].partOfSpeech.push("vs");
    expect(order(words, "げんしょう")).toEqual(["現象", "減少"]);
    expect(sortByScoreAndUse(words, "げんしょう", () => 0, true)[0].text).toBe("減少");
  });

  it("keep their place among verbs", () => {
    const words = [
      word("春", 5),
      word("張る", 3, null, "v5r"),
      word("晴", 5),
      word("貼る", 5, null, "v5r"),
    ];
    expect(order(words, "はる")).toEqual(["春", "貼る", "晴", "張る"]);
  });
});

const open = (path: string): ReaderSqlDb => {
  const db = new Database(path, { readonly: true });
  return {
    getAllAsync: async <T>(sql: string, params: unknown[] = []) =>
      db.prepare(sql).all(...params) as T[],
    getFirstAsync: async <T>(sql: string, params: unknown[] = []) =>
      (db.prepare(sql).get(...params) as T) ?? null,
  };
};

describe.skipIf(!hasBothDbs)("an everyday noun in kana", () => {
  const dict = hasBothDbs ? open(DICT_DB_PATH) : null!;
  const ext = hasBothDbs ? open(EXT_DB_PATH) : null!;
  const spelled = (entries: ReaderDictEntry[] = []) =>
    entries.map(({ kanji, kana }) => kanji[0]?.text ?? kana[0]?.text);

  it.each([
    ["きょうは雨だ。", "今日"],
    ["きのうは雨だ。", "昨日"],
    ["いまは夜だ。", "今"],
    ["ちちは先生です。", "父"],
    ["せんせいが来た。", "先生"],
    ["きみは誰。", "君"],
    ["あめは飲めない。", "雨"],
    ["うえを見る。", "上"],
    ["ぜんぶ食べた。", "全部"],
    ["むねがどきどきした。", "胸"],
    ["しゃせいをする。", "写生"],
    ["ぶたいで歌う。", "舞台"],
    ["しゅしょうが来た。", "首相"],
    ["ホールで歌う。", "ホール"],
    ["げんしょうした。", "減少"],
    // 相対 takes する in a later sense only.
    ["そうたいした。", "早退"],
  ])("%s is first %s", async (text, expected) => {
    for (const lookup of [autoLookupWithOffset, smartLookupWithOffset]) {
      const before = "彼は来た。";
      const [found] = await lookup(before + text, before.length, dict, ext);
      expect(spelled(found.entries)[0]).toBe(expected);
    }
    const noun = text.split(/[はがを食。]/)[0];
    const dragged: ReaderDictEntry[][] = [];
    await selectionLookup(noun, dict, ({ entries }) => dragged.push(entries), {
      suffix: text.slice(noun.length),
      extendedDb: ext,
    });
    expect(spelled(dragged[0])[0]).toBe(expected);
  });

  it.each([
    ["した。", "減少"],
    ["しつつある。", "減少"],
    ["しはじめる。", "減少"],
    ["しそうだ。", "減少"],
    ["すべきだ。", "減少"],
    ["が起きた。", "現象"],
    ["しか見えない。", "現象"],
    ["すべてを見た。", "現象"],
    ["しごとを見た。", "現象"],
  ])(
    "げんしょう before %s is first %s, in a tap and in a drag over the noun",
    async (after, first) => {
      const [found] = await autoLookupWithOffset(`げんしょう${after}`, 0, dict, ext);
      expect(spelled(found.entries)[0]).toBe(first);
      const dragged: ReaderDictEntry[][] = [];
      await selectionLookup("げんしょう", dict, ({ entries }) => dragged.push(entries), {
        suffix: after,
        extendedDb: ext,
      });
      expect(spelled(dragged[0])[0]).toBe(first);
    },
  );

  // Words that begin like a form of する, in a text without kanji.
  it.each([
    ["きのう", "しごとでつかれた。", "昨日"],
    ["きのう", "しゅくだいをしました。", "昨日"],
    ["きのう", "しちじにおきた。", "昨日"],
    ["らいしゅう", "しけんがあります。", "来週"],
    ["らいしゅう", "しゅっぱつします。", "来週"],
    ["せんせい", "しずかにあるいていた。", "先生"],
    ["せんせい", "しゃしんをとって。", "先生"],
    ["せんしゅう", "しょうがっこうへいった。", "先週"],
  ])("%s before %s is first %s, in a tap and in a drag", async (noun, after, first) => {
    const [found] = await autoLookupWithOffset(noun + after, 0, dict, ext);
    expect([found.matchedText, spelled(found.entries)[0]]).toEqual([noun, first]);
    const dragged: ReaderDictEntry[][] = [];
    await selectionLookup(noun, dict, ({ entries }) => dragged.push(entries), {
      suffix: after,
      extendedDb: ext,
    });
    expect(spelled(dragged[0])[0]).toBe(first);
  });

  it("leaves one kana alone, which is seldom a noun", async () => {
    const first = async (text: string, at: number) =>
      spelled((await smartLookupWithOffset(text, at, dict, ext))[0].entries)[0];
    expect(await first("天は青き。", 3)).toBe("青い");
    expect(await first("汝の爲まづ見よ。", 3)).not.toBe("魔");
  });

  it.each([
    ["[ほ]んを読む。", "ほん 本"],
    ["[え]きで待つ。", "えき 駅"],
    ["[さ]らを洗う。", "さら 皿"],
    ["いま見ている[と]おりだ。", "とおり 通り"],
    // Behind a number they count, as before.
    ["鉛筆が3[本]ある。", "3本 三本"],
    ["鉛筆が[さ]んぼんある。", "さんぼん 三本"],
    ["二[駅]先で降りる。", "駅 駅"],
    ["五[皿]食べた。", "皿 皿"],
    ["[さ]んねん前だ。", "さんねん 三年"],
    ["一[門]の人だ。", "一門 一門"],
    ["鉛筆が3[ほ]んある。", "ほん 本"],
  ])("%s: a noun that counts too is first the noun", async (marked, expected) => {
    const at = marked.indexOf("[");
    const [found] = await autoLookupWithOffset(marked.replace(/[[\]]/g, ""), at, dict, ext);
    expect(`${found.matchedText} ${spelled(found.entries)[0]}`).toBe(expected);
  });

  it("does not take the て of 持つて for a hand", async () => {
    const [found] = await smartLookupWithOffset("東京へ持つて來た。", 5, dict, ext);
    expect(spelled(found.entries)[0]).not.toBe("手");
  });

  /** The word that went first before is the second: 蕎麦, 咳, 都市, 飴 and 家事 are accepted losses. */
  it.each([
    ["そば", "側", "蕎麦"],
    ["せき", "席", "咳"],
    ["とし", "年", "都市"],
    ["あめ", "雨", "飴"],
    ["かじ", "火事", "家事"],
    ["はし", "橋", "箸"],
    ["かみ", "紙", "髪"],
  ])("shows both words of %s, first %s and then %s", async (kana, first, second) => {
    const [found] = await smartLookupWithOffset(`${kana}は良い。`, 0, dict, ext);
    expect(spelled(found.entries).slice(0, 2)).toEqual([first, second]);
  });

  /** A mark asks which words the kana can be, and not which of them a tap shows first. */
  it.each([
    ["きょうは雨だ。", "今日", 1579110, []],
    ["きょうは雨だ。", "京", 1233320, []],
    ["これは良い。", "此れ", 1628530, [[0, 2]]],
  ])("marks %s with only %s saved as before", async (text, _, saved, marks) => {
    const { placements } = await matchBookmarksInHtml(dict, `<p>${text}</p>`, {
      version: "test",
      hasEntryId: (id) => id === saved,
    });
    expect(placements.flatMap(({ spans }) => spans.map(([at, length]) => [at, length]))).toEqual(
      marks,
    );
  });
});
