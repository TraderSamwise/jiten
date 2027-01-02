/** ～すぎる, ～ざる and ～ちゃう: 狭すぎる is 狭い, 言わざる 言う and 行っちゃった 行く. */
import Database from "better-sqlite3";
import { afterAll, describe, expect, it } from "vitest";

import { DICT_DB_PATH, EXT_DB_PATH, hasBothDbs } from "../../../test/dictionary-db";
import { matchBookmarksInHtml } from "./bookmarks";
import { deinflect } from "./deinflect";
import { applyFuriganaToHtml, extractSurfacesFromHtml, resolveFuriganaBatch } from "./furigana";
import { defaultReaderFuriganaSettings } from "./furigana-types";
import { autoLookupWithOffset } from "./lookup";

const words = (form: string) => deinflect(form).map(({ word }) => word);

describe("the rules", () => {
  it.each([
    ["狭すぎる", "狭い"],
    ["暑すぎて", "暑い"],
    ["濃過ぎ", "濃い"],
    ["言わざる", "言う"],
    ["認めざる", "認める"],
    ["来ざる", "来る"],
    ["行っちゃった", "行く"],
    ["行っとく", "行く"],
    ["脱いじゃえば", "脱ぐ"],
    ["死んじまった", "死ぬ"],
    ["言っちゃ", "言う"],
    ["食べちゃ", "食べる"],
  ])("undo %s to %s", (form, word) => {
    expect(words(form)).toContain(word);
  });
  it.each([
    ["いすぎる", "いい"],
    ["高価すぎる", "高価い"],
    ["来すぎ", "来い"],
    ["光ちゃ", "光る"],
    ["めっちゃ", "める"],
    ["面倒すぎる", "面倒い"],
    ["夏すぎた", "夏い"],
    ["少なからざる", "かる"],
  ])("do not undo %s to %s", (form, word) => {
    expect(words(form)).not.toContain(word);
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
    "部屋[へや]が狭[せま]すぎる。",
    "門[もん]が狭[せま]過[す]ぎた。",
    "高価[こうか]すぎる。",
    "そう言[い]わざるを得[え]ない。",
    "招[まね]かざる客[きゃく]",
    "もう行[い]っちゃった。",
    "触[さわ]っちゃだめ。",
    "早[はや]く来[き]ちゃだめ。",
    "面倒[めんどう]すぎる。",
    "最悪[さいあく]過[す]ぎる。",
    "昨日[きのう]暑[あつ]すぎて",
    "辛[から]いちゃんぽん",
  ])("the page reads %s", async (page) => {
    const html = `<p>${page.replace(/\[.*?\]/g, "")}</p>`;
    const found = await resolveFuriganaBatch(
      extractSurfacesFromHtml(html, every),
      wrap(dict!),
      wrap(ext!),
      {
        includeNames: false,
      },
    );
    const painted = applyFuriganaToHtml(html, new Map(Object.entries(found)), every, {
      ...defaultReaderFuriganaSettings,
      sourceDefault: true,
      ruleLevels: { ...defaultReaderFuriganaSettings.ruleLevels, matchAnyKanji: levels },
    });
    expect(
      painted.replace(/<ruby[^>]*>(.*?)<rt>(.*?)<\/rt><\/ruby>/g, "$1[$2]").replace(/<[^>]*>/g, ""),
    ).toBe(page);
  });

  it.each([
    ["部屋が|狭すぎる。", "狭すぎる", "せまい"],
    ["みな|笑わざるを得ない。", "笑わ", "わらう"],
    ["みな笑わ|ざるを得ない。", "ざるを得ない", "ざるをえない"],
    ["みな笑わざるを|得ない。", "ざるを得ない", "ざるをえない"],
    ["断念|せざるを得ない。", "せざるを得ない", "せざるをえない"],
    ["計画を|断念せざるを得ない。", "断念", "だんねん"],
    ["もう|行っちゃった。", "行っちゃった", "いく"],
    ["もう|来ちゃった。", "来ちゃった", "くる"],
    ["不|安すぎて眠れない。", "不安", "ふあん"],
    ["不安|すぎて眠れない。", "すぎて", "すぎる"],
    ["慎|重過ぎる人。", "慎重", "しんちょう"],
    ["意味|深すぎる。", "意味深", "いみしん"],
    ["昨日|暑すぎて寝た。", "暑すぎて", "あつい"],
    ["来|ざるを得ない。", "ざるを得ない", "ざるをえない"],
    ["驚か|ざるを得ず。", "驚かざる", "おどろく"],
    ["|可愛すぎる。", "可愛すぎる", "かわいい"],
    ["答え|ちゃんと書いた。", "ちゃんと", "ちゃんと"],
  ])("a tap at %s", async (marked, matched, kana) => {
    const [found] = await autoLookupWithOffset(
      marked.replace("|", ""),
      marked.indexOf("|"),
      wrap(dict!),
      wrap(ext!),
    );
    expect(found.matchedText).toBe(matched);
    expect(found.entries[0].kana[0].text).toBe(kana);
  });

  it.each([
    ["最悪すぎる。", "最悪", ["最悪"]],
    ["最悪すぎる。", "悪い", []],
    ["最悪過ぎる。", "悪い", []],
    ["部屋が狭すぎる。", "狭い", ["狭すぎる"]],
    ["笑わざるを得ない。", "ざるを得ない", ["ざるを得ない"]],
    ["美来ちゃんだ。", "来る", []],
    ["行っちゃった。", "行く", ["行っちゃった"]],
  ])("in %s the saved %s marks %j", async (text, saved, marked) => {
    const ids = dict!.prepare("SELECT entry_id FROM kanji WHERE text = ?").pluck().all(saved);
    const { placements } = await matchBookmarksInHtml(wrap(dict!), `<p>${text}</p>`, {
      version: "1",
      hasEntryId: (id: number) => ids.includes(id),
    } as Parameters<typeof matchBookmarksInHtml>[2]);
    const marks = placements.flatMap(({ run, spans }) =>
      spans.map(([start, length]) => run.slice(start, start + length)),
    );
    expect(marks).toEqual(marked);
  });
});
