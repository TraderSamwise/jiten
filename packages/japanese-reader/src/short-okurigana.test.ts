/** JTN-236: older books write 始る for 始まる, which the dictionary does not list. */
import Database from "better-sqlite3";
import { afterAll, describe, expect, it } from "vitest";

import { DICT_DB_PATH, EXT_DB_PATH, hasBothDbs } from "../../../test/dictionary-db";
import { matchBookmarksInHtml } from "./bookmarks";
import {
  applyFuriganaToHtml,
  defaultReaderFuriganaSettings,
  extractSurfacesFromHtml,
  resolveFuriganaBatch,
  type FuriganaEntry,
} from "./furigana";
import { autoLookupWithOffset, autoSelectionLookup } from "./lookup";
import { fullSpelling, isNounInstead, nounsEndingIn, withoutShortRivals } from "./short-okurigana";

const allKanji = { all: true, chars: new Set<string>() };
const LEVELS = { n5: true, n4: true, n3: true, n2: true, n1: true, nonJouyou: true };
const settings = {
  ...defaultReaderFuriganaSettings,
  ruleLevels: { ...defaultReaderFuriganaSettings.ruleLevels, matchAnyKanji: LEVELS },
};
const render = (text: string, words: Record<string, FuriganaEntry>) =>
  applyFuriganaToHtml(`<p>${text}</p>`, new Map(Object.entries(words)), allKanji, settings)
    .replace(/<ruby[^>]*>(.*?)<rt>(.*?)<\/rt><\/ruby>/g, "[$1:$2]")
    .replace(/<\/?p>/g, "");

