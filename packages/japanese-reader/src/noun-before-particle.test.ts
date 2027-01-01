/** 戦い|で is たたかい and not そよいで, 雪|がない is ゆき, and この曲|って きょく. */
import Database from "better-sqlite3";
import { afterAll, describe, expect, it } from "vitest";

import { DICT_DB_PATH, EXT_DB_PATH, hasBothDbs } from "../../../test/dictionary-db";
import type { ReaderSqlDb } from "./backend";
import { applyFuriganaToHtml, extractSurfacesFromHtml, resolveFuriganaBatch } from "./furigana";
import { defaultReaderFuriganaSettings } from "./furigana-types";
import { autoLookupWithOffset } from "./lookup";
import { goesPastNoun } from "./noun-before-particle";

describe("the rule", () => {
  it.each([
    ["長い", "戦いで", "疲れた", true],
    ["長い", "戦い", "で疲れた", false],
    ["草が", "戦いで", "いる", false],
    ["秋風に", "戦いで", "、", false],
    ["", "侍って", "強い", true],
    ["枕もとに", "侍って", "いる", false],
    ["門の前に", "侍た", "ちが集まる", true],
    ["城を", "侍た", "ちが囲む", true],
    ["自由を", "戦いで", "勝ち取る", true],
    ["顔が", "熱って", "来た", false],
    ["この", "曲って", "行く道", false],
    ["この", "曲って", "来週出るの", true],
    ["", "雪がない", "", true],
    ["", "熱がなかった", "", true],
    ["", "愛で", "す", true],
    ["花を", "愛でる", "", false],
    ["花を", "愛で", "ながら", false],
    ["花を", "愛で", "、月を", false],
    ["龍を", "象って", "作った", false],
    ["恥を", "雪がなければ", "ならない", false],
    ["顔が", "熱って", "きた", false],
    ["お側近く", "侍って", "いた", false],
    ["", "侍た", "ち", true],
    ["", "恋って", "何", true],
    ["この", "曲って", "何", true],
    ["道が", "曲って", "いる", false],
    ["懸命に", "骨折って", "いる", false],
    ["また", "曲って", "進む", false],
    ["ぐるぐる", "曲って", "進む", false],
    ["その", "曲って", "いる所", false],
    ["モーツァルトの", "曲って", "いいね", true],
    ["気に入る", "曲って", "ない", true],
    ["昨日聞いた", "曲って", "何", true],
    ["いい", "曲って", "何", true],
    ["いったい", "曲って", "進む", false],
    ["", "急がない", "", false],
  ])("%s|%s|%s goes past a noun: %s", (before, span, behind, goesPast) => {
    expect(goesPastNoun(span, behind, () => before)).toBe(goesPast);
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
    "長[なが]い戦[たたか]いで疲[つか]れた。",
    "ひどい扱[あつか]いだ。",
    "雪[ゆき]がない冬[ふゆ]。",
    "本当[ほんとう]の愛[あい]ではない。",
    "花[はな]を愛[め]でる。",
    "侍[さむらい]たちが来[き]た。",
    "トルコ料理[りょうり]って食[た]べた？",
    "この曲[きょく]って何[なに]。",
    "道[みち]が曲[まが]っている。",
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
    ["|雪がない冬", "雪", "ゆき"],
    ["|恋って何。", "恋", "こい"],
    ["この|曲って何。", "曲", "きょく"],
    ["長い|戦いで疲れた。", "戦い", "たたかい"],
    ["花を|愛でる。", "愛でる", "めでる"],
  ])("a tap at %s answers %s", async (marked, matched, kana) => {
    const text = marked.replace("|", "");
    const [top] = await autoLookupWithOffset(text, marked.indexOf("|"), wrap(dict!), wrap(ext!));
    expect([top.matchedText, top.entries[0].kana[0].text]).toEqual([matched, kana]);
  });
});
