import Database from "better-sqlite3";
import { afterAll, describe, expect, it } from "vitest";

import { DICT_DB_PATH, EXT_DB_PATH, hasBothDbs } from "../../../test/dictionary-db";
import { autoLookupWithOffset, smartLookupWithOffset } from "./lookup";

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

/** The words that a tap finds on each character in brackets, once each. */
async function taps(sentence: string, lookup = smartLookupWithOffset) {
  const [before, part] = sentence.split(/[[\]]/);
  const text = sentence.replace(/[[\]]/g, "");
  const found = new Set<string>();
  for (let i = 0; i < part.length; i++) {
    const [top] = await lookup(text, before.length + i, wrap(dict!), wrap(ext!));
    const [entry] = top.entries;
    found.add(`${top.matchedText} ${entry?.kanji[0]?.text ?? entry?.kana[0].text ?? "(a name)"}`);
  }
  return [...found];
}

describe.skipIf(!hasBothDbs)("a verb or adjective with other kanji in front", () => {
  it.each([
    ["ドイナーの名前[聞いた]ことない。", "聞いた 聞く"],
    ["一日中[働いた]後だ。", "働いた 働く"],
    ["みんな大変[驚いた]。", "驚いた 驚く"],
    ["歌を１曲[歌おう]。", "歌おう 歌う"],
    ["週に二回[見ます]。", "見ます 見る"],
    ["金[払って]くれ。", "払って 払う"],
    ["二日[立って]帰る。", "立って 立つ"],
    ["昨日[会って]きた。", "会って 会う"],
    ["夕飯[作って]待ってる。", "作って 作る"],
    ["一人[行って]何する？", "行って 行く"],
    ["友達[作って]誰と遊ぶ？", "作って 作る"],
    ["皆[笑って]何だか楽しい。", "笑って 笑う"],
    ["金[払って]何で怒られるの。", "払って 払う"],
    ["昨日[歌って]どうだった？", "歌って 歌う"],
    ["明日[会って]どんな人か確かめる。", "会って 会う"],
    ["今朝[起きた]とき", "起きた 起きる"],
    ["夜随分[遅く]まで", "遅く 遅い"],
    ["毎朝[出ていく]父", "出ていく 出て行く"],
    ["決勝[惜しくも]敗れた。", "惜しくも 惜しくも"],
    ["二回[来たる]。", "来たる 来る"],
    ["今朝[採れたて]の", "採れたて 取れたて"],
  ])("%s is itself on every tap", async (sentence, expected) => {
    expect(await taps(sentence)).toEqual([expected]);
    expect(await taps(sentence, autoLookupWithOffset)).toEqual([expected]);
  });

  it.each([
    ["[年老いた]人たちに", "老いた 老いる"],
    ["[堅苦しく]考えない", "苦しく 苦しい"],
    ["彼は[不安そう]に", "安そう 安い"],
    ["日本語を[勉強した]。", "強した 強する"],
    ["手紙を[差出した]。", "出した 出す"],
    ["顔を[見上げた]。", "上げた 上げる"],
    ["雨が[打続いた]。", "続いた 続く"],
    ["時々[図抜けた]大きな声", "抜けた 抜ける"],
    ["覚悟の[九死のう]ち", "死のう 死ぬ"],
    ["何の[感傷もう]けない", "傷もう 傷む"],
  ])("%s is one word, and not cut", async (sentence, cut) => {
    expect(await taps(sentence)).not.toContain(cut);
  });

  it.each([
    ["「相良[さん]、それは」", ["さん さん"]],
    ["左近[さま]の", ["さま 様"]],
    ["「健太[くん]、来て」", ["くん 君"]],
    ["智広[くん]が", ["くん 君"]],
    ["健太[さえ]いれば", ["さえ さえ"]],
    ["今日説明会[って]何？", ["って って"]],
    ["会社説明会[って]何？", ["って って"]],
    ["試食会[って]何？", ["って って"]],
    ["健太[って]誰？", ["って って"]],
    ["人気曲[って]何？", ["って って"]],
    ["健太[って]どう？", ["って って"]],
    ["健太[って]なんだ？", ["って って"]],
    ["良太[って]何歳？", ["って って"]],
    ["試食会[って]何かな。", ["って って"]],
    ["受賞作[って]どれだろう。", ["って って"]],
    ["忠勝[って]どういう人なの。", ["って って"]],
    ["彼大変不安[そう]に", ["そう そう"]],
  ])("%s follows a name or a noun", async (sentence, expected) => {
    expect(await taps(sentence)).toEqual(expected);
  });

  it("その他多く has the noun 多く, as 多く does alone", async () => {
    expect(await taps("その他[多く]のもの")).toEqual(await taps("[多く]のもの"));
  });
});
