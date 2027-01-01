/** What everyday words in kana mostly mean, where the dictionary has another word first (JTN-289). */
import Database from "better-sqlite3";
import { afterAll, describe, expect, it } from "vitest";

import { DICT_DB_PATH, EXT_DB_PATH, hasBothDbs } from "../../../test/dictionary-db";
import type { ReaderSqlDb } from "./backend";
import { autoLookupWithOffset, selectionLookup, smartLookupWithOffset } from "./lookup";
import { meantFirst, wordOfForm } from "./meant-in-kana";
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

/** The first words of the card, by their headword. */
const words = ({ entries }: LookupResult) =>
  entries.slice(0, 2).map(({ kanji, kana }) => kanji[0]?.text ?? kana[0].text);

/** What a tap on the first character in brackets answers. */
async function tap(sentence: string, lookup = autoLookupWithOffset) {
  const at = sentence.indexOf("[");
  const [top] = await lookup(sentence.replace(/[[\]]/g, ""), at, wrap(dict!), wrap(ext!));
  expect(top.matchedText).toBe(/\[(.*)\]/.exec(sentence)![1]);
  return words(top);
}

describe("the list", () => {
  it("leaves alone what is not in it", () => {
    const entries = [{ kanji: [{ text: "橋" }] }, { kanji: [{ text: "箸" }] }];
    expect(meantFirst(entries, "はし", "", "")).toEqual(entries);
    expect(meantFirst(entries, "constructor", "", "")).toEqual(entries);
    expect(wordOfForm("constructor", "", "")).toBeNull();
  });

  it("keeps the order of the others", () => {
    const [ingest, take, catches] = ["摂る", "取る", "捕る"].map((text) => ({ kanji: [{ text }] }));
    expect(meantFirst([ingest, catches, take], "とる", "", "")).toEqual([take, ingest, catches]);
  });
});

describe.skipIf(!hasBothDbs)("a word in kana", () => {
  it.each([
    // What was first is second: 吐く, or 点く by its frequency, which dictionaries have from version 32 on.
    ["やっと家に[ついた]。", ["着く", expect.stringMatching(/^[吐点]く$/)]],
    ["服に泥が[ついた]。", ["付く", expect.stringMatching(/^[吐点]く$/)]],
    ["彼は高い地位に[ついた]。", ["就く", expect.stringMatching(/^[吐点]く$/)]],
    ["休みを[とった]。", ["取る", "摂る"]],
    ["彼らの[うち]の一人だ。", ["内", "家"]],
    ["[いつか]会おう。", ["何時か", "５日"]],
    ["泣く[なんて]ひどい。", ["なんて", "何て"]],
    ["私が[おごる]よ。", ["奢る", "驕る"]],
    ["休み[がち]だった。", ["勝ち", "雅致"]],
    ["本当[かも]。", ["かも", "鴨"]],
    ["重い病気を[わずらった]。", ["患う", "煩う"]],
    ["勉強は[いや]だ。", ["嫌", "否"]],
    ["軽い昼食を[とった]。", ["摂る", "取る"]],
    ["妹はギターを[ひく]。", ["弾く", "轢く"]],
    ["オレンジを[むいた]。", ["剥く", "向く"]],
  ])("is first what it mostly means: %s", async (sentence, expected) => {
    for (const lookup of [autoLookupWithOffset, smartLookupWithOffset])
      expect(await tap(sentence, lookup)).toEqual(expected);
  });

  it.each([
    ["嘘ばかり[ついた]。", "吐く"],
    ["嘘を平気で[つく]人", "吐く"],
    ["彼はひじを[ついた]。", "突く"],
    ["バスが猫を[ひいた]。", "轢く"],
    ["友達の[うち]に泊まった。", "家"],
    ["友達の[うち]の一人", "内"],
    ["名前は英語で[なんて]言うの？", "何て"],
    ["沼に[かも]がいる。", "鴨"],
    ["それは[いや]、違う。", "否"],
    ["私の[うち]に来て。", "家"],
    ["[うち]の子はまだ小さい。", "家"],
    ["[なんて]美しいんだ。", "何て"],
    ["権力の座に[おごる]。", "驕る"],
    ["返事を言い[わずらった]。", "煩う"],
    ["[いや]、違う。", "否"],
  ])("is something else beside other words: %s", async (sentence, expected) => {
    expect((await tap(sentence))[0]).toBe(expected);
  });
});

describe.skipIf(!hasBothDbs)("a form in kana that is a noun too", () => {
  it.each([
    ["静かにして[くれ]。", ["呉れる", "暮れ"]],
    ["机が[あり]、本がある。", ["有る", "蟻"]],
    ["お金も[なく]、家もない。", ["無い", "泣く"]],
    ["今は東京に住んで[おり]、忙しい。", ["居る", "折"]],
    ["全部食べて[しまい]、後悔した。", ["仕舞う", "姉妹"]],
    ["そこに置いて[おけ]。", ["置く", "桶"]],
    ["宿題を[やり]、寝た。", ["遣る", "槍"]],
    ["医者に[なり]、町に戻った。", ["成る", "なり"]],
    ["これは本物[でない]。", ["で無い", "出る"]],
    ["本物[でなかった]。", ["で無い", "出る"]],
    ["[すいません]、駅はどこですか。", ["すいません", "吸う"]],
    ["雪が降って[きています]。", ["来る", "着る"]],
    ["準備[し]、出発した。", ["為る", "し"]],
    ["ご協力[いただき]、感謝します。", ["いただく", "頂"]],
  ])("is first the verb: %s", async (sentence, [verb, noun]) => {
    const [first, second] = await tap(sentence);
    expect([first === "頂く" ? "いただく" : first, second]).toEqual([verb, noun]);
  });

  it.each([
    ["[くれ]の挨拶", "暮れ"],
    ["[あり]が歩いている。", "蟻"],
    ["赤ん坊が[なく]。", "泣く"],
    ["美人[しまい]だ。", "姉妹"],
    ["誰も[でない]。", "出る"],
    ["赤ん坊は[なく]ものだ。", "泣く"],
    ["家に着く[なり]、寝た。", "なり"],
    ["[やり]を持った兵士", "槍"],
    ["赤い服を[きています]。", "着る"],
    ["早い[し]安い。", "し"],
    ["白い[いただき]に立つ。", "頂"],
    ["炎の[ごとく]燃える。", "如く"],
  ])("is the other word where that is meant: %s", async (sentence, expected) => {
    expect((await tap(sentence))[0]).toBe(expected);
  });

  it("is found behind a space, as books for children have it", async () => {
    expect(await tap("こちらに きて　[くれ]。")).toEqual(["呉れる", "暮れ"]);
  });

  it("is first the verb in a drag too, and the noun under it", async () => {
    const found: string[] = [];
    await selectionLookup("くれ", wrap(dict!), (result) => found.push(words(result)[0]), {
      prefix: "静かにして",
      suffix: "。",
      extendedDb: wrap(ext!),
    });
    expect(found.slice(0, 2)).toEqual(["呉れる", "暮れ"]);
  });
});
