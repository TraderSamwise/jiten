/**
 * Where a count ends, and which of its readings comes first.
 *
 * The counter table paid a counted form 420 on a tap, wherever it stood. So 五人
 * won inside 十五人, and a row for 二時 would win inside 二時間. The rows below are
 * laid over the installed table, so the suite does not depend on which one that is.
 */
import Database from "better-sqlite3";
import { afterAll, describe, expect, it } from "vitest";

import { DICT_DB_PATH, EXT_DB_PATH, hasBothDbs } from "../../../test/dictionary-db";
import { resolveFuriganaBatch } from "./furigana";
import { smartLookupWithOffset } from "./lookup";

const dict = hasBothDbs ? new Database(DICT_DB_PATH, { readonly: true }) : null;
const ext = hasBothDbs ? new Database(EXT_DB_PATH, { readonly: true }) : null;
afterAll(() => {
  dict?.close();
  ext?.close();
});

const ROWS = [
  { combined_kanji: "二時", reading: "にじ" },
  { combined_kanji: "二時間", reading: "にじかん" },
  { combined_kanji: "二分", reading: "にふん" },
  { combined_kanji: "三分", reading: "さんぷん" },
  { combined_kanji: "十分", reading: "じゅっぷん" },
  { combined_kanji: "何色", reading: "なんしょく" },
];

const wrap = (db: Database.Database) => ({
  async getAllAsync<T>(sql: string, params: unknown[] = []): Promise<T[]> {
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
async function tap(marked: string): Promise<[string, string]> {
  const text = marked.replace("|", "");
  const [result] = await smartLookupWithOffset(text, marked.indexOf("|"), wrap(dict!), wrap(ext!));
  return [result.matchedText, result.entries[0].kana[0].text];
}

describe.skipIf(!hasBothDbs)("a count cut out of a longer one", () => {
  it.each([
    ["十|五人目に", "十五", "じゅうご"],
    ["四|十人も前へ", "四十", "よんじゅう"],
    ["二|時間ほど", "時間", "じかん"],
  ])("does not take %s", async (marked, span, reading) => {
    expect(await tap(marked)).toEqual([span, reading]);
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
    ["|二時に着く", "二時", "にじ"],
    ["|三分待つ", "三分", "さんぷん"],
    ["もう|十分だ", "十分", "じゅうぶん"],
    ["国を|二分する", "二分する", "にぶん"],
    ["|2分待つ", "2分", "にふん"],
    ["|何色が好き", "何色", "なにいろ"],
  ])("in %s", async (marked, span, reading) => {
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
