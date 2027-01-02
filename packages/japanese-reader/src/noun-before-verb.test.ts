/** 朝|食べた and 頭|痛い are a noun and a verb, though 朝食 and 頭痛 are common words: on the page, by tap and by drag. */
import Database from "better-sqlite3";
import { afterAll, describe, expect, it } from "vitest";

import { DICT_DB_PATH, EXT_DB_PATH, hasBothDbs } from "../../../test/dictionary-db";
import type { ReaderSqlDb } from "./backend";
import { applyFuriganaToHtml, extractSurfacesFromHtml, resolveFuriganaBatch } from "./furigana";
import { defaultReaderFuriganaSettings, type FuriganaEntry } from "./furigana-types";
import { isNounBeforeVerb } from "./noun-before-verb";
import { autoLookupWithOffset, autoSelectionLookup, smartLookupWithOffset } from "./lookup";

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

async function page(text: string): Promise<string> {
  const html = `<p>${text}</p>`;
  const every = { all: true, chars: new Set<string>() };
  const words = await resolveFuriganaBatch(
    extractSurfacesFromHtml(html, every),
    wrap(dict!),
    wrap(ext!),
    { includeNames: false, includeCounters: false },
  );
  const level = { n5: true, n4: true, n3: true, n2: true, n1: true, nonJouyou: true };
  const settings = {
    ...defaultReaderFuriganaSettings,
    ruleLevels: { ...defaultReaderFuriganaSettings.ruleLevels, matchAnyKanji: level },
  };
  const map = new Map<string, FuriganaEntry>(Object.entries(words));
  return applyFuriganaToHtml(html, map, every, settings)
    .replace(/<ruby[^>]*>(.*?)<rt>(.*?)<\/rt><\/ruby>/g, "$1($2)")
    .replace(/<[^>]*>/g, "");
}

/** What a tap at `at` answers, which is the same in automatic and in word mode. */
async function tap(text: string, at: number) {
  const [auto] = await autoLookupWithOffset(text, at, wrap(dict!), wrap(ext!));
  const [word] = await smartLookupWithOffset(text, at, wrap(dict!), wrap(ext!));
  expect(auto.matchedText).toBe(word.matchedText);
  return auto.matchedText;
}

async function drag(prefix: string, text: string, suffix: string) {
  const [word] = await autoSelectionLookup(text, wrap(dict!), wrap(ext!), { prefix, suffix });
  return word.matchedText;
}

