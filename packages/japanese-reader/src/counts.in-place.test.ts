/** 五分間 is ごふんかん and not ごぶかん, ６月末 ろくがつまつ, and 10日付 とおかづけ. */
import Database from "better-sqlite3";
import { afterAll, describe, expect, it } from "vitest";

import { DICT_DB_PATH, EXT_DB_PATH, hasBothDbs } from "../../../test/dictionary-db";
import type { ReaderSqlDb } from "./backend";
import { countInPlace } from "./count-in-place";
import { readingBehindTime } from "./counts";
import { applyFuriganaToHtml, extractSurfacesFromHtml, resolveFuriganaBatch } from "./furigana";
import { defaultReaderFuriganaSettings } from "./furigana-types";
import { autoLookupWithOffset } from "./lookup";

describe("the rules", () => {
  it.each([
    ["", "五分", "間待つ", "ごふん"],
    ["", "十分", "後に着く", "じゅっぷん"],
    ["", "十分", "ほど待つ", "じゅっぷん"],
    ["", "二十分", "おきに", "にじゅっぷん"],
    ["あと", "三分", "で終わる", "さんぷん"],
    ["", "一分", "ほど減った", null],
    ["", "十分", "間に合う", null],
    ["", "十分", "後悔した", null],
    ["", "十分", "前向きだ", null],
    ["", "十分", "前もって", null],
    ["", "十分", "間隔をあけて", null],
    ["", "十分", "間隔で", "じゅっぷん"],
    ["打率三割", "五分", "前後", null],
    ["三十七度", "五分", "ほど", null],
    ["一日一度", "五分", "間走る", "ごふん"],
    ["あと", "四分", "の三", null],
    ["あと", "二分", "のちに", "にふん"],
    ["", "三分", "で十分だ", null],
    ["", "一月", "末の寒さ", "いちがつ"],
    ["", "一月", "前の話", null],
    ["昭和三年", "一月", "に出た", "いちがつ"],
    ["", "一月", "三日の朝", "いちがつ"],
    ["", "一月", "ほどいた", null],
    ["", "五分", "待った", "ごふん"],
    ["", "五分", "遅れた", "ごふん"],
    ["二時", "五分", "の列車", "ごふん"],
    ["駅から歩いて", "五分", "だ", "ごふん"],
    ["歩いて", "十分", "だ", null],
    ["", "五分", "休む", "ごふん"],
    ["", "十分", "休んだ", null],
    ["", "三分", "の一", null],
    ["", "四五分", "経つと", "しごふん"],
    ["", "二三分", "待つ", "にさんぷん"],
    ["", "四十五分", "待つ", "よんじゅうごふん"],
    ["八時", "四十分", "発", "よんじゅっぷん"],
    ["八時", "七十分", "待つ", "ななじゅっぷん"],
    ["", "五分", "咲きの桜", null],
    ["一両", "一分", "かかる", null],
    ["五", "一日", "", null],
    ["五月", "一日", "の朝", "ついたち"],
    ["先月", "一日", "に", "ついたち"],
    ["", "一日", "休む", null],
    ["", "三十日", "で返す", "さんじゅうにち"],
    ["大", "三十日", "の夜", null],
    ["", "五十日", "かかった", "ごじゅうにち"],
    ["", "五十日", "は道が渋滞する", null],
    ["午後", "一時に", "会う", "いちじ"],
    ["", "一時に", "笑い出した", null],
    ["", "一行", "目を読む", "いちぎょう"],
    ["", "一行", "は宿に着いた", null],
    ["六畳", "一間", "に住む", "ひとま"],
    ["", "二十年", "前", "にじゅうねん"],
    ["", "百歳", "まで", "ひゃくさい"],
    ["", "四十日", "の旅", "よんじゅうにち"],
    ["", "一月", "になると寒い", "いちがつ"],
    ["越してきて", "一月", "になる", null],
    ["もう", "一月", "になる", null],
    ["もう", "十分", "待った", null],
    ["", "十分", "待って出た", "じゅっぷん"],
    ["今月", "一日", "も休まない", null],
    ["来月", "一日", "付で移る", "ついたち"],
    ["客が", "一時に", "来た", null],
    ["最初の", "一行", "が着く", null],
    ["最後の", "一行", "を読む", "いちぎょう"],
    ["四畳半", "一間", "に住む", "ひとま"],
  ])("%s|%s|%s is %s", (before, count, behind, reading) => {
    expect(countInPlace(count, before, behind)).toBe(reading);
  });

  it.each([
    ["６月", "末", "まつ"],
    ["三年", "末", "まつ"],
    ["その", "末", null],
    ["10日", "付", "づけ"],
    ["受", "付", null],
  ])("%s|%s is %s", (before, char, reading) => {
    expect(readingBehindTime(before, char)).toBe(reading);
  });
});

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
const levels = { n5: true, n4: true, n3: true, n2: true, n1: true, nonJouyou: true };
const every = { all: true, chars: new Set<string>() };