describe("the list of short spellings", () => {
  it.each([
    ["始る", "始まる"],
    ["可笑い", "可笑しい"],
    ["ぶら下る", "ぶら下がる"],
    ["打って変る", "打って変わる"],
    ["重ね合せる", "重ね合わせる"],
    ["危く", "危うく"],
  ])("has %s for %s", (short, full) => {
    expect(fullSpelling(short)).toBe(full);
  });

  it.each(["始まる", "薄る", "寝す", "絶す", "定る", "連る", "親む", "終る"])(
    "has no %s",
    (word) => {
      expect(fullSpelling(word)).toBeNull();
    },
  );

  const instead = (word: string, surface: string, before: string, after = "") =>
    isNounInstead({ word, reasons: word === surface ? [] : ["past"] }, before, surface + after);

  it.each([
    ["動す", "動した", "船が旋", ""],
    ["満す", "満す", "すぐに", "ると"],
    ["動す", "動した", "売上を１０％", ""],
    ["停る", "停って", "そこのバス", ""],
    ["群る", "群って", "その第二", ""],
    ["明す", "明す", "隣の", "ごいね"],
    ["冷い", "冷い", "", "くら丼"],
    ["明す", "明し", "隣の", "かいない"],
    ["明す", "明し", "隣の", "ょっちゅう"],
    ["明す", "明す", "隣の", "わって"],
    ["延す", "延し", "隣へ", "ょうした"],
    ["惑す", "惑せ", "その", "い"],
    ["群る", "群って", "古墳", ""],
    ["助る", "助って", "友の圭", ""],
    ["群る", "群って", "第〇", ""],
    ["助る", "助ったら", "友の圭", ""],
    ["教る", "教ったって", "宗", ""],
    ["静る", "静って", "お", "ば"],
    ["加る", "加り", "友の美", "んご"],
    ["明す", "明し", "弟の", "らない"],
    ["改る", "改って", "朝令暮", ""],
    ["照す", "照す", "隣の", "みません"],
    ["苦む", "苦め", "少し", "のコーヒー"],
    ["苦む", "苦め", "少し", "らしい"],
  ])("takes %s for a noun at %s behind %j, before %j", (word, surface, before, after) => {
    expect(instead(word, surface, before, after)).toBe(true);
  });

  it.each([
    ["動す", "動す", "体を", "と"],
    ["照す", "照す", "月が", "ごとく"],
    ["照す", "照す", "月の", "べき夜"],
    ["動す", "動す", "心を", "きっかけ"],
    ["動す", "動す", "石を", "って本当か"],
    ["動す", "動す", "石を", "わりに"],
    ["動す", "動す", "石を", "ぐらい"],
    ["洩す", "洩す", "声を", "らしい"],
    ["苦む", "苦めて", "人を", "いる"],
    ["照す", "照された", "月に", ""],
    ["停る", "停った", "バス", ""],
    ["停る", "停った", "皆が立", ""],
    ["閉る", "閉ったら", "窓が", ""],
    ["冷い", "冷い", "", "くらいだ"],
    ["洩す", "洩し", "声を", "かけた"],
    ["恐しい", "恐しか", "", "った"],
    ["揺り起す", "揺り起す", "昨夜", ""],
    // The spelling is another word too, which it was there before.
    ["伸す", "伸した", "追", ""],
    ["話す", "話した", "電", ""],
  ])("takes %s for the verb at %s behind %j, before %j", (word, surface, before, after) => {
    expect(instead(word, surface, before, after)).toBe(false);
  });

  it("asks the dictionary for the noun that the kanji can end", () => {
    expect(nounsEndingIn("冷い", "箱で保", "冷いちご")).toEqual(["保冷"]);
    expect(nounsEndingIn("染る", "海の汚", "染ったら")).toEqual(["汚染"]);
    expect(nounsEndingIn("始る", "今年", "始った")).toEqual([]);
    expect(nounsEndingIn("延す", "病のまん", "延し")).toEqual(["まん延", "ん延"]);
    expect(nounsEndingIn("燃え上る", "山", "燃え上って")).toEqual([]);
  });

  it("gives way to a listed verb of the same form", () => {
    const form = (word: string, ...reasons: string[]) => ({ word, reasons });
    const words = (forms: ReturnType<typeof form>[], verbs = ["伝う", "集う"]) =>
      withoutShortRivals(forms, ({ word }) => verbs.includes(word)).map(({ word }) => word);
    expect(words([form("伝う", "past"), form("伝る", "past")])).toEqual(["伝う"]);
    expect(words([form("加う", "past"), form("加る", "past")])).toEqual(["加う", "加る"]);
    expect(words([form("伝う", "past"), form("伝る", "negative")])).toEqual(["伝う", "伝る"]);
  });

  it("gives way to a word that is listed as the page has it", () => {
    const [noun, stem] = [
      { word: "重り", reasons: [] },
      { word: "重る", reasons: ["masu-stem"] },
    ];
    expect(withoutShortRivals([noun, stem], ({ word }) => word === "重り")).toEqual([noun]);
    // 危く is あやうく, and no form of 危い.
    const [adverb, form] = [
      { word: "危く", reasons: [] },
      { word: "危い", reasons: ["adverb"] },
    ];
    expect(withoutShortRivals([adverb, form], () => false)).toEqual([adverb]);
  });

  it("shows no reading of a verb in す inside a noun", () => {
    const entry = (reading: string, shortSpelling?: string) =>
      ({ reading, kanjiPartLen: 1, wordJlpt: 5, shortSpelling }) as FuriganaEntry;
    const words = { 動す: entry("うごか", "動す"), 動: entry("どう") };
    expect(render("体を動す。", words)).toBe("体を[動:うごか]す。");
    expect(render("船が旋動す。", words)).toBe("船が旋[動:どう]す。");
    expect(render("船が<b>旋</b>動す。", words)).toBe("船が<b>旋</b>[動:どう]す。");
    expect(render("動する。", words)).toBe("[動:どう]する。");
    // The kanji in front as an entity, and a line that ends in between.
    expect(render("船が&#x65CB;動す。", words)).toBe("船が&#x65CB;[動:どう]す。");
    expect(render("小さな船<br>動す。", words)).toBe("小さな船<br>[動:うごか]す。");
    expect(render("体を動す<br>こしも", words)).toBe("体を[動:うごか]す<br>こしも");
    expect(render("体を動す<b>こ</b>しも", words)).toBe("体を[動:どう]す<b>こ</b>しも");
  });
});

