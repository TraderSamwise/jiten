/** JTN-301: 通り is どおり and 振り ぶり behind a noun, 時刻通り and 混雑振り, on the page and first on a tap. */
import Database from "better-sqlite3";
import { afterAll, describe, expect, it } from "vitest";

import { DICT_DB_PATH, EXT_DB_PATH, hasBothDbs } from "../../../test/dictionary-db";
import type { ReaderSqlDb } from "./backend";
import {
  applyFuriganaToHtml,
  defaultReaderFuriganaSettings,
  extractSurfacesFromHtml,
  resolveFuriganaBatch,
} from "./furigana";
import { autoLookupWithOffset, selectionLookup, smartLookupWithOffset } from "./lookup";
import { readingBehindNoun } from "./suffix-behind-noun";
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
const ALL = { all: true, chars: new Set<string>() };
const EVERY_LEVEL = { n5: true, n4: true, n3: true, n2: true, n1: true, nonJouyou: true };

/** The furigana over a kanji on a page. */
async function onPage(
  text: string,
  kanji: string,
  includeNames: boolean,
): Promise<string | undefined> {
  const html = `<p>${text}</p>`;
  const surfaces = extractSurfacesFromHtml(html, ALL);
  const asShown = { includeNames, includeCounters: false };
  const found = await resolveFuriganaBatch(surfaces, wrap(dict!), wrap(ext!), asShown);
  const ruleLevels = { ...defaultReaderFuriganaSettings.ruleLevels, matchAnyKanji: EVERY_LEVEL };
  const settings = { ...defaultReaderFuriganaSettings, showNames: includeNames, ruleLevels };
  const page = applyFuriganaToHtml(html, new Map(Object.entries(found)), ALL, settings);
  return page.split(`<ruby>${kanji}<rt>`)[1]?.split("</rt>")[0];
}

describe("the word in front of 通り and 振り", () => {
  const reading = (marked: string) => {
    const [before, word, behind] = marked.split("|");
    return readingBehindNoun(word, () => before, behind);
  };

  it.each([
    "段取り|通り|に進む",
    "春日|通り|を歩く",
    "昨年|通り|に行う",
    "昨年|通り|へ戻す",
    "時間|通り|にくる",
    "三日|振り|だ",
    "５分|振り|に会う",
    "活躍|振り|を見る",
    "はたらき|振り|が",
  ])("is one that voices it in %s", (marked) => expect(reading(marked)).not.toBeNull());

  it.each([
    // Forms of 通る and 振る.
    "審査|通り|やすい",
    "電波|通り|にくい",
    "電話|通り|次第",
    "ボトルをしっかり|振り|、泡立てる",
    "数回|振り|、置く",
    "塩胡椒|振り|、焼く",
    "思い切り|振り|が",
    // What is swung or given.
    "バット|振り|の練習",
    "竹刀|振り|を",
    "番号|振り|の",
    // Ways, and the street.
    "全|通り|試した",
    "先週|通り|で会った",
    "突然|通り|に飛び出した",
    "突然|通り|へ飛び出した",
    "毎日|通り|を歩く",
  ])("is none in %s", (marked) => expect(reading(marked)).toBeNull());
});

describe.skipIf(!hasBothDbs)("a word that is voiced as a suffix", () => {
  it.each([
    ["列車は時刻[通り]に出た。", "どおり"],
    ["予報[通り]、雪が降った。", "どおり"],
    ["パーク[通り]に行く。", "どおり"],
    ["銀座[通り]を歩く。", "どおり"],
    ["片町[通り]で会った。", "どおり"],
    ["七分[通り]読んだ。", "どおり"],
    ["昔[通り]の弱さだ。", "どおり"],
    ["例年[通り]だった。", "どおり"],
    ["見かけ[通り]の人だ。", "どおり"],
    ["私の言った[通り]だ。", "とおり"],
    ["次の[通り]に書く。", "とおり"],
    ["[通り]に出る。", "とおり"],
    ["今朝[通り]で会った。", "とおり"],
    ["昨日[通り]で会った。", "とおり"],
    ["三十[通り]ある。", "とおり"],
    ["車がガラガラ[通り]そうだ。", "とおり"],
    ["市バスの混雑[振り]は大変だ。", "ぶり"],
    ["半年[振り]くらいだ。", "ぶり"],
    ["１ヵ月[振り]の受診だ。", "ぶり"],
    ["彼の語り[振り]は静かだ。", "ぶり"],
    ["バットの[振り]が速い。", "ふり"],
    ["知らない顔の[振り]を見た。", "ふり"],
    ["壺[振り]の名だ。", "ふり"],
    ["刀を何[振り]か買えた。", "ふり"],
    ["尾を[振り]、牙を剥く。", "ふり"],
  ])("in %s is %s", async (sentence, reading) => {
    const text = sentence.replace(/[[\]]/g, "");
    const at = sentence.indexOf("[");
    const word = text.slice(at, at + 2);
    const others: Record<string, string> = {
      どおり: "とおり",
      とおり: "どおり",
      ぶり: "ふり",
      ふり: "ぶり",
    };
    for (const names of [false, true])
      expect(await onPage(text, word[0], names)).toBe(reading.slice(0, -1));
    const firstTwo = ({ entries }: LookupResult) =>
      entries.slice(0, 2).map(({ kana }) => kana[0].text);
    for (const lookup of [autoLookupWithOffset, smartLookupWithOffset]) {
      const [top] = await lookup(text, at, wrap(dict!), wrap(ext!));
      expect(top.matchedText).toBe(word);
      expect(firstTwo(top)).toEqual([reading, others[reading]]);
    }
    const dragged: LookupResult[] = [];
    await selectionLookup(word, wrap(dict!), (result) => void dragged.push(result), {
      prefix: text.slice(0, at),
      suffix: text.slice(at + 2),
      extendedDb: wrap(ext!),
    });
    expect(firstTwo(dragged[0])).toEqual([reading, others[reading]]);
  });

  it.each([
    ["予定[通り]に終わった。", "予定通り"],
    ["文字[通り]の意味だ。", "文字通り"],
    ["その[通り]だ。", "その通り"],
  ])("is part of the word in %s", async (sentence, word) => {
    const text = sentence.replace(/[[\]]/g, "");
    const [top] = await autoLookupWithOffset(text, sentence.indexOf("["), wrap(dict!), wrap(ext!));
    expect(top.matchedText).toBe(word);
  });
});
