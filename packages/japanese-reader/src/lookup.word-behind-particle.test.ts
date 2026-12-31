import Database from "better-sqlite3";
import { afterAll, describe, expect, it } from "vitest";

import { DICT_DB_PATH, EXT_DB_PATH, hasBothDbs } from "../../../test/dictionary-db";
import type { ReaderSqlDb } from "./backend";
import { autoLookupWithOffset, selectionLookup, smartLookupWithOffset } from "./lookup";

const dict = hasBothDbs ? new Database(DICT_DB_PATH, { readonly: true }) : null;
const ext = hasBothDbs ? new Database(EXT_DB_PATH, { readonly: true }) : null;
afterAll(() => {
  dict?.close();
  ext?.close();
});
const wrap = (db: Database.Database): ReaderSqlDb => ({
  async getAllAsync<T>(sql: string, params?: unknown[]): Promise<T[]> {
    return db.prepare(sql).all(...(params ?? [])) as T[];
  },
  async getFirstAsync<T>(sql: string, params?: unknown[]): Promise<T | null> {
    return (db.prepare(sql).get(...(params ?? [])) as T) ?? null;
  },
});

/** What a tap finds on each character in brackets, once each, the same in both modes. */
async function taps(sentence: string) {
  const [before, part] = sentence.split(/[[\]]/);
  const text = sentence.replace(/[[\]]/g, "");
  const answers = [];
  for (const lookup of [autoLookupWithOffset, smartLookupWithOffset]) {
    const found = new Set<string>();
    for (let i = 0; i < part.length; i++) {
      const [top] = await lookup(text, before.length + i, wrap(dict!), wrap(ext!));
      found.add(top.matchedText);
    }
    answers.push([...found]);
  }
  expect(answers[0]).toEqual(answers[1]);
  return answers[0];
}

describe.skipIf(!hasBothDbs)("a particle behind a noun, and a word in kana", () => {
  it.each([
    ["彼女[はいつも]笑っている。", ["は", "いつも"]],
    ["彼[はとても]面白い。", ["は", "とても"]],
    ["私[はこの]本が好きだ。", ["は", "この"]],
    ["彼女[はまだ]来ない。", ["は", "まだ"]],
    ["人[はここ]にいる。", ["は", "ここ"]],
    ["庭に犬[がいる]。", ["が", "いる"]],
    ["家に誰か友人[がいます]。", ["が", "います"]],
    ["時間[はない]。", ["は", "ない"]],
    ["値段[はいくら]ですか。", ["は", "いくら"]],
    ["彼[はまったく]知らない。", ["は", "まったく"]],
    ["それ[はいい]考えだ。", ["それは", "いい"]],
    ["彼ら[はいつ]来ますか。", ["は", "いつ"]],
    ["Ｔｏｍ[はいつも]笑っている。", ["は", "いつも"]],
    ["彼女[はいま]も笑っている。", ["は", "いま"]],
    ["勉強する[ことは]大切だ。", ["こと", "は"]],
    ["休む[ことはなかった]。", ["ことはなかった"]],
  ])("%s", async (sentence, words) => {
    expect(await taps(sentence)).toEqual(words);
  });

  it.each([
    ["東京[には]いない。", ["には"]],
    ["私[にとって]も大事だ。", ["にとって"]],
    ["父は学生[でした]。", ["でした"]],
    ["本当[でしょうか]。", ["でしょうか"]],
    ["俺[もう]帰る。", ["もう"]],
    ["彼[とても]いい人だよ。", ["とても"]],
    ["昨日[はなした]ことだけど。", ["はなした"]],
    ["今日[はしって]きた。", ["はしって"]],
    ["風呂[はいる]ね。", ["はいる"]],
    ["先生[がた]がいる。", ["がた"]],
    ["返事は「[はい]」だ。", ["はい"]],
  ])("%s is as it was", async (sentence, words) => {
    expect(await taps(sentence)).toEqual(words);
  });

  it("finds the words of a drag too", async () => {
    const found: string[] = [];
    const options = { prefix: "彼女", suffix: "笑っている。", extendedDb: wrap(ext!) };
    await selectionLookup("はいつも", wrap(dict!), (r) => found.push(r.matchedText), options);
    expect(found).toEqual(["は", "いつも"]);
  });
});