describe.skipIf(!hasBothDbs)("short spellings with the dictionary", () => {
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
  const tap = async (text: string, at: number) =>
    (await autoLookupWithOffset(text, at, wrap(dict!), wrap(ext!)))[0];
  const furigana = async (text: string) => {
    const surfaces = extractSurfacesFromHtml(`<p>${text}</p>`, allKanji);
    const options = { includeNames: false, includeCounters: false };
    return render(text, await resolveFuriganaBatch(surfaces, wrap(dict!), wrap(ext!), options));
  };

  it.each([
    ["祭が[始った]ばかりだ。", "はじまる", "始:はじま"],
    ["もう授業が[始る]。", "はじまる", "始:はじま"],
    ["友の死を[悲んだ]。", "かなしむ", "悲:かなし"],
    ["月が道を[照して]いる。", "てらす", "照:てら"],
    ["バスが[停った]。", "とまる", "停:とま"],
    ["[冷い]水を飲む。", "つめたい", "冷:つめた"],
    ["ひどく[恐しかった]。", "おそろしい", "恐:おそろ"],
    ["[可笑く]てならない。", "おかしい", "可笑:おかし"],
    ["火が[燃え上った]。", "もえあがる", "燃え上:もえあが"],
    ["そこは[危い]。", "あぶない", "危:あぶな"],
    ["[危く]落ちる所だった。", "あやうく", "危:あやう"],
    // The spelling is another word too.
    ["広場に人が[集る]。", "あつまる", "集:あつま"],
    ["ただ[懐しい]。", "なつかしい", "懐:なつか"],
    ["空が赤く[染った]。", "そまる", "染:そま"],
    ["不幸が[重って]いる。", "かさなる", "重:かさな"],
    ["一歩うしろへ[退った]。", "さがる", "退:さが"],
    ["二歩[退って]見る。", "さがる", "退:さが"],
    ["手を[伸して]取った。", "のばす", "伸:のば"],
    ["月に[照された]道。", "てらす", "照:てら"],
    ["心を[悩されて]いる。", "なやます", "悩:なやま"],
    ["子に話して[聞せた]。", "きかせる", "聞:きか"],
    ["祭は今年[始った]。", "はじまる", "始:はじま"],
    ["会はまだ[始らない]。", "はじまる", "始:はじま"],
    ["もう芝居が[始る]んだ。", "はじまる", "始:はじま"],
    ["人が[集る]んです。", "あつまる", "集:あつま"],
  ])("%s is %s", async (marked, kana, ruby) => {
    const from = marked.indexOf("[");
    const text = marked.replace(/[[\]]/g, "");
    const length = marked.indexOf("]") - from - 1;
    for (const at of [from, from + length - 1]) {
      const answer = await tap(text, at);
      expect(answer.entries[0]?.kana[0].text).toBe(kana);
      expect(answer.matchStart).toBe(from);
    }
    expect(await furigana(text)).toContain(`[${ruby}]`);
  });

  it("keeps the other word of 集る second", async () => {
    const { entries } = await tap("人が集る。", 2);
    expect(entries.map(({ kana }) => kana[0].text)).toEqual(["あつまる", "たかる"]);
  });

  it.each([
    // Listed verbs with the same form.
    ["涙が頬を伝った。", "伝", "つたう", "伝:つた"],
    ["皆が集って話す。", "集", "つどう", "集:つど"],
    ["朝食の準備ってもうできた。", "備", "じゅんび", "準備:じゅんび"],
    ["汚染ったらひどい。", "染", "おせん", "汚染:おせん"],
    ["体重って何だろう。", "重", "たいじゅう", "体重:たいじゅう"],
    ["宗教って何だろう。", "教", "しゅうきょう", "宗教:しゅうきょう"],
    ["抜群って言うけど。", "群", "ばつぐん", "抜群:ばつぐん"],
    ["母親みたいな人。", "親", "ははおや", "母親:ははおや"],
    ["その理由を説明した。", "明", "せつめい", "説明:せつめい"],
    ["記憶が薄れた。", "薄", "うすれる", "薄:うす"],
    ["家中が寝しずまる。", "寝", "ねしずまる", "寝:ね"],
    ["空いっぱいの星。", "空", "そら", "空:そら"],
    ["バス停ってどこ。", "停", "バスてい", "停:てい"],
    ["釣り糸の重りだ。", "重", "おもり", "重:おも"],
    ["珈琲の苦みだ。", "苦", "にがみ", "苦:にが"],
    ["病のまん延した町。", "延", "まんえん", "延:えん"],
    ["古墳群って広い。", "群", "ぐん", "群:ぐん"],
    ["朝令暮改って何。", "改", "ちょうれいぼかい", "朝令暮改:ちょうれいぼかい"],
    ["苦めの珈琲。", "苦", "く", "苦:く"],
    // No form of 重る, 重なる.
    ["かばんが重たすぎる。", "重", "おもたい", "重:おも"],
  ])("leaves %s at %s", async (text, kanji, kana, ruby) => {
    const answer = await tap(text, text.indexOf(kanji));
    expect(answer.entries[0].kana[0].text).toBe(kana);
    expect(await furigana(text)).toContain(`[${ruby}]`);
  });

  it("leaves the noun and its する behind a number", async () => {
    expect(await tap("売上が10％減した。", 6)).toMatchObject({ matchedText: "減した" });
    expect((await tap("売上が10％減した。", 6)).entries[0].kana[0].text).toBe("げん");
  });

  it("does not take a noun with する for the verb", async () => {
    expect(await furigana("船が少し旋動した。")).toContain("[動:どう]");
    expect((await tap("船が少し旋動した。", 5)).entries[0].kana[0].text).toBe("どう");
  });

  it("reads no form that the word does not have", async () => {
    expect(await furigana("病後始て歩く。")).not.toContain("はじま");
    expect(await furigana("この上重ぬるな。")).not.toContain("かさな]");
  });

  it("leaves って behind a noun a word of its own", async () => {
    for (const text of ["ヒンドゥー教って何。", "バス停ってどこ。", "宗教って何。"]) {
      const at = text.indexOf("って");
      expect(await tap(text, at + 1)).toMatchObject({ matchedText: "って", matchStart: at });
    }
  });

  it("takes 重たすぎる for one word, as 高すぎる", async () => {
    expect(await tap("この鞄は重たすぎる。", 7)).toMatchObject({ matchedText: "重たすぎる" });
  });

  it("leaves the kana behind what is no form of it a word of its own", async () => {
    const ending = async (text: string, kana: string) => await tap(text, text.indexOf(kana));
    expect(await ending("同じ仏の教ながら違う。", "ながら")).toMatchObject({
      matchedText: "ながら",
    });
    expect(await ending("そこで始て知る。", "て")).toMatchObject({ matchedText: "て" });
  });

  it("leaves a given name in front of って and a word in kana whole", async () => {
    for (const [text, name, reading] of [
      ["圭助って誰。", "圭助", "けいすけ"],
      ["圭助ったら遅い。", "圭助", "けいすけ"],
      ["美加りんごだよ。", "美加", "みか"],
      ["美加って誰。", "美加", "みか"],
      ["千明すごいね。", "千明", "ちあき"],
      ["千晴すみません。", "千晴", "ちはる"],
      ["和伸すごいな。", "和伸", "かずのぶ"],
      ["和伸せっかく来た。", "和伸", "かずのぶ"],
    ]) {
      const answer = await tap(text, 0);
      expect(answer.matchedText).toBe(name);
      expect(answer.nameMatches?.map(({ kana }) => kana)).toContain(reading);
    }
    const surfaces = extractSurfacesFromHtml("<p>義満すごい。</p>", allKanji);
    const words = await resolveFuriganaBatch(surfaces, wrap(dict!), wrap(ext!));
    const shown = applyFuriganaToHtml(
      "<p>義満すごい。</p>",
      new Map(Object.entries(words)),
      allKanji,
      { ...settings, showNames: true },
    );
    expect(shown).toContain("<rt>よしみつ</rt>");
  });

  it("answers a drag with it", async () => {
    const [top] = await autoSelectionLookup("始った", wrap(dict!), wrap(ext!), { prefix: "祭が" });
    expect(top.entries[0].kana[0].text).toBe("はじまる");
  });

  it("answers a drag over the end of a noun with the noun", async () => {
    const drag = async (prefix: string, text: string, suffix: string) =>
      (await autoSelectionLookup(text, wrap(dict!), wrap(ext!), { prefix, suffix }))[0];
    expect(await drag("理由を説", "明す", "る")).toMatchObject({ matchedText: "説明する" });
    expect(await drag("対照", "群って", "何")).toMatchObject({ matchedText: "対照群" });
    expect(await drag("朝令暮", "改って", "何")).toMatchObject({ matchedText: "朝令暮改" });
    expect(await drag("確", "固た", "る証拠")).toMatchObject({ matchedText: "確固" });
  });

  const marked = async (text: string, word: string, reading: string, tag = "p") => {
    const { entry_id } = dict!
      .prepare(
        `SELECT k.entry_id FROM kanji k JOIN kana r ON r.entry_id = k.entry_id
         WHERE k.text = ? AND r.text = ?`,
      )
      .get(word, reading) as { entry_id: number };
    const { placements } = await matchBookmarksInHtml(wrap(dict!), `<${tag}>${text}</${tag}>`, {
      version: "test",
      hasEntryId: (id) => id === entry_id,
    });
    return placements.flatMap((p) => p.spans.map(([at, length]) => p.run.slice(at, at + length)));
  };

  it.each([
    ["祭が始った。", "始まる", "はじまる", ["始った"]],
    ["月が道を照す。", "照らす", "てらす", ["照す"]],
    ["火が燃え上った。", "燃え上がる", "もえあがる", ["燃え上った"]],
    ["広場に人が集る。", "集まる", "あつまる", ["集る"]],
    ["広場に人が集る。", "集る", "たかる", []],
    ["二歩退って見る。", "退がる", "さがる", ["退って"]],
    ["体重って何だ。", "重なる", "かさなる", []],
    ["皆が集った。", "集う", "つどう", ["集った"]],
    ["皆が集った。", "集まる", "あつまる", []],
    ["船が少し旋動した。", "動かす", "うごかす", []],
    ["体を動した。", "動かす", "うごかす", ["動した"]],
    ["開始って何時。", "始まる", "はじまる", []],
    ["開始って何時。", "開始", "かいし", ["開始"]],
    ["宗教って何だ。", "教わる", "おそわる", []],
    ["バス停ってどこ。", "停まる", "とまる", []],
    ["昨日10％動した。", "動かす", "うごかす", []],
    ["次のA群って何。", "群がる", "むらがる", []],
    ["宗教ったら何。", "宗教", "しゅうきょう", ["宗教"]],
    ["心が満する。", "満たす", "みたす", []],
    ["月が照すごとく。", "照らす", "てらす", ["照す"]],
    ["釣りの重りだ。", "重なる", "かさなる", []],
    ["危く落ちる。", "危ない", "あぶない", []],
    ["危く落ちる。", "危うく", "あやうく", ["危く"]],
    ["病のまん延した町。", "延ばす", "のばす", []],
  ])("in %s marks a saved %s (%s): %j", async (text, word, reading, painted) => {
    expect(await marked(text, word, reading)).toEqual(painted);
  });

  it.each([
    // A kanji as an entity in front, as 旋 itself.
    ["船が&#x65CB;動した。", "動かす", "うごかす", []],
    ["次の&#x30B9;停って何。", "停まる", "とまる", []],
    // The ％ is in front of 動した though its line ends behind it.
    ["昨日10％動した<br>何か", "動かす", "うごかす", []],
    ["10％<br>動した。", "動かす", "うごかす", ["動した"]],
    // The page says which word 集る is.
    ["<ruby>集<rt>たか</rt></ruby>る。", "集る", "たかる", ["集る"]],
    ["<ruby>集<rt>たか</rt></ruby>る。", "集まる", "あつまる", []],
    ["<ruby>集<rt>あつま</rt></ruby>る。", "集まる", "あつまる", ["集る"]],
    ["<ruby>退<rt>しさ</rt></ruby>る。", "退る", "しさる", ["退る"]],
    ["蠅が<ruby>集<rt>たか</rt></ruby>った。", "集る", "たかる", ["集った"]],
    ["人が<ruby>集<rt>あつま</rt></ruby>った。", "集まる", "あつまる", ["集った"]],
    ["人が<ruby>集<rt>つど</rt></ruby>った。", "集まる", "あつまる", []],
    // The reading is that of お上, as the page has it, and says nothing of 上がり.
    [
      'お<ruby data-front="お">上<rt>かみ</rt></ruby>がりなさい。',
      "上がる",
      "あがる",
      ["上がりなさい"],
    ],
    ['お<ruby data-front="お">金<rt>かね</rt></ruby>を', "お金", "おかね", ["お金"]],
    ["売上を&#xFF10;動した。", "動かす", "うごかす", []],
    ["後ろへ退る。", "退る", "しさる", []],
    ["後ろへ退る。", "退がる", "さがる", ["退る"]],
  ])("in %s marks a saved %s (%s): %j", async (text, word, reading, painted) => {
    expect(await marked(text, word, reading)).toEqual(painted);
  });

  it("sees the ％ at the end of a section too", async () => {
    expect(await marked("昨日10％動した", "動かす", "うごかす", "section")).toEqual([]);
  });

  it("has only words of the dictionary, with a spelling that it does not list", () => {
    const listed = (text: string) =>
      dict!.prepare("SELECT 1 FROM kanji WHERE text = ?").get(text) !== undefined;
    const ALSO_ANOTHER_WORD = ["集る", "懐しい", "染る", "重る", "退る", "伸す"];
    const spellings = dict!
      .prepare("SELECT DISTINCT text FROM kanji")
      .pluck()
      .all()
      .flatMap((text) => {
        const short = String(text).replace(/[ぁ-ん]([ぁ-ん]+)$/, "$1");
        return fullSpelling(short) === text ? [short] : [];
      });
    expect(spellings.length).toBe(164);
    expect(spellings.filter(listed).sort()).toEqual(ALSO_ANOTHER_WORD.sort());
  });
});