describe.skipIf(!hasBothDbs)("a noun and a verb that share their kanji with a common word", () => {
  it.each([
    ["頭|痛い。", "頭(あたま)痛(いた)い。", "痛い"],
    ["朝|食べた？", "朝(あさ)食(た)べた？", "食べた"],
    ["昼|食べに行く", "昼(ひる)食(た)べに行(い)く", "食べ"],
    ["外|出て運動する", "外(そと)出(で)て運動(うんどう)する", "出て"],
    ["私|見たよ", "私(わたし)見(み)たよ", "見た"],
    ["先|行っててね", "先(さき)行(い)っててね", "行ってて"],
    ["金|持ってる？", "金(かね)持(も)ってる？", "持ってる"],
    ["歯|磨いた？", "歯(は)磨(みが)いた？", "磨いた"],
    ["手|洗ってくる", "手(て)洗(あら)ってくる", "洗って"],
    ["手|動かして", "手(て)動(うご)かして", "動かして"],
    ["頭|上がらない", "頭(あたま)上(あ)がらない", "上がらない"],
    ["体|重くて", "体(からだ)重(おも)くて", "重くて"],
    ["元|来た道", "元(もと)来(き)た道(みち)", "来た"],
    ["三年|生まれです", "三年(さんねん)生(う)まれです", "生まれ"],
  ])("are two words in %s", async (marked, shown, verb) => {
    const at = marked.indexOf("|");
    const text = marked.replace("|", "");
    expect(await page(text)).toBe(shown);
    expect(await tap(text, at)).toBe(verb);
    expect(await tap(text, at - 1)).toBe(text.slice(0, at));
    expect(await drag("", text.slice(0, at), text.slice(at))).toBe(text.slice(0, at));
    expect(await drag(text.slice(0, at), verb, text.slice(at + verb.length))).toBe(verb);
  });

  it("are two words where markup begins in the verb", async () => {
    expect(await page("頭痛<b>い</b>。")).toBe("頭(あたま)痛(いた)い。");
    // 食 is read so without 朝 too.
    expect(await page("食<b>べた</b>。")).toBe("食(しょく)べた。");
    expect(await page("朝食<b>べた</b>。")).toBe("朝(あさ)食(しょく)べた。");
  });

  it("are two words behind a number too", async () => {
    for (const year of ["2年", "平成5年", "1990年"]) {
      const text = `${year}生まれです`;
      expect(year.endsWith(await tap(text, year.length - 1))).toBe(true);
      expect(await tap(text, year.length)).toBe("生まれ");
      expect(await drag(year.slice(0, -1), "年", "生まれです")).not.toBe("年生");
    }
  });

  it("leave お腹 and お金 whole", async () => {
    expect(await tap("お腹痛い", 1)).toBe("お腹");
    expect(await tap("お金持ってる？", 1)).toBe("お金");
    expect(await drag("お", "金", "持ってる？")).toBe("お金");
  });

  it.each([
    ["朝食|いただきました"],
    ["朝食|って大事"],
    ["朝食|用のパン"],
    ["外食|って高い"],
    ["頭痛|くらいで休むな"],
    ["外出|せずにいる"],
    ["外出|前に閉める"],
    ["外見|よくない"],
    ["先行|するチーム"],
    ["手動|から自動へ"],
    ["頭上|から水が"],
    ["頭上|がまぶしい"],
    ["体重|いくつ？"],
    ["体重|くっそ増えた"],
    ["夜空|くもり"],
    ["物置|くさい"],
    ["本書|いただきました"],
    ["夜空|いっぱいの星"],
    ["元来|たいへん気が弱い"],
    ["元来|ただの石だ"],
  ])("do not take a noun apart in %s", async (marked) => {
    const noun = marked.slice(0, marked.indexOf("|"));
    const text = marked.replace("|", "");
    expect(await page(text)).toMatch(new RegExp(`^${noun}\\(`));
    // Or 先行する and 外出せずに.
    const ofNoun = new RegExp(`^${noun}(?:する|せずに)?$`);
    expect(await tap(text, 0)).toMatch(ofNoun);
    expect(await tap(text, 1)).toMatch(ofNoun);
    expect(await drag("", noun[0], text.slice(1))).toMatch(ofNoun);
  });
});

