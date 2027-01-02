/** 五分間 is ごふんかん and not ごぶかん, ６月末 ろくがつまつ, and 10日付 とおかづけ. */
import Database from "better-sqlite3";
import { afterAll, describe, expect, it } from "vitest";

import { DICT_DB_PATH, EXT_DB_PATH, hasBothDbs } from "../../../test/dictionary-db";
import type { ReaderSqlDb } from "./backend";
import { countInPlace, readingBehindTime } from "./counts";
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
  ])("a tap at %s answers %s", async (marked, matched, kana) => {
    const text = marked.replace("|", "");
    const [top] = await autoLookupWithOffset(text, marked.indexOf("|"), wrap(dict!), wrap(ext!));
    expect([top.matchedText, top.entries[0].kana[0].text]).toEqual([matched, kana]);
  });
});
