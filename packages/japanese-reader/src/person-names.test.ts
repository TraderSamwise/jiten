/** JTN-251: a name that nobody of today has, 関羽, is a person where the text has it again and again. */
import { bookTextToHtml } from "@tradersamwise/jiten-reader-core";
import Database from "better-sqlite3";
import { afterAll, describe, expect, it, vi } from "vitest";

import { DICT_DB_PATH, EXT_DB_PATH, hasBothDbs } from "../../../test/dictionary-db";
import type { ReaderSqlDb } from "./backend";
import { resolveFuriganaBatch } from "./furigana";
import { autoLookupInText, autoLookupWithOffset, autoSelectionLookup } from "./lookup";
import { isReadOn, personsReadOn, shownText, textAround } from "./person-names";
import type { LookupResult } from "./types";

const wrap = (db: Database.Database): ReaderSqlDb => ({
  getAllAsync: async <T>(sql: string, params: unknown[] = []) =>
    db.prepare(sql).all(...params) as T[],
  getFirstAsync: async <T>(sql: string, params: unknown[] = []) =>
    (db.prepare(sql).get(...params) as T) ?? null,
});

describe("a name read on", () => {
  it.each([
    ["かんう", ["カン"], ["ウ"]],
    ["そんけん", ["ソン"], ["ケン", "ゴン"]],
    ["かっか", ["カツ"], ["カ"]],
    ["りょうぞう", ["リョウ"], ["ソウ"]],
  ])("%s is", (kana, first, second) => expect(isReadOn(kana, first, second)).toBe(true));
  it.each([
    ["せきわ", ["カン"], ["ウ"]],
    ["たかやす", ["コウ"], ["レン"]],
    ["かえ", ["カ"], ["エイ"]],
  ])("%s is not", (kana, first, second) => expect(isReadOn(kana, first, second)).toBe(false));
});

describe("the text around a tap", () => {
  it.each([
    ["its readings", "張飛《ちょうひ》は｜関羽《かんう》と\n行く。", "張飛は関羽と行く。"],
    ["a note", "関羽は馬［＃「馬」に傍点］に乗る", "関羽は馬に乗る"],
    [
      "a heading and a gaiji",
      "一［＃「一」は中見出し］\n関羽と※［＃「土へん＋（崩－山）」、U+57C4］",
      "一関羽と埄",
    ],
    ["half width", "「関羽!」と3人", "「関羽！」と３人"],
  ])("is without %s", (_, text, shown) => {
    expect(shownText(bookTextToHtml(text, "aozora"))).toBe(shown);
  });

  it("has 《》 where a book does not mark its readings so", () => {
    expect(shownText(bookTextToHtml("関羽は《青龍刀》を", "plain"))).toBe("関羽は《青龍刀》を");
  });

  it("is without tags and entities where a book has ruby of its own", () => {
    const html = "<p><ruby>関羽<rp>（</rp><rt>かんう</rt><rp>）</rp></ruby>はＡ&amp;Ｂ</p>";
    expect(shownText(html)).toBe("関羽はＡ&Ｂ");
  });

  it("goes 1,500 characters to either side, and is nothing without the line", () => {
    const far = "あ".repeat(4000);
    expect(textAround(`${far}関羽${far}`, "関羽", 4000).length).toBe(3000);
    expect(textAround("張飛は笑った。", "関羽は", 0)).toBe("");
  });
});

