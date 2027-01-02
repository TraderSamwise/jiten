/** 朝|食べた and 頭|痛い are a noun and a verb, though 朝食 and 頭痛 are common words: on the page, by tap and by drag. */
import Database from "better-sqlite3";
import { afterAll, describe, expect, it } from "vitest";

import { DICT_DB_PATH, EXT_DB_PATH, hasBothDbs } from "../../../test/dictionary-db";
import type { ReaderSqlDb } from "./backend";
import { applyFuriganaToHtml, extractSurfacesFromHtml, resolveFuriganaBatch } from "./furigana";
import { defaultReaderFuriganaSettings, type FuriganaEntry } from "./furigana-types";
import { autoLookupWithOffset, autoSelectionLookup, smartLookupWithOffset } from "./lookup";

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

async function page(text: string): Promise<string> {
  const html = `<p>${text}</p>`;
  const every = { all: true, chars: new Set<string>() };
  const words = await resolveFuriganaBatch(
    extractSurfacesFromHtml(html, every),
    wrap(dict!),
    wrap(ext!),
    { includeNames: false, includeCounters: false },
  );
  const level = { n5: true, n4: true, n3: true, n2: true, n1: true, nonJouyou: true };
  const settings = {
    ...defaultReaderFuriganaSettings,
    ruleLevels: { ...defaultReaderFuriganaSettings.ruleLevels, matchAnyKanji: level },
  };
  const map = new Map<string, FuriganaEntry>(Object.entries(words));
  return applyFuriganaToHtml(html, map, every, settings)
    .replace(/<ruby[^>]*>(.*?)<rt>(.*?)<\/rt><\/ruby>/g, "$1($2)")
    .replace(/<[^>]*>/g, "");
}

/** What a tap at `at` answers, which is the same in automatic and in word mode. */
async function tap(text: string, at: number) {
  const [auto] = await autoLookupWithOffset(text, at, wrap(dict!), wrap(ext!));
  const [word] = await smartLookupWithOffset(text, at, wrap(dict!), wrap(ext!));
  expect(auto.matchedText).toBe(word.matchedText);
  return auto.matchedText;
}

async function drag(prefix: string, text: string, suffix: string) {
  const [word] = await autoSelectionLookup(text, wrap(dict!), wrap(ext!), { prefix, suffix });
  return word.matchedText;
}

describe.skipIf(!hasBothDbs)("a noun and a verb that share their kanji with a common word", () => {
  it.each([
    ["頭|痛い。", "頭(あたま)痛(いた)い。", "痛い"],
    ["朝|食べた？", "朝(あさ)食(た)べた？", "食べた"],
    ["昼|食べに行く", "昼(ひる)食(た)べに行(い)く", "食べ"],
    ["外|出て運動する", "外(そと)出(で)て運動(うんどう)する", "出て"],
    ["私|見たよ", "私(わたし)見(み)たよ", "見た"],
    ["先|行っててね", "先(さき)行(い)っててね", "行ってて"],
    ["金|持ってる？", "金(かね)持(も)ってる？", "持ってる"],
    ["歯|磨いた？", "歯(は)磨(みが)いた？", "磨いた"],
    ["手|洗ってくる", "手(て)洗(あら)ってくる", "洗って"],
    ["手|動かして", "手(て)動(うご)かして", "動かして"],
    ["頭|上がらない", "頭(あたま)上(あ)がらない", "上がらない"],
    ["体|重くて", "体(からだ)重(おも)くて", "重くて"],
    ["元|来た道", "元(もと)来(き)た道(みち)", "来た"],
    ["三年|生まれです", "三年(さんねん)生(う)まれです", "生まれ"],
  ])("are two words in %s", async (marked, shown, verb) => {
    const at = marked.indexOf("|");
    const text = marked.replace("|", "");
    expect(await page(text)).toBe(shown);
    expect(await tap(text, at)).toBe(verb);
    expect(await tap(text, at - 1)).toBe(text.slice(0, at));
    expect(await drag("", text.slice(0, at), text.slice(at))).toBe(text.slice(0, at));
    expect(await drag(text.slice(0, at), verb, text.slice(at + verb.length))).toBe(verb);
  });

  it("leave お腹 and お金 whole", async () => {
    expect(await tap("お腹痛い", 1)).toBe("お腹");
    expect(await tap("お金持ってる？", 1)).toBe("お金");
    expect(await drag("お", "金", "持ってる？")).toBe("お金");
  });

  it.each([
    ["朝食|いただきました"],
    ["朝食|って大事"],
    ["朝食|用のパン"],
    ["外食|って高い"],
    ["頭痛|くらいで休むな"],
    ["外出|せずにいる"],
    ["外出|前に閉める"],
    ["外見|よくない"],
    ["先行|するチーム"],
    ["手動|から自動へ"],
    ["頭上|から水が"],
    ["頭上|がまぶしい"],
    ["体重|いくつ？"],
    ["体重|くっそ増えた"],
    ["夜空|くもり"],
    ["物置|くさい"],
    ["本書|いただきました"],
    ["夜空|いっぱいの星"],
    ["元来|たいへん気が弱い"],
    ["元来|ただの石だ"],
  ])("do not take a noun apart in %s", async (marked) => {
    const noun = marked.slice(0, marked.indexOf("|"));
    const text = marked.replace("|", "");
    expect(await page(text)).toMatch(new RegExp(`^${noun}\\(`));
    // Or 先行する and 外出せずに.
    const ofNoun = new RegExp(`^${noun}(?:する|せずに)?$`);
    expect(await tap(text, 0)).toMatch(ofNoun);
    expect(await tap(text, 1)).toMatch(ofNoun);
    expect(await drag("", noun[0], text.slice(1))).toMatch(ofNoun);
  });
});
