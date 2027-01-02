/** An answer that is only a part of the word on the page gives way to the whole word (JTN-302). */
import Database from "better-sqlite3";
import { afterAll, describe, expect, it } from "vitest";

import { DICT_DB_PATH, EXT_DB_PATH, hasBothDbs } from "../../../test/dictionary-db";
import type { ReaderSqlDb } from "./backend";
import { autoLookupWithOffset, smartLookupWithOffset } from "./lookup";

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

describe.skipIf(!hasBothDbs)("a tap", () => {
  const taps = async (sentence: string, lookup: typeof autoLookupWithOffset) => {
    const start = sentence.indexOf("[");
    const end = sentence.indexOf("]") - 1;
    const text = sentence.replace(/[[\]]/g, "");
    const answers: string[] = [];
    for (let at = start; at < end; at++) {
      const from = Math.max(0, at - 15);
      const page = text.slice(from, at + 20);
      const [top] = await lookup(page, at - from, wrap(dict!), wrap(ext!));
      if (top && answers.at(-1) !== top.matchedText) answers.push(top.matchedText);
    }
    return answers;
  };

  it.each([
    ["名前を[書き留めた]。", ["書き留めた"]],
    ["急いで家から[駆け出した]。", ["駆け出した"]],
    ["後はどうしても[だらけて]くる。", ["だらけて"]],
    ["する[ことはいちいち]言わない。", ["こと", "は", "いちいち"]],
    ["我々は[いっせいに]出発した。", ["いっせいに"]],
    ["収入を[はるかに]上回る。", ["はるかに"]],
    ["父の[ような]人だ。", ["ような"]],
    ["その絵は[さかさま]だ。", ["さかさま"]],
    ["お前こっちへ[おいで]、早く。", ["おいで"]],
    ["波は[いくらか]小さくなった。", ["いくらか"]],
    ["[どちらか]が行く。", ["どちらか"]],
    ["そうして[あのような]乱暴な振舞に出た。", ["あのよう", "ような"]],
  ])("in %s takes the whole word", async (sentence, words) => {
    expect(await taps(sentence, autoLookupWithOffset)).toEqual(words);
    expect(await taps(sentence, smartLookupWithOffset)).toEqual(words);
  });

  it.each([
    ["[どれも]同じだ。", ["どれ"]],
    ["[できましたら]、切手を下さい。", ["できました"]],
    ["お茶の[集いて]", ["集い"]],
    ["[落ちこぼれたち]が集まる。", ["落ちこぼれ"]],
    ["[いくらかんがえて]もわからない。", ["いくら"]],
    ["これは[いくらかわかりますか]。", ["いくら"]],
    ["おしおは[からい]。", ["からい"]],
  ])("in %s keeps the shorter one", async (sentence, words) => {
    expect((await taps(sentence, autoLookupWithOffset))[0]).toBe(words[0]);
  });
});
