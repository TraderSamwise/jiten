/** 見すぎた is みすぎた and not めすぎた, and 来すぎ きすぎ and not きたすぎ. */
import Database from "better-sqlite3";
import { afterAll, describe, expect, it } from "vitest";

import { DICT_DB_PATH, EXT_DB_PATH, hasBothDbs } from "../../../test/dictionary-db";
import type { ReaderSqlDb } from "./backend";
import { deinflect, readingOfKuru } from "./deinflect";
import { applyFuriganaToHtml, extractSurfacesFromHtml, resolveFuriganaBatch } from "./furigana";
import { defaultReaderFuriganaSettings } from "./furigana-types";
import { autoLookupWithOffset } from "./lookup";

describe("the rule", () => {
  const tooMuchOf = (surface: string) =>
    deinflect(surface).flatMap(({ word, reasons }) => (reasons.includes("excess") ? [word] : []));

  it.each([
    ["見すぎ", "見る"],
    ["見過ぎた", "見る"],
    ["着すぎて", "着る"],
    ["来すぎる", "来る"],
    ["得すぎる", null],
    ["出すぎる", null],
  ])("%s is too much of %s", (surface, verb) => {
    if (verb) expect(tooMuchOf(surface)).toContain(verb);
    else expect(tooMuchOf(surface).filter((word) => word.endsWith("る"))).toEqual([]);
  });

  it("来 is き in 来すぎる", () => {
    expect(readingOfKuru("すぎる")).toBe("き");
    expect(readingOfKuru("過ぎた")).toBe("き");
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
    "早[はや]く来[き]すぎた。",
    "早[はや]く来[き]過[す]ぎた。",
    "テレビを見[み]すぎないで。",
    "服[ふく]を着[き]すぎだ。",
    "寝[ね]すぎた。",
    "将来[しょうらい]過[す]ぎた。",
    "本来[ほんらい]すぎる。",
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
    ["早く|来すぎた。", "来すぎた", "くる"],
    ["テレビの|見過ぎはだめ。", "見過ぎ", "みる"],
    ["|寝すぎです。", "寝すぎ", "ねすぎる"],
    ["はたら|き過ぎないほうがいい。", "はたらき過ぎ", "はたらきすぎ"],
  ])("a tap at %s answers %s", async (marked, matched, kana) => {
    const text = marked.replace("|", "");
    const [top] = await autoLookupWithOffset(text, marked.indexOf("|"), wrap(dict!), wrap(ext!));
    expect([top.matchedText, top.entries[0].kana[0].text]).toEqual([matched, kana]);
  });
});
