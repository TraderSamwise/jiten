import Database from "better-sqlite3";
import { afterAll, describe, expect, it } from "vitest";

import { DICT_DB_PATH, EXT_DB_PATH, hasBothDbs } from "../../../test/dictionary-db";
import { readingOfKuru } from "./deinflect";
import { resolveFuriganaBatch } from "./furigana";

describe("the reading of 来 before an ending", () => {
  it.each([
    ["き", ["た", "て", "ます", "ませんでした", "たら", "ている", "なさい", "たい", "たくない"]],
    ["き", ["ながら", "ちゃった", "ちゃう", "とく", "そう", "まして"]],
    ["こ", ["ない", "なかった", "なくて", "なきゃ", "ず", "ぬ", "よう", "られる", "られた"]],
    ["こ", ["ん", "まい", "ねば"]],
    ["こ", ["させる", "させられる", "れない", "れる", "れた"]],
    ["く", ["れば"]],
  ])("is %s before %j", (reading, endings) => {
    expect(endings.filter((ending) => readingOfKuru(ending) !== reading)).toEqual([]);
  });

  it("is not guessed before anything else", () => {
    expect(["", "らしい", "の", "やすい"].filter((ending) => readingOfKuru(ending))).toEqual([]);
  });
});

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

describe.skipIf(!hasBothDbs)("furigana over the forms of 来る", () => {
  it.each([
    ["来る", "く"],
    ["来た", "き"],
    ["来て", "き"],
    ["来ました", "き"],
    ["来ない", "こ"],
    ["来なかった", "こ"],
    ["来よう", "こ"],
    ["来い", "こ"],
    ["来られる", "こ"],
    ["来れない", "こ"],
    ["来れば", "く"],
    ["来ちゃった", "き"],
    ["持って来た", "もってき"],
    ["行って来ます", "いってき"],
    ["やって来ない", "やってこ"],
    ["連れて来られた", "つれてこ"],
    ["帰って来れば", "かえってく"],
    ["出来た", "でき"],
    ["出来ない", "でき"],
  ])("%s reads %s", async (surface, reading) => {
    const furigana = await resolveFuriganaBatch([surface], wrap(dict!), wrap(ext!));
    expect(furigana[surface]?.reading).toBe(reading);
  });
});
