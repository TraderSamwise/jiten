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

describe.skipIf(!hasBothDbs)("a noun with する that is a form of a common verb", () => {
  it.each([
    ["先生が[話している]途中で、", "話している: 話す"],
    ["トムがオランダ語[話してる]！", "話してる: 話す"],
    ["私は洗濯機を[直している]。", "直している: 直す"],
    ["つまらない人物と[みなしている]。", "みなしている: 見なす"],
    ["大いに[尽くしている]。", "尽くしている: 尽くす"],
    ["草履の鼻緒を[なおしている]。", "なおしている: 直す"],
    // Here 話 is the noun, but nothing in front is asked. 何の話してた is 話す as well.
    ["みんな何の[話してる]の？", "話してる: 話す"],
  ])("%s is the verb, to every tap on it", async (sentence, expected) => {
    expect(await taps(sentence)).toEqual([expected]);
  });

  it.each([
    ["[こうしている]間にも", ["こうしている: 斯う"]],
    ["[勉強している]。", ["勉強している: 勉強"]],
    ["[仲良くしよう]。", ["仲良くしよう: 仲良く"]],
    ["落ちたり[もしている]。", ["も: も", "している: 為る"]],
    ["[もうしてる]よ。", ["もうしてる: もう"]],
    ["同じ失敗を[またしている]。", ["またしている: 又"]],
  ])("%s keeps its words", async (sentence, expected) => {
    expect(await taps(sentence)).toEqual(expected);
  });

  it("a drag has 話している of 話す", async () => {
    expect(await drag("先生が話しているのを聞く。")).toContain("話している: 話す");
    expect(await drag("話している")).toEqual(["話している: 話す"]);
  });
});
