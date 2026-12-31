/**
 * Where a count ends, which word it is, and furigana for every way to write it.
 *
 * The counter table paid a counted form 420 on a tap, wherever it stood. So 五人
 * won inside 十五人, and a row for 二時 would win inside 二時間. The rows below are
 * laid over the installed table. 12時間 needs one with 時間, extended data v5 or later.
 */
import Database from "better-sqlite3";
import { afterAll, describe, expect, it } from "vitest";

import { DICT_DB_PATH, EXT_DB_PATH, hasBothDbs } from "../../../test/dictionary-db";
import { resolveFuriganaBatch } from "./furigana";
import { type LookupResult, selectionLookup, smartLookupWithOffset } from "./lookup";

const dict = hasBothDbs ? new Database(DICT_DB_PATH, { readonly: true }) : null;
const ext = hasBothDbs ? new Database(EXT_DB_PATH, { readonly: true }) : null;
afterAll(() => {
  dict?.close();
  ext?.close();
});

const ROWS = [
  { combined_kanji: "二時", reading: "にじ" },
  { combined_kanji: "二時間", reading: "にじかん" },
];

const wrap = (db: Database.Database, withoutCounter?: string) => ({
  async getAllAsync<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    if (withoutCounter && sql.includes("counter_readings") && params[0] === withoutCounter)
      return [];
    const rows = db.prepare(sql).all(...params) as T[];
    if (!sql.includes("counter_readings")) return rows;
    const laid = new Set(ROWS.map((row) => row.combined_kanji));
    const kept = (rows as typeof ROWS).filter((row) => !laid.has(row.combined_kanji));
    const added = ROWS.filter(
      (row) => params.includes(row.combined_kanji) || params.includes(row.reading),
    );
    return [...kept, ...added] as T[];
  },
  async getFirstAsync<T>(sql: string, params: unknown[] = []): Promise<T | null> {
    return (db.prepare(sql).get(...params) as T) ?? null;
  },
});

/** Tap the character after the bar: "十|五人目に". */
async function tap(marked: string, withoutCounter?: string): Promise<[string, string]> {
  const text = marked.replace("|", "");
  const counters = wrap(ext!, withoutCounter);
  const [result] = await smartLookupWithOffset(text, marked.indexOf("|"), wrap(dict!), counters);
  return [result.matchedText, result.entries[0].kana[0].text];
}

describe.skipIf(!hasBothDbs)("a count cut out of a longer one", () => {
  it("does not take the 二時 in 二時間", async () => {
    // Also where the table has no 時間 that would answer for the whole.
    expect(await tap("二|時間ほど", "時間")).toEqual(["時間", "じかん"]);
    expect(await tap("二|時間ほど")).toEqual(["二時間", "じかん"]);
  });

  it("still takes a count that stands alone", async () => {
    expect((await tap("一ヶ|月間も"))[0]).toBe("一ヶ月");
    expect((await tap("|3年間も"))[0]).toBe("3年");
    expect((await tap("生徒が|五人いる"))[0]).toBe("五人");
    expect((await tap("第|二回の"))[0]).toBe("二回");
  });
});

describe.skipIf(!hasBothDbs)("two words written like one count", () => {
  it.each([
    ["午後|二時に会おう", "二時", "にじ"],
    ["|2時まで", "2時", "にじ"],
    ["|1時だった", "1時", "いちじ"],
    ["|一時だった", "一時", "いちじ"],
    ["|1分だった", "1分", "いっぷん"],
    ["ちょうど|2分だった", "2分", "にふん"],
    ["徒歩|5分です", "5分", "ごふん"],
    ["|3分の間", "3分", "さんぷん"],
    ["|5分の休憩", "5分", "ごふん"],
    ["|3分の1", "3分の1", "さんぶんのいち"],
    ["|4分の3を", "4分", "しぶん"],
    ["|4分の三を", "4分", "しぶん"],
    ["|四分の一を", "四分", "しぶん"],
    ["天下を|三分した", "三分した", "さんぶん"],
    ["もう|十分だ", "十分", "じゅうぶん"],
    ["|1日中", "1日", "いちにち"],
  ])("in %s", async (marked, span, reading) => {
    expect(await tap(marked)).toEqual([span, reading]);
  });

  it.each([
    ["の1", "さんぶん"],
    ["の間", "さんぷん"],
  ])("a drag over the 3分 in 3分%s", async (suffix, reading) => {
    const found: LookupResult[] = [];
    await selectionLookup("3分", wrap(dict!), (result) => found.push(result), { suffix });
    expect(found[0].entries[0].kana[0].text).toBe(reading);
  });
});

describe.skipIf(!hasBothDbs)("a number of two digits", () => {
  it.each([
    ["|20歳以上", "20歳", "はたち"],
    ["2|0歳以上", "20歳", "はたち"],
    ["20|歳以上", "20歳", "はたち"],
    ["|24時間営業", "24時間", "にじゅうよじかん"],
    ["24時|間営業", "24時間", "にじゅうよじかん"],
    ["|20代後半", "20代", "にじゅうだい"],
    ["20|代後半", "20代", "にじゅうだい"],
    ["|11時半", "11時", "じゅういちじ"],
    ["|30分間", "30分", "さんじゅっぷん"],
    ["|27日", "27日", "にじゅうしちにち"],
    ["今|10時に", "10時", "じゅうじ"],
    ["日本1|0代", "10代", "じゅうだい"],
    ["10:3|0分に", "30分", "さんじゅっぷん"],
    // 24時間 is a word of its own, and this one opens the counter.
    ["|12時間", "12時間", "じかん"],
  ])("takes the word it begins in %s", async (marked, span, reading) => {
    expect(await tap(marked)).toEqual([span, reading]);
  });

  it.each([
    ["3.1|0人", "10", "じゅう"],
    ["1|10番", "110番", "ひゃくとおばん"],
    ["|10分野", "10", "じゅう"],
  ])("answers %s as before", async (marked, span, reading) => {
    expect(await tap(marked)).toEqual([span, reading]);
  });
});

describe.skipIf(!hasBothDbs)("furigana for one count written three ways", () => {
  it("reads all three", async () => {
    const surfaces = ["四頁", "4頁", "４頁"];
    const result = await resolveFuriganaBatch(surfaces, wrap(dict!), wrap(ext!));
    expect(surfaces.map((surface) => result[surface]?.fullKanaForm)).toEqual([
      "よんページ",
      "よんページ",
      "よんページ",
    ]);
  });
});
