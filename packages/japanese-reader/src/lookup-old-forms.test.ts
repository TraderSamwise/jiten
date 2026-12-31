/** JTN-242: a tap on 讀者 answers 読者. */
import Database from "better-sqlite3";
import { afterAll, describe, expect, it } from "vitest";

import { DICT_DB_PATH, EXT_DB_PATH, hasBothDbs } from "../../../test/dictionary-db";
import { autoLookupWithOffset, autoSelectionLookup, smartLookupWithOffset } from "./lookup";
import { tapInOldForms } from "./lookup-old-forms";
import type { LookupResult } from "./types";

const answer = (matchedText: string, matchStart: number, more: Partial<LookupResult> = {}) => ({
  matchedText,
  matchStart,
  entries: [],
  deinflectReasons: [],
  ...more,
});
const aCommonWord: Partial<LookupResult> = {
  lookupKind: "word",
  entries: [{ common: true } as LookupResult["entries"][number]],
};

describe("which of the two answers a tap gets", () => {
  /** Tap `at` in `text`, where the dictionary answers each spelling as given. */
  async function tapped(text: string, at: number, answers: Record<string, LookupResult>) {
    const asked: [string, number][] = [];
    const [top] = await tapInOldForms(text, at, async (spelled, offset) => {
      asked.push([spelled, offset]);
      return answers[spelled] ? [answers[spelled]] : [];
    });
    return { span: top && [top.matchStart, top.matchedText], asked };
  }

  it("asks once in a text without old forms", async () => {
    const { asked } = await tapped("多くの読者", 3, {});
    expect(asked).toEqual([["多くの読者", 3]]);
  });

  it("is the word in old forms where it reaches further", async () => {
    const { span } = await tapped("多くの讀者", 4, {
      多くの讀者: answer("者", 4),
      多くの読者: answer("読者", 3),
    });
    expect(span).toEqual([3, "讀者"]);
  });

  it("is what the page spells where that reaches as far", async () => {
    const answers = { 學校: answer("學校", 0), 学校: answer("学校", 0) };
    expect((await tapped("學校", 0, answers)).span).toEqual([0, "學校"]);
  });

  it("is a word rather than a name, and a name rather than another", async () => {
    const [name, word] = [{ lookupKind: "name" }, { lookupKind: "word" }] as const;
    const top = async (kind: Partial<LookupResult>) =>
      (
        await tapInOldForms("澤山", 0, async (spelled) => [
          spelled === "澤山" ? answer("澤山", 0, name) : answer("沢山", 0, kind),
        ])
      )[0].lookupKind;
    expect(await top(word)).toBe("word");
    expect(await top({ ...name, deinflectReasons: ["in new forms"] })).toBe("name");
  });

  it("takes a single old kanji alone only where there is nothing", async () => {
    const fresh = { 触れた: answer("触れた", 0) };
    expect((await tapped("觸れた", 0, fresh)).span).toEqual([0, "觸れた"]);
    const known = { 眞の: answer("眞", 0), 真の: answer("真の", 0) };
    expect((await tapped("眞の", 0, known)).span).toEqual([0, "眞"]);
  });

  it("takes a single old kanji with the kana behind it, and with a particle only for a name", async () => {
    const top = async (written: string, spelled: string, lookupKind: "name" | "word") =>
      (
        await tapInOldForms(written, 0, async (text) => [
          text === written
            ? answer(written[0], 0, { lookupKind })
            : answer(spelled, 0, aCommonWord),
        ])
      )[0].matchedText;
    expect(await top("樂しみ", "楽しみ", "name")).toBe("樂しみ");
    expect(await top("齊しく", "斉しく", "word")).toBe("齊しく");
    expect(await top("眞の", "真の", "word")).toBe("眞");
    expect(await top("眞の", "真の", "name")).toBe("眞の");
  });

  it("puts a name behind the word that it covers, and before one with a title", async () => {
    const tapOn = (written: string, spelled: string) =>
      tapInOldForms(written, 0, async (text) => [
        text === written
          ? answer(written[0], 0, { lookupKind: "name" })
          : answer(spelled[0], 0, aCommonWord),
      ]);
    const kinds = (await tapOn("數が", "数が")).map(({ lookupKind }) => lookupKind);
    expect(kinds).toEqual(["word", "name"]);
    expect((await tapOn("眞さん", "真さん"))[0].lookupKind).toBe("name");
  });

  it("leaves a word without an old form to what the page spells", async () => {
    const answers = { 眞の川: answer("川", 2), 真の川: answer("の川", 1) };
    expect((await tapped("眞の川", 2, answers)).span).toEqual([2, "川"]);
  });

  it("finds its place where the old kanji is two code units and the new one is one", async () => {
    const { span, asked } = await tapped("𢌞る𢌞轉する", 5, {
      廻る廻転する: answer("廻転する", 2),
    });
    expect(asked[1]).toEqual(["廻る廻転する", 3]);
    expect(span).toEqual([3, "𢌞轉する"]);
  });

  it("puts the answers behind the first on the page too", async () => {
    const [top] = await tapInOldForms("讀者", 1, async (spelled) =>
      spelled === "読者" ? [answer("読者", 0, { alternateResults: [answer("者", 1)] })] : [],
    );
    expect(top.alternateResults).toMatchObject([{ matchedText: "者", matchStart: 1 }]);
  });
});

