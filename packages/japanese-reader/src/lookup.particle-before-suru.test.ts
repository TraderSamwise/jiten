import Database from "better-sqlite3";
import { afterAll, describe, expect, it } from "vitest";

import { DICT_DB_PATH, EXT_DB_PATH, hasBothDbs } from "../../../test/dictionary-db";
import {
  autoLookupWithOffset,
  selectionLookup,
  smartLookup,
  smartLookupWithOffset,
} from "./lookup";
import type { LookupResult } from "./types";

const dict = hasBothDbs ? new Database(DICT_DB_PATH, { readonly: true }) : null;
const ext = hasBothDbs ? new Database(EXT_DB_PATH, { readonly: true }) : null;
afterAll(() => {
  dict?.close();
  ext?.close();
});
const wrap = (db: Database.Database) => ({
  async getAllAsync<T>(sql: string, params?: unknown[]): Promise<T[]> {
    return db.prepare(sql).all(...(params ?? [])) as T[];
  },
  async getFirstAsync<T>(sql: string, params?: unknown[]): Promise<T | null> {
    return (db.prepare(sql).get(...(params ?? [])) as T) ?? null;
  },
});
const show = (result: LookupResult | undefined) =>
  `${result?.matchedText}: ${result?.entries[0]?.kanji[0]?.text ?? result?.entries[0]?.kana[0]?.text}`;

/** What a tap on each character answers, where it changes. */
async function taps(text: string, span: string) {
  const from = text.indexOf(span);
  const seen: string[] = [];
  for (let at = from; at < from + span.length; at++) {
    const answers = [];
    for (const lookup of [smartLookupWithOffset, autoLookupWithOffset]) {
      const [top] = await lookup(text, at, wrap(dict!), wrap(ext!));
      const start = top.matchStart ?? -1;
      expect(text.slice(start, start + top.matchedText.length)).toBe(top.matchedText);
      expect(start <= at && at < start + top.matchedText.length).toBe(true);
      answers.push(show(top));
    }
    expect(answers[1]).toBe(answers[0]);
    if (seen.at(-1) !== answers[0]) seen.push(answers[0]);
  }
  return seen;
}

async function drag(text: string, prefix = "", suffix = "") {
  const found: string[] = [];
  await selectionLookup(text, wrap(dict!), (result) => found.push(show(result)), {
    prefix,
    suffix,
    extendedDb: wrap(ext!),
  });
  return found;
}

describe.skipIf(!hasBothDbs)("a particle before する", () => {
  it.each([
    ["仕事をした。", "をした", ["を: を", "した: 為る"]],
    ["理解にできなかった。", "にできなかった", ["に: に", "できなかった: 出来る"]],
    ["木でできている。", "でできている", ["で: で", "できている: 出来る"]],
    ["心配はしない。", "はしない", ["は: は", "しない: 為る"]],
    ["石からできている。", "からできている", ["から: から", "できている: 出来る"]],
    ["遊んでばかりしている。", "ばかりしている", ["ばかり: 許り", "している: 為る"]],
    ["そうすることはできない。", "できない", ["できない: 出来る"]],
  ])("%s has two words in %s", async (text, span, expected) => {
    expect(await taps(text, span)).toEqual(expected);
  });

  it.each([
    ["茶として飲む。", "として", ["として: として"]],
    ["休もうとする。", "とする", ["とする: とする"]],
    ["雨もしくは雪", "もしくは", ["もしくは: 若しくは"]],
    ["音がした。", "音がした", ["音がした: 音がする"]],
    ["恋をする。", "恋をする", ["恋をする: 恋をする"]],
    ["勉強をした。", "勉強", ["勉強: 勉強"]],
    ["勉強した。", "勉強した", ["勉強した: 勉強"]],
    ["損した。", "損した", ["損した: 損する"]],
    ["静かにしろ。", "静かにしろ", ["静かにしろ: 静かに"]],
  ])("%s keeps %s", async (text, span, expected) => {
    expect(await taps(text, span)).toEqual(expected);
  });

  it("takes another reading for one kana that is no particle", async () => {
    expect(await taps("首のおできが痛い。", "おでき")).toEqual(["おでき: お出来"]);
    expect(await taps("お茶をすする。", "すする")).toEqual(["すする: 啜る"]);
    expect(show((await smartLookup("すする。", wrap(dict!), wrap(ext!)))[0])).toBe("すする: 啜る");
    expect(await drag("おしたい")).toContain("おしたい: 押す");
  });

  it("a drag answers the two words, once each", async () => {
    expect(await drag("をした", "仕事", "。")).toEqual(["を: を", "した: 為る"]);
    expect(await drag("はしない", "", "。")).toEqual(["は: は", "しない: 為る"]);
    expect(await drag("を", "仕事", "した。")).toEqual(["を: を"]);
    expect(await drag("猫を", "", "した。")).toEqual(["猫: 猫", "を: を"]);
    expect(await drag("猫をし", "", "た。")).toEqual(["猫: 猫", "を: を", "した: 為る"]);
    expect((await drag("した", "仕事を", "。"))[0]).toBe("した: 為る");
    const long = await drag("仕事をしていて、電話もしない。");
    expect(long.filter((word) => word.endsWith(": 為る"))).toHaveLength(1);
  });

  it.each([
    ["彼の", "したしい友", "", ["したしい: 親しい", "友: 友"]],
    ["目が", "するどい人", "。", ["するどい: 鋭い", "人: 人"]],
    ["昨日の", "できごとを", "話す。", ["できごと: 出来事", "を: を"]],
    ["運動を", "すると目が", "覚める。", ["する: 為る", "と: と"]],
    ["それは", "したがって誤りだ", "", ["したがって: 従って"]],
    ["握手をし", "た。", "", ["した: 為る"]],
    ["水素か", "らできている。", "", ["から: から", "できている: 出来る"]],
    ["口論ばか", "りしている。", "", ["ばかり: 許り", "している: 為る"]],
    ["朝ま", "でしていた仕事", "", ["まで: 迄", "していた: 為る", "仕事: 仕事"]],
  ])(
    "a drag after %s over %s begins with the right word",
    async (prefix, text, suffix, expected) => {
      expect((await drag(text, prefix, suffix)).slice(0, expected.length)).toEqual(expected);
    },
  );

  it("しかしながら is one word", async () => {
    const text = "しかしながら、彼は来た。";
    expect(await taps(text, "しかしながら")).toEqual(["しかしながら: 然しながら"]);
    expect((await drag(text))[0]).toBe("しかしながら: 然しながら");
    expect(show((await smartLookup(text, wrap(dict!), wrap(ext!)))[0])).toBe(
      "しかしながら: 然しながら",
    );
  });

  it("the first word of a paragraph is the particle", async () => {
    for (const [text, expected] of [
      ["をした。", "を: を"],
      ["からできている。", "から: から"],
      ["として。", "として: として"],
      ["やしろの前。", "やしろ: 社"],
    ]) {
      expect(show((await smartLookup(text, wrap(dict!), wrap(ext!)))[0])).toBe(expected);
    }
  });
});
