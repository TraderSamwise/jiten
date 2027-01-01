/** 何時ごろ asks the hour, 三時頃 is さんじごろ, and a number takes no kanji of 部屋 and 大会 for its own. */
import Database from "better-sqlite3";
import { afterAll, describe, expect, it } from "vitest";

import { DICT_DB_PATH, EXT_DB_PATH, hasBothDbs } from "../../../test/dictionary-db";
import { cutsNumberedWord, readingBehindTime } from "./counts";
import { applyFuriganaToHtml, extractSurfacesFromHtml, resolveFuriganaBatch } from "./furigana";
import { defaultReaderFuriganaSettings } from "./furigana-types";
import { autoLookupWithOffset } from "./lookup";
import { asksTheHour } from "./word-and-particle";

describe("the rules", () => {
  it.each([
    ["夕食は", "何時ごろですか", true],
    ["", "何時頃に寝るの", true],
    ["", "何時か分かりますか", true],
    ["", "何時かな", true],
    ["今は、", "何時か", true],
    ["今", "何時かを尋ねた", true],
    ["", "何時頃からか", false],
    ["", "何時頃の作品ですか", false],
    ["", "何時頃建てられたの", false],
    ["", "何時か分かる日が来る", false],
    ["", "何時かなくなる", false],
    ["", "何時か教えてくれた歌", false],
    ["", "何時か教えてください", true],
    ["", "何時か忘れた夢", false],
    ["会議が", "何時か忘れた。", true],
    ["", "何時か分かりますよ", false],
    ["今", "何時かなって思った", true],
    ["今が", "何時かも分からない", true],
    ["今", "何時か教えてくれる？", true],
    ["今", "何時か教えてあげる", false],
    ["", "何時頃の到着ですか", true],
    ["今は", "何時か会える", false],
    ["", "何時か行きたい", false],
    ["", "何時か知らないうちに", false],
    ["", "何時も遅い", false],
    ["", "何時でもいい", false],
  ])("%s|%s asks the hour: %s", (before, text, asks) => {
    expect(asksTheHour(text, before)).toBe(asks);
  });

  it.each([
    ["三時", "ごろ"],
    ["何時", "ごろ"],
    ["７時半", "ごろ"],
    ["2005年", "ごろ"],
    ["一月の中旬", "ごろ"],
    ["三ヶ月", "ごろ"],
    ["1980年代", "ごろ"],
    ["三時過ぎ", "ごろ"],
    ["子供の", null],
    ["その", null],
  ])("頃 behind %s is %s", (before, reading) => {
    expect(readingBehindTime(before, "頃")).toBe(reading);
  });

  it.each([
    ["2部", "屋", true],
    ["4大", "会ぶり", true],
    ["二世", "帯", true],
    ["4分", "野で", true],
    ["二大", "会談", false],
    ["4分", "野菜を", false],
    ["2部", "構成", false],
    ["一部", "分かる", false],
    ["四大", "会計事務所", false],
    ["一部", "屋根が", false],
    ["九大", "学長が", false],
    ["一言", "語った", false],
    ["三大", "学会が", false],
    ["一部", "屋上に", false],
    ["二世", "帯同居", true],
    ["二世", "帯刀を", false],
    ["一種", "目に見えない", false],
    ["４時", "限が休み", true],
    ["五時", "限りで帰る", false],
    ["二方", "面のまん中", true],
    ["一方", "面白い話", false],
    ["一種", "族による", true],
    ["二大", "将は", true],
    ["二大", "将軍", false],
    ["一方", "面積は", false],
    ["一方", "面々は", false],
    ["一方", "面と向かって", false],
    ["一大", "将棋ブーム", false],
    ["三大", "将校", false],
    ["三方", "面へ", true],
    ["二世", "代表", false],
    ["十分", "野外で", false],
  ])("%s before %s cuts a word: %s", (span, behind, cuts) => {
    expect(cutsNumberedWord(span, behind)).toBe(cuts);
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
    "夕食[ゆうしょく]は何時[なんじ]ごろですか。",
    "何時[なんじ]頃[ごろ]着[つ]きますか。",
    "今[いま]何時[なんじ]か分[わ]かりますか。",
    "何時[いつ]か行[い]きたい。",
    "何時[いつ]か分[わ]かる日[ひ]が来[く]る。",
    "三時[さんじ]頃[ごろ]に来[き]た。",
    "その頃[ころ]",
    "うちは二[ふた]部屋[へや]しかない。",
    "四[よん]大会[たいかい]ぶりの優勝[ゆうしょう]",
    "二[に]世帯[せたい]が住[す]む。",
    "何[なん]部屋[へや]ありますか。",
    "数[すう]世帯[せたい]が住[す]む。",
    "四[よ]時限[じげん]は休[やす]みだ。",
    "二[に]方面[ほうめん]のまん中[なか]",
    "一[いち]種族[しゅぞく]による",
    "一方[いっぽう]面白[おもしろ]い話[はなし]だ。",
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
    ["夕食は|何時ごろですか。", "何時", "なんじ"],
    ["今|何時か分かりますか。", "何時", "なんじ"],
    ["|何時か行きたい。", "何時か", "いつか"],
    ["今何時|かお分かりですか。", "か", "か"],
    ["何時|かわからへん。", "か", "か"],
    ["|何時かわからん。", "何時", "なんじ"],
    ["|何時かまた会えるかわからん。", "何時か", "いつか"],
    ["うちは2|部屋しかない。", "部屋", "へや"],
    ["三|大会連続", "大会", "たいかい"],
  ])("a tap at %s answers %s", async (marked, matched, kana) => {
    const text = marked.replace("|", "");
    const [top] = await autoLookupWithOffset(text, marked.indexOf("|"), wrap(dict!), wrap(ext!));
    expect([top.matchedText, top.entries[0].kana[0].text]).toEqual([matched, kana]);
  });
});
