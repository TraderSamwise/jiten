/**
 * What a counter's reading may do to a tap.
 *
 * The counter table is matched by kanji and by kana, and a match used to pay
 * any entry that merely SOUNDS like the counted form: との is 十幅, so 殿 won
 * 彼との約束. The table's own mistakes hid it: with 十幅 misread as じゅうの
 * nobody saw 殿, and with 何舗 misread as なんぼ the word 何ぼ was found by luck.
 *
 * Each case therefore runs with the corrected reading laid over whatever table
 * is installed, so the suite does not depend on which one that is.
 */
import Database from "better-sqlite3";
import { afterAll, describe, expect, it } from "vitest";

import { DICT_DB_PATH, EXT_DB_PATH, hasBothDbs } from "../../../test/dictionary-db";
import { smartLookupWithOffset } from "./lookup";

const dict = hasBothDbs ? new Database(DICT_DB_PATH, { readonly: true }) : null;
const ext = hasBothDbs ? new Database(EXT_DB_PATH, { readonly: true }) : null;
afterAll(() => {
  dict?.close();
  ext?.close();
});

type CounterRow = { combined_kanji: string; reading: string };

const CORRECTED: CounterRow[] = [
  { combined_kanji: "十幅", reading: "との" },
  { combined_kanji: "三幅", reading: "みの" },
  { combined_kanji: "三柱", reading: "みはしら" },
  { combined_kanji: "一杯", reading: "ひとはた" },
  { combined_kanji: "何舗", reading: "なんぽ" },
  { combined_kanji: "三回", reading: "さんかい" },
  { combined_kanji: "三階", reading: "さんがい" },
  { combined_kanji: "五月", reading: "ごがつ" },
  { combined_kanji: "九月", reading: "くがつ" },
  { combined_kanji: "九時", reading: "くじ" },
];

const wrap = (db: Database.Database) => ({
  async getAllAsync<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    const rows = db.prepare(sql).all(...params) as T[];
    if (!sql.includes("counter_readings")) return rows;
    const kept = (rows as CounterRow[]).filter((row) => row.combined_kanji !== "何舗");
    const added = CORRECTED.filter(
      (row) => params.includes(row.combined_kanji) || params.includes(row.reading),
    );
    return [...kept, ...added] as T[];
  },
  async getFirstAsync<T>(sql: string, params: unknown[] = []): Promise<T | null> {
    return (db.prepare(sql).get(...params) as T) ?? null;
  },
});

/** Tap the character after the bar: "彼|との約束". */
async function tap(marked: string): Promise<{ span?: string; head?: string }> {
  const at = marked.indexOf("|");
  const [result] = await smartLookupWithOffset(
    marked.replace("|", ""),
    at,
    wrap(dict!),
    wrap(ext!),
  );
  const entry = result?.entries[0];
  return { span: result?.matchedText, head: entry?.kanji[0]?.text ?? entry?.kana[0]?.text };
}

describe.skipIf(!hasBothDbs)("a word that only sounds like a counted form", () => {
  it.each([
    ["彼|との約束", "と"],
    ["なじ|みの芸者", "なじみ"],
    ["きみ|はしらない", "はしらない"],
    ["ひと|はたらく", "はたらく"],
    ["おれを見る度に|こいつは", "こいつ"],
    ["教育のない婆|さんだから", "婆さん"],
  ])("does not take %s", async (marked, span) => {
    expect((await tap(marked)).span).toBe(span);
  });
});

describe.skipIf(!hasBothDbs)("a counted form written in kana", () => {
  it.each([
    ["|ろくにんのひと", "ろくにん"],
    ["|いちばんめのひと", "いちばんめ"],
    ["|さんにんのこども", "さんにん"],
    ["|はつかかん", "はつか"],
    ["|いっかいだけ", "いっかい"],
    // 一刻 and 一人で are longer words, but no counts.
    ["|いっこください", "いっこ"],
    ["|ひとりです", "ひとり"],
  ])("is still found in %s", async (marked, span) => {
    expect((await tap(marked)).span).toBe(span);
  });

  it("is not cut out of the front of a word that reads as a longer count", async () => {
    expect((await tap("|いっぽうで")).head).toBe("一方");
    expect((await tap("|ごかいをまねく")).head).toBe("誤解");
  });
});

describe.skipIf(!hasBothDbs)("a count that is only the seam of other words", () => {
  it.each([
    ["おとう|さんがいない", "おとうさん"],
    ["おとうさんが|いない", "いない"],
    ["りん|ごがついた", "りんご"],
    ["りんごが|ついた", "ついた"],
    ["ぼ|くがつくった", "ぼく"],
    ["ぼくが|つくった", "つくった"],
    ["おかあ|さんかいもの", "おかあさん"],
    ["おかあさん|かいもの", "かいもの"],
    ["お客|さんがいない", "お客さん"],
    ["|くじらがいる", "くじら"],
    ["も|くじをみる", "もくじ"],
  ])("loses in %s", async (marked, span) => {
    expect((await tap(marked)).span).toBe(span);
  });

  it.each([
    ["もう|いっかいみた", "もういっかい"],
    ["もう|いっぽんください", "いっぽん"],
    ["きょう|いっかいみた", "いっかい"],
    ["わたしは|いっかいみた", "いっかい"],
    ["ここに|さんにんいる", "さんにん"],
    ["まだ|さんにんいる", "さんにん"],
    ["やく|いちじかん", "いちじかん"],
    // 一寸 is no row of the table, so this is a word and not a count.
    ["生徒の一人がち|ょっとこの問題を", "ちょっと"],
  ])("wins behind a finished word in %s", async (marked, span) => {
    expect((await tap(marked)).span).toBe(span);
  });
});

describe.skipIf(!hasBothDbs)("何 and what follows it, written in kana", () => {
  it.each([
    ["|なんぼでもある", "何ぼ"],
    ["これなん|ぼや", "何ぼ"],
    ["|なんのためにきたの", "何の"],
    ["毒でした|なんて", "何て"],
  ])("is one word in %s", async (marked, head) => {
    expect((await tap(marked)).head).toBe(head);
  });

  it("does not reach into でしょう", async () => {
    expect((await tap("きれいなん|でしょう")).span).toBe("でしょう");
  });
});
