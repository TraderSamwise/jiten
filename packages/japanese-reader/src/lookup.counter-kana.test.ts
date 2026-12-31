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
  { combined_kanji: "一時間", reading: "いちじかん" },
  { combined_kanji: "三階", reading: "さんがい" },
  { combined_kanji: "一箱", reading: "ひとはこ" },
  { combined_kanji: "三月", reading: "さんがつ" },
  { combined_kanji: "五月", reading: "ごがつ" },
  { combined_kanji: "六月", reading: "ろくがつ" },
  { combined_kanji: "九月", reading: "くがつ" },
  { combined_kanji: "十月", reading: "じゅうがつ" },
  { combined_kanji: "三割", reading: "さんわり" },
  { combined_kanji: "五割", reading: "ごわり" },
  { combined_kanji: "一文字", reading: "ひともじ" },
  { combined_kanji: "二種", reading: "にしゅ" },
  { combined_kanji: "三種", reading: "さんしゅ" },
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

describe.skipIf(!hasBothDbs)("a count of one or two kana", () => {
  it.each([
    ["|くじらがいる", "くじら"],
    ["も|くじをみる", "もくじ"],
    ["ふたりに|かった", "かった"],
    ["寝る時|にどんどん", "に"],
  ])("does not win across the words in %s", async (marked, span) => {
    expect((await tap(marked)).span).toBe(span);
  });

  it.each([
    ["|にどだけ", "にど"],
    ["|くじ", "くじ"],
  ])("is still found in %s", async (marked, span) => {
    expect((await tap(marked)).span).toBe(span);
  });
});

// Looking for a word that runs into the count lost these: からい, 弟 (てい), 今朝.
describe.skipIf(!hasBothDbs)("a longer count behind another word", () => {
  it.each([
    ["駅から|いちじかんかかる", "いちじかん"],
    ["さむいから|いちまいきる", "いちまい"],
    ["食べて|いっかいやすむ", "いっかい"],
    ["駅だけ|さんにんです", "さんにん"],
    ["わたしは|いっかいみた", "いっかい"],
  ])("is found in %s", async (marked, span) => {
    expect((await tap(marked)).span).toBe(span);
  });
});

describe.skipIf(!hasBothDbs)("a count that everyday kana runs into", () => {
  it.each([
    ["おとう|さんがいない", "おとうさん"],
    ["おとうさんが|いない", "いない"],
    ["りん|ごがついた", "りんご"],
    ["ぼ|くがつくった", "ぼく"],
    ["ぼくが|つくった", "つくった"],
    ["この|ひとはこない", "このひと"],
    ["おとう|さんがつくった", "おとうさん"],
    ["き|ろくがつづく", "きろく"],
    ["たい|じゅうがついた", "たいじゅう"],
    ["おばあ|さんわりとげんき", "おばあさん"],
    ["たまご|わりとたかい", "わりと"],
    ["あの|ひともじぶんでつくる", "あのひと"],
    ["うちに|しゅじんがいる", "しゅじん"],
    ["たなかさん|しゅっぱつです", "しゅっぱつ"],
  ])("does not win in %s", async (marked, span) => {
    expect((await tap(marked)).span).toBe(span);
  });

  it.each([
    ["|ごがつにいく", "ごがつ"],
    ["|くがつです", "くがつ"],
    ["|さんがつです", "さんがつ"],
    ["|さんわりです", "さんわり"],
    ["|さんがいにいる", "さんがい"],
    ["みかんが|ひとはこある", "ひとはこ"],
    ["|三階にいる", "三階"],
    ["|一箱ください", "一箱"],
    ["5|月に行く", "5月"],
    ["3|割です", "3割"],
    ["2|種です", "2種"],
  ])("is found where it is meant, in %s", async (marked, span) => {
    expect((await tap(marked)).span).toBe(span);
  });
});

describe.skipIf(!hasBothDbs)("何 and what follows it, written in kana", () => {
  it.each([
    ["|なんぼでもある", "何ぼ"],
    ["これなん|ぼや", "何ぼ"],
    ["|なんのためにきたの", "何の"],
    // The particle, and 何て where a clause begins.
    ["毒でした|なんて", "なんて"],
    ["|なんてきれい", "何て"],
  ])("is one word in %s", async (marked, head) => {
    expect((await tap(marked)).head).toBe(head);
  });

  it("does not reach into でしょう", async () => {
    expect((await tap("きれいなん|でしょう")).span).toBe("でしょう");
  });
});
