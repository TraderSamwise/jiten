/** JTN-321: 知っとる is 知っている, and 受けとる, 見とれる, 年とった and に|とって are what they were. */
import Database from "better-sqlite3";
import { afterAll, describe, expect, it } from "vitest";

import { DICT_DB_PATH, EXT_DB_PATH, hasBothDbs } from "../../../test/dictionary-db";
import { matchBookmarksInHtml } from "./bookmarks";
import { deinflect } from "./deinflect";
import {
  applyFuriganaToHtml,
  defaultReaderFuriganaSettings,
  extractSurfacesFromHtml,
  resolveFuriganaBatch,
} from "./furigana";
import { autoLookupWithOffset, autoSelectionLookup } from "./lookup";
import { isNoTeOruHere, TE_ORU_REASON } from "./te-oru";

describe("the rules for ～とる", () => {
  const verbs = (surface: string) =>
    deinflect(surface)
      .filter(({ reasons }) => reasons[0] === TE_ORU_REASON)
      .map(({ word }) => word);

  it.each([
    ["知っとる", "知る"],
    ["行っとる", "行く"],
    ["書いとる", "書く"],
    ["用いとる", "用いる"],
    ["急いどる", "急ぐ"],
    ["話しとる", "話す"],
    ["しとる", "する"],
    ["死んどる", "死ぬ"],
    ["見とる", "見る"],
    ["考えとる", "考える"],
    ["育てとる", "育てる"],
    ["たべとる", "たべる"],
    ["来とる", "来る"],
    ["分かっとらん", "分かる"],
    ["持っとらんかった", "持つ"],
    ["言っとった", "言う"],
    ["待っとったら", "待つ"],
    ["待っとって", "待つ"],
    ["分かっとります", "分かる"],
    ["黙っとれ", "黙る"],
    ["知っとろう", "知る"],
    ["死んどりゃ", "死ぬ"],
    ["思うとる", "思う"],
    ["いうとった", "いう"],
    ["さがしとる", "さがす"],
    ["ひっこんどれ", "ひっこむ"],
  ])("%s is of %s", (surface, verb) => {
    expect(verbs(surface)).toContain(verb);
  });

  it.each([
    "これとった",
    "つめとる",
    "うえとる",
    "だけとった",
    "年とった",
    "にとって",
    "見てとる",
    "ないとって",
    "そっとろう",
    "になっとる",
    "うけとる",
    "はとしとる",
    "ぼうしとった",
    "すこしとった",
    "少しとった",
    "いいとった",
  ])("%s is of no verb", (surface) => {
    const found = verbs(surface).filter((word) => !/[てで]$/.test(word));
    expect(found).toEqual([]);
  });
});

describe("where it is something else", () => {
  const form = { reasons: [TE_ORU_REASON, "te-form"], word: "" };
  it.each([
    ["やっとれ", "んらくがついた", true],
    ["やっとれ", "る", true],
    ["黙っとれ", "。", false],
    ["黙っとれ", "よ", false],
    ["知っとる", "か", false],
    ["つめとって", "。", true],
    ["出かけとって", "も楽しい", true],
    ["待っとって", "も来ない", false],
    ["聞いとって", "も", false],
    ["笑うとって", "も可愛い", true],
    ["はなしとって", "も楽しい", true],
  ])("[%s]%s: %s", (surface, after, isIt) => {
    expect(isNoTeOruHere(form, surface, "", surface + after)).toBe(isIt);
  });

  it.each([
    ["会社を", "乗っとる", true],
    ["バスに", "乗っとる", false],
    ["妻を", "寝とった", true],
    ["まだ", "寝とった", false],
    ["従", "来とった", true],
    ["日本", "来とった", false],
    ["思い", "出とって", true],
    ["旅に", "出とって", false],
    ["上", "着とって", true],
    ["服", "着とる", false],
    ["所", "得とった", true],
    ["熱", "出とる", false],
    ["本を", "わたしとった", false],
    ["", "もっとって", true],
    ["傘を", "もっとって", false],
  ])("the form in %s[%s]: %s", (before, surface, isIt) => {
    expect(isNoTeOruHere(form, surface, before, surface)).toBe(isIt);
  });

  it.each([
    ["会社を", "乗っとる", "乗っとる", false],
    ["バスに", "乗っとる", "乗っとる", true],
    ["まだ", "寝とる", "寝とる", true],
    ["仕事を", "しとる", "しとる", true],
    ["行こうと", "しとった", "しとる", true],
    ["もう", "としとった", "としとった", false],
    ["手紙を", "受けとる", "受けとる", false],
  ])("in %s[%s] the entry %s goes: %s", (before, surface, word, goes) => {
    expect(isNoTeOruHere({ reasons: [], word }, surface, before, surface)).toBe(goes);
  });
});

