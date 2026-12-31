/** な as a form of だ, もの as 物, and ～ねば as a form of its verb (JTN-287). */
import Database from "better-sqlite3";
import { afterAll, describe, expect, it } from "vitest";

import { DICT_DB_PATH, EXT_DB_PATH, hasBothDbs } from "../../../test/dictionary-db";
import type { ReaderSqlDb } from "./backend";
import { deinflect } from "./deinflect";
import {
  applyFuriganaToHtml,
  defaultReaderFuriganaSettings,
  extractSurfacesFromHtml,
  resolveFuriganaBatch,
} from "./furigana";
import { autoLookupWithOffset, autoSelectionLookup, smartLookupWithOffset } from "./lookup";
import { isReasonMono } from "./word-and-particle";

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

describe("isReasonMono", () => {
  it.each([
    "若いんだ",
    "だって知らないんだ",
    "仕事だ",
    "好きです",
    "見つかります",
    "小さかった",
    "酔っちゃう",
  ])("%sもの。 gives a reason", (before) => {
    expect(isReasonMono("もの", before, "。")).toBe(true);
    expect(isReasonMono("もの", before, "ね。")).toBe(true);
    expect(isReasonMono("もの", before, "を")).toBe(false);
  });

  it.each(["読んだ", "泳いだ", "起こる", "私の", "書いた", "そんな"])(
    "%sもの。 is a thing",
    (before) => {
      expect(isReasonMono("もの", before, "。")).toBe(false);
    },
  );
});

it("もの is the particle before ね behind any word", () => {
  expect(isReasonMono("もの", "困った", "ね。")).toBe(true);
  expect(isReasonMono("もの", "困った", "。")).toBe(false);
  expect(isReasonMono("もの", "困った", "ねだり")).toBe(false);
});

describe("～ねば is the negative conditional", () => {
  it.each([
    ["買わねば", "買う"],
    ["行かねば", "行く"],
    ["防がねば", "防ぐ"],
    ["返さねば", "返す"],
    ["待たねば", "待つ"],
    ["死なねば", "死ぬ"],
    ["学ばねば", "学ぶ"],
    ["読まねば", "読む"],
    ["守らねば", "守る"],
    ["食べねば", "食べる"],
    ["せねば", "する"],
    ["来ねば", "来る"],
  ])("%s of %s", (form, verb) => {
    const found = deinflect(form).find(({ word }) => word === verb);
    expect(found?.reasons).toEqual(["negative conditional"]);
    expect(found?.guessed).toBe(true);
  });
});

describe.skipIf(!hasBothDbs)("in the dictionary", () => {
  /** What a tap on each character in brackets answers first: the text, the word and its first tag. */
  async function taps(sentence: string, lookup = autoLookupWithOffset) {
    const [before, part] = sentence.split(/[[\]]/);
    const text = sentence.replace(/[[\]]/g, "");
    const found = new Set<string>();
    for (let i = 0; i < part.length; i++) {
      const [{ matchedText, entries }] = await lookup(
        text,
        before.length + i,
        wrap(dict!),
        wrap(ext!),
      );
      const [{ kanji, kana, senses }] = entries;
      found.add(`${matchedText} ${kanji[0]?.text ?? kana[0].text} ${senses[0].partOfSpeech[0]}`);
    }
    return [...found];
  }

  it.each(["静か[な]部屋", "有望[な]青年", "経済的[な]理由", "面白そう[な]話", "行く予定[な]の？"])(
    "%s has だ",
    async (sentence) => {
      expect(await taps(sentence)).toEqual(["な だ aux-v"]);
      expect(await taps(sentence, smartLookupWithOffset)).toEqual(["な だ aux-v"]);
    },
  );

  it("keeps the other な behind it", async () => {
    const [{ entries }] = await autoLookupWithOffset("静かな部屋", 2, wrap(dict!), wrap(ext!));
    expect(entries.length).toBeGreaterThan(1);
    expect(entries[1].kana[0].text).toBe("な");
  });

  it.each([
    "悪いが[な]。",
    "そこへ行く[な]。",
    "それを食べる[な]よ。",
    "心配する[な]。",
    "今日は暑い[な]。",
  ])("%s has the particle", async (sentence) => {
    expect(await taps(sentence)).toEqual(["な な prt"]);
  });

  it.each([
    ["光る[もの]は金ではない。", "もの 物 n"],
    ["事故は起こる[もの]。", "もの 物 n"],
    ["私が読んだ[もの]。", "もの 物 n"],
    ["だって知らないんだ[もの]。", "もの もの prt"],
    ["若いんです[もの]。", "もの もの prt"],
  ])("%s has %s", async (sentence, expected) => {
    expect(await taps(sentence)).toEqual([expected]);
  });

  it.each([
    ["君は[行か]ねばならない。", "行かねば 行く v5k-s"],
    ["法律に[従わ]ねばならぬ。", "従わねば 従う v5u"],
    ["戦いに[勝たねば]いけない。", "勝たねば 勝つ v5t"],
  ])("%s is a form of its verb", async (sentence, expected) => {
    expect(await taps(sentence)).toEqual([expected]);
    const [before, part, after] = sentence.split(/[[\]]/);
    const [top] = await autoSelectionLookup(part, wrap(dict!), wrap(ext!), {
      prefix: before,
      suffix: after,
    });
    expect(top.matchedText).toBe(`${part.replace(/ねば$/, "")}ねば`);
  });

  it("keeps the phrase of duty behind the verb, as なければならない does", async () => {
    expect(await taps("君は行か[ねばならなかった]。")).toEqual([
      "ねばならなかった なければならない exp",
    ]);
  });

  it.each([
    ["行かねばならない", "行 い"],
    ["従わねばならない", "従 したが"],
    ["乗らねばならない", "乗 の"],
  ])("the furigana of %s", async (text, expected) => {
    const all = { all: true, chars: new Set<string>() };
    const levels = { n5: true, n4: true, n3: true, n2: true, n1: true, nonJouyou: true };
    const found = await resolveFuriganaBatch(
      extractSurfacesFromHtml(text, all),
      wrap(dict!),
      null,
      {
        includeNames: false,
        includeCounters: false,
      },
    );
    const html = applyFuriganaToHtml(text, new Map(Object.entries(found)), all, {
      sourceDefault: true,
      showNames: false,
      showCounters: false,
      ruleLevels: { ...defaultReaderFuriganaSettings.ruleLevels, matchAnyKanji: levels },
    });
    const rubies = [...html.matchAll(/<ruby[^>]*>(.*?)<rt>(.*?)<\/rt>/g)];
    expect(rubies.map((ruby) => `${ruby[1]} ${ruby[2]}`)).toEqual([expected]);
  });
});
