import Database from "better-sqlite3";
import { afterAll, describe, expect, it } from "vitest";

import { DICT_DB_PATH, EXT_DB_PATH, hasBothDbs } from "../../../test/dictionary-db";
import { resolveFuriganaBatch } from "./furigana";
import { autoLookupWithOffset, selectionLookup, smartLookupWithOffset } from "./lookup";
import type { LookupResult } from "./types";
import { withoutWordAndParticle, wordBeforeParticle } from "./word-and-particle";

const word = (common: boolean, kanji: [string, boolean][], ...kana: string[]) => ({
  common,
  kanji: kanji.map(([text, isCommon]) => ({ text, common: isCommon })),
  kana: kana.map((text) => ({ text })),
});
const KARE = word(true, [["彼", true]], "かれ");
const ANO = word(true, [["彼の", false]], "あの", "あん");
const KANO = word(false, [["彼の", false]], "かの");
const NANI = word(true, [["何", true]], "なに", "なん");

describe("a word and a particle that together look like another word", () => {
  it("finds the word in front of a particle", () => {
    expect(wordBeforeParticle("彼の")).toBe("彼");
    expect(wordBeforeParticle("何方へ")).toBe("何方");
    for (const text of ["の", "彼", "これの", "静かな", "早さ", "彼のに", "話し"]) {
      expect(wordBeforeParticle(text)).toBeNull();
    }
  });

  it("drops every entry that is only spelled like 彼 and の", () => {
    expect(withoutWordAndParticle("彼の", [ANO, KANO], [KARE])).toEqual([]);
  });

  it("keeps the entry that is read as the two are", () => {
    const dono = word(true, [["何の", false]], "どの");
    const nanno = word(false, [["何の", false]], "なんの");
    expect(withoutWordAndParticle("何の", [dono, nanno], [NANI])).toEqual([nanno]);
  });

  it("keeps the entry that is read as the word is, without the particle", () => {
    const niwaka = word(true, [["俄か", false]], "にわか");
    expect(
      withoutWordAndParticle("俄か", [niwaka], [word(true, [["俄", true]], "にわか")]),
    ).toEqual([niwaka]);
  });

  it("changes nothing where the spelling is a usual one, or the word before it is not", () => {
    const makotoni = word(true, [["実に", false]], "まことに");
    const jitsuni = word(true, [["実に", true]], "じつに");
    const mi = word(true, [["実", true]], "み");
    expect(withoutWordAndParticle("実に", [makotoni, jitsuni], [mi])).toEqual([makotoni, jitsuni]);
    expect(withoutWordAndParticle("彼の", [ANO], [])).toEqual([ANO]);
    expect(withoutWordAndParticle("彼の", [ANO], [word(true, [["彼", false]], "かれ")])).toEqual([
      ANO,
    ]);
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
const answer = ([top]: LookupResult[]) => [top?.matchedText, top?.entries[0]?.kana[0]?.text];

describe.skipIf(!hasBothDbs)("彼の and its like in the dictionary", () => {
  it.each([
    ["彼の", "彼", "かれ"],
    ["誰が", "誰", "だれ"],
    ["下に", "下", "した"],
    ["外に", "外", "そと"],
    ["私か", "私", "わたし"],
  ])("%s has no furigana of its own, %s reads %s", async (surface, before, reading) => {
    const furigana = await resolveFuriganaBatch([surface, before], wrap(dict!), wrap(ext!), {
      includeNames: false,
      includeCounters: false,
    });
    expect(furigana[surface]).toBeUndefined();
    expect(furigana[before]?.reading).toBe(reading);
  });

  it("何の is なんの, and a word that is usually spelled so stays", async () => {
    const furigana = await resolveFuriganaBatch(["何の", "実に", "我が"], wrap(dict!), wrap(ext!));
    expect(furigana["何の"]?.reading).toBe("なん");
    expect(furigana["実に"]?.reading).toBe("じつ");
    expect(furigana["我が"]?.reading).toBe("わ");
  });

  it("a tap on 彼の answers 彼 and の in both modes", async () => {
    const text = "これは彼の車です。";
    for (const lookup of [smartLookupWithOffset, autoLookupWithOffset]) {
      expect(answer(await lookup(text, 3, wrap(dict!), wrap(ext!)))).toEqual(["彼", "かれ"]);
      expect((await lookup(text, 4, wrap(dict!), wrap(ext!)))[0].matchedText).toBe("の");
    }
  });

  it("a drag over 彼の車 answers 彼 first", async () => {
    const found: LookupResult[] = [];
    await selectionLookup("彼の車", wrap(dict!), (result) => found.push(result), {
      prefix: "これは",
      suffix: "です。",
      extendedDb: wrap(ext!),
    });
    expect(found.map((result) => result.matchedText)).toEqual(["彼", "の", "車"]);
  });
});
