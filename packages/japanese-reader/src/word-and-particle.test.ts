import Database from "better-sqlite3";
import { afterAll, describe, expect, it } from "vitest";

import { DICT_DB_PATH, EXT_DB_PATH, hasBothDbs } from "../../../test/dictionary-db";
import { resolveFuriganaBatch } from "./furigana";
import { autoLookupWithOffset, selectionLookup, smartLookupWithOffset } from "./lookup";
import type { LookupResult } from "./types";
import { withoutWordAndParticle, wordsInFront } from "./word-and-particle";

const word = (common: boolean, kanji: [string, boolean][], ...kana: string[]) => ({
  common,
  kanji: kanji.map(([text, isCommon]) => ({ text, common: isCommon })),
  kana: kana.map((text) => ({ text })),
});
const KARE = word(true, [["彼", true]], "かれ");
const ANO = word(true, [["彼の", false]], "あの", "あん");
const KANO = word(false, [["彼の", false]], "かの");
const NANI = word(true, [["何", true]], "なに", "なん");
const among =
  (dictionary: Record<string, ReturnType<typeof word>[]>) =>
  (text: string): ReturnType<typeof word>[] =>
    dictionary[text] ?? [];

describe("a word and a particle that together look like another word", () => {
  it("finds the words in front of a particle", () => {
    expect(wordsInFront("彼の")).toEqual(["彼"]);
    expect(wordsInFront("何方へ")).toEqual(["何方"]);
    expect(wordsInFront("彼の人")).toEqual(["彼の", "彼"]);
    for (const text of ["の", "彼", "これの", "早さ", "話し"]) {
      expect(wordsInFront(text)).toEqual([]);
    }
  });

  it("drops every entry that is only spelled like 彼 and の", () => {
    expect(withoutWordAndParticle("彼の", [ANO, KANO], among({ 彼: [KARE] }))).toEqual([]);
  });

  it("keeps the entry that is read as the two are", () => {
    const dono = word(true, [["何の", false]], "どの");
    const nanno = word(false, [["何の", false]], "なんの");
    expect(withoutWordAndParticle("何の", [dono, nanno], among({ 何: [NANI] }))).toEqual([nanno]);
  });

  it("keeps the entry that is read as the word is, without the particle", () => {
    const niwaka = word(true, [["俄か", false]], "にわか");
    const before = word(true, [["俄", true]], "にわか");
    expect(withoutWordAndParticle("俄か", [niwaka], among({ 俄: [before] }))).toEqual([niwaka]);
  });

  it("counts the first reading of the word in front, though it is a rare spelling of it", () => {
    const itsuka = word(false, [["何時か", false]], "いつか");
    const itsu = word(true, [["何時", false]], "いつ");
    const nanji = word(true, [["何時", true]], "なんじ");
    const refused = (...before: ReturnType<typeof word>[]) =>
      withoutWordAndParticle("何時か", [itsuka], among({ 何時: before })).length === 0;
    expect(refused(itsu, nanji)).toBe(false);
    expect(refused(nanji, itsu)).toBe(true);
  });

  it("changes nothing where the spelling is a usual one, or the word before it is not", () => {
    const makotoni = word(true, [["実に", false]], "まことに");
    const jitsuni = word(true, [["実に", true]], "じつに");
    const mi = word(true, [["実", true]], "み");
    expect(withoutWordAndParticle("実に", [makotoni, jitsuni], among({ 実: [mi] }))).toEqual([
      makotoni,
      jitsuni,
    ]);
    const rarely = word(true, [["彼", false]], "かれ");
    expect(withoutWordAndParticle("彼の", [ANO], among({}))).toEqual([ANO]);
    expect(withoutWordAndParticle("彼の", [ANO], among({ 彼: [rarely] }))).toEqual([ANO]);
  });

  it("drops あの人 for 彼の人, and keeps a word that is itself spelled so", () => {
    const anohito = word(
      true,
      [
        ["あの人", true],
        ["彼の人", false],
      ],
      "あのひと",
    );
    const kanochi = word(false, [["彼の地", false]], "かのち");
    const entriesOf = among({ 彼: [KARE], 彼の: [ANO, KANO] });
    expect(withoutWordAndParticle("彼の人", [anohito], entriesOf)).toEqual([]);
    expect(withoutWordAndParticle("彼の地", [kanochi], entriesOf)).toEqual([kanochi]);
    expect(withoutWordAndParticle("彼の人", [anohito], among({ 彼: [KARE] }))).toEqual([anohito]);
  });

  it("drops だれそれ for 誰がし, which has no が in it, and keeps 天の川", () => {
    const only = (kanji: string, ...kana: string[]) => word(false, [[kanji, false]], ...kana);
    const usual = (kanji: string, kana: string) => word(true, [[kanji, true]], kana);
    const entriesOf = among({
      誰: [usual("誰", "だれ")],
      誰が: [only("誰が", "たが")],
      天: [usual("天", "てん")],
      天の: [only("天の", "あめの")],
    });
    const daresore = word(
      true,
      [
        ["誰それ", true],
        ["誰がし", false],
      ],
      "だれそれ",
      "たれがし",
    );
    const amanogawa = only("天の川", "あまのがわ");
    expect(withoutWordAndParticle("誰がし", [daresore], entriesOf)).toEqual([]);
    expect(withoutWordAndParticle("天の川", [amanogawa], entriesOf)).toEqual([amanogawa]);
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

  it.each(["彼の人", "彼の方", "彼の世", "彼の国", "彼の子", "彼の娘", "誰がし"])(
    "%s is no word of its own",
    async (surface) => {
      const words = { includeNames: false, includeCounters: false };
      const furigana = await resolveFuriganaBatch([surface], wrap(dict!), wrap(ext!), words);
      expect(furigana[surface]).toBeUndefined();
    },
  );

  it("何の is なんの, and a word that is usually spelled so stays", async () => {
    const surfaces = ["何の", "実に", "我が", "彼の地", "誰がために"];
    const furigana = await resolveFuriganaBatch(surfaces, wrap(dict!), wrap(ext!));
    expect(furigana["彼の地"]?.fullKanaForm).toBe("かのち");
    expect(furigana["誰がために"]?.fullKanaForm).toBe("たがために");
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

  it("a tap in 彼の人生 answers 彼 and 人生", async () => {
    const text = "これは彼の人生です。";
    for (const lookup of [smartLookupWithOffset, autoLookupWithOffset]) {
      expect(answer(await lookup(text, 3, wrap(dict!), wrap(ext!)))).toEqual(["彼", "かれ"]);
      expect(answer(await lookup(text, 5, wrap(dict!), wrap(ext!)))).toEqual(["人生", "じんせい"]);
    }
  });

  it("a tap on 誰 in 誰がしたの answers だれ", async () => {
    for (const lookup of [smartLookupWithOffset, autoLookupWithOffset]) {
      const found = await lookup("誰がしたの", 0, wrap(dict!), wrap(ext!));
      expect(answer(found)).toEqual(["誰", "だれ"]);
    }
  });

  it("a tap on 何時か answers いつか in both modes", async () => {
    for (const lookup of [smartLookupWithOffset, autoLookupWithOffset]) {
      const [top] = await lookup("何時か行きたい", 0, wrap(dict!), wrap(ext!));
      expect([top.lookupKind, ...answer([top])]).toEqual(["word", "何時か", "いつか"]);
    }
  });

  it.each([
    ["彼の人生", ["彼", "の", "人生"], "じんせい"],
    ["彼の", ["彼", "の", "彼の"], "あの"],
    ["因に", ["因", "に", "因に"], "ちなみに"],
  ])("a drag over %s answers the words first and the rare one last", async (text, words, last) => {
    const found: LookupResult[] = [];
    await selectionLookup(text, wrap(dict!), (result) => found.push(result), {
      prefix: "",
      suffix: "。",
      extendedDb: wrap(ext!),
    });
    expect(found.map((result) => result.matchedText)).toEqual(words);
    expect(answer(found.slice(-1))[1]).toBe(last);
    const ids = found.flatMap((result) => result.entries.map((entry) => entry.id));
    expect(new Set(ids).size).toBe(ids.length);
  });
});
