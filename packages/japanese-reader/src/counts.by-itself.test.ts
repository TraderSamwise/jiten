/** Counters that are read by themselves behind a number, 三 and けん, and 何 なん and 数 すう in front of them. */
import Database from "better-sqlite3";
import { afterAll, describe, expect, it } from "vitest";

import { DICT_DB_PATH, EXT_DB_PATH, hasBothDbs } from "../../../test/dictionary-db";
import { counterBehindNumber, counterBehindWhat, numberBeforeCounter } from "./counts";
import { applyFuriganaToHtml, extractSurfacesFromHtml, resolveFuriganaBatch } from "./furigana";
import { defaultReaderFuriganaSettings } from "./furigana-types";
import { autoLookupWithOffset } from "./lookup";

describe("a counter alone", () => {
  it.each([
    ["三", "軒", "ある", "けん"],
    ["何", "羽", "か", "わ"],
    ["５００", "社", "が", "しゃ"],
    ["Ａ", "社", "は", "しゃ"],
    ["ボーイング", "社", "は", "しゃ"],
    ["第三", "位", "を", "い"],
    ["三百", "石", "の", "こく"],
    ["勲六", "等", "と", "とう"],
    ["第九", "条", "を", "じょう"],
    ["三", "石", "で", null],
    ["何", "話", "した", null],
    ["五分の一", "位", "の", null],
    ["幾", "条", "も", null],
    ["統一", "等", "の", null],
    ["この", "軒", "に", null],
    ["世界一", "足", "が速い", null],
    ["万一", "話", "がこじれたら", null],
    ["安全第一", "床", "に注意", null],
    ["第一", "話", "を見る", "わ"],
    ["10、20", "等", "の", null],
    ["PS5", "等", "の", null],
    ["LED2", "基", "の", "き"],
    ["五万", "位", "かな", null],
    ["三", "家", "に", null],
    ["12", "話", "すべて", "わ"],
    ["何", "首", "突っ込んでるの", null],
    ["会", "社", "が", null],
  ])("%s|%s|%s is %s", (before, counter, behind, reading) => {
    expect(counterBehindNumber(before, counter, behind)).toBe(reading);
  });

  it("何 and 数 know which counters follow", () => {
    expect(counterBehindWhat("便ありますか")).toBe("便");
    expect(counterBehindWhat("話見ました")).toBe("話");
    for (const behind of ["曲がありますか", "泊まで", "品が並ぶ", "箱入りますか"])
      expect(counterBehindWhat(behind)).toBe(behind[0]);
    for (const behind of [
      "話してるの",
      "色が好き",
      "語を話す",
      "着ていく",
      "足りないの",
      "巻いてるの",
      "位置",
      "頭に来てるの",
      "曲がってるの",
      "間に合わないの",
      "弾きますか",
    ])
      expect(counterBehindWhat(behind)).toBeNull();
    expect(numberBeforeCounter("数", "軒の店")).toBe("すう");
    expect(numberBeforeCounter("数", "億円")).toBe("すう");
    expect(numberBeforeCounter("数", "町の")).toBe("すう");
    expect(numberBeforeCounter("数", "珠を")).toBeNull();
    expect(numberBeforeCounter("数", "足りない")).toBeNull();
  });
});

const dict = hasBothDbs ? new Database(DICT_DB_PATH, { readonly: true }) : null;
const ext = hasBothDbs ? new Database(EXT_DB_PATH, { readonly: true }) : null;
afterAll(() => {
  dict?.close();
  ext?.close();
});
const wrap = (db: Database.Database) => ({
  getAllAsync: async <T>(sql: string, params: unknown[] = []) =>
    db.prepare(sql).all(...params) as T[],
  getFirstAsync: async <T>(sql: string, params: unknown[] = []) =>
    (db.prepare(sql).get(...params) as T) ?? null,
});
const levels = { n5: true, n4: true, n3: true, n2: true, n1: true, nonJouyou: true };
const every = { all: true, chars: new Set<string>() };

describe.skipIf(!hasBothDbs)("with the dictionary", () => {
  it.each([
    "白鳥[はくちょう]が何[なん]羽[わ]か泳[およ]ぐ。",
    "六[ろく]頭[とう]の羊[ひつじ]",
    "コーヒーを何[なん]杯[はい]も飲[の]む。",
    "牛[うし]が数[すう]頭[とう]いる。",
    "一日[いちにち]に何[なん]便[びん]ありますか。",
    "八[はち]畳[じょう]の部屋[へや]",
    "二人[ふたり]とも何[なに]話[はな]してるの？",
    "何[なに]足止[あしど]めてるの。",
    "何[なん]段階[だんかい]ですか。",
    "何[なん]畳[じょう]の部屋[へや]ですか。",
    "被害[ひがい]は数[すう]億[おく]円[えん]だ。",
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
    ["二<br>話は前に戻る。", "話", "はなし"],
    ["<table><tr><td>1</td><td>頭</td></tr></table>", "頭", "あたま"],
    ["牛が<b>二</b>頭いる。", "頭", "とう"],
  ])("in %s %s is %s", async (body, kanji, kana) => {
    const html = `<p>${body}</p>`;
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
    expect(painted).toMatch(new RegExp(`${kanji}<rt>${kana}</rt>`));
  });

  it.each([
    ["何|杯も飲んだ。", "はい"],
    ["家が２|軒ある。", "けん"],
    ["二十|頭の牛", "とう"],
    ["|何羽かの鳥", "なん"],
  ])("a tap at %s is %s", async (marked, kana) => {
    const text = marked.replace("|", "");
    const [top] = await autoLookupWithOffset(text, marked.indexOf("|"), wrap(dict!), wrap(ext!));
    expect(top.entries[0].kana[0].text).toBe(kana);
  });
});