describe.skipIf(!hasBothDbs)("with the dictionary", () => {
  it.each([
    "五分[ごふん]間[かん]待[ま]つ。",
    "十分[じゅうぶん]間に合[まにあ]う。",
    "五分五分[ごぶごぶ]だ。",
    "６月[ろくがつ]末[まつ]に来[き]た。",
    "四月[しがつ]末日[まつじつ]まで。",
    "９日[ここのか]付[づけ]のお手紙[てがみ]",
    "10日[とおか]付[づ]けで辞[や]めた。",
    "10日[とおか]付[つ]けたまま。",
    "日記[にっき]を三日[みっか]付[つ]け忘[わす]れた。",
    "二十年[にじゅうねん]前[まえ]の話[はなし]だ。",
    "祖母[そぼ]は百歳[ひゃくさい]まで生[い]きた。",
    "完成[かんせい]に五十日[ごじゅうにち]かかった。",
    "四十[よんじゅう]日[にち]の旅[たび]だ。",
    "午後[ごご]一時[いちじ]に会[あ]う。",
    "五月[ごがつ]一日[ついたち]は休[やす]みだ。",
  ])("the page reads %s", async (page) => {
    const html = `<p>${page.replace(/\[.*?\]/g, "")}</p>`;
    const found = await resolveFuriganaBatch(
      extractSurfacesFromHtml(html, every),
      wrap(dict!),
      wrap(ext!),
      { includeNames: false, includeCounters: false },
    );
    const painted = applyFuriganaToHtml(html, new Map(Object.entries(found)), every, {
      ...defaultReaderFuriganaSettings,
      sourceDefault: true,
      ruleLevels: { ...defaultReaderFuriganaSettings.ruleLevels, matchAnyKanji: levels },
    });
    const plain = painted.replace(/<ruby[^>]*>(.*?)<rt>(.*?)<\/rt><\/ruby>/g, "$1[$2]");
    expect(plain.replace(/<[^>]*>/g, "")).toBe(page);
  });

  it.each([
    ["|五分間待つ。", "五分", "ごふん"],
    ["6月|末に来た。", "末", "まつ"],
    ["9日|付のお手紙", "付", "づけ"],
    ["|五分の魂", "五分", "ごぶ"],
    ["|二十年前の話だ。", "二十年", "にじゅうねん"],
    ["|百歳まで生きた。", "百歳", "ひゃくさい"],
    ["|五十日かかった。", "五十", "ごじゅう"],
    ["午後|一時に会う。", "一時", "いちじ"],
    ["|午後一時に会う。", "午後", "ごご"],
    ["五月|一日は休みだ。", "一日", "ついたち"],
  ])("a tap at %s answers %s", async (marked, matched, kana) => {
    const text = marked.replace("|", "");
    const [top] = await autoLookupWithOffset(text, marked.indexOf("|"), wrap(dict!), wrap(ext!));
    const reading = top.countReading ?? top.entries[0].kana[0].text;
    expect([top.matchedText, reading]).toEqual([matched, kana]);
  });
});
