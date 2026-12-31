import Database from "better-sqlite3";
import { afterAll, describe, expect, it } from "vitest";

import { DICT_DB_PATH, EXT_DB_PATH, hasBothDbs } from "../../../test/dictionary-db";
import { autoLookupWithOffset, selectionLookup, smartLookupWithOffset } from "./lookup";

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

/** What a tap finds on each character in brackets, once each. */
async function taps(sentence: string, lookup = smartLookupWithOffset) {
  const [before, part] = sentence.split(/[[\]]/);
  const text = sentence.replace(/[[\]]/g, "");
  const found = new Set<string>();
  for (let i = 0; i < part.length; i++) {
    const [top] = await lookup(text, before.length + i, wrap(dict!), wrap(ext!));
    found.add(top.matchedText);
  }
  return [...found];
}

async function drag(sentence: string) {
  const [prefix, part, suffix] = sentence.split(/[[\]]/);
  const found: string[] = [];
  const options = { prefix, suffix, extendedDb: wrap(ext!) };
  await selectionLookup(part, wrap(dict!), (result) => found.push(result.matchedText), options);
  return found;
}

describe.skipIf(!hasBothDbs)("こと and とこ with ない or ある right behind", () => {
  it.each([
    ["名前聞い[た]ことない。", ["聞いた"]],
    ["名前聞いた[ことない]。", ["こと", "ない"]],
    ["名前聞いた[ことある]？", ["こと", "ある"]],
    ["京都行った[ことある]？", ["こと", "ある"]],
    ["京都に行った[ことあります]か？", ["こと", "あります"]],
    ["読んだ[ことあります]。", ["こと", "あります"]],
    ["大変な[ことあった]？", ["こと", "あった"]],
    ["やりたい[ことある]？", ["こと", "ある"]],
    ["忘れるって[ことあります]か？", ["こと", "あります"]],
    ["行った[とこない]。", ["とこ", "ない"]],
    ["いいとこ[なし]の試合", ["なし"]],
    ["みた[もんない]。", ["もん", "ない"]],
    ["もっ[とない]の？", ["もっと", "ない"]],
    ["二度[とない]。", ["二度と", "ない"]],
  ])("%s", async (sentence, words) => {
    expect(await taps(sentence)).toEqual(words);
    expect(await taps(sentence, autoLookupWithOffset)).toEqual(words);
  });

  it.each([
    ["何かいい[こと]ない？", ["いいこと"]],
    ["大した[こと]ないよ。", ["大したことない"]],
    ["掲示には「禁止」[とあった]。", ["とあった"]],
    ["[とある]町で", ["とある"]],
    ["海で[たこ]とあそんだ。", ["たこ"]],
    ["[たこ]は海の生き物だ。", ["たこ"]],
    ["[たこ]とは海の生き物だ。", ["たこ"]],
    ["明石の[たこ]とは違う。", ["たこ"]],
    ["「[たこ]とあった。」", ["たこ"]],
    ["[けいこ]とは友達だ。", ["けいこ"]],
    ["[たいこ]とは楽器だ。", ["たいこ"]],
    ["[かいこ]とは虫だ。", ["かいこ"]],
    ["[たかい]ことはない。", ["たかい"]],
    ["そこへ[いきたい]ことはない。", ["いきたい"]],
    ["勉強[した]ことは忘れない。", ["勉強した"]],
    ["顔が[にた]ことはない。", ["にた"]],
    ["あなた[とこないだ]行った店", ["と", "こないだ"]],
    ["仕事をすいすいと[こなした]。", ["こなした"]],
    ["仕事をすいすいと[こなさ]れた。", ["こなされた"]],
    ["[けいこ]となかよくなった。", ["けいこ"]],
    ["[けいこ]とあるいた。", ["けいこ"]],
    ["[いとこ]とあった。", ["いとこ"]],
    ["[じゃがいも]のないカレー", ["じゃがいも"]],
    ["行った[ことに]なる。", ["ことになる"]],
    ["[ことり]がいる。", ["ことり"]],
    ["[都内]に住む。", ["都内"]],
  ])("%s is as it was", async (sentence, words) => {
    expect(await taps(sentence)).toEqual(words);
    expect(await taps(sentence, autoLookupWithOffset)).toEqual(words);
  });

  it.each([
    ["名前聞い[たことない]", ["聞いた", "こと", "ない"]],
    ["名前聞いたこと[ない]", ["ない"]],
    ["ひょいと[こなした]。", ["こなした"]],
    ["京都行ったこと[ある]？", ["ある"]],
  ])("a drag over %s", async (sentence, words) => {
    expect(await drag(sentence)).toEqual(words);
  });
});