describe("the person among the entries of a name", () => {
  const db = new Database(":memory:");
  afterAll(() => void db.close());
  db.exec(`
    CREATE TABLE kanji (entry_id INTEGER, text TEXT);
    CREATE TABLE kana (entry_id INTEGER, text TEXT);
    CREATE TABLE kanji_characters (literal TEXT, readings_on TEXT, readings_kun TEXT, nanori TEXT);
    INSERT INTO kanji VALUES (1, '大英帝国'), (2, '𠮷羽根');
    INSERT INTO kana VALUES (1, 'だいえいていこく'), (2, 'きちうね');
    INSERT INTO kanji_characters VALUES ('関', '["カン"]', '[]', '[]'), ('羽', '["ウ"]', '[]', '[]'),
      ('啓', '["ケイ"]', '[]', '[]'), ('士', '["シ"]', '[]', '[]'),
      ('相', '["ソウ","ショウ"]', '[]', '[]'), ('国', '["コク"]', '[]', '[]'), ('大', '["ダイ","タイ"]', '[]', '[]'), ('英', '["エイ"]', '[]', '[]'), ('𠮷', '["キチ"]', '[]', '[]');
  `);
  const person = async (name: string, ...listed: [string, string, number?][]) => {
    const entries = listed.map(([kana, nameType, freq]) => ({ kana, nameType, freq }));
    return (await personsReadOn(wrap(db), new Map([[name, entries]]))).get(name)?.kana;
  };

  it("is the one that is read on", async () => {
    expect(await person("関羽", ["せきわ", "surname"], ["かんう", "unclass"])).toBe("かんう");
    expect(await person("𠮷羽", ["よしわ", "surname"], ["きちう", "unclass"])).toBe("きちう");
  });

  it("is none for what is proved a place", async () => {
    const listed = (isPlace: boolean) => [
      { kana: "せきわ", nameType: "surname", isPlace },
      { kana: "かんう", nameType: "unclass" },
    ];
    expect((await personsReadOn(wrap(db), new Map([["関羽", listed(false)]]))).size).toBe(1);
    expect((await personsReadOn(wrap(db), new Map([["関羽", listed(true)]]))).size).toBe(0);
  });

  it("is the given name of two that differ only in voice, and else the first", async () => {
    expect(await person("啓士", ["けいし", "unclass"], ["けいじ", "given"])).toBe("けいじ");
    expect(await person("相国", ["しょうこく", "unclass"], ["そうこく", "given"])).toBe(
      "しょうこく",
    );
  });

  it.each([
    [
      "a place",
      "関羽",
      [
        ["せきわ", "place"],
        ["かんう", "unclass"],
      ],
    ],
    [
      "somebody of today",
      "関羽",
      [
        ["せきわ", "surname", 1],
        ["かんう", "unclass"],
      ],
    ],
    [
      "a woman beside a given name",
      "関羽",
      [
        ["みう", "fem"],
        ["かんう", "given"],
      ],
    ],
    [
      "the beginning of a word read otherwise",
      "大英",
      [
        ["だいえい", "surname"],
        ["たいえい", "unclass"],
      ],
    ],
  ] as [string, string, [string, string, number?][]][])(
    "is none for %s",
    async (_, name, listed) => {
      expect(await person(name, ...listed)).toBeUndefined();
    },
  );
});

const dict = hasBothDbs ? new Database(DICT_DB_PATH, { readonly: true }) : null;
const ext = hasBothDbs ? new Database(EXT_DB_PATH, { readonly: true }) : null;
afterAll(() => {
  dict?.close();
  ext?.close();
});

