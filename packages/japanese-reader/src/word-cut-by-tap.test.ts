/** A tap does not answer a word that begins inside the word before it, 食前 in 朝食前, where the page has 朝食. */
import Database from "better-sqlite3";
import { afterAll, describe, expect, it } from "vitest";

import { DICT_DB_PATH, EXT_DB_PATH, hasBothDbs } from "../../../test/dictionary-db";
import type { ReaderSqlDb } from "./backend";
import { wordOnPageAround } from "./furigana";
import { autoLookupWithOffset, smartLookupWithOffset } from "./lookup";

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

/** What a tap on the character in brackets answers, which is the same in automatic and in word mode. */
async function tap(sentence: string) {
  const at = sentence.indexOf("[");
  const text = sentence.replace(/[[\]]/g, "");
  const [auto] = await autoLookupWithOffset(text, at, wrap(dict!), wrap(ext!));
  const [word] = await smartLookupWithOffset(text, at, wrap(dict!), wrap(ext!));
  expect(auto.matchedText).toBe(word.matchedText);
  return auto.matchedText;
}

describe.skipIf(!hasBothDbs)("a word that begins inside the word before it", () => {
  it.each([
    ["朝[食]前に薬を飲む", "朝食"],
    ["朝食[前]に薬を飲む", "前に"],
    ["旅行[中]に財布をなくした", "中"],
    ["男の[子]達が走る", "男の子"],
    ["男の子[達]が走る", "達"],
    ["昨[夜]遅く着いた", "昨夜"],
    ["昨夜[遅]く着いた", "遅く"],
  ])("is not the answer in %s", async (sentence, answer) => {
    expect(await tap(sentence)).toBe(answer);
  });

  it.each([
    ["友人[達]と会う", "達"],
    ["大西洋[上]に浮かぶ", "上"],
  ])(
    "is not the answer either if it is a common word and a suffix is left: %s",
    async (sentence, answer) => {
      expect(await tap(sentence)).toBe(answer);
    },
  );

  it.each([
    ["楽しい高校生[活]だった", "生活"],
    ["駐車場[所]を探す", "場所"],
    ["日本人[気]がある", "人気がある"],
    ["泰軒[先]生が来た", "先生"],
    ["この間[違]いを直す", "間違い"],
    ["全人[類]の夢", "人類"],
  ])("is the answer if it is a common word and rather meant: %s", async (sentence, answer) => {
    expect(await tap(sentence)).toBe(answer);
  });

  it.each([
    ["先週[末]に会った", "週末"],
    ["御家[老]が来た", "家老"],
    ["これで何回[目]ですか", "回目"],
  ])("stays the answer in %s", async (sentence, answer) => {
    expect(await tap(sentence)).toBe(answer);
  });

  it("is asked of the page, which has a front in kana with the word", async () => {
    const around = (text: string, at: number) => wordOnPageAround(text, at, wrap(dict!));
    expect(await around("明日朝食前に", 3)).toEqual({ start: 2, end: 4 });
    expect(await around("この女の子達は", 4)).toEqual({ start: 2, end: 5 });
    expect(await around("<b>&朝食前", 5)).toEqual({ start: 4, end: 6 });
    expect(await around("明日朝食前に", 2)).toBeNull();
  });
});
