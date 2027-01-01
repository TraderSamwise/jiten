/** 方 alone is ほう or かた by what stands around it, on the page and on a tap. */
import Database from "better-sqlite3";
import { afterAll, describe, expect, it } from "vitest";

import { DICT_DB_PATH, EXT_DB_PATH, hasBothDbs } from "../../../test/dictionary-db";
import { applyFuriganaToHtml, extractSurfacesFromHtml, resolveFuriganaBatch } from "./furigana";
import { defaultReaderFuriganaSettings } from "./furigana-types";
import { readingOfHou } from "./hou-or-kata";
import { autoLookupWithOffset } from "./lookup";

const HOU = [
  "健康の|が富より大事だ。",
  "駅の|へ歩いた。",
  "窓の|を見た。",
  "隅の|で待つ。",
  "私は列車で旅行する|が好きだ。",
  "君は急いだ|がいい。",
  "言わない|がいい。",
  "その|が安全だ。",
  "音の来る|を見た。",
  "弱い|に味方する。",
  "二人のうちで若い|です。",
  "好きな|を取りなさい。",
  "女の|が男より長生きだ。",
  "洗濯をしに来たと言う|が早い。",
  "彼女の|へ歩み寄った。",
  "よい|へ解釈する。",
  "死なない|だ。",
  "二人の|へ寄った。",
  "先生の|を見た。",
  "右の|に見える。",
  "後ろの|にいる。",
  "彼の|から電話を切った。",
  "あいつの|がお前より強い。",
  "言ってくれた|がいい。",
  "こちらの|が安い。",
  "日本の|が大きい。",
  "前者の|が正しい。",
  "残った|を食べた。",
  "村の|はお休みだ。",
  "行きたい|へ歩いて行く。",
  "右の|ですか。",
  "女性の|が多い。",
  "値段の高い|です。",
  "そういう|がいい。",
];
const KATA = [
  "ピアノの弾き|を習う。",
  "彼女の笑い|が好きだ。",
  "髪の結い|を見た。",
  "田中さんという|が来ました。",
  "担当の|はどなたですか。",
  "近眼の|は眼鏡をとって下さい。",
  "女の|がお見えになりました。",
  "向こうにいる|はどなたですか。",
  "参加したい|はこちら。",
  "彼はとてもいい|です。",
  "親切な|ですね。",
  "その|は私の先生です。",
  "あのお|は誰ですか。",
  "眼鏡をかけている|がた",
  "まだ提出していない|は急いで下さい。",
  "お若い|ですね。",
  "ご存じの|らしい。",
  "カナダの|ですか。",
  "多くの|が参加した。",
  "五人の|が手を挙げた。",
  "六十歳の|と話した。",
  "看護師の|に相談した。",
  "お急ぎの|はこちらへ。",
  "こちらの|は娘さんですか。",
  "若い|です。",
  "親切な|がお見えになりました。",
  "有名な|が講演する。",
  "どんな|が好きですか。",
  "道を教えてくれた|に礼を言った。",
  "障害のある|が読む。",
  "亡くなった|が多い。",
  "参加できない|には送ります。",
  "その|が亡くなった。",
  "この|が私の母です。",
  "あの|を見た。",
  "手伝い|が分からない。",
  "もらい|が分からない。",
  "そなた|が先だ。",
  "村の|たちが来た。",
  "初めての|へ。",
  "もっと知りたい|へ。",
  "すべての|に向けた本",
  "初心者の|は左へ。",
  "多くの|が安心して使う。",
  "悩んでいる|が多い。",
  "そういう|にも読んでほしい。",
  "あなたのような|が来るとは。",
  "東京の|ですか。",
  "最後の|、どうぞ。",
  "詳しい|に聞く。",
  "楽しい|ですね。",
  "その|がおっしゃった。",
  "占い|を習う。",
  "お忘れの|はこちら。",
  "始めたばかりの|でも作れる。",
  "席を譲ってくれた|がいて、",
];

describe("方", () => {
  it.each(HOU)("is ほう in %s", (marked) => {
    const [before, behind] = marked.split("|");
    expect(readingOfHou("方", before, behind)).toBe("ほう");
  });
  it.each(KATA)("is かた in %s", (marked) => {
    const [before, behind] = marked.split("|");
    expect(readingOfHou("方", before, behind)).toBeNull();
  });
});

const dict = hasBothDbs ? new Database(DICT_DB_PATH, { readonly: true }) : null;
const ext = hasBothDbs ? new Database(EXT_DB_PATH, { readonly: true }) : null;
afterAll(() => {
  dict?.close();
  ext?.close();
});
const wrap = (db: Database.Database) => ({
  getAllAsync: async <T>(sql: string, params: unknown[] = []) =>
    db.prepare(sql).all(...params) as T[],
  getFirstAsync: async <T>(sql: string, params: unknown[] = []) =>
    (db.prepare(sql).get(...params) as T) ?? null,
});
const levels = { n5: true, n4: true, n3: true, n2: true, n1: true, nonJouyou: true };
const every = { all: true, chars: new Set<string>() };

describe.skipIf(!hasBothDbs)("with the dictionary", () => {
  it("reads その方 and この方 so too, and あの方 is a person", () => {
    expect(readingOfHou("その方", "", "が早い。")).toBe("そのほう");
    expect(readingOfHou("この方", "", "へ歩いた。")).toBe("このほう");
    expect(readingOfHou("その方", "", "は私の先生です。")).toBeNull();
    expect(readingOfHou("あの方", "", "を見た。")).toBeNull();
    expect(readingOfHou("この方", "誰か", "の御用を聞いて。")).toBeNull();
    expect(readingOfHou("この方", "", "が山田先生です。")).toBeNull();
    expect(readingOfHou("方", "ここの", "がまだ明るい。")).toBe("ほう");
    expect(readingOfHou("夕方", "", "へ")).toBeNull();
  });

  it.each([
    ["駅の|へ歩いた。", "ほう"],
    ["その|が早い。", "ほう"],
    ["健康の|が富より大事だ。", "ほう"],
    ["担当の|はどなたですか。", "かた"],
    ["その|は私の先生です。", "かた"],
  ])("the page and a tap read 方 alike in %s", async (marked, reading) => {
    const text = marked.replace("|", "方");
    const html = `<p>${text}</p>`;
    const surfaces = extractSurfacesFromHtml(html, every);
    const found = await resolveFuriganaBatch(surfaces, wrap(dict!), wrap(ext!), {
      includeNames: false,
    });
    const page = applyFuriganaToHtml(html, new Map(Object.entries(found)), every, {
      ...defaultReaderFuriganaSettings,
      sourceDefault: true,
      ruleLevels: { ...defaultReaderFuriganaSettings.ruleLevels, matchAnyKanji: levels },
    });
    expect(page).toMatch(new RegExp(`<ruby[^>]*>方<rt>${reading}</rt>`));
    const [tapped] = await autoLookupWithOffset(text, marked.indexOf("|"), wrap(dict!), wrap(ext!));
    expect(tapped.entries[0].kana[0].text).toMatch(new RegExp(`${reading}$`));
  });
});
