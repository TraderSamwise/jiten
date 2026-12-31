/** JTN-245: a word in kana that opens a sentence is not cut to the common one it begins with. */
import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { DICT_DB_PATH, EXT_DB_PATH, hasBothDbs } from "../../../test/dictionary-db";
import type { ReaderSqlDb } from "./backend";
import { autoLookupWithOffset, selectionLookup, smartLookupWithOffset } from "./lookup";
import type { LookupResult } from "./types";

const open = (path: string): ReaderSqlDb => {
  const db = new Database(path, { readonly: true });
  return {
    getAllAsync: async <T>(sql: string, params: unknown[] = []) =>
      db.prepare(sql).all(...params) as T[],
    getFirstAsync: async <T>(sql: string, params: unknown[] = []) =>
      (db.prepare(sql).get(...params) as T) ?? null,
  };
};

describe.skipIf(!hasBothDbs)("a word that opens a sentence", () => {
  const dict = hasBothDbs ? open(DICT_DB_PATH) : null!;
  const ext = hasBothDbs ? open(EXT_DB_PATH) : null!;
  const show = (result?: LookupResult) => {
    const entry = result?.entries[0];
    return result && `${result.matchedText} ${entry?.kanji[0]?.text ?? entry?.kana[0]?.text}`;
  };
  /** What a tap on the first character of `text` answers behind `before`. */
  const tap = async (text: string, before = "彼は来た。", lookup = smartLookupWithOffset) =>
    show((await lookup(before + text, before.length, dict, ext))[0]);

  it.each([
    ["へえ、妙なことが有れば有るものだ。", "へえ へぇ"],
    ["やあ、君か。", "やあ やあ"],
    ["しばしは若きこころもて見る。", "しばし 暫し"],
    ["もうすぐ夕食です。", "もうすぐ もう直ぐ"],
    ["もうすぐエスカレーターです。", "もうすぐ もう直ぐ"],
    ["やあジョン、元気かい。", "やあ やあ"],
    ["かの者三度我に語りて言う。", "かの 彼の"],
    ["こら、何をする。", "こら こら"],
    ["あまたたび夢に見た人か。", "あまた 数多"],
    ["オウムは言葉を真似る。", "オウム 鸚鵡"],
  ])("is whole: %s", async (text, expected) => {
    for (const before of ["彼は来た。", "と言った。「", "本当か？", "来た\n", ""])
      expect(await tap(text, before), before).toBe(expected);
    expect(await tap(text, "彼は来た。", autoLookupWithOffset)).toBe(expected);
  });

  it.each([
    ["今日は雨だ。", "今日 今日"],
    ["一九四五年八月のことだ。", "一九四五年 年"],
    ["それは彼の家だ。", "それ 其れ"],
    ["あ、", "あ あっ"],
  ])("is the same at the very first character as at any start: %s", async (text, expected) => {
    for (const lookup of [smartLookupWithOffset, autoLookupWithOffset]) {
      for (const before of ["", "\n", "\u3000", "来た。\n\u3000"])
        expect(await tap(text, before, lookup), JSON.stringify(before)).toBe(expected);
    }
  });

  it("is so for a tap on any character of it, and in a drag", async () => {
    const text = "来た。もうすぐ夕食です。";
    for (const at of [3, 4, 5, 6])
      expect(show((await smartLookupWithOffset(text, at, dict, ext))[0])).toBe("もうすぐ もう直ぐ");
    const found: LookupResult[] = [];
    await selectionLookup("もうすぐ夕食", dict, (result) => found.push(result), {
      prefix: "来た。",
      suffix: "です。",
      extendedDb: ext,
    });
    expect(show(found[0])).toBe("もうすぐ もう直ぐ");
  });

  // An adverb, a conjunction or a cry is more than a word and a particle (JTN-248).
  it.each([
    ["あんなに若くして死ななかったなら。", "あんなに あんなに"],
    ["あとで電話します。", "あとで 後で"],
    ["さては、二心を抱いたな。", "さては さては"],
    ["よもや彼は来るまい。", "よもや よもや"],
    ["ちと夜風に当たりたい。", "ちと 些と"],
    ["なあに、大丈夫だ。", "なあに なあに"],
    ["いっしょに来なさい。", "いっしょに 一緒に"],
    ["しまいに怒った。", "しまいに 終いに"],
    ["なんだと！", "なんだと 何だと"],
    ["ははは、そうか。", "ははは ハハハ"],
    ["ははは」", "ははは ハハハ"],
    ["さくや雨が降った。", "さくや 昨夜"],
    ["ははは（笑）", "ははは ハハハ"],
    ["あとでちゃんと連絡してね。", "あとで 後で"],
    ["ふつうに話せばいい。", "ふつうに 普通に"],
    ["しかるに彼は驚かない。", "しかるに 然るに"],
  ])("is whole though it ends like a particle: %s", async (text, expected) => {
    for (const lookup of [autoLookupWithOffset, smartLookupWithOffset])
      expect(await tap(text, "彼は来た。", lookup)).toBe(expected);
  });

  it.each([
    ["それは彼の家だ。", "それ 其れ"],
    ["これはペンです。", "これ 此れ"],
    ["ここに座ってもいいですか。", "ここ 此処"],
    ["それも悪くない。", "それ 其れ"],
    ["それと、もう一つ。", "それ 其れ"],
    ["なにを言う。", "なに 何"],
    ["どれも同じだ。", "どれ 何れ"],
    ["ぼくが行く。", "ぼく 僕"],
    ["ものを考える。", "もの もの"],
    ["ははは元気です。", "はは 母"],
    ["ははは１０分前に出かけた。", "はは 母"],
    ["ははは（６０歳）元気です。", "はは 母"],
    ["さくやさんが来た。", "さく 咲く"],
    ["なべに水を入れる。", "なべ 鍋"],
    ["ナベに水を入れる。", "ナベ 鍋"],
    ["ほんに書いてあった。", "ほん 本"],
    ["ゆくと川があった。", "ゆく 行く"],
    ["くすりと水を買った。", "くすり 薬"],
    ["ジーンと友達になった。", "ジーン ジーン"],
    ["なんだと思う？", "なんだ なのだ"],
    ["その事故は昨日のことだ。", "その 其の"],
    ["ひどい風が吹いている。", "ひどい 酷い"],
    ["できましたら、切手を下さい。", "できました 出来る"],
  ])("leaves a particle to stand alone: %s", async (text, expected) => {
    expect(await tap(text)).toBe(expected);
  });

  it.each([
    ["このことは子どもだけでなく大人にも言える。", "この 此の"],
    ["もうこれ以上、黙ってられない。", "もう もう"],
    ["そのうわさは本当ではない。", "その 其の"],
    ["そのうなり声はだんだん大きくなった。", "その 其の"],
    ["またいつかお目にかかりましょう。", "また 又"],
    ["そのけちん坊は箱を開けた。", "その 其の"],
    ["このこはだれ。", "この 此の"],
    ["そのきにのぼる。", "その 其の"],
    ["あのこはだれ。", "あの 彼の"],
    ["このご婦人にタクシーを。", "この 此の"],
    ["もうこわくない。", "もう もう"],
    ["またなのか。", "また 又"],
    ["もうたべられない。", "もう もう"],
    ["よくきこえない。", "よく 良く"],
    ["なんていったの。", "なんて 何て"],
    ["すぐきて。", "すぐ 直ぐ"],
  ])("does not take the front of the next word: %s", async (text, expected) => {
    expect(await tap(text)).toBe(expected);
  });

  it("leaves さくやさん a name in automatic mode", async () => {
    const [found] = await autoLookupWithOffset("さくやさんが来た。", 0, dict, ext);
    expect([found.matchedText, found.lookupKind]).toEqual(["さくや", "name"]);
  });

  it("is only so at the start, as a particle can stand inside a sentence", async () => {
    expect(await tap("へえと言った。", "町")).toBe("へ へ");
    expect(await tap("へえと言った。", "町、")).toBe("へ へ");
    expect(await tap("とすぼめた口で言う。", "今日は！　")).toBe("と と");
  });

  it.each([
    ["へエ、そうですか。", "へエ へぇ"],
    ["へエ・・・", "へエ へぇ"],
    ["まア、お上がりなさい。", "まア まあ"],
    ["ちょッと考えてみれば。", "ちょッと 一寸"],
    ["あかン坊が泣く。", "あかン坊 赤ん坊"],
    ["らッしゃるでしょう。", "らッしゃる らっしゃる"],
  ])("may have one katakana for stress: %s", async (text, expected) => {
    expect(await tap(text)).toBe(expected);
  });

  it.each([
    ["イエスは", "はイ"],
    ["キリストが", "にキ"],
    ["アメリカへ", "まア"],
    ["ツイ涙ぐむ", "とツ"],
    ["ムリですから", "はム"],
    ["イ・ビョンホン", "はイ"],
    ["イーサンは", "とイ"],
  ])("but does not run into a loanword: %s", async (word, joined) => {
    const [found] = await smartLookupWithOffset(`彼${joined[0]}${word}`, 1, dict, ext);
    expect(found?.matchedText ?? "").not.toMatch(/[ァ-ヺ]/);
  });

  it.each([
    ["なツて、", "なツ"],
    ["だツた。", "だツ"],
    ["はヤく", "はヤ"],
    ["まユ", "まユ"],
  ])("nor is ツ, ヤ or ユ there for stress: %s", async (text, joined) => {
    expect(await tap(text)).not.toContain(joined);
  });
});
