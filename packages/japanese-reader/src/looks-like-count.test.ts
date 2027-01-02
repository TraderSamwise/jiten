/** What looks like a count or a part of one, and is none: 割る behind a number, する behind a sum, and 一文字. */
import Database from "better-sqlite3";
import { afterAll, describe, expect, it } from "vitest";

import { DICT_DB_PATH, EXT_DB_PATH, hasBothDbs } from "../../../test/dictionary-db";
import { endsInsideDivision, joinsSumAndSuru } from "./counts";
import {
  applyFuriganaToHtml,
  defaultReaderFuriganaSettings,
  extractSurfacesFromHtml,
  resolveFuriganaBatch,
} from "./furigana";
import { autoLookupWithOffset, selectionLookup } from "./lookup";
import type { LookupResult } from "./types";

describe("a span that ends in 割", () => {
  it.each([
    ["６割", "る２は３", true],
    ["六割", "る二は三", true],
    ["10割", "れば", true],
    ["３割", "だ", false],
    ["３割", "引き", false],
    ["３割", "って多いの", false],
    ["割", "る", false],
  ])("%s before %s", (span, after, expected) => {
    expect(endsInsideDivision(span, after)).toBe(expected);
  });
});

describe("a span over a sum and する", () => {
  it.each([
    ["|３００円しない|よ", true],
    ["３００|円した|。", true],
    ["この本は|三千円する|。", true],
    ["|３００円|しない", false],
    ["３００円|しない|", false],
    ["|１０円しか|ない", false],
    ["|円しない|", false],
  ])("%s", (marked, expected) => {
    const [before, span, after] = marked.split("|");
    const text = before + span + after;
    expect(joinsSumAndSuru(text, before.length, before.length + span.length)).toBe(expected);
  });
});

const dict = hasBothDbs ? new Database(DICT_DB_PATH, { readonly: true }) : null;
const ext = hasBothDbs ? new Database(EXT_DB_PATH, { readonly: true }) : null;
afterAll(() => {
  dict?.close();
  ext?.close();
});

/** Laid over the installed table, which may be from before it had 文字. */
const ROW = { combined_kanji: "一文字", reading: "ひともじ" };
const wrap = (db: Database.Database) => ({
  async getAllAsync<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    const rows = db.prepare(sql).all(...params) as (typeof ROW)[];
    if (!sql.includes("counter_readings")) return rows as T[];
    const kept = rows.filter((row) => row.combined_kanji !== ROW.combined_kanji);
    const isAsked = params.includes(ROW.combined_kanji) || params.includes(ROW.reading);
    return (isAsked ? [...kept, ROW] : kept) as T[];
  },
  async getFirstAsync<T>(sql: string, params: unknown[] = []): Promise<T | null> {
    return (db.prepare(sql).get(...params) as T) ?? null;
  },
});

const levels = { n5: true, n4: true, n3: true, n2: true, n1: true, nonJouyou: true };
const every = { all: true, chars: new Set<string>() };

/** The page with its readings in brackets. */
async function page(text: string, includeCounters: boolean): Promise<string> {
  const html = `<p>${text}</p>`;
  const found = await resolveFuriganaBatch(
    extractSurfacesFromHtml(html, every),
    wrap(dict!),
    wrap(ext!),
    { includeNames: false, includeCounters },
  );
  return applyFuriganaToHtml(html, new Map(Object.entries(found)), every, {
    ...defaultReaderFuriganaSettings,
    sourceDefault: true,
    showNames: false,
    showCounters: includeCounters,
    ruleLevels: { ...defaultReaderFuriganaSettings.ruleLevels, matchAnyKanji: levels },
  })
    .replace(/<ruby[^>]*>(.*?)<rt>(.*?)<\/rt><\/ruby>/g, "$1[$2]")
    .replace(/<[^>]*>/g, "");
}

describe.skipIf(!hasBothDbs)("on the page", () => {
  it.each([
    ["横一文字に切る。", "横[よこ]一文字[いちもんじ]に切[き]る。"],
    ["６割る２は３", "６割[わ]る２は３"],
    ["四割る六", "四[よん]割[わ]る六[ろく]"],
    ["十割る二", "十[じゅう]割[わ]る二[に]"],
    ["３割だ", "３割[さんわり]だ"],
  ])("%s, with counters or not", async (text, expected) => {
    expect(await page(text, false)).toBe(expected);
    expect(await page(text, true)).toBe(expected);
  });

  it("still counts one character written in digits", async () => {
    expect(await page("１文字ずつ", true)).toBe("１文字[ひともじ]ずつ");
  });
});

/** The span and how its first word is read. */
const answer = ({ matchedText, entries }: LookupResult) =>
  `${matchedText} ${entries[0].kana[0].text}`;

describe.skipIf(!hasBothDbs)("a tap", () => {
  it.each([
    ["６|割る２は３", "割る わる"],
    ["六|割る二は三", "割る わる"],
    ["３|割だ", "３割 さんわり"],
    ["３００円|しない。", "しない する"],
    ["この時計は１万円|した。", "した する"],
    ["３００|円しない。", "３００円 えん"],
    ["千|円しか持っていない", "千円 せんえん"],
  ])("on %s", async (marked, expected) => {
    const text = marked.replace("|", "");
    const [found] = await autoLookupWithOffset(text, marked.indexOf("|"), wrap(dict!), wrap(ext!));
    expect(answer(found)).toBe(expected);
  });
});

describe.skipIf(!hasBothDbs)("a drag", () => {
  it.each([
    ["", "３００円しな", "い。", ["３００円 えん", "しない する"]],
    ["", "３００円します", "。", ["３００円 えん", "します する"]],
    ["", "千円しない", "。", ["千円 せんえん", "しない する"]],
    ["", "６割る", "２は３です。", ["６ ろく", "割る わる"]],
  ])("%s<%s>%s", async (prefix, selection, suffix, expected) => {
    const found: string[] = [];
    await selectionLookup(selection, wrap(dict!), (result) => found.push(answer(result)), {
      prefix,
      suffix,
      extendedDb: wrap(ext!),
    });
    expect(found).toEqual(expected);
  });
});
