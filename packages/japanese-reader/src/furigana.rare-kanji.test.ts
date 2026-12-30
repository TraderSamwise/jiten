/** JTN-240: kanji of two code units (𠮟) and variants (﨑) are read as any other kanji is. */
import Database from "better-sqlite3";
import { afterAll, describe, expect, it } from "vitest";

import { DICT_DB_PATH, EXT_DB_PATH, hasBothDbs } from "../../../test/dictionary-db";
import {
  applyFuriganaPinsToSourceRuby,
  applyFuriganaToHtml,
  defaultReaderFuriganaSettings,
  extractSurfacesFromHtml,
  resolveFuriganaBatch,
  type FuriganaEntry,
  type ReaderFuriganaSettings,
} from "./furigana";

const allKanji = { all: true, chars: new Set<string>() };
const LEVELS = { n5: true, n4: true, n3: true, n2: true, n1: true, nonJouyou: true };
const settings: ReaderFuriganaSettings = {
  ...defaultReaderFuriganaSettings,
  showNames: true,
  ruleLevels: { ...defaultReaderFuriganaSettings.ruleLevels, matchAnyKanji: LEVELS },
};
const entry = (reading: string, kanjiPartLen: number) =>
  ({ reading, kanjiPartLen, wordJlpt: 5 }) as FuriganaEntry;

/** `[base:reading]` for each ruby, on the words given. */
function render(html: string, words: Record<string, FuriganaEntry>, pins = new Map()) {
  return applyFuriganaToHtml(html, new Map(Object.entries(words)), allKanji, { ...settings, pins })
    .replace(/<ruby>(.*?)<rt>(.*?)<\/rt><\/ruby>/g, "[$1:$2]")
    .replace(/<\/?p>/g, "");
}

describe("furigana over a kanji of two code units", () => {
  it("is over the word, wherever the kanji stands in it", () => {
    const words = {
      𠮷野家: entry("よしのや", 3),
      野家: entry("のえ", 2),
      大𠮟: entry("おおしか", 2),
    };
    expect(render("<p>昼は𠮷野家で、大𠮟る野家。</p>", words)).toBe(
      "昼は[𠮷野家:よしのや]で、[大𠮟:おおしか]る[野家:のえ]。",
    );
  });

  it("is counted as one in a word whose reading is turned off", () => {
    const off = { ...entry("よしのや", 3), isName: true };
    const words = { 𠮷野家: off, 猫: entry("ねこ", 1) };
    const names = { ...settings, showNames: false };
    const html = applyFuriganaToHtml(
      "<p>𠮷野家猫</p>",
      new Map(Object.entries(words)),
      allKanji,
      names,
    );
    expect(html).toBe("<p>𠮷野家<ruby>猫<rt>ねこ</rt></ruby></p>");
  });

  it("is the reading that was chosen for it, also in a book with ruby of its own", () => {
    const pins = new Map([["𠮟", "しか"]]);
    expect(render("<p>子を𠮟る。😀</p>", {}, pins)).toBe("子を[𠮟:しか]る。😀");
    expect(applyFuriganaPinsToSourceRuby("<ruby>𠮟<rt>シツ</rt></ruby>る", pins)).toBe(
      "<ruby>𠮟<rt>しか</rt></ruby>る",
    );
  });

  it("stands beside one that was chosen before for a part of the run", () => {
    const [words, pins] = [{ 﨑: entry("さき", 1) }, new Map([["山", "やま"]])];
    expect(render("<p>山﨑と山</p>", words, pins)).toBe("[山:やま][﨑:さき]と[山:やま]");
  });
});

describe.skipIf(!hasBothDbs)("furigana from the dictionary", () => {
  const dict = hasBothDbs ? new Database(DICT_DB_PATH, { readonly: true }) : null;
  const ext = hasBothDbs ? new Database(EXT_DB_PATH, { readonly: true }) : null;
  afterAll(() => {
    dict?.close();
    ext?.close();
  });
  const wrap = (db: Database.Database) => ({
    async getAllAsync<T>(sql: string, p?: unknown[]): Promise<T[]> {
      return db.prepare(sql).all(...(p ?? [])) as T[];
    },
    async getFirstAsync<T>(sql: string, p?: unknown[]): Promise<T | null> {
      return (db.prepare(sql).get(...(p ?? [])) as T) ?? null;
    },
  });

  it.each([
    ["昼は𠮷野家で", "[昼:ひる]は[𠮷野家:よしのや]で"],
    ["子供を𠮟るな", "[子供:こども]を[𠮟:しか]るな"],
    ["𠮟られた", "[𠮟:しか]られた"],
    ["山﨑さん", "[山﨑:やまざき]さん"],
    // An old form of 廻 that the dictionary does not have: no reading, and none that is wrong.
    ["地球が𢌞る", "[地球:ちきゅう]が𢌞る"],
  ])("reads %s", async (text, expected) => {
    const html = `<p>${text}</p>`;
    const surfaces = extractSurfacesFromHtml(html, allKanji);
    expect(render(html, await resolveFuriganaBatch(surfaces, wrap(dict!), wrap(ext!)))).toBe(
      expected,
    );
  });
});
