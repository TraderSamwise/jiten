/** JTN-251: a name that nobody of today has, 関羽, is a person where the text has it again and again. */
import Database from "better-sqlite3";
import { afterAll, describe, expect, it } from "vitest";

import { DICT_DB_PATH, EXT_DB_PATH, hasBothDbs } from "../../../test/dictionary-db";
import type { ReaderSqlDb } from "./backend";
import { autoLookupInText, autoLookupWithOffset, autoSelectionLookup } from "./lookup";
import { isReadOn, textAround } from "./person-names";
import type { LookupResult } from "./types";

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
  it("is what the book shows, without readings and tags, as far as 1,500 characters", () => {
    expect(textAround("張飛《ちょうひ》は｜関羽《かんう》と\n行く。", "関羽と行く")).toBe(
      "張飛は関羽と行く。",
    );
    expect(textAround("<p><ruby>関羽<rt>かんう</rt></ruby>は3人</p>", "関羽は３人")).toBe(
      "関羽は3人",
    );
    const far = "あ".repeat(4000);
    expect(textAround(`${far}関羽${far}`, "関羽").length).toBe(3000);
  });

  it("is nothing where the line is not in it", () => {
    expect(textAround("張飛は笑った。", "関羽は")).toBe("");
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
    // Only twice.
    ["|関羽は馬に乗った。", "関羽", 1, "関 (かん)"],
    // A place, a surname that is read kun, and part of a longer word.
    ["|清洲へ行く。", "背負", 5, "清洲 きよす"],
    ["荷物を|背負って歩く。", "背負", 5, "背負って (せおう)"],
    ["|其日は雨だった。", "其日", 5, "其 (それ)"],
    ["大|関羽黒山が勝った。", "関羽", 5, "大関 (おおぜき)"],
  ])("a tap in %s with %s %i times besides", async (marked, name, besides, expected) => {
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
});
