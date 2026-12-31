import Database from "better-sqlite3";
import { afterAll, describe, expect, it } from "vitest";

import { DICT_DB_PATH, EXT_DB_PATH, hasBothDbs } from "../../../test/dictionary-db";
import type { ReaderSqlDb } from "./backend";
import { autoLookupWithOffset, nameLookupWithOffset } from "./lookup";

const dict = hasBothDbs ? new Database(DICT_DB_PATH, { readonly: true }) : null;
const ext = hasBothDbs ? new Database(EXT_DB_PATH, { readonly: true }) : null;
afterAll(() => {
  dict?.close();
  ext?.close();
});
const wrap = (db: Database.Database): ReaderSqlDb => ({
  async getAllAsync<T>(sql: string, params?: unknown[]): Promise<T[]> {
    return db.prepare(sql).all(...(params ?? [])) as T[];
  },
  async getFirstAsync<T>(sql: string, params?: unknown[]): Promise<T | null> {
    return (db.prepare(sql).get(...(params ?? [])) as T) ?? null;
  },
});

/** What a tap in automatic mode finds on each character in brackets, once each, with its kind. */
async function taps(sentence: string, extDb: ReaderSqlDb | null = wrap(ext!)) {
  const [before, part] = sentence.split(/[[\]]/);
  const text = sentence.replace(/[[\]]/g, "");
  const found = new Set<string>();
  for (let i = 0; i < part.length; i++) {
    const [top] = await autoLookupWithOffset(text, before.length + i, wrap(dict!), extDb);
    found.add(`${top.matchedText} ${top.lookupKind}`);
  }
  return [...found];
}

describe.skipIf(!hasBothDbs)("a name in hiragana in automatic mode", () => {
  it.each([
    ["率直に言う[こと]は悪くない。", ["こと word"]],
    ["名前聞いた[ことない]。", ["こと word", "ない word"]],
    ["そんな[こと]なら行く。", ["こと word"]],
    ["食べたこと[あるの]？", ["ある word", "の word"]],
    ["彼に涙を見せ[まい]と顔を背けた。", ["まい word"]],
    ["お母さん[はみんな]の味方だ。", ["は word", "みんな word"]],
    ["言った[こと]はちゃんとやれよ。", ["こと word"]],
    ["そんな[こと]はさんざん聞いた。", ["こと word"]],
    // Names that begin inside a run of letters.
    ["もっ[ともこ]れを見て。", ["もっとも word", "これ word"]],
  ])("%s has no name", async (sentence, words) => {
    expect(await taps(sentence)).toEqual(words);
  });

  it.each([
    ["やくざが[ひろし]に試練を課した。", "ひろし name"],
    ["[あきら]は彼の父が学生時代に会った。", "あきら name"],
    ["田中[まゆみ]氏の著書", "まゆみ name"],
    ["妹の[たえこ]が笑う。", "たえこ name"],
    ["[まいこ]とあった。", "まいこ name"],
    ["妹の[れいこ]とも会った。", "れいこ name"],
    ["[せいこ]とは友達だ。", "せいこ name"],
    ["昨日[ともこ]と会った。", "ともこ name"],
    ["友達[ともこ]の家へ行く。", "ともこ name"],
    ["駅で[はるこ]に会った。", "はるこ name"],
    ["昨日[あやか]に会った。", "あやか name"],
    ["昨日[あすか]も来たよ。", "あすか name"],
    ["友達[まゆみ]なら知ってる。", "まゆみ name"],
    ["友達[ともこ]まで泣いた。", "ともこ name"],
    ["[ことね]ちゃんが笑う。", "ことね name"],
    ["そこに「[おらい]さん」がいた。", "おらい name"],
    ["[ひまり]ちゃんと遊んだ。", "ひまり name"],
    ["[みなとみらい]を歩く。", "みなとみらい name"],
    ["[えびの]は宮崎にある。", "えびの name"],
    ["[うきは]市は福岡にある。", "うきは name"],
  ])("%s has one on its first character", async (sentence, name) => {
    expect((await taps(sentence))[0]).toBe(name);
  });

  it.each([
    ["[その子]は笑った。", ["その word", "子 word"]],
    ["私は[その絵]を見た。", ["その word", "絵 word"]],
    ["[家の前]で待つ。", ["家 word", "の word", "前 word"]],
    ["[栗の木]がある。", ["栗 word", "の word", "木 word"]],
  ])("%s is words with の and no name", async (sentence, words) => {
    expect(await taps(sentence)).toEqual(words);
  });

  it.each([
    ["[その子]さんは笑った。", "その子 name"],
    ["[仲の町]に住む。", "仲の町 name"],
    ["[江の島]へ行く。", "江の島 name"],
    ["[宮の前]駅で降りる。", "宮の前 name"],
  ])("%s is a name with の", async (sentence, name) => {
    expect(await taps(sentence)).toEqual([name]);
  });

  it("puts the name second where it gives way to a word", async () => {
    const found = await autoLookupWithOffset("宮の前で降りる。", 0, wrap(dict!), wrap(ext!));
    expect(found.map((r) => `${r.matchedText} ${r.lookupKind}`)).toEqual([
      "宮 word",
      "宮の前 name",
    ]);
  });

  it("takes ことね for こと and ね without a title, as it was seen too seldom", async () => {
    expect(await taps("[ことね]が笑う。")).toEqual(["こと word", "ね word"]);
  });

  it("does not ask in name mode, where somebody wants a name", async () => {
    const [name] = await nameLookupWithOffset("あの人のことは嫌いだ。", 4, wrap(ext!));
    expect(name.matchedText).toBe("ことは");
    expect(name.lookupKind).toBe("name");
  });

  it("keeps the name where the dictionary has no counts yet, or fails to tell", async () => {
    const full = wrap(ext!);
    const withoutCounts: ReaderSqlDb = {
      ...full,
      getAllAsync: async <T>(sql: string, params?: unknown[]) =>
        /table_info/.test(sql) ? [] : full.getAllAsync<T>(sql, params),
    };
    const failing: ReaderSqlDb = {
      ...full,
      getFirstAsync: async <T>(sql: string, params?: unknown[]) => {
        if (/SUM\(name_freq\)/.test(sql)) throw new Error("closed");
        return full.getFirstAsync<T>(sql, params);
      },
    };
    expect(await taps("言う[こと]は悪くない。", withoutCounts)).toEqual(["ことは name"]);
    expect(await taps("言う[こと]は悪くない。", failing)).toEqual(["ことは name"]);
  });

  it("answers with words where there is no extended dictionary", async () => {
    expect(await taps("言う[こと]は悪くない。", null)).toEqual(["こと word"]);
  });
});
