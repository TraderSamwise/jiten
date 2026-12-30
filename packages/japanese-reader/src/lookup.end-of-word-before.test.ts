/** A tap that took the end of the word before it for the front of its answer (JTN-246). */
import Database from "better-sqlite3";
import { afterAll, describe, expect, it } from "vitest";

import { DICT_DB_PATH, EXT_DB_PATH, hasBothDbs } from "../../../test/dictionary-db";
import { autoLookupWithOffset, selectionLookup, smartLookupWithOffset } from "./lookup";
import type { LookupResult } from "./types";
import { beginsWithEnding, mayCutWord, wordBehindCutWord } from "./word-and-particle";

const dict = hasBothDbs ? new Database(DICT_DB_PATH, { readonly: true }) : null;
const ext = hasBothDbs ? new Database(EXT_DB_PATH, { readonly: true }) : null;
afterAll(() => {
  dict?.close();
  ext?.close();
});
const wrap = (db: Database.Database, asked: string[] = []) => ({
  async getAllAsync<T>(sql: string, params?: unknown[]): Promise<T[]> {
    asked.push(sql);
    return db.prepare(sql).all(...(params ?? [])) as T[];
  },
  async getFirstAsync<T>(sql: string, params?: unknown[]): Promise<T | null> {
    asked.push(sql);
    return (db.prepare(sql).get(...(params ?? [])) as T) ?? null;
  },
});
const show = ({ matchedText, entries: [top] }: LookupResult) =>
  `${matchedText}: ${top.kanji[0]?.text ?? top.kana[0]?.text}`;

/** What a tap on the character in brackets answers, in word mode and in auto mode. */
async function tap(sentence: string) {
  const at = sentence.indexOf("[");
  const text = sentence.replace(/[[\]]/g, "");
  const [word] = await smartLookupWithOffset(text, at, wrap(dict!), wrap(ext!));
  const [auto] = await autoLookupWithOffset(text, at, wrap(dict!), wrap(ext!));
  expect(show(auto)).toBe(show(word));
  expect(text.slice(word.matchStart, word.matchStart! + word.matchedText.length)).toBe(
    word.matchedText,
  );
  return show(word);
}

describe("which spans can take the end of the word before", () => {
  it.each([
    ["あな", "たは", true],
    ["あな", "たから", true],
    ["あなた。", "たは", false],
    ["", "たは", false],
    ["雨", "くやんだ", true],
    ["雨", "くやんで行く", false],
    // Words that stand behind another as they are.
    ["前", "には", false],
    ["知ら", "ないで", false],
    ["静か", "そうだ", false],
    ["し", "ましょうか", false],
    ["同じ", "ような", false],
  ])("%s|%s", (before, span, may) => expect(mayCutWord(before, span)).toBe(may));

  it.each([
    ["あな", "は", "何を", "は"],
    ["こ", "は", "", "は"],
    ["は", "の", "", null],
    ["た", "と", "", null],
    ["ようや", "んだ", "", null],
    ["お母", "よ", "。", "よ"],
    ["お母", "よ", "り早く", "より"],
    ["しがみ", "よ", "うに", null],
    ["し", "か", "らだ", "から"],
    ["手ぬ", "な", "どの", "など"],
    ["静", "な", "いい町", "な"],
    ["お客", "た", "ちの", "たち"],
    ["ナ", "で", "すぐ", "で"],
  ])("the front %s and what is left, %s before %s", (front, left, after, word) =>
    expect(wordBehindCutWord(front, left, after)).toBe(word),
  );

  it.each([
    ["しまっ", "たこ", true],
    ["なっ", "てき", true],
    ["なっ", "たって", false],
    ["年老っ", "た", false],
    ["紙ッ", "たれ", false],
    ["いま", "たこ", false],
  ])("%s|%s begins with an ending", (before, span, does) =>
    expect(beginsWithEnding(before, span)).toBe(does),
  );
});

describe.skipIf(!hasBothDbs)("a tap behind the end of a word", () => {
  it.each([
    // The particle behind the word, and the last letter of the word itself.
    ["それであなた[は]何をしますか。", "は: は"],
    ["それであな[た]は何をしますか。", "あなた: 貴方"],
    ["それは誰か[に]聞いて。", "に: に"],
    ["新[た]に書いたものだ。", "新た: 新た"],
    ["知っていた[か]ら言わなかった。", "から: から"],
    ["お母さん[が]来た。", "が: が"],
    ["窓が開いていません[か]ら暑い。", "から: から"],
    ["雨がふらない[か]ら困る。", "から: から"],
    ["彼のおどし[な]どこわくない。", "など: 等"],
    ["私はお母さん[よ]り早く起きた。", "より: より"],
    // The ending of a form behind っ.
    ["忘れてしまった[こ]とを話す。", "こと: 事"],
    ["暗くなって[き]た。", "きた: 来る"],
  ])("%s", async (sentence, expected) => {
    expect(await tap(sentence)).toBe(expected);
  });

  it.each([
    ["一般に[は]知られていない。", "には: には"],
    ["お茶をのまない[で]この子を見る。", "ないで: ないで"],
    ["とても元気[そ]うだ。", "そうだ: そうだ"],
    ["わからないよう[に]話す。", "ように: 様に"],
  ])("%s stays", async (sentence, expected) => {
    expect(await tap(sentence)).toBe(expected);
  });

  // Speech, which the counted sentences have little of.
  it.each([
    ["だっ[て]知らないもん。", "だって: だって"],
    ["子供っ[ぽ]いなあ。", "子供っぽい: 子供っぽい"],
    ["谷さん[に]会った。", "に: に"],
    ["行っ[て]もいい？", "行って: 行く"],
  ])("%s in speech", async (sentence, expected) => {
    expect(await tap(sentence)).toBe(expected);
  });

  it("is three walks at the most, however many words overlap", async () => {
    const text = "それであなたはことかとものにしかたからだがいとはなにかのとかげ".repeat(2);
    let most = 0;
    for (let at = 0; at < text.length; at++) {
      const asked: string[] = [];
      await smartLookupWithOffset(text, at, wrap(dict!), wrap(ext!, asked));
      // Each walk asks once which of its spans are counts.
      most = Math.max(most, asked.filter((sql) => sql.includes("counter_readings")).length);
    }
    expect(most).toBe(3);
  });

  it.each([
    ["あなたはしまったことを", ["あなた", "は", "しまった", "こと", "を"]],
    ["しがみつくように", ["しがみつく", "ように"]],
    ["手ぬかりなどの", ["手ぬかり", "など", "の"]],
  ])("leaves the words whole in a drag over %s", async (text, words) => {
    const found: string[] = [];
    await selectionLookup(text, wrap(dict!), (r) => found.push(r.matchedText), {
      extendedDb: wrap(ext!),
    });
    expect(found).toEqual(words);
  });
});
