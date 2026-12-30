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

describe.skipIf(!hasBothDbs)("the potential of an ichidan verb without the ら", () => {
  it.each([
    ["何も[食べれない]んだ。", "食べれない: 食べる"],
    ["車はどこで[借りれます]か？", "借りれます: 借りる"],
    ["彼女の言うことが[信じれない]。", "信じれない: 信じる"],
    ["口が[開けれない]の。", "開けれない: 開ける"],
    ["氷は彼の重さを[支えれなかった]。", "支えれなかった: 支える"],
    ["つまみ食いが、[やめれない]んだ。", "やめれない: 止める"],
    ["お金が[かけれる]のか、", "かけれる: 掛ける"],
  ])("%s is one word to every tap on it", async (sentence, expected) => {
    expect(await taps(sentence)).toEqual([expected]);
  });

  it.each([
    ["夜も[寝れない]。", ["寝れない: 寝れる"]],
    ["とても[切れない]。", ["切れない: 切れる"]],
    ["箱に[入れる]。", ["入れる: 入れる"]],
    ["行く[かもしれない]。", ["かもしれない: かも知れない"]],
    ["川が[流れる]。", ["流れる: 流れる"]],
    ["木が[倒れる]。", ["倒れる: 倒れる"]],
    ["私は[あきれた]。", ["あきれた: 呆れる"]],
    ["血に[まみれた]手", ["まみれた: 塗れる"]],
  ])("%s keeps its word", async (sentence, expected) => {
    expect(await taps(sentence)).toEqual(expected);
  });

  it("おきれい is お and 綺麗", async () => {
    expect(await taps("それは[お]きれいです。")).not.toContain("おきれ: 起きる");
  });

  it("a drag has 食べれない as one word", async () => {
    expect(await drag("魚は食べれないんだ。")).toContain("食べれない: 食べる");
  });
});
