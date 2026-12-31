import Database from "better-sqlite3";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";

import { DICT_DB_PATH, EXT_DB_PATH, hasBothDbs } from "../../../test/dictionary-db";
import type { ReaderSqlDb } from "./backend";
import { autoLookupWithOffset, selectionLookup, smartLookupWithOffset } from "./lookup";
import * as lookupDb from "./lookup-db";
import type { LookupResult, ReaderDictEntry } from "./types";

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

async function drag(text: string) {
  const found: string[] = [];
  await selectionLookup(text, wrap(dict!), (result) => found.push(show(result)), {
    extendedDb: wrap(ext!),
  });
  return found;
}

describe.skipIf(!hasBothDbs)("a particle in front of a word", () => {
  it.each([
    ["どうすればいいの[か]わからない。", "か: か"],
    ["意味[が]わからない。", "が: が"],
    ["オレンジ[は]とても酸っぱくて", "は: は"],
    ["航空券[は]ありますか。", "は: は"],
    ["お金[も]なかった。", "も: も"],
    ["京都[に]どれくらい滞在しますか。", "に: に"],
  ])("%s answers the particle", async (sentence, expected) => {
    expect(await tap(sentence)).toBe(expected);
  });

  it.each([
    ["あ[な]たは何をしますか。", "あなた: 貴方"],
    ["[は]い、そうです。", "はい: はい"],
    ["あの[は]なはきれいだ。", "はな: 花"],
    ["[と]ても親切です。", "とても: 迚も"],
    ["駅[か]ら歩く。", "から: から"],
    ["[も]しもし、田中です。", "もしもし: もしもし"],
    ["[と]ても良い天気だった。", "とても: 迚も"],
    ["はい、[と]ても良かったです。", "とても: 迚も"],
  ])("%s keeps the word", async (sentence, expected) => {
    expect(await tap(sentence)).toBe(expected);
  });

  it("a drag over わからない after か has 分かる", async () => {
    expect(await drag("どうすればいいのかわからない。")).toContain("わからない: 分かる");
    expect(await drag("オレンジはとても酸っぱくて")).toContain("とても: 迚も");
    expect((await drag("とても良い天気だ。"))[0]).toBe("とても: 迚も");
  });

  it("a row of particles ends, on a tap and in a drag", async () => {
    const row = "はがかもとのにをへやで".repeat(6);
    for (let at = 0; at < row.length; at++) {
      const [result] = await smartLookupWithOffset(row, at, wrap(dict!), wrap(ext!));
      expect(result.matchStart! <= at && at < result.matchStart! + result.matchedText.length).toBe(
        true,
      );
    }
    expect((await drag(row)).length).toBeGreaterThan(0);
  });
});

describe("a row of particles where each begins a word two longer than the one before", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const ROW = "字はがかもとのにへやではがかもとのにへやで";

  /** Rounds of questions to a dictionary with the first `count` of はが, がかもと, かもとのにへ and so on. */
  async function tapWith(count: number) {
    const words = Array.from({ length: count }, (_, at) => ROW.slice(at + 1, at + 1 + 2 * at + 2));
    const entriesOf = (word: string): ReaderDictEntry[] =>
      words.includes(word) || word.length === 1
        ? [
            {
              id: 1 + words.indexOf(word) + (word.length === 1 ? 100 + word.charCodeAt(0) : 0),
              common: true,
              jlptLevel: null,
              kanji: [],
              kana: [{ text: word, common: true, tags: [], romaji: "" }],
              senses: [{ partOfSpeech: ["n"], glosses: [{ lang: "eng", text: word }] }],
            } as unknown as ReaderDictEntry,
          ]
        : [];
    let rounds = 0;
    vi.spyOn(lookupDb, "lookupExactJapanese").mockImplementation(async (_db, word) => {
      rounds++;
      return entriesOf(word);
    });
    vi.spyOn(lookupDb, "getKanjiAsync").mockResolvedValue(null);
    vi.spyOn(lookupDb, "lookupExactJapaneseMany").mockImplementation(async (_db, asked) => {
      rounds++;
      return new Map(asked.map((word) => [word, entriesOf(word)]));
    });
    const [{ matchedText }] = await smartLookupWithOffset(ROW, 1, {} as ReaderSqlDb, null);
    return { matchedText, rounds };
  }

  it("asks the next character, and that asks no other", async () => {
    expect((await tapWith(1)).matchedText).toBe("はが");
    const two = await tapWith(2);
    expect(two.matchedText).toBe("は");
    expect(await tapWith(7)).toEqual(two);
  });
});
