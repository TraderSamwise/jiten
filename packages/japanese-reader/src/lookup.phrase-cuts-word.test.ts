import Database from "better-sqlite3";
import { afterAll, describe, expect, it } from "vitest";

import { DICT_DB_PATH, EXT_DB_PATH, hasBothDbs } from "../../../test/dictionary-db";
import { cutsKanjiWord, isClearlyVerbForm, kanaToParticle, kanjiWordsAtEdges } from "./kanji-word";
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
    ["2[ヶ月]間", "2ヶ月: ヶ月"],
  ])("%s keeps the count", async (sentence, expected) => {
    expect(await taps(sentence)).toContain(expected);
  });

  it.each([
    ["三月[はじめ]の", "はじめ: 始め"],
    ["翌朝[はやく]起きた。", "はやく: 早く"],
    ["若者[ども]ばかり", "ども: 共"],
    ["毎朝[ごはん]を食べる。", "ごはん: ご飯"],
    ["立場[ちがい]", "ちがい: 違い"],
  ])("%s begins with the kana of a word, not with a particle", async (sentence, expected) => {
    expect(await taps(sentence)).toEqual([expected]);
  });

  it.each([
    ["少年[がい]ます。", ["が: が", "います: 居る"]],
    ["空気[のう]ごき", ["の: 乃", "うごき: 動き"]],
    ["ここの連中[とじ]ゃ、違う。", ["と: と", "じゃ: じゃあ"]],
    ["両親[もとて]も喜んだ。", ["も: も", "とても: 迚も"]],
    ["大雨[もよう]やくやんだ。", ["も: も", "ようやく: 漸く"]],
    ["意見[はりっぱ]だ。", ["は: は", "りっぱ: 立派"]],
  ])(
    "%s is a particle, though 年甲斐, 気嚢, 中綴じ, 親元, 雨模様 and 見張り begin so",
    async (sentence, expected) => {
      expect(await taps(sentence)).toEqual(expected);
    },
  );

  it("an expression may begin at the particle", async () => {
    expect(await taps("長期の欠席[について]弁明を求めた。")).toEqual(["について: に就いて"]);
  });

  it.each([
    ["もう[お昼]食べたの？", "お昼: お昼"],
    ["もうお昼[食べた]の？", "食べた: 食べる"],
    ["[お腹]痛い。", "お腹: お腹"],
    ["頭[痛い]。", "痛い: 痛い"],
    ["夜[行った]。", "行った: 行く"],
    ["一ヶ月[経った]。", "経った: 経つ"],
    ["明日の夜[行われます]。", "行われます: 行う"],
    ["ラテン音楽が[流行ってきている]。", "流行って: 流行る"],
    ["手[足りない]。", "足りない: 足りる"],
  ])("%s leaves the verb its kanji", async (sentence, expected) => {
    expect(await taps(sentence)).toContain(expected);
  });

  it("a drag has その and 事故", async () => {
    expect(await drag("その事故。")).toEqual(["その: 其の", "事故: 事故"]);
  });
});

it("kanaToParticle has the kana that begin no word in a cut phrase", () => {
  expect(kanaToParticle("気がいい", ["気がいい", "気が良い"])).toEqual([1]);
  expect(kanaToParticle("持ちがいい", ["持ちが良い"])).toEqual([1, 2]);
  expect(kanaToParticle("本の", ["本の"])).toEqual([1]);
  expect(kanaToParticle("着る", ["着る"])).toEqual([]);
  expect(kanaToParticle("間ずっと", ["間ずっと"])).toEqual([]);
  expect(kanaToParticle("一杯やる", ["一杯やる"])).toEqual([]);
  expect(kanaToParticle("その手", ["その手"])).toEqual([]);
  expect(kanaToParticle("月はじめ", ["月初め", "月はじめ"])).toEqual([]);
  expect(kanaToParticle("年がい", ["年甲斐", "年がい"])).toEqual([1]);
  expect(kanaToParticle("親もと", ["親元", "親もと"])).toEqual([1]);
  expect(kanaToParticle("見はり", ["見張り", "見はり"])).toEqual([1]);
  expect(kanaToParticle("角に", ["角煮"])).toEqual([1]);
  expect(kanaToParticle("出はじめ", ["出始め"])).toEqual([]);
});

describe("cutsKanjiWord", () => {
  const cuts = (marked: string, ...words: string[]) => {
    const start = marked.indexOf("[");
    const text = marked.replace(/[[\]]/g, "");
    const asked = new Set(kanjiWordsAtEdges(text, start, marked.indexOf("]") - 1));
    const isWord = (word: string) => {
      expect(asked).toContain(word);
      return words.includes(word);
    };
    return cutsKanjiWord(text, start, marked.indexOf("]") - 1, isWord, (form) =>
      words.includes(form),
    );
  };

  it("asks which word the kanji belong to", () => {
    expect(cuts("鉛[筆を置く]", "鉛", "鉛筆", "筆")).toBe(true);
    expect(cuts("今日[気がつく]", "今日", "気")).toBe(false);
    expect(cuts("先日[本を読む]", "先日", "日本", "本")).toBe(false);
    expect(cuts("日本[人気がある]", "日本", "日本人", "人気", "気")).toBe(false);
    expect(cuts("[その事]故", "事", "事故")).toBe(true);
    expect(cuts("[その時]計画", "時", "時計", "計画")).toBe(false);
  });

  it("leaves a verb its kanji", () => {
    expect(cuts("[お昼]食べた", "昼食")).toBe(true);
    expect(cuts("[お昼]食べた", "昼食", "食べた")).toBe(false);
    expect(cuts("頭[痛い]", "頭痛", "痛い")).toBe(false);
    expect(cuts("必[死に]", "必死", "死に")).toBe(true);
    expect(cuts("流[行ってくる]", "流行", "行って", "流行って")).toBe(true);
    expect(isClearlyVerbForm("食べる", ["past"])).toBe(true);
    expect(isClearlyVerbForm("験す", ["past"])).toBe(false);
    expect(isClearlyVerbForm("折る", ["masu-stem"])).toBe(false);
    expect(isClearlyVerbForm("止む", ["imperative"])).toBe(false);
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
