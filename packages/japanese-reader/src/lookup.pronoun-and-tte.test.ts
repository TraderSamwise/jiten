import Database from "better-sqlite3";
import { afterAll, describe, expect, it } from "vitest";

import { DICT_DB_PATH, EXT_DB_PATH, hasBothDbs } from "../../../test/dictionary-db";
import { autoLookupWithOffset, selectionLookup, smartLookupWithOffset } from "./lookup";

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

/** What a tap finds on each character in brackets, once each. */
async function taps(sentence: string, lookup = smartLookupWithOffset) {
  const [before, part] = sentence.split(/[[\]]/);
  const text = sentence.replace(/[[\]]/g, "");
  const found = new Set<string>();
  for (let i = 0; i < part.length; i++) {
    const [top] = await lookup(text, before.length + i, wrap(dict!), wrap(ext!));
    found.add(top.matchedText);
  }
  return [...found];
}

async function drag(sentence: string) {
  const [prefix, part, suffix] = sentence.split(/[[\]]/);
  const found: string[] = [];
  const options = { prefix, suffix, extendedDb: wrap(ext!) };
  await selectionLookup(part, wrap(dict!), (result) => found.push(result.matchedText), options);
  return found;
}

describe.skipIf(!hasBothDbs)("って behind a pronoun in kana", () => {
  it.each([
    "これ",
    "それ",
    "あれ",
    "どれ",
    "ここ",
    "いつ",
    "わたし",
    "あなた",
    "おれ",
    "みんな",
    "ぼく",
    "おまえ",
    "かれ",
    "やつ",
    "うち",
  ])("%s", async (pronoun) => {
    for (const after of ["何？", "いいね", "、本当？"]) {
      for (const lookup of [smartLookupWithOffset, autoLookupWithOffset]) {
        expect(await taps(`${pronoun}[って]${after}`, lookup)).toEqual(["って"]);
        expect(await taps(`[${pronoun}]って${after}`, lookup)).toEqual([pronoun]);
      }
    }
  });

  it.each([
    ["私たち[って]運が悪いと思う。", ["って"]],
    ["艇を[あやつって]いて", ["あやつっていて"]],
    ["これ[って言う]のが選べない。", ["って言う"]],
    ["肩が[こって]つらい。", ["肩がこって"]],
    ["肩[こって]る？", ["こってる"]],
    ["首どこ[こって]る？", ["こってる"]],
    ["それ[取って]くれる？", ["取って"]],
    ["これ[知って]る？", ["知ってる"]],
  ])("%s", async (sentence, words) => {
    expect(await taps(sentence)).toEqual(words);
  });

  it.each([
    ["ねえ、[これって]何？", ["これ", "って"]],
    ["ねえ、[これ]って何？", ["これ"]],
    ["ねえ、こ[れって]何？", ["これ", "って"]],
    ["ねえ、それ[って]何？", ["って"]],
    ["肩が[こって]つらい。", ["肩がこって"]],
  ])("a drag over %s", async (sentence, words) => {
    expect(await drag(sentence)).toEqual(words);
  });
});
