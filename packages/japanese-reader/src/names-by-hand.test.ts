/** With names on 陽斗 is はると and no ひと, 正子 まさこ and no しょうし, and 日本山岳会 has no mountain in it. */
import Database from "better-sqlite3";
import { afterAll, describe, expect, it } from "vitest";

import { DICT_DB_PATH, EXT_DB_PATH, hasBothDbs } from "../../../test/dictionary-db";
import type { ReaderSqlDb } from "./backend";
import { applyFuriganaToHtml, extractSurfacesFromHtml, resolveFuriganaBatch } from "./furigana";
import { furiganaReadingCandidates } from "./furigana-pins";
import { defaultReaderFuriganaSettings } from "./furigana-types";
import { autoLookupWithOffset } from "./lookup";
import {
  asSeenToday,
  hasTitleBehind,
  isPersonOverWord,
  mayBePersonWithTitle,
} from "./names-by-hand";

const wrap = (db: Database.Database): ReaderSqlDb => ({
  getAllAsync: async <T>(sql: string, params: unknown[] = []) =>
    db.prepare(sql).all(...params) as T[],
  getFirstAsync: async <T>(sql: string, params: unknown[] = []) =>
    (db.prepare(sql).get(...params) as T) ?? null,
});

describe("the rules", () => {
  it("counts only the usual reading of a name as seen", () => {
    const row = { kanjiForm: "陽斗", nameType: "unclass", freq: null };
    expect(asSeenToday({ ...row, kana: "はると" })).toEqual({ nameType: "given", freq: 20 });
    expect(asSeenToday({ ...row, kana: "ひと" })).toEqual({ nameType: "unclass", freq: null });
    expect(asSeenToday({ ...row, kanjiForm: null, kana: "はると" }).freq).toBeNull();
  });

  it("takes a person for a word only as people are called", () => {
    expect(isPersonOverWord("正子", "まさこ")).toBe(true);
    expect(isPersonOverWord("正子", "しょうこ")).toBe(false);
    expect(isPersonOverWord("麻衣", "まい")).toBe(false);
  });

  it.each([
    ["大作", "君は", true],
    ["高峰", "さん", true],
    ["博士", "さま", false],
    ["次男", "さん", false],
    ["瞳子", "さん", true],
    ["神", "さま", false],
    ["大作", "の映画", false],
    ["新人", "選手", false],
  ])("%s before %s: %s", (word, behind, is) => {
    expect(mayBePersonWithTitle(word) && hasTitleBehind(behind)).toBe(is);
  });
});

describe.skipIf(!hasBothDbs)("with the dictionaries", () => {
  const dict = new Database(DICT_DB_PATH, { readonly: true });
  const ext = new Database(EXT_DB_PATH, { readonly: true });
  afterAll(() => {
    dict.close();
    ext.close();
  });
  const every = { all: true, chars: new Set<string>() };
  const levels = { n5: true, n4: true, n3: true, n2: true, n1: true, nonJouyou: true };

  /** As the reader asks, with counters off. */
  async function page(text: string, showNames = true): Promise<string> {
    const html = `<p>${text}</p>`;
    const words = await resolveFuriganaBatch(
      extractSurfacesFromHtml(html, every),
      wrap(dict),
      wrap(ext),
      { includeNames: showNames, includeCounters: false },
    );
    const settings = {
      ...defaultReaderFuriganaSettings,
      showNames,
      ruleLevels: { ...defaultReaderFuriganaSettings.ruleLevels, matchAnyKanji: levels },
    };
    return applyFuriganaToHtml(html, new Map(Object.entries(words)), every, settings)
      .replace(/<ruby[^>]*>(.*?)<rt>(.*?)<\/rt><\/ruby>/g, "[$1 $2]")
      .replace(/<[^>]*>/g, "");
  }

  it.each([
    ["陽斗が来た。", "[陽斗 はると]"],
    ["陽葵ちゃんと遊ぶ。", "[陽葵 ひまり]"],
    ["蓮太郎は笑った。", "[蓮太郎 れんたろう]"],
    ["正子はふだん着だ。", "[正子 まさこ]"],
    ["本田さんは明日来る。", "[本田 ほんだ]"],
    ["大作君は夢からさめた。", "[大作 だいさく]"],
    ["これは大作だ。", "[大作 たいさく]"],
    ["博士さまだ。", "[博士 はかせ]"],
    ["一行様は何名ですか。", "[一行 いっこう]"],
    ["日本山岳会に入った。", "[日本 にほん][山岳会 さんがくかい]"],
    ["本太平記を読む。", "[本 ほん][太平記 たいへいき]"],
    ["二町歩の田畑だ。", "[二 に][町歩 ちょうぶ]"],
    ["米一升をもらう。", "[米 こめ][一升 いっしょう]"],
    ["縦一列に並ぶ。", "[縦 たて][一列 いちれつ]"],
  ])("%s has %s", async (text, ruby) => {
    expect(await page(text)).toContain(ruby);
  });

  it.each([
    ["喜屋武家に通う。", "[喜屋武 きゃん]"],
    ["深良家の人だ。", "[深良 "],
    ["小伝馬船が来た。", "[小伝馬 こでんま]"],
    ["九時大町着の汽車だ。", "[大町 おおまち]"],
    ["豊島区役所まで行く。", "[豊島区 としまく]"],
    ["七平家の人だ。", "[七平 しちへい]"],
    ["憲三万一の事だ。", "[憲三 けんぞう]"],
  ])("%s keeps %s", async (text, ruby) => {
    expect(await page(text)).toContain(ruby);
  });

  it("leaves a page without names as it is", async () => {
    expect(await page("正子さんと大作君は日本山岳会にいる。", false)).toBe(
      "[正子 しょうし]さんと[大作 たいさく][君 くん]は[日本 にほん][山岳会 さんがくかい]にいる。",
    );
  });

  it.each([
    ["|陽斗が来た。", "陽斗", "はると"],
    ["|正子はふだん着だ。", "正子", "まさこ"],
    ["大|作君は夢からさめた。", "大作", "だいさく"],
    ["|大作を見た。", "大作", "たいさく"],
    ["日|本山岳会に入った。", "日本", "にほん"],
  ])("a tap in %s: %s %s", async (marked, matched, kana) => {
    const [first] = await autoLookupWithOffset(
      marked.replace("|", ""),
      marked.indexOf("|"),
      wrap(dict),
      wrap(ext),
    );
    const isName = first.lookupKind === "name";
    const read = isName ? first.nameMatches?.[0]?.kana : first.entries[0]?.kana[0]?.text;
    expect([first.matchedText, read]).toEqual([matched, kana]);
  });

  it("does not say that people were seen with a reading that is set by hand", async () => {
    const readings = await furiganaReadingCandidates("陽斗", wrap(dict), wrap(ext));
    const usual = readings.find(({ reading }) => reading === "はると");
    expect(usual).toBeDefined();
    expect(usual?.note).toBeUndefined();
  });
});
