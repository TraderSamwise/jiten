/** 三軒 is さんげん and 六杯 ろっぱい, one reading over the whole count, and 本 behind 何 is ぼん. */
import Database from "better-sqlite3";
import { afterAll, describe, expect, it } from "vitest";

import { DICT_DB_PATH, EXT_DB_PATH, hasBothDbs } from "../../../test/dictionary-db";
import type { ReaderSqlDb } from "./backend";
import { countAt, counterBehindNumber, counterOnPage } from "./counts";
import { applyFuriganaToHtml, extractSurfacesFromHtml, resolveFuriganaBatch } from "./furigana";
import { defaultReaderFuriganaSettings } from "./furigana-types";
import { autoLookupWithOffset } from "./lookup";

describe("the rules", () => {
  it.each([
    ["何", "本", "ぼん", "ほん"],
    ["何", "軒", "げん", "けん"],
    ["何", "羽", "わ", "わ"],
    ["数", "杯", "はい", "はい"],
  ])("behind %s the page reads %s %s, and a tap finds %s", (number, counter, onPage, listed) => {
    expect(counterOnPage(number, counter, "か")).toBe(onPage);
    expect(counterBehindNumber(number, counter, "か")).toBe(listed);
  });

  it.each([
    ["三軒の家", "三軒"],
    ["世界一足が速い", null],
    ["安全第一頭に注意", null],
    ["3種目の競技", null],
    ["二戸に行く", null],
    ["二十戸の村", "二十戸"],
    ["二十足らずの家", null],
    ["あと５足りない", null],
    ["５足す３", null],
    ["再三足を運ぶ", null],
    ["逐一頭に入れる", null],
    ["二十頭の牛", "二十頭"],
    ["一足しかない", "一足"],
    ["一足すぐに買う", "一足"],
    ["三足すべて", "三足"],
    ["二足さがる", "二足"],
    ["三畳みたいな部屋", "三畳"],
    ["布団を三畳んだ", null],
  ])("the count in %s is %s", (text, count) => {
    const at = text.search(/[軒足頭種戸畳]/);
    const found = countAt(text, at);
    expect(found && text.slice(found.start, found.end)).toBe(count);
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
    "三軒[さんげん]目[め]の店[みせ]",
    "百軒[ひゃっけん]の家[いえ]",
    "六杯[ろっぱい]飲[の]む。",
    "３足[さんぞく]の靴[くつ]",
    "一足[いっそく]の靴[くつ]",
    "三羽[さんば]の鳥[とり]",
    "十頭[じゅっとう]の牛[うし]",
    "８頭[はっとう]の牛[うし]",
    "４足[よんそく]の靴[くつ]",
    "包帯[ほうたい]を二[に]巻[ま]きする。",
    "靴[くつ]は一足[いっそく]しかない。",
    "三羽[さんば]目[め]の鳥[とり]",
    "十四畳[じゅうよじょう]の部屋[へや]",
    "第[だい]八巻[はっかん]",
    "何[なん]本[ぼん]ありますか。",
    "何[なん]匹[びき]もいる。",
    "何[なに]足[た]りないの。",
    "三[さん]種目[しゅもく]の競技[きょうぎ]",
    "百足[むかで]が出[で]た。",
    "一足先[ひとあしさき]に帰[かえ]る。",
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
    ["|三軒の家", "三軒", "けん", "さんげん"],
    ["二十|頭の牛", "二十頭", "とう", "にじゅっとう"],
    ["|８巻を買う。", "８巻", "かん", "はっかん"],
    ["何|本ありますか。", "本", "ほん", undefined],
    ["何|杯も飲む。", "杯", "はい", undefined],
  ])("a tap at %s answers %s", async (marked, matched, kana, counted) => {
    const text = marked.replace("|", "");
    const [top] = await autoLookupWithOffset(text, marked.indexOf("|"), wrap(dict!), wrap(ext!));
    expect([top.matchedText, top.entries[0].kana[0].text, top.countReading]).toEqual([
      matched,
      kana,
      counted,
    ]);
  });
});