/** Each a noun and what follows it in kana, as the noun is in speech. */
const NOUNS = `
  朝食|おいしい 朝食|おいしかった 夕食|おいしかった 朝食|おいしくいただきました 外食|おいしい
  朝食|おうちで食べた 夕食|おうちごはん 夕食|うなぎ 朝食|うっかり抜いた 夕食|うどん 昼食|うまかった
  朝食|わすれた 夕食|わかめ 朝食|えび 朝食|おかわり 朝食|おにぎり 朝食|べつに 夕食|べつべつ
  体重|いっきに増えた 体重|いったん落ちた 体重|いっこうに減らない 体重|いやだな 体重|いわないで
  体重|いかがですか 体重|いつのまにか 体重|いまいち 体重|いくら 体重|いい感じ 体重|きのう測った 体重|きになる
  体重|くっそ増えた 体重|くらべる 体重|けっこう増えた 体重|すごい 体重|すぐ戻る 体重|かなり減った
  体重|めっちゃ増えた 体温|いっきに上がった 体温|いったん下がった 体温|めちゃくちゃ高い 体温|めっちゃ高い
  体温|かなり高い 体温|かくにんして 体温|かわらない 体温|まだ高い 体温|まいにち測る 体温|まあまあ
  体温|まで下がる 頭痛|いやだ 頭痛|いったいなぜ 頭痛|いっこうに治らない 頭痛|みなさん大丈夫？
  頭痛|めちゃくちゃひどい 頭痛|くる 頭痛|くすり 頭痛|かも 頭痛|かなりひどい 頭痛|むり 頭痛|いつまで
  腹痛|いつから 腰痛|いろいろ試した 頭痛|すごい 頭痛|すぐ治る 頭痛|まじつらい 頭痛|んー 頭痛|ひどい
  外出|たのしかった 外出|たのしみ 外出|たいへんだった 外出|ようやくできる 外出|ますます減る 外出|ちゃんとする
  外出|たくさんした 外出|たぶん無理 外出|たまに 外出|たまたま 外出|てきぱき 外出|るんるん 外出|なう
  外出|なし 外出|ない日 外出|ずっとしてない 外出|よくする 外出|させる 外出|ばかり 外出|までに
  外出|れんしゅう 外出|しよう 外出|できる 外出|でよかった 外出|ですか 外見|ちゃんとして 外見|ますますきれい
  外見|ずっと若い 外見|たいせつ 外見|よりも中身 外見|よくない 外見|てきに 外見|ばかり 外見|すごい
  外見|せいかく 私見|ですが 私見|なので 私見|たっぷり 外見|なら 外見|なんて 外見|るい 手洗|うがい
  手洗|うがいして 手洗|わすれた 手洗|おわった 手洗|おねがい 手洗|って大事 手洗|って何 水洗|って便利
  水洗|トイレ 水洗|おすすめ 手足|すっきり 手足|すっごい冷たい 手足|りんりん 手足|らくらく 手足|だるい
  手足|しびれる 手足|つめたい 手足|さむい 夜空|くっきり見えた 夜空|くもり 夜空|いちめん 夜空|きれい
  夜空|けっこう 夜空|こんなに 夜空|かがやく 夜空|きらきら 夜空|いつも 夜空|くらい 先行|いったん終了
  先行|いっしょに申し込もう 先行|いやだ 先行|っていつから？ 先行|ってもう終わった？ 先行|ってどこで買える
  先行|ってある？ 先行|ってこと？ 先行|っていうのは 先行|って何？ 先行|ってなに？ 先行|って当たる？
  先行|くらい 先行|わかった 先行|きのう外れた 先行|きまった 先行|こないかな 先行|こうにゅう 先行|けっか
  先行|かな 先行|おわった 先行|はずれた 先行|まにあった 先行|当たった 手動|かそれとも自動か 手動|かしら
  手動|かもしれない 手動|かな 手動|かどうか 手動|くらい 手動|いやだ 手動|きつい 手動|けっこう楽 手動|こわい
  手動|で動かす 手動|って面倒 爪切|ってどこ？ 爪切|ってある？ 爪切|らしい 爪切|りかえす 奥行|ってどのくらい
  奥行|ってどれくらい 奥行|くらい 奥行|きになる お金持|って感じ 子持|って大変 お金持|って誰 お金持|っていいな
  金持|ってずるい お金持|ってうらやましい 子持|ってつらい お金持|ってなんで 値引|いくら 値引|きびしい
  値引|くらい 値引|かなり 値引|きのうから 物置|いっぱい 物置|くさい 物置|かたづける 物置|きれいにする
  物置|かもしれない 物置|けっこう広い 本書|いただきました 本書|かなり良い 本書|くださる 文書|いつ届く
  文書|かくにん 文書|きのう送った 文書|くれ 文書|くださいますか 文書|けっこうある 文書|これで 図書|かりる
  図書|くれ 図書|きになる 本書|こそ 文書|かきかた 文書|こんな 前進|むずかしい 前進|まったくない
  前進|まえむき 前進|みんなで 前進|んー 前進|もう無理 前進|めっちゃ速い 先進|みたい 前進|まであと少し
  中立|たいせつ 中立|つらい 中立|ちゃんと 中立|って難しい 中立|って大事 中立|ってどういう意味 中立|てき
  中立|とは 中立|たもつ 中立|たぶん 声明|るる 声明|いつ 首長|いつ決まる 首長|いなくなる 首長|いわく
  首長|くらい 首長|かわる 私大|きのう受けた 私大|きびしい 私大|きめた 私大|いける 私大|出身
  頭上|がんがんする 頭上|がまぶしい 頭上|がらんとしてる 頭上|がり 頭上|げんかい 肉薄|した 川下|りんご
  川下|って何 川下|らへん 中入|ってなに 中入|りんご 外遊|ばっかり 外遊|びっくり 魚釣|れんしゅう
  魚釣|ってたのしい 魚釣|ってむずかしい 歯磨|いつする 歯磨|きのうした 歯磨|けっこう大事 歯磨|こ 歯磨|かならず
  歯磨|くらい 歯磨|きらい 缶切|ってどう使う 缶切|れんたる 元来|たいへん 元来|ただの 夜行|きっぷ 夜行|くる
  夜行|かなりつらい 夜行|いやだ 夜行|って疲れる 夜行|ってつらい 夜行|けっこう混む 夜行|こみそう 中年生|まじめ
  三年生|まだ 三年生|また来た 三年生|まとめ 朝食|って大事 朝食|ってどうする 朝食|ってなに 外食|って高い
  外食|ってこと？ 朝食|って言った 外食|っていくら 外食|っていつ以来 外食|ってもったいない 外食|っておいしい
  昼食|ってもう食べた 外出|なさいます 外出|なさる 外出|すぎる 本書|いただけます 文書|いただける 外見|せずに
  外見|せられない 夕食|うわさ 朝食|うわー 外出|てことない 外出|ての 外出|たりとも 体温|かい？
  先行|ってもんだ 先行|ってたくさん 中立|って、何 中立|ってね 本書|くんだり 歯磨き|する 歯磨き|した
  手洗い|に行く 手洗い|です 外遊び|に行く 先行き|不安 先行き|が 魚釣り|たのしい 魚釣り|に行く 爪切り|かして
  歯磨き|まだ 外食|ってなんで 先行|ってんー 先行|ってここで 先行|ってこの`;