const dict = hasBothDbs ? new Database(DICT_DB_PATH, { readonly: true }) : null;
const ext = hasBothDbs ? new Database(EXT_DB_PATH, { readonly: true }) : null;
afterAll(() => {
  dict?.close();
  ext?.close();
});
const wrap = (db: Database.Database) => ({
  getAllAsync: async (sql: string, args: unknown[] = []) => db.prepare(sql).all(...args) as never,
  getFirstAsync: async (sql: string, args: unknown[] = []) =>
    (db.prepare(sql).get(...args) ?? null) as never,
});

describe.skipIf(!hasBothDbs)("with the dictionary", () => {
  /** The answers over a sentence, each once: "知っとる 知る". */
  const taps = async (text: string) => {
    const found: string[] = [];
    for (let at = 0; at < text.length; at++) {
      if (/[。、！？]/.test(text[at])) continue;
      const [top] = await autoLookupWithOffset(text, at, wrap(dict!), wrap(ext!));
      const word = top?.entries[0]?.kanji[0]?.text ?? top?.entries[0]?.kana[0].text ?? "a name";
      const answer = `${top?.matchedText} ${word}`;
      if (found.at(-1) !== answer) found.push(answer);
    }
    return found;
  };

  it.each([
    ["それは決まっとる。", "決まっとる 決まる"],
    ["わしも知っとるぞ。", "知っとる 知る"],
    ["何をしとる。", "しとる 為る"],
    ["もう死んどる。", "死んどる 死ぬ"],
    ["お前は分かっとらん。", "分かっとらん 分かる"],
    ["そう言っとったな。", "言っとった 言う"],
    ["ここで待っとって下さい。", "待っとって 待つ"],
    ["よう分かっとります。", "分かっとります 分かる"],
    ["ちゃんと見とらん。", "見とらん 見る"],
    ["まだ寝とるのか。", "寝とる 寝る"],
    ["バスに乗っとる。", "乗っとる 乗る"],
    ["形になっとらん。", "なっとらん 成る"],
    ["よくやっとる。", "やっとる 遣る"],
    ["行こうとしとった。", "しとった 為る"],
    ["約束しとる。", "約束しとる 約束"],
    ["もう来とる。", "来とる 来る"],
    ["最近来とるか。", "来とる 来る"],
    ["そう思うとった。", "思うとった 思う"],
    ["何をいうとる。", "いうとる 言う"],
    ["傘をもっとって。", "もっとって 持つ"],
    ["花がさいとる。", "さいとる 咲く"],
    ["遊びにきとる。", "遊びにきとる 遊びに来る"],
    ["お客さんがきとる。", "きとる 来る"],
    ["表をうろついとった。", "うろついとった 彷徨く"],
    ["人ごみに紛れこんどる。", "こんどる 込む"],
    ["お待ちいたしとります。", "いたしとります 致す"],
    ["毎日食べとる。", "食べとる 食べる"],
    ["さっき起きとった。", "起きとった 起きる"],
    ["どこかで倒れとった。", "倒れとった 倒れる"],
    ["ここで寝とったんか。", "寝とった 寝る"],
  ])("in %s is %s", async (text, answer) => {
    expect(await taps(text)).toContain(answer);
  });

  it.each([
    ["金を取る。", "取る 取る"],
    ["手紙を受けとった。", "受けとった 受け取る"],
    ["荷物もうけとった。", "うけとった 受け取る"],
    ["景色に見とれていた。", "見とれていた 見とれる"],
    ["卵を抜きとった。", "抜きとった 抜き取る"],
    ["年とった人がいる。", "年とった 年取った"],
    ["会社を乗っとる。", "乗っとる 乗っ取る"],
    ["妻を寝とった。", "寝とった 寝取る"],
    ["あの人はとしとるね。", "としとる 年取る"],
    ["これとってもおいしい。", "これ 此れ"],
    ["わたしとってもうれしい。", "とっても 迚も"],
    ["それとって。", "とって 取る"],
    ["肉だけとって食べた。", "だけ 丈"],
    ["親切だしとっても優しい。", "とっても 迚も"],
    ["お出かけとっても楽しかった。", "お出かけ お出かけ"],
    ["つめとって。", "つめ 爪"],
    ["彼女は笑うとっても可愛い。", "とっても 迚も"],
    ["よく似合うとっても素敵。", "似合う 似合う"],
    ["このおはなしとってもおもしろい。", "とっても 迚も"],
    ["上着とって。", "とって 取る"],
    ["少しとって食べた。", "少し 少し"],
    ["ぼうしとって。", "ぼうし 帽子"],
    ["わたしとったの。", "とった 取る"],
    ["従来とった態度。", "従来 従来"],
    ["本来とるべき態度。", "とる 取る"],
    ["思い出とっておく。", "思い出 思い出"],
    ["もっとって言って。", "もっと もっと"],
    ["こんどっていつ。", "こんど 今度"],
    ["もうとしとった。", "としとった 年取った"],
    ["やっとれんらくした。", "やっと 漸と"],
    ["けしきとった。", "とった 取る"],
    ["そのときとった。", "とった 取る"],
    ["はがきとった。", "とった 取る"],
    ["葉書きとった。", "とった 取る"],
    ["やさいとって。", "とって 取る"],
    ["だいたいとった。", "とった 取る"],
    ["おおきいとった。", "とった 取る"],
    ["しあいとった。", "とった 取る"],
    ["さんまいとった。", "とった 取る"],
    ["おととしとった写真。", "おととし 一昨年"],
    ["昆布でだしとって。", "だし 出し"],
    ["部屋着とって。", "部屋着 部屋着"],
    ["支出とった。", "とった 取る"],
    ["値上げとった。", "とった 取る"],
    ["唐揚げとって。", "とって 取る"],
    ["最後の一切れとった。", "とった 取る"],
    ["夕焼けとった。", "とった 取る"],
    ["意見とった。", "とった 取る"],
    ["メモとっとる。", "とっとる 取る"],
    ["めんどりがいる。", "めんどり 雌鳥"],
  ])("in %s stays %s", async (text, answer) => {
    expect(await taps(text)).toContain(answer);
  });

  const page = async (text: string) => {
    const LEVELS = { n5: true, n4: true, n3: true, n2: true, n1: true, nonJouyou: true };
    const allKanji = { all: true, chars: new Set<string>() };
    const html = `<p>${text}</p>`;
    const words = await resolveFuriganaBatch(
      extractSurfacesFromHtml(html, allKanji),
      wrap(dict!),
      wrap(ext!),
    );
    return applyFuriganaToHtml(html, new Map(Object.entries(words)), allKanji, {
      ...defaultReaderFuriganaSettings,
      ruleLevels: { ...defaultReaderFuriganaSettings.ruleLevels, matchAnyKanji: LEVELS },
    }).replace(/<ruby[^>]*>(.*?)<rt>(.*?)<\/rt><\/ruby>/g, "[$1:$2]");
  };

  it.each([
    ["わしは知っとる。", "[知:し]っとる"],
    ["家に入っとれ。", "[入:はい]っとれ"],
    ["もう来とる。", "[来:き]とる"],
    ["もう来とらん。", "[来:き]とらん"],
    ["あっちへ行っとる。", "[行:い]っとる"],
  ])("the page of %s has %s", async (text, ruby) => {
    expect(await page(text)).toContain(ruby);
  });

  const marked = async (text: string, word: string, reading: string) => {
    const { entry_id } = dict!
      .prepare(
        `SELECT k.entry_id FROM kanji k JOIN kana r ON r.entry_id = k.entry_id
         WHERE k.text = ? AND r.text = ?`,
      )
      .get(word, reading) as { entry_id: number };
    const { placements } = await matchBookmarksInHtml(wrap(dict!), `<p>${text}</p>`, {
      version: "test",
      hasEntryId: (id) => id === entry_id,
    });
    return placements.flatMap((p) => p.spans.map(([at, length]) => p.run.slice(at, at + length)));
  };

  it.each([
    ["わしは知っとるぞ。", "知る", "しる", ["知っとる"]],
    ["わしは知っとるぞ。", "取る", "とる", []],
    ["もう死んどる。", "死ぬ", "しぬ", ["死んどる"]],
    ["勉強しとる。", "勉強", "べんきょう", ["勉強"]],
    ["手紙を受けとった。", "受け取る", "うけとる", ["受けとった"]],
    ["会社を乗っとる。", "乗っ取る", "のっとる", ["乗っとる"]],
    ["従来とった態度。", "従来", "じゅうらい", ["従来"]],
    ["上着とって。", "上着", "うわぎ", ["上着"]],
    ["思い出とっておく。", "思い出", "おもいで", ["思い出"]],
    ["けしきとった。", "景色", "けしき", ["けしき"]],
    ["けしきとった。", "来る", "くる", []],
    ["やさいとって。", "咲く", "さく", []],
    ["部屋着とって。", "部屋着", "へやぎ", ["部屋着"]],
    ["値上げとった。", "値上げ", "ねあげ", ["値上げ"]],
    ["夕焼けとった。", "夕焼け", "ゆうやけ", ["夕焼け"]],
    ["意見とった。", "意見", "いけん", ["意見"]],
    ["これとってもおいしい。", "此れ", "これ", ["これ"]],
  ])("in %s marks a saved %s (%s): %j", async (text, word, reading, painted) => {
    expect(await marked(text, word, reading)).toEqual(painted);
  });

  it.each([
    ["わしは", "知っとる", "ぞ。", "知る"],
    ["ちゃんと", "見とる", "か。", "見る"],
    ["仕事を", "しとる", "。", "為る"],
    ["会社を", "乗っとる", "。", "乗っ取る"],
  ])("answers a drag over %s[%s]%s with %s", async (prefix, text, suffix, word) => {
    const [top] = await autoSelectionLookup(text, wrap(dict!), wrap(ext!), { prefix, suffix });
    expect(top.entries[0].kanji[0].text).toBe(word);
  });
});
