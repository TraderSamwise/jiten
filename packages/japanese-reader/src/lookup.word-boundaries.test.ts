/** An answer in kana that is cut out of the words of the page is refused, by how often each word is seen (JTN-288). */
import Database from "better-sqlite3";
import { afterAll, describe, expect, it } from "vitest";

import { DICT_DB_PATH, EXT_DB_PATH, hasBothDbs } from "../../../test/dictionary-db";
import type { ReaderSqlDb } from "./backend";
import { autoLookupWithOffset, smartLookupWithOffset } from "./lookup";
import { makeWordBoundaries } from "./word-boundaries";

const dict = hasBothDbs ? new Database(DICT_DB_PATH, { readonly: true }) : null;
const ext = hasBothDbs ? new Database(EXT_DB_PATH, { readonly: true }) : null;
afterAll(() => {
  dict?.close();
  ext?.close();
});
const wrap = (db: Database.Database): ReaderSqlDb => ({
  getAllAsync: async <T>(sql: string, params: unknown[] = []) =>
    db.prepare(sql).all(...params) as T[],
  getFirstAsync: async <T>(sql: string, params: unknown[] = []) =>
    (db.prepare(sql).get(...params) as T) ?? null,
});

/** 前[答え]後 as a text and the place of the answer. */
const marked = (sentence: string) => {
  const start = sentence.indexOf("[");
  return { text: sentence.replace(/[[\]]/g, ""), start, end: sentence.indexOf("]") - 1 };
};

describe("makeWordBoundaries", () => {
  const isCut = (sentence: string, isPhrase = false) => {
    const { text, start, end } = marked(sentence);
    return makeWordBoundaries(text).isCut(start, end, isPhrase);
  };

  it.each([
    "聞いてい[たこ]とがある。",
    "駅はどこで[しょうが]、教えてください。",
    "この[そうい]って笑った。",
    "食べた[いもの]がある。",
    "[もうだ]めだ。",
  ])("%s is cut out of words", (sentence) => {
    expect(isCut(sentence)).toBe(true);
  });

  it.each([
    "[たこ]がいた。",
    "[しょうが]を買う。",
    "大人[たち]が来た。",
    "来[ないで]ください。",
    "[ことば]がない。",
    "[どんぶらこ]と流れる。",
  ])("%s stands", (sentence) => {
    expect(isCut(sentence)).toBe(false);
  });

  it("asks nothing of a word with kanji or of one letter", () => {
    expect(isCut("聞いてい[た事]がある。")).toBe(false);
    expect(isCut("聞いてい[た]ことがある。")).toBe(false);
  });

  it("keeps a phrase of the dictionary that was not counted", () => {
    expect(isCut("右し[または]左に曲がる。", true)).toBe(false);
  });

  it("proves nothing where a letter is left over that is no word", () => {
    const { text, start, end } = marked("彼のおどし[など]こわくない。");
    expect(makeWordBoundaries(text).crosses(start, end)).toBe(false);
  });
});

describe.skipIf(!hasBothDbs)("a tap", () => {
  const taps = async (sentence: string, mode: "auto" | "word" = "auto") => {
    const { text, start, end } = marked(sentence);
    const answers: string[] = [];
    for (let at = start; at < end; at++) {
      const from = Math.max(0, at - 15);
      const args = [text.slice(from, at + 20), at - from, wrap(dict!), wrap(ext!)] as const;
      const [top] =
        mode === "auto"
          ? await autoLookupWithOffset(...args)
          : await smartLookupWithOffset(...args);
      const answer = top?.matchedText ?? `nothing on ${text[at]}`;
      if (answers.at(-1) !== answer) answers.push(answer);
    }
    return answers;
  };

  it.each([
    ["ご迷惑[でしょうが]、お願いします。", ["でしょう", "が"]],
    ["自分の[したこと]を思い返す。", ["した", "こと"]],
    ["人種の[るつぼ]と呼ばれる。", ["るつぼ"]],
    ["彼は四時[にもどる]でしょう。", ["に", "もどる"]],
    ["君はなん[てきれい]な目をしているの。", ["なんて", "きれい"]],
    ["[そうい]って、部屋を出た。", ["そう", "いって"]],
    ["ここに[ないもの]は何だろう。", ["ない", "もの"]],
  ])("in %s takes the words of the page", async (sentence, words) => {
    const auto = await taps(sentence);
    expect(auto).toEqual(words);
    expect(await taps(sentence, "word")).toEqual(auto);
  });

  it.each([
    ["[ねこのしっぽ]はながい。", ["ねこ", "の", "しっぽ"]],
    ["うちの[ねこのなまえ]はタマ。", ["ねこ", "の", "なまえ"]],
    ["[ねことあそぶ]。", ["ねこ", "と", "あそぶ"]],
    ["つくえの[よこのいす]。", ["よこ", "の", "いす"]],
    ["おまつりの[たいこのおと]。", ["たいこ", "の", "おと"]],
    ["ここも[しみる]から。", ["しみる"]],
    ["みんなで[すすむ]。", ["すすむ"]],
    ["おしおは[からい]。", ["からい"]],
    ["あのね、[いもです]。", ["いも", "です"]],
    ["[ほんとにそうだ]ね。", ["ほんとに", "そうだ"]],
    ["[やはりそう]おもう。", ["やはり", "そう"]],
    ["[やっぱりこう]なった。", ["やっぱり", "こう"]],
    ["これで[よさそう]だね。", ["よさそう"]],
  ])("in %s keeps a common word in a text without kanji", async (sentence, words) => {
    expect(await taps(sentence)).toEqual(words);
  });

  it.each([
    ["鉛筆[または]ペンで書く。", ["または"]],
    ["かぶらずし[または]それに似たもの。", ["または"]],
    ["姫をやっ[てもいい]と思う。", ["てもいい"]],
    ["わが[このため]に生る。", ["このため"]],
    ["お店はここです[かね]。", ["ですか", "かね"]],
    ["行くところ[じゃあるまい]。", ["じゃ", "ある", "まい"]],
    ["よく考えてみたおかげ[です]。", ["です"]],
    ["[それで]しょうがなく帰った。", ["それで"]],
    ["まるで[うそのよう]だ。", ["うそのよう"]],
    ["[このような]場所で。", ["このよう", "ような"]],
    ["[そのような]ことはない。", ["そのよう", "ような"]],
    ["[あのような]人は。", ["あのよう", "ような"]],
    ["[どのような]本ですか。", ["どのよう", "ような"]],
    ["ゲームの[なかのひとつ]だ。", ["なか", "の", "ひとつ"]],
    ["おかわりは[わたしにする]？", ["わたし", "に", "する"]],
    ["[かいこ]とは虫だ。", ["かいこ"]],
    ["どうしたわけ[なんだろう]ね。", ["なんだ", "だろう"]],
    ["地図が[あったろう]、それを見ろ。", ["あった", "ろう"]],
    ["[どんぶらこ]と流れてきた。", ["どんぶらこ"]],
    ["[めっちゃ]おもしろい。", ["めっちゃ"]],
  ])("in %s keeps words that were not counted, and leaves no scraps", async (sentence, words) => {
    expect(await taps(sentence)).toEqual(words);
  });
});
