/**
 * Taps on the endings the rule table lacked: 飲みたい, 飲みませんでした,
 * 食べながら, いらっしゃいました. Every character of the form has to give the one
 * span and verb. The second half is the ordinary text those rules could have
 * eaten, each case taken from a sweep that showed it happening.
 */
import Database from "better-sqlite3";
import { afterAll, describe, expect, it } from "vitest";

import { DICT_DB_PATH, EXT_DB_PATH, hasBothDbs } from "../../../test/dictionary-db";
import { smartLookupWithOffset } from "./lookup";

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

async function tap(text: string, at: number): Promise<{ span: string; head: string }> {
  const [top] = await smartLookupWithOffset(text, at, wrap(dict!), wrap(ext!));
  const entry = top?.entries[0];
  return {
    span: top?.matchedText ?? "",
    head: entry?.kanji[0]?.text ?? entry?.kana[0]?.text ?? "",
  };
}

describe.skipIf(!hasBothDbs)("a tap anywhere in the form finds the verb", () => {
  it.each([
    ["水を", "飲みたい", "と言った。", "飲む"],
    ["東京に", "行きたい", "です。", "行く"],
    ["酒は", "飲みませんでした", "。", "飲む"],
    ["テレビを見て", "食べながら", "話す。", "食べる"],
    ["先生が", "いらっしゃいました", "。", "居らっしゃる"],
    ["日本に", "来たい", "人。", "来る"],
    ["何も", "食べたくなかった", "。", "食べる"],
    ["一緒に", "行きましょう", "。", "行く"],
    ["薬を", "飲まなきゃ", "。", "飲む"],
    ["無理に", "歌わされた", "。", "歌う"],
    ["お待たせして", "すみませんでした", "。", "済みません"],
    ["次の駅で", "降りたい", "。", "降りる"],
    ["テントを", "はりませんでした", "。", "張る"],
    ["テントを", "はりたい", "。", "張る"],
  ])("%s[%s]%s", async (before, form, after, head) => {
    const text = before + form + after;
    for (let at = before.length; at < before.length + form.length; at++) {
      expect(await tap(text, at), `tapping ${text[at]}`).toEqual({ span: form, head });
    }
  });
});

describe.skipIf(!hasBothDbs)("ordinary text keeps its own words", () => {
  it.each([
    ["非常な勢で尋ねたくらいだ。", "尋", "尋ねた", "尋ねる"],
    ["東京よりたくさんの星が見える。", "た", "たくさん", "沢山"],
    ["子どもみたいなことを言う。", "み", "みたい", "みたい"],
    ["君はまだ高校生みたいだね。", "み", "みたい", "みたい"],
    ["切れそうもないと云った。", "も", "そうもない", "そうもない"],
    ["秘密を知らされる。", "知", "知らされる", "知らす"],
    ["気持ちを表したい。", "表", "表したい", "表す"],
    ["駅で降りたくせに。", "降", "降りた", "降りる"],
    ["けが人はいませんでした。", "で", "いませんでした", "射る"],
    ["いかがいたしましょうか。", "た", "いたしましょう", "致す"],
    ["これくらいたくさんある。", "た", "たくさん", "沢山"],
    ["やはりしませんでした。", "は", "やはりしません", "矢張り"],
    ["やはりしませんでした。", "で", "しませんでした", "為る"],
    ["やはりしたくない。", "は", "やはりした", "矢張り"],
    ["やはりしましょう。", "は", "やはり", "矢張り"],
    ["かなりしませんでした。", "な", "かなりしません", "可也"],
    ["それきりしませんでした。", "き", "それきりしません", "それ切り"],
    ["つまりしませんでした。", "つ", "つまりしません", "詰まり"],
    ["やはりしなきゃ。", "は", "やはり", "矢張り"],
    ["何かしなきゃ。", "か", "何か", "何か"],
    ["何かしなきゃ。", "な", "しなきゃ", "為る"],
  ])("%s", async (text, at, span, head) => {
    expect(await tap(text, text.indexOf(at))).toEqual({ span, head });
  });
});