describe.skipIf(!hasBothDbs)("taps on old forms", () => {
  const dict = hasBothDbs ? new Database(DICT_DB_PATH, { readonly: true }) : null;
  const ext = hasBothDbs ? new Database(EXT_DB_PATH, { readonly: true }) : null;
  afterAll(() => {
    dict?.close();
    ext?.close();
  });
  const wrap = (db: Database.Database) => ({
    async getAllAsync<T>(sql: string, p?: unknown[]): Promise<T[]> {
      return db.prepare(sql).all(...(p ?? [])) as T[];
    },
    async getFirstAsync<T>(sql: string, p?: unknown[]): Promise<T | null> {
      return (db.prepare(sql).get(...(p ?? [])) as T) ?? null;
    },
  });

  it.each([
    ["多くの讀者が居る。", "讀", "讀者", "読者"],
    ["多くの讀者が居る。", "者", "讀者", "読者"],
    ["獨樂が回る。", "樂", "獨樂", "独楽"],
    ["仕事を引繼いだ。", "引", "引繼いだ", "引き継ぐ"],
    ["見𢌞した。", "𢌞", "見𢌞した", "見回す"],
    ["手を觸れた。", "觸", "觸れた", "触れる"],
    ["學校へ行く。", "校", "學校", "学校"],
    ["變な氣がした。", "氣", "氣がした", "気がする"],
  ])("in %s at %s", async (text, at, span, head) => {
    const [top] = await smartLookupWithOffset(text, text.indexOf(at), wrap(dict!), wrap(ext!));
    expect([top.matchedText, top.entries[0].kanji[0].text]).toEqual([span, head]);
    expect(top.matchStart).toBe(text.indexOf(span));
  });

  it.each([
    // The word rather than a name, さわやま and うた.
    ["は澤山の人", "澤山", "たくさん"],
    ["は樂しみだ。", "樂しみ", "たのしみ"],
    ["は嚴しく言う。", "嚴しく", "きびしい"],
    ["は靜かな夜", "靜か", "しずか"],
    ["は單に、", "單に", "たんに"],
    // The word, though 眞 is まこと too, and the name before a title.
    ["は眞の力", "眞の", "しんの"],
    ["は數が多い", "數", "かず"],
    ["は眞さんだ", "眞", "まこと"],
    ["は眞樣だ", "眞", "まこと"],
    ["は惠が来た", "惠", "めぐみ"],
  ])("in %s, where names are asked for too, is %s %s", async (text, span, reading) => {
    const [top] = await autoLookupWithOffset(text, 1, wrap(dict!), wrap(ext!));
    expect(top.matchedText).toBe(span);
    expect(top.nameMatches?.[0]?.kana ?? top.entries[0].kana[0].text).toBe(reading);
  });

  it.each([
    ["多くの", "讀者", "どくしゃ"],
    // A word and not the name for this spelling, and a count.
    ["", "澤山", "たくさん"],
    ["", "王國", "おうこく"],
    ["本を", "十二册", "じゅうにさつ"],
    ["この", "點", "てん"],
  ])("answers a drag over %s%s with %s", async (prefix, text, reading) => {
    const [top] = await autoSelectionLookup(text, wrap(dict!), wrap(ext!), { prefix });
    expect(top).toMatchObject({ matchedText: text, lookupKind: "word" });
    expect(top.countReading ?? top.entries[0].kana[0].text).toBe(reading);
  });

  it.each([
    ["三册", "さんさつ"],
    ["二十五歲", "にじゅうごさい"],
  ])("reads the count %s at each character of it", async (count, reading) => {
    for (let at = 0; at < count.length; at++) {
      const [top] = await smartLookupWithOffset(`は${count}だ`, at + 1, wrap(dict!), wrap(ext!));
      expect(top).toMatchObject({ matchedText: count, matchStart: 1, countReading: reading });
    }
  });
});