describe.skipIf(!hasBothDbs)("a person of whom a text speaks", () => {
  const show = ({ lookupKind, matchedText, nameMatches, entries }: LookupResult) =>
    lookupKind === "name"
      ? `${matchedText} ${nameMatches?.[0]?.kana}`
      : `${matchedText} (${entries[0]?.kana[0]?.text})`;
  /** A tap at the bar, in a text that has `name` so often besides. */
  const tap = async (marked: string, name: string, besides: number) => {
    const line = marked.replace("|", "");
    const text = line + `${name}が来た。`.repeat(besides);
    const at = marked.indexOf("|");
    return show((await autoLookupInText(line, at, wrap(dict!), wrap(ext!), () => text))[0]);
  };

  it.each([
    ["|関羽は馬に乗った。", "関羽", "関羽 かんう"],
    ["関|羽は馬に乗った。", "関羽", "関羽 かんう"],
    ["その時、|孫権は兵を進めた。", "孫権", "孫権 そんけん"],
    ["|曹操が攻めてきた。", "曹操", "曹操 そうそう"],
    ["|關羽は馬に乗った。", "關羽", "關羽 かんう"],
  ])("a tap in %s, where it stands three times", async (marked, name, expected) => {
    expect(await tap(marked, name, 2)).toBe(expected);
  });

  it.each([
    ["only twice", "|関羽は馬に乗った。", "関羽", 1, "関 (かん)"],
    ["a place by its station", "|旭川は寒かった。", "旭川", 5, "旭川 あさひかわ"],
    ["a place of old", "|清洲は寒かった。", "清洲", 5, "清洲 きよす"],
    ["not read on", "|義矢は笑った。", "義矢", 5, "義 (ぎ)"],
    ["read on as a surname", "|椀久は笑った。", "椀久", 5, "椀 (わん)"],
    ["seen today", "|秀実が笑った。", "秀実", 5, "秀実 ひでみ"],
    ["a number", "|六二が笑った。", "六二", 5, "六 (ろく)"],
    ["the beginning of a word, 正精進", "|正精が笑った。", "正精", 5, "正 (せい)"],
    ["with a kanji behind", "|曹操軍が来た。", "曹操", 5, "曹 (そう)"],
    ["with a rare kanji behind", "|関羽𠀀が来た。", "関羽", 5, "関 (かん)"],
    ["with a rare kanji in front", "𠀀|関羽が来た。", "関羽", 5, "関 (かん)"],
    ["with a noun in front", "父|冠山が笑った。", "冠山", 5, "冠 (かんむり)"],
    ["cut out of another", "大|関羽黒山が勝った。", "関羽", 5, "大関 (おおぜき)"],
    ["part of a longer word", "荷物を|背負って歩く。", "背負", 5, "背負って (せおう)"],
  ])("no person, %s: %s", async (_, marked, name, besides, expected) => {
    expect(await tap(marked, name, besides)).toBe(expected);
  });

  it("is not asked without the text", async () => {
    const [found] = await autoLookupWithOffset("関羽は馬に乗った。", 0, wrap(dict!), wrap(ext!));
    expect(show(found)).toBe("関 (かん)");
  });

  it("is what a drag over exactly the name has", async () => {
    const textNear = () => "関羽は馬に乗った。関羽と張飛。関羽。";
    const around = { prefix: "", suffix: "は馬に乗った。" };
    const drag = (options: object) =>
      autoSelectionLookup("関羽", wrap(dict!), wrap(ext!), { ...around, ...options });
    expect(show((await drag({ textNear }))[0])).toBe("関羽 かんう");
    expect(show((await drag({}))[0])).toBe("関 (かん)");
  });

  it.each([
    // A surname, a given name and a woman's name are in the data too, and come first there.
    ["関羽", "かんう"],
    ["智深", "ちしん"],
    ["啓士", "けいじ"],
    ["武王", "ぶおう"],
    ["晏子", "あんし"],
    // No more than a given name beside a woman's.
    ["静葉", "しずは"],
    // A place, and a name that people of today have.
    ["清洲", "きよす"],
    ["秀実", "ひでみ"],
    // Words of the dictionary begin so, 大英帝国 and 猶一層.
    ["大英", "だいえい"],
    ["猶一", "なおいち"],
  ])("the page reads %s as %s", async (name, reading) => {
    const options = { includeNames: true, includeCounters: false };
    const found = await resolveFuriganaBatch([name], wrap(dict!), wrap(ext!), options);
    expect(found[name]?.reading).toBe(reading);
  });

  it("the page keeps its other readings where the persons cannot be asked", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const whole = wrap(dict!);
    const failing: ReaderSqlDb = {
      ...whole,
      getAllAsync: (sql, params) =>
        sql.includes("k.text >")
          ? Promise.reject(new Error("locked"))
          : whole.getAllAsync(sql, params),
    };
    const options = { includeNames: true, includeCounters: false };
    const found = await resolveFuriganaBatch(["関羽", "笑"], failing, wrap(ext!), options);
    expect([found["関羽"]?.reading, !!found["笑"]]).toEqual(["せきわ", true]);
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  });

  it("a tap leaves a woman's name too", async () => {
    expect(await tap("|静葉が笑った。", "静葉", 5)).toBe("静 (しず)");
  });
});
