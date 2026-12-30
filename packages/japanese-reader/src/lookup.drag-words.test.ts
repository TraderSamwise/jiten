import Database from "better-sqlite3";
import { afterAll, describe, expect, it } from "vitest";

import { DICT_DB_PATH, EXT_DB_PATH, hasBothDbs } from "../../../test/dictionary-db";
import { selectionLookup, smartLookupWithOffset, wordByTapsAt } from "./lookup";
import type { LookupResult } from "./types";

const dict = hasBothDbs ? new Database(DICT_DB_PATH, { readonly: true }) : null;
const ext = hasBothDbs ? new Database(EXT_DB_PATH, { readonly: true }) : null;
afterAll(() => {
  dict?.close();
  ext?.close();
});

let queries = 0;
const wrap = (db: Database.Database) => ({
  async getAllAsync<T>(sql: string, params?: unknown[]): Promise<T[]> {
    queries++;
    return db.prepare(sql).all(...(params ?? [])) as T[];
  },
  async getFirstAsync<T>(sql: string, params?: unknown[]): Promise<T | null> {
    queries++;
    return (db.prepare(sql).get(...(params ?? [])) as T) ?? null;
  },
});

/** The words of a drag over what stands in brackets. */
async function drag(sentence: string) {
  const [prefix, text, suffix] = sentence.split(/[[\]]/);
  const found: string[] = [];
  await selectionLookup(
    text,
    wrap(dict!),
    ({ matchedText, entries: [top] }) =>
      found.push(`${matchedText}: ${top.kanji[0]?.text ?? top.kana[0]?.text}`),
    { prefix, suffix, extendedDb: wrap(ext!) },
  );
  return found;
}

/** The word at `at`. Fails after more taps than there are places, where it would go on for ever. */
async function wordAt(
  text: string,
  at: number,
  tap: (place: number) => Promise<LookupResult | null>,
) {
  let asked = 0;
  const word = await wordByTapsAt(at, text.length, async (place) => {
    asked++;
    if (asked > text.length) throw new Error(`${text} asks for ever at ${place}`);
    return tap(place);
  });
  return word?.matchedText;
}

/** Before a drag over it, which would hang and not fail. */
async function endsAtEachPlace(text: string) {
  for (let at = 0; at < text.length; at++) {
    await wordAt(text, at, async (place) => {
      const [result] = await smartLookupWithOffset(text, place, wrap(dict!), wrap(ext!));
      return result ?? null;
    });
  }
}

describe("a word by its taps", () => {
  const answer = (matchStart: number, matchedText: string): LookupResult => ({
    matchStart,
    matchedText,
    entries: [],
    deinflectReasons: [],
  });

  it("ends where the tap behind it answers the same word", async () => {
    const taps = [answer(0, "しか"), answer(0, "しか"), answer(0, "しか"), answer(0, "しか")];
    expect(await wordAt("しかなか", 0, async (place) => taps[place])).toBe("しか");
  });

  it("ends where a tap answers nothing, or a word of no length", async () => {
    expect(await wordAt("まり", 0, async () => null)).toBeUndefined();
    expect(await wordAt("まり", 0, async () => answer(0, ""))).toBeUndefined();
  });

  it("goes on where the tap behind it answers a longer word", async () => {
    const taps = [answer(0, "ま"), answer(0, "まり"), answer(2, "は")];
    expect(await wordAt("まりは", 0, async (place) => taps[place])).toBe("まり");
  });
});

describe.skipIf(!hasBothDbs)("the words of a drag", () => {
  it.each([
    ["[私のこと]", ["私: 私", "の: 乃", "こと: 事"]],
    ["今日は[あなたのこと]を話す。", ["あなた: 貴方", "の: 乃", "こと: 事"]],
    ["[外にいました]", ["外: 外", "に: に", "いました: 居る"]],
    ["[下におく]", ["下: 下", "に: に", "おく: 置く"]],
    ["[地震があった]", ["地震: 地震", "が: が", "あった: 有る"]],
  ])("%s has no particle joined to the next word", async (sentence, words) => {
    expect(await drag(sentence)).toEqual(words);
  });

  it.each([
    ["[まりは地面に]", "まり: 鞠"],
    ["[年老いた両親]", "年老いた: 年老いる"],
    ["[しまいに苦しがって]", "しまいに: 終いに"],
  ])("%s begins with the whole word, which a tap has from its last character", async (s, word) => {
    expect((await drag(s))[0]).toBe(word);
  });

  it("は after あなた is not the end of たは", async () => {
    expect(await drag("[あなたは学生]ですか")).toEqual(["あなた: 貴方", "は: は", "学生: 学生"]);
  });

  it.each([
    ["これしかなかった", ["これ: 此れ", "しか: しか", "なかった: 無い"]],
    ["しかなかった。", ["しか: しか", "なかった: 無い"]],
    ["橋が壊れていたので、泳ぐしかなかった。", ["泳ぐ: 泳ぐ", "しか: しか", "なかった: 無い"]],
    ["彼とはなかった", ["なかった: 無い"]],
  ])("%s ends, though な of なかった is しか to a tap", async (text, last) => {
    await endsAtEachPlace(text);
    expect((await drag(`[${text}]`)).slice(-last.length)).toEqual(last);
  });

  it("ends where the selection cuts なかった", async () => {
    await endsAtEachPlace("これしかなかった");
    expect((await drag("[これしかなかっ]た")).slice(0, 2)).toEqual(["これ: 此れ", "しか: しか"]);
  });

  it.each([
    ["海外旅行を[するとき、普通は]", "とき: 時"],
    ["申請を[するところだ。]", "ところ: 所"],
  ])("%s has no すると, as the next word begins inside it", async (sentence, next) => {
    expect((await drag(sentence)).slice(0, 2)).toEqual(["する: 為る", next]);
  });

  it("gives no word that begins behind the selection", async () => {
    expect(await drag("[私の家に]いた。")).toEqual(["私: 私", "の: 乃", "家: 家", "に: に"]);
  });

  it("gives a word once", async () => {
    const words = await drag("[私のことと君のこと]");
    expect(words.filter((word) => word === "こと: 事")).toHaveLength(1);
    expect(words.filter((word) => word === "の: 乃")).toHaveLength(1);
  });

  it("asks the dictionary for many places at once", async () => {
    queries = 0;
    await drag("[ある日の夕方、私は駅の前で友だちを待っていたが、彼はとうとう来なかった。]");
    expect(queries).toBeLessThan(60);
  });
});
