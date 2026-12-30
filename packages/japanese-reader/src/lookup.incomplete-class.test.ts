import Database from "better-sqlite3";
import { afterAll, describe, expect, it } from "vitest";

import { DICT_DB_PATH, EXT_DB_PATH, hasBothDbs } from "../../../test/dictionary-db";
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

describe.skipIf(!hasBothDbs)("a word whose tags name no class that inflects", () => {
  it.each([
    ["それは[ひどすぎた]と思う。", "ひどすぎた: 酷すぎる"],
    ["注文するには[早すぎます]か。", "早すぎます: 早過ぎる"],
    ["それを[なし得た]人", "なし得た: なし得る"],
    ["無しと[信ずれば]無し。", "信ずれば: 信ずる"],
  ])("%s is one word to every tap on it", async (sentence, expected) => {
    expect(await taps(sentence)).toEqual([expected]);
  });

  it("し得なかった is し得る, from its first character", async () => {
    expect((await taps("理解[し]得なかった。"))[0]).toBe("し得なかった: し得る");
  });

  it("a drag over a sentence has 酷すぎる, and not 火 and 途", async () => {
    const words = await drag("それはひどすぎたと思う。");
    expect(words).toContain("ひどすぎた: 酷すぎる");
    expect(words.filter((word) => /火|途|過ぎる/.test(word.split(": ")[1]))).toEqual([]);
  });

  it.each([
    ["たら、[そう言って]くれ。", ["そう: そう", "言って: 言う"]],
    ["大阪の[間にあります]。", ["間: 間", "に: に", "あります: 有る"]],
    ["便りは[全然なかった]。", ["全然: 全然", "なかった: 無い"]],
    ["行く[って言った]のに。", ["って: って", "言った: 言う"]],
    ["[人気のあった]店", ["人気: 人気", "の: 乃", "あった: 有る"]],
    ["そう[ざあました]わね。", ["ざ: ざあ", "あました: 余す"]],
    ["残雪な[お]うずたかし。", ["なお: 尚"]],
  ])("%s is not one word", async (sentence, expected) => {
    expect(await taps(sentence)).toEqual(expected);
  });

  it("信ずた is no form of 信ずる", async () => {
    expect(await taps("無しと[信]ずた。")).not.toContain("信ずた: 信ずる");
  });
});
