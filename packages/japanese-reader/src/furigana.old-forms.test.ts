/** JTN-242: 讀者 is read as 読者 is, and beside an old form that is not known, no kanji has the reading of a name. */
import Database from "better-sqlite3";
import { afterAll, describe, expect, it } from "vitest";

import { DICT_DB_PATH, EXT_DB_PATH, hasBothDbs } from "../../../test/dictionary-db";
import {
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
  showCounters: true,
  ruleLevels: { ...defaultReaderFuriganaSettings.ruleLevels, matchAnyKanji: LEVELS },
};
const lone = (reading: string) => ({ reading, kanjiPartLen: 1, wordJlpt: 5 }) as FuriganaEntry;

/** `[base:reading]` for each ruby. */
function render(
  html: string,
  words: Record<string, FuriganaEntry>,
  { pins = new Map<string, string>(), kanji = allKanji } = {},
) {
  return applyFuriganaToHtml(html, new Map(Object.entries(words)), kanji, { ...settings, pins })
    .replace(/<ruby>(.*?)<rt>(.*?)<\/rt><\/ruby>/g, "[$1:$2]")
    .replace(/<\/?p>/g, "");
}

const name = (reading: string) => ({ ...lone(reading), isName: true }) as FuriganaEntry;

describe("the reading of a name over a kanji beside an old form that has none", () => {
  it("is left out, before it or behind it", () => {
    expect(render("<p>寫樂と樂寫</p>", { 樂: name("うた") })).toBe("寫樂と樂寫");
  });

  it("stays where it is that of a word", () => {
    expect(render("<p>百兩と辭句</p>", { 百: lone("ひゃく"), 句: lone("く") })).toBe(
      "[百:ひゃく]兩と辭[句:く]",
    );
  });

  it("stays where both are in the form of today", () => {
    expect(render("<p>許褚と冀州</p>", { 許: name("もと"), 州: name("しゅう") })).toBe(
      "[許:もと]褚と冀[州:しゅう]",
    );
  });

  it("stays beside kana, at the end of a paragraph and beside a word", () => {
    const words = { 樂: name("うた"), 國: name("くに") };
    expect(render("<p>樂し寫</p><p>樂</p><p>國樂</p>", words)).toBe(
      "[樂:うた]し寫[樂:うた][國:くに][樂:うた]",
    );
  });

  it("stays where it was chosen, or is that of the book", () => {
    const pins = new Map([["樂", "らく"]]);
    expect(render("<p>寫樂</p>", { 樂: name("うた") }, { pins })).toBe("寫[樂:らく]");
    expect(render("<p><ruby>樂<rt>らく</rt></ruby>寫</p>", {})).toBe("[樂:らく]寫");
  });

  it("stays beside one whose reading is turned off", () => {
    const kanji = { all: false, chars: new Set(["樂"]) };
    // Shown for its level, and 國 not.
    const words = { 國: lone("くに"), 樂: name("うた") };
    expect(render("<p>國樂國</p>", words, { kanji })).toBe("國[樂:うた]國");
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
    ["多くの讀者", "[多:おお]くの[讀者:どくしゃ]"],
    ["戰後の樣子", "[戰後:せんご]の[樣子:ようす]"],
    ["獨樂が𢌞轉する", "[獨樂:こま]が[𢌞轉:かいてん]する"],
    ["樣々な", "[樣々:さまざま]な"],
    // An inflected form, with its ending as the page has it.
    ["引繼いだ", "[引繼:ひきつ]いだ"],
    // Counts, which have a table of their own: はちまき is a word too.
    ["八卷と六體", "[八卷:はっかん]と[六體:ろくたい]"],
    ["3臺の車", "[3臺:さんだい]の[車:くるま]"],
    ["一萬", "[一萬:いちまん]"],
    // The dictionary has this spelling.
    ["學校", "[學校:がっこう]"],
    // A lone kanji is read as before: 真 would be しん, 伝 つて.
    ["眞の傳", "[眞:まこと]の[傳:でん]"],
    ["寫樂", "寫樂"],
    // A name for just this spelling gives way to a word, さわやま to たくさん, but not where the
    // dictionary has a word with its reading.
    ["澤山の人", "[澤山:たくさん]の[人:ひと]"],
    ["兩國の橋", "[兩國:りょうごく]の[橋:はし]"],
  ])("reads %s", async (text, expected) => {
    const html = `<p>${text}</p>`;
    const surfaces = extractSurfacesFromHtml(html, allKanji);
    expect(render(html, await resolveFuriganaBatch(surfaces, wrap(dict!), wrap(ext!)))).toBe(
      expected,
    );
  });

  it("sorts a word into on and kun by its new forms", async () => {
    const words = await resolveFuriganaBatch(["說明", "説明", "眞"], wrap(dict!), wrap(ext!));
    expect(words["說明"].readingPattern).toBe("mostly_onyomi");
    expect(words["說明"].readingPattern).toBe(words["説明"].readingPattern);
  });
});
