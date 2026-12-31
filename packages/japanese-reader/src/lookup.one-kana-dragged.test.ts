/** JTN-298: a drag over one kana alone answers the word that a tap on it has in its sentence. */
import Database from "better-sqlite3";
import { afterAll, describe, expect, it } from "vitest";

import { DICT_DB_PATH, EXT_DB_PATH, hasBothDbs } from "../../../test/dictionary-db";
import type { ReaderSqlDb } from "./backend";
import { autoSelectionLookup, selectionLookup } from "./lookup";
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

/** The span and the first word that a drag over the brackets has, with ten characters around it as the page sends them. */
async function drag(marked: string, isWordMode = false): Promise<string> {
  const [before, dragged, after] = marked.split(/[[\]]/);
  const around = { prefix: before.slice(-10), suffix: after.slice(0, 10) };
  const found: LookupResult[] = [];
  if (isWordMode)
    await selectionLookup(dragged, wrap(dict!), (result) => void found.push(result), {
      ...around,
      extendedDb: wrap(ext!),
    });
  else found.push(...(await autoSelectionLookup(dragged, wrap(dict!), wrap(ext!), around)));
  const [{ matchedText, entries }] = found;
  return `${matchedText} ${entries[0].kanji[0]?.text ?? entries[0].kana[0].text}`;
}

describe.skipIf(!hasBothDbs)("a drag over one kana", () => {
  it.each([
    ["学校[に]行く。", "に に"],
    ["机の上[に]ある。", "に に"],
    ["[に]", "に に"],
    // It is not joined to the word in front, as 語派, 衣蛾, 五夜, すか, 仮名 and もう.
    ["りんご[は]赤い。", "は は"],
    ["値段が高い[が]買う。", "が が"],
    ["りんご[や]みかん。", "や や"],
    ["行きます[か]。", "か か"],
    ["静か[な]部屋。", "な だ"],
    ["一人[も]いない。", "も も"],
    // A kana of a longer word is that word, as before.
    ["ごはんを食べ[て]いる。", "食べている 食べる"],
    ["いい[よ]。", "いいよ いいよ"],
  ])("in %s is %s", async (marked, expected) => {
    expect(await drag(marked)).toBe(expected);
    expect(await drag(marked, true)).toBe(expected);
  });

  it("is the name that it is in, where a tap asks for names", async () => {
    const around = { prefix: "トムはメ", suffix: "リーに会った。" };
    const [found] = await autoSelectionLookup("ア", wrap(dict!), wrap(ext!), around);
    expect([found.lookupKind, found.matchedText]).toEqual(["name", "メアリー"]);
  });

  it("stands where it is on its line, with a line break dragged along", async () => {
    const around = { prefix: "これがりんご", suffix: "次の行" };
    const [found] = await autoSelectionLookup("は\n", wrap(dict!), wrap(ext!), around);
    expect(found.matchedText).toBe("は");
  });

  it("leaves a drag over two as it was", async () => {
    expect(await drag("水[には]薬がある。")).toBe("には には");
  });
});
