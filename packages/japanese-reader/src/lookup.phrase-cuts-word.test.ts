import Database from "better-sqlite3";
import { afterAll, describe, expect, it } from "vitest";

import { DICT_DB_PATH, EXT_DB_PATH, hasBothDbs } from "../../../test/dictionary-db";
import { cutsKanjiWord, kanaToParticle, kanjiWordsAtEdges } from "./kanji-word";
import { selectionLookup, smartLookupWithOffset } from "./lookup";
import type { LookupResult } from "./types";

const dict = hasBothDbs ? new Database(DICT_DB_PATH, { readonly: true }) : null;
const ext = hasBothDbs ? new Database(EXT_DB_PATH, { readonly: true }) : null;
afterAll(() => {
  dict?.close();
  ext?.close();
});
const wrap = (db: Database.Database) => ({
  async getAllAsync<T>(sql: string, params?: unknown[]): Promise<T[]> {
    return db.prepare(sql).all(...(params ?? [])) as T[];
  },
  async getFirstAsync<T>(sql: string, params?: unknown[]): Promise<T | null> {
    return (db.prepare(sql).get(...(params ?? [])) as T) ?? null;
  },
});
const show = ({ matchedText, entries: [top] }: LookupResult) =>
  `${matchedText}: ${top.kanji[0]?.text ?? top.kana[0]?.text}`;

/** What the taps on the characters in brackets answer, each answer once. */
async function taps(sentence: string) {
  const [before, word] = sentence.split(/[[\]]/);
  const text = sentence.replace(/[[\]]/g, "");
  const found = new Set<string>();
  for (let at = before.length; at < before.length + word.length; at++) {
    const [result] = await smartLookupWithOffset(text, at, wrap(dict!), wrap(ext!));
    found.add(show(result));
  }
  return [...found];
}

async function drag(text: string) {
  const found: string[] = [];
  await selectionLookup(text, wrap(dict!), (result) => found.push(show(result)), {
    extendedDb: wrap(ext!),
  });
  return found;
}

describe.skipIf(!hasBothDbs)("a phrase that begins or ends inside a word of kanji", () => {
  it.each([
    ["[鉛筆を置いて]。", ["鉛筆: 鉛筆", "を: を", "置いて: 置く"]],
    ["[制服を着る]。", ["制服: 制服", "を: を", "着る: 着る"]],
    ["[時間がない]。", ["時間: 時間", "が: が", "ない: 無い"]],
    ["[日本の]住宅", ["日本: 日本", "の: 乃"]],
    ["[その事故]。", ["その: 其の", "事故: 事故"]],
    ["[彼女は]泣いた。", ["彼女: 彼女", "は: は"]],
    ["[その手紙]。", ["その: 其の", "手紙: 手紙"]],
    ["[その]事實を知る。", ["その: 其の"]],
    ["[天気がよい]。", ["天気: 天気", "が: が", "よい: 良い"]],
    ["[気持ちがいい]。", ["気持ち: 気持ち", "が: が", "いい: いい"]],
    ["[元気になった]。", ["元気: 元気", "に: に", "なった: 成る"]],
  ])("%s has the word whole", async (sentence, expected) => {
    expect(await taps(sentence)).toEqual(expected);
  });

  it.each([
    ["今日[気がついた]。", "気がついた: 気がつく"],
    ["一番[気に入る]本", "気に入る: 気に入る"],
    ["日本では日本[人気がある]。", "人気がある: 人気がある"],
    ["大学[生活を送る]。", "生活を送る: 生活を送る"],
    ["その時[計画を立てた]。", "計画を立てた: 計画を立てる"],
  ])("%s keeps the phrase behind other kanji", async (sentence, expected) => {
    const answers = await taps(sentence);
    expect(answers).toContain(expected);
    expect(answers.length).toBeLessThanOrEqual(2);
  });

  it.each([
    ["1月[7日]付けの手紙", "7日: ７日"],
    ["2[ヶ月]間", "ヶ月: ヶ月"],
  ])("%s keeps the count", async (sentence, expected) => {
    expect(await taps(sentence)).toContain(expected);
  });

  it("an expression may begin at the particle", async () => {
    expect(await taps("長期の欠席[について]弁明を求めた。")).toEqual(["について: に就いて"]);
  });

  it("a drag has 電話 and する, and not 話をする", async () => {
    expect(await drag("電話をする。")).toEqual(["電話: 電話", "を: を", "する: 為る"]);
  });
});

it("kanaToParticle has the kana that begin no word in a cut phrase", () => {
  expect(kanaToParticle("気がいい")).toEqual([1]);
  expect(kanaToParticle("持ちがいい")).toEqual([1, 2]);
  expect(kanaToParticle("本の")).toEqual([1]);
  expect(kanaToParticle("着る")).toEqual([]);
  expect(kanaToParticle("間ずっと")).toEqual([]);
  expect(kanaToParticle("一杯やる")).toEqual([]);
  expect(kanaToParticle("その手")).toEqual([]);
});

describe("cutsKanjiWord", () => {
  const cuts = (marked: string, ...words: string[]) => {
    const start = marked.indexOf("[");
    const text = marked.replace(/[[\]]/g, "");
    const asked = new Set(kanjiWordsAtEdges(text, start, marked.indexOf("]") - 1));
    return cutsKanjiWord(text, start, marked.indexOf("]") - 1, (word) => {
      expect(asked).toContain(word);
      return words.includes(word);
    });
  };

  it("asks which word the kanji belong to", () => {
    expect(cuts("鉛[筆を置く]", "鉛", "鉛筆", "筆")).toBe(true);
    expect(cuts("今日[気がつく]", "今日", "気")).toBe(false);
    expect(cuts("先日[本を読む]", "先日", "日本", "本")).toBe(false);
    expect(cuts("日本[人気がある]", "日本", "日本人", "人気", "気")).toBe(false);
    expect(cuts("[その事]故", "事", "事故")).toBe(true);
    expect(cuts("[その時]計画", "時", "時計", "計画")).toBe(false);
  });

  it("leaves words without kana and counts alone", () => {
    expect(cuts("日本[国民]", "日本", "本国", "国民")).toBe(false);
    expect(cuts("[7日]付け", "日", "日付")).toBe(false);
    expect(cuts("2[ヶ月]間", "月", "月間")).toBe(false);
    expect(cuts("[第1回]目", "回", "回目")).toBe(false);
    expect(cuts("[ヶ月]経つ", "月", "月経")).toBe(false);
    expect(cuts("[数ヶ月]間", "月", "月間")).toBe(false);
  });
});
