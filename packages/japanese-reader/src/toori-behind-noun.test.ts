/** JTN-301: 通り is どおり behind a noun, 時刻通り, on the page and first on a tap. */
import Database from "better-sqlite3";
import { afterAll, describe, expect, it } from "vitest";

import { DICT_DB_PATH, EXT_DB_PATH, hasBothDbs } from "../../../test/dictionary-db";
import type { ReaderSqlDb } from "./backend";
import {
  applyFuriganaToHtml,
  defaultReaderFuriganaSettings,
  extractSurfacesFromHtml,
  resolveFuriganaBatch,
} from "./furigana";
import { autoLookupWithOffset, selectionLookup, smartLookupWithOffset } from "./lookup";
import type { LookupResult } from "./types";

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
const ALL = { all: true, chars: new Set<string>() };
const EVERY_LEVEL = { n5: true, n4: true, n3: true, n2: true, n1: true, nonJouyou: true };

/** The furigana over 通 on a page. */
async function onPage(text: string, includeNames: boolean): Promise<string | undefined> {
  const html = `<p>${text}</p>`;
  const surfaces = extractSurfacesFromHtml(html, ALL);
  const found = await resolveFuriganaBatch(surfaces, wrap(dict!), wrap(ext!), { includeNames });
  const ruleLevels = { ...defaultReaderFuriganaSettings.ruleLevels, matchAnyKanji: EVERY_LEVEL };
  const settings = { ...defaultReaderFuriganaSettings, showNames: includeNames, ruleLevels };
  const page = applyFuriganaToHtml(html, new Map(Object.entries(found)), ALL, settings);
  return /<ruby>通<rt>(.*?)<\/rt>/.exec(page)?.[1];
}

describe.skipIf(!hasBothDbs)("通り alone", () => {
  it.each([
    ["列車は時刻[通り]に出た。", "どおり"],
    ["予報[通り]、雪が降った。", "どおり"],
    ["パーク[通り]に行く。", "どおり"],
    ["銀座[通り]を歩く。", "どおり"],
    ["片町[通り]で会った。", "どおり"],
    ["七分[通り]読んだ。", "どおり"],
    ["私の言った[通り]だ。", "とおり"],
    ["次の[通り]に書く。", "とおり"],
    ["[通り]に出る。", "とおり"],
    ["今朝[通り]で会った。", "とおり"],
    ["昨日[通り]で会った。", "とおり"],
    ["三十[通り]ある。", "とおり"],
  ])("in %s is %s", async (sentence, reading) => {
    const text = sentence.replace(/[[\]]/g, "");
    const at = sentence.indexOf("[");
    const other = reading === "どおり" ? "とおり" : "どおり";
    for (const names of [false, true]) expect(await onPage(text, names)).toBe(reading.slice(0, -1));
    const firstTwo = ({ entries }: LookupResult) =>
      entries.slice(0, 2).map(({ kana }) => kana[0].text);
    for (const lookup of [autoLookupWithOffset, smartLookupWithOffset]) {
      const [top] = await lookup(text, at, wrap(dict!), wrap(ext!));
      expect(top.matchedText).toBe("通り");
      expect(firstTwo(top)).toEqual([reading, other]);
    }
    const dragged: LookupResult[] = [];
    await selectionLookup("通り", wrap(dict!), (result) => void dragged.push(result), {
      prefix: text.slice(0, at),
      suffix: text.slice(at + 2),
      extendedDb: wrap(ext!),
    });
    expect(firstTwo(dragged[0])).toEqual([reading, other]);
  });

  it.each([
    ["予定[通り]に終わった。", "予定通り"],
    ["文字[通り]の意味だ。", "文字通り"],
    ["その[通り]だ。", "その通り"],
  ])("is part of the word in %s", async (sentence, word) => {
    const text = sentence.replace(/[[\]]/g, "");
    const [top] = await autoLookupWithOffset(text, sentence.indexOf("["), wrap(dict!), wrap(ext!));
    expect(top.matchedText).toBe(word);
  });
});