/** Each what is left of the noun, and the verb. */
const VERBS = `
  朝|食べた 朝|食べる 朝|食べてない 朝|食べに行く 昼|食べよう 昼|食う？ 昼|食った 昼|食ってる 夜|食ってた
  朝|食わない 夜|食いすぎ 昼|食おう 夕|食べすぎた 肉|食いたい 外|食べに行こ 朝|食べてきた 晩|食べた
  頭|痛い 頭|痛いー 頭|痛いよ 頭|痛いんだけど 頭|痛いから寝る 頭|痛いし 頭|痛いの治った 頭|痛いなあ
  頭|痛いって 頭|痛くて 頭|痛くなってきた 頭|痛くない？ 頭|痛かった 頭|痛すぎる 頭|痛すぎ 頭|痛そう
  頭|痛そうだね 頭|痛え 頭|痛ければ 腰|痛めた 腰|痛む 腰|痛めちゃった 腹|痛いわ 腹|痛いかも 頭|痛いらしい
  頭|痛いみたい 頭|痛いです 頭|痛いので 頭|痛い。 外|出たい 外|出たくない 外|出られない 外|出るな
  外|出るとき 外|出てくる 外|出てきた 外|出てる 外|出なきゃ 外|出よう 外|出ようかな 外|出ようよ 外|出ます
  外|出ました 外|出ません 外|出れない 外|出れば 外|出たら寒い 外|出た？ 外|出たよ 外|出ちゃった 外|出ずに
  外|見てみ 外|見た？ 外|見てごらん 外|見えない 外|見たら雪 外|見ると 外|見ろ 私|見ました 私|見ない
  私|見たことある 私|見てるよ 体|重い 体|重いなあ 体|重くて 体|重すぎ 体|重すぎる 体|重くない？
  体|重かった 体|温かい 体|温めて 体|温める 体|温まる 体|温まった 肉|薄い 首|長い 首|長くない 首|長すぎ
  声|明るい 声|明るくなった 私|大好き 私|大嫌い 私|大丈夫 私|大きい 私|大きくなったら 先|行くね
  先|行ってて 先|行ってるよ 先|行って待つ 先|行っていいよ 先|行ってください 先|行ってくれ 先|行ってもいい？
  先|行って。 先|行ってよ 先|行っといて 先|行こう 先|行きたい 先|行きます 先|行け 先|行った 先|行ったよ
  先|行かないで 先|行かれた 先|行かなきゃ 先|行っちゃった 夜|行く 夜|行くから 夜|行ってくる 夜|行ってみる
  夜|行こうか 夜|行けば 夜|行われる 奥|行って 奥|行こう 夜|空いてる？ 夜|空いた 夜|空いてますか
  夜|空かない 本|書いてる 本|書いた人 本|書きたい 本|書こう 文|書いて 文|書けない 図|書いて
  本|書くそうです 文|書くの苦手 歯|磨いて 歯|磨いた？ 歯|磨けよ 歯|磨け 歯|磨こう 歯|磨かないと
  歯|磨きなさい 歯|磨きました 物|置いて 物|置いた 物|置かないで 値|引いて 値|引かれた 値|引く 手|動かして
  手|動かす 手|動かない 手|動かせない 手|動かそう 手|動いてる 手|動け 手|動かさないで 頭|上げて 頭|上げる
  頭|上がらない 頭|上がんない 頭|上げろ 手|足りない 手|足りてる？ 手|足りなくて 手|足らない 手|洗って
  手|洗った 手|洗ってくる 手|洗ってきて 手|洗う 手|洗わないと 手|洗おう 手|洗え 手|洗いました 手|洗ったら
  手|洗ってね 手|洗ってから 水|洗って。 中|立って。 中|立っていた お金|持ってる お金|持ってない
  お金|持ってきて お金|持って行く お金|持っていく お金|持ってた お金|持ってて お金|持ってます お金|持ってるの
  お金|持ってなくて お金|持ってこい お金|持たせて 子|持ってる 金|持って逃げた 金|持ってそう
  お金|持ってないんだ 川|下って 川|下った 川|下る 爪|切って 爪|切った 爪|切らなきゃ 爪|切れた 爪|切ろう
  爪|切ってあげる 爪|切ってくる 缶|切って 缶|切れない 魚|釣って 魚|釣った 魚|釣れた 魚|釣れない
  魚|釣りました 中|入って 中|入ってて 中|入った 中|入れない 中|入ろう 中|入れて 中|入ってもいい？
  前|進んで 前|進もう 前|進まない 前|進め 前|進めない 前|進むよ 先|進んで 先|進めない 外|遊んで
  外|遊びたい 外|遊ぼう 三年|生まれ 元|来た道 元|来た方へ 金|持ってんのか 手|洗ってこよっと 先|行ってんだ`;

describe("the endings of the named words", () => {
  const split = (list: string) => list.trim().split(/\s+/);

  it("leave the noun before any other kana", () => {
    const cut = split(NOUNS).filter((phrase) => {
      const [noun, behind] = phrase.split("|");
      return isNounBeforeVerb(noun, behind);
    });
    expect(cut).toEqual([]);
  });

  it("know the verb in its forms", () => {
    const missed = split(VERBS).filter((phrase) => {
      const at = phrase.indexOf("|");
      const text = phrase.replace("|", "");
      return !isNounBeforeVerb(text.slice(0, at + 1), text.slice(at + 1));
    });
    expect(missed).toEqual([]);
  });

  it("are asked of old kanji too", () => {
    expect(isNounBeforeVerb("晝食", "べた")).toBe(true);
    expect(isNounBeforeVerb("體重", "くて")).toBe(true);
  });
});
