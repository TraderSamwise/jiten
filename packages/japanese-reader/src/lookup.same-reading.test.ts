/** A noun in kanji that is read in two ways: a tap and a drag have the one first that the page reads (JTN-289). */
import Database from "better-sqlite3";
import { afterAll, describe, expect, it } from "vitest";

import { DICT_DB_PATH, EXT_DB_PATH, hasBothDbs } from "../../../test/dictionary-db";
import type { ReaderSqlDb } from "./backend";
import { resolveFuriganaBatch } from "./furigana";
import { autoLookupWithOffset, selectionLookup, smartLookupWithOffset } from "./lookup";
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
const readings = ({ entries }: LookupResult) => entries.slice(0, 2).map(({ kana }) => kana[0].text);

describe.skipIf(!hasBothDbs)("a noun in kanji", () => {
  it.each([
    ["彼は[下手]な字を書く。", "へた", "したて"],
    ["思った[通り]だ。", "とおり", "どおり"],
    ["三十[通り]ある。", "とおり", "どおり"],
    ["[一行]は出発した。", "いっこう", "いちぎょう"],
    ["その道の[大家]だ。", "たいか", "おおや"],
    ["[仮名]で書く。", "かな", "かめい"],
    ["[心中]を察する。", "しんちゅう", "しんじゅう"],
    ["[刻々]と変わる。", "こっこく", "ギザギザ"],
    ["いい[出来]だ。", "でき", "しゅったい"],
    ["[人前]に立つ。", "ひとまえ", "にんまえ"],
    ["バットの[振り]が速い。", "ふり", "ぶり"],
    // As before: before する, behind a number, with a digit, and where a sentence rather means the first.
    ["[心中]する。", "しんじゅう", "しんちゅう"],
    ["五十[人前]の弁当", "にんまえ", "ひとまえ"],
    ["２０[人前]の寿司", "にんまえ", "ひとまえ"],
    ["[１行]目", "いちぎょう", "いっこう"],
    ["[市場]へ買い物に行く。", "いちば", "しじょう"],
    ["[寒気]がする。", "さむけ", "かんき"],
    ["注の[一一]、二", "じゅういち", "いちいち"],
  ])("in %s is %s, and then %s", async (sentence, first, second) => {
    const text = sentence.replace(/[[\]]/g, "");
    const at = sentence.indexOf("[");
    const word = /\[(.*)\]/.exec(sentence)![1];
    for (const lookup of [autoLookupWithOffset, smartLookupWithOffset]) {
      const [top] = await lookup(text, at, wrap(dict!), wrap(ext!));
      expect(top.matchedText.startsWith(word)).toBe(true);
      expect(readings(top)).toEqual([first, second]);
    }
    const dragged: LookupResult[] = [];
    await selectionLookup(word, wrap(dict!), (result) => void dragged.push(result), {
      prefix: text.slice(0, at),
      suffix: text.slice(at + word.length),
      extendedDb: wrap(ext!),
    });
    expect(readings(dragged[0])).toEqual([first, second]);
  });

  it("is what the furigana reads, names shown or not", async () => {
    const words = ["下手", "一行", "大家", "仮名", "心中", "刻々", "人前"];
    for (const includeNames of [false, true]) {
      const page = await resolveFuriganaBatch(words, wrap(dict!), wrap(ext!), { includeNames });
      for (const word of words) {
        const [top] = await autoLookupWithOffset(`。${word}は`, 1, wrap(dict!), wrap(ext!));
        expect(page[word].reading).toBe(readings(top)[0]);
      }
    }
  });
});
