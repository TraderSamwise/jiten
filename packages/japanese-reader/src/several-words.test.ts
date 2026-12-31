import Database from "better-sqlite3";
import { afterAll, describe, expect, it } from "vitest";

import { plainTextToHtml } from "@tradersamwise/jiten-reader-core";

import { DICT_DB_PATH, EXT_DB_PATH, hasBothDbs } from "../../../test/dictionary-db";
import {
  applyFuriganaToHtml,
  extractSurfacesFromHtml,
  resolveFuriganaBatch,
  type FuriganaEntry,
} from "./furigana";
import { matchBookmarksInHtml } from "./bookmarks";
import { autoLookupWithOffset, selectionLookup, smartLookupWithOffset } from "./lookup";
import type { LookupResult } from "./types";
import { isSeveralWordsHere, mayBeSeveralWords, withoutWordAndParticle } from "./word-and-particle";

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
const word = ({ matchedText, entries: [top] }: LookupResult) =>
  top ? `${matchedText} ${top.kana[0].text}` : `${matchedText} (a name)`;

/** The words that a tap finds on each character in brackets, once each. */
async function taps(sentence: string, lookup = smartLookupWithOffset, words = wrap(dict!)) {
  const [before, part] = sentence.split(/[[\]]/);
  const text = sentence.replace(/[[\]]/g, "");
  const found = new Set<string>();
  for (let i = 0; i < part.length; i++) {
    const [top] = await lookup(text, before.length + i, words, wrap(ext!));
    found.add(word(top));
  }
  return [...found];
}

async function drag(sentence: string) {
  const [prefix, text, suffix] = sentence.split(/[[\]]/);
  const found: string[] = [];
  await selectionLookup(text, wrap(dict!), (result) => found.push(word(result)), {
    prefix,
    suffix,
    extendedDb: wrap(ext!),
  });
  return found;
}

const EVERY_LEVEL = { n5: true, n4: true, n3: true, n2: true, n1: true, nonJouyou: true };
async function furigana(text: string, html = plainTextToHtml(text)) {
  const kanji = { all: true, chars: new Set<string>() };
  const words = { includeNames: false, includeCounters: false };
  const surfaces = extractSurfacesFromHtml(html, kanji);
  const found = await resolveFuriganaBatch(surfaces, wrap(dict!), wrap(ext!), words);
  const shown = applyFuriganaToHtml(
    html,
    new Map<string, FuriganaEntry>(Object.entries(found)),
    kanji,
    {
      sourceDefault: true,
      showNames: false,
      showCounters: false,
      ruleLevels: {
        matchAnyKanji: EVERY_LEVEL,
        matchWordLevel: EVERY_LEVEL,
        matchIrregularReading: EVERY_LEVEL,
        matchMostlyKunyomi: EVERY_LEVEL,
        matchMostlyOnyomi: EVERY_LEVEL,
        matchMixedOnKun: EVERY_LEVEL,
      },
    },
  );
  // The whole word's, はぎょう, where the page has only ぎょう over 行.
  const rubies = shown.matchAll(/<ruby(?: data-front="(.*?)")?>.*?<rt>(.*?)<\/rt>/g);
  return [...rubies].map(([, front = "", reading]) => front + reading);
}

describe("several words in kana that the dictionary has as one", () => {
  it("goes by the kana alone, and leaves the kanji and the longer phrase", () => {
    const entry = {
      common: true,
      kanji: [{ text: "殊に", common: true }],
      kana: [{ text: "ことに" }],
    };
    expect(withoutWordAndParticle("殊に", [entry], () => [])).toEqual([entry]);
    expect(withoutWordAndParticle("ほうが", [entry], () => [])).toEqual([]);
    expect(mayBeSeveralWords("ことに")).toBe(true);
    for (const text of ["ことにする", "あたま", "のうち", "もっとも"]) {
      expect(mayBeSeveralWords(text)).toBe(false);
    }
  });

  describe.skipIf(!hasBothDbs)("in the dictionary", () => {
    it.each([
      ["日々の生活の[ことに]は触れない。", ["こと こと", "には には"]],
      ["[ここに]犬がいる。", ["ここ ここ", "に に"]],
      ["辞書の[ほうが]正しい。", ["ほう ほう", "が が"]],
      ["[それを]やる。", ["それ それ", "を を"]],
      ["ワーナー[さんと]話した。", ["さん さん", "と と"]],
      ["酒が入った[ところから]知恵は出ない。", ["ところ ところ", "から から"]],
      ["友達の田中[さんが]来た。", ["さん さん", "が が"]],
      ["彼は不安[そうに]笑った。", ["そう そう", "に に"]],
      ["実は[そうで]はない。", ["そう そう", "ではない ではない"]],
      ["黙って見る[のみで]、何もしない。", ["のみ のみ", "で で"]],
      ["[ぼくが]案内する。", ["ぼく ぼく", "が が"]],
      ["[かれの]本だ。", ["かれ かれ", "の の"]],
      ["[きょうは]雨だ。", ["きょう きょう", "は は"]],
      ["木の[もとで]休む。", ["もと もと", "で で"]],
      ["仕事を[するが]、遅い。", ["する する", "が が"]],
      ["[そうは]思わない。", ["そう そう", "は は"]],
      ["次の[かどで]曲がる。", ["かど かど", "で で"]],
      ["子供は切[なげに]泣いた。", ["なげ なげ", "に に"]],
      ["[ぼくが]いるよ。", ["ぼく ぼく", "が が"]],
    ])("a tap in %s", async (sentence, expected) => {
      expect(await taps(sentence)).toEqual(expected);
      expect(await taps(sentence, autoLookupWithOffset)).toEqual(expected);
    });

    it.each([
      ["全力で[ことに]当たる。"],
      ["誰もが[ことに]当たる。"],
      ["彼は[ことに]臨む。"],
      ["全員で[ことに]あたれ。"],
      ["いつも[ことに]ふれて話す。"],
      ["全力で[ことに]取り組む。"],
      ["みんなで[ことに]かかる。"],
      ["いつでも[ことに]備える。"],
      ["全員で[ことに]当たらねばならない。"],
      ["全力で[ことに]当たりたい。"],
      ["みんなで[ことに]のぞまねばならない。"],
    ])("%s has こと and に, though a particle stands before it", async (sentence) => {
      const found = await taps(sentence);
      expect(found).toContain("こと こと");
      expect(found).not.toContain("ことに ことに");
    });

    it.each([
      "中でも[ことに]当時は",
      "今年は[ことに]あたらしい",
      "冬は[ことに]あたりが静かだ",
      "それは[ことに]当たり前だ",
      "これは[ことに]のぞましい",
      "それは[ことに]挑戦的だ",
      "冬は[ことに]備えが大切だ",
    ])("%s is 殊に", async (sentence) => {
      expect(await taps(sentence)).toContain("ことに ことに");
    });

    it.each(["日々の生活の[ことに]ついて", "一通[なのか]な", "[ここの]学生は"])(
      "%s is no name either",
      async (sentence) => {
        const found = await taps(sentence, autoLookupWithOffset);
        expect(found.filter((name) => /^(?:ことに|なのか|ここの) /.test(name))).toEqual([]);
      },
    );

    it("a drag over exactly the kana has the words first and the rare word last", async () => {
      expect(await drag("日々の生活の[ことに]。")).toEqual(["こと こと", "に に", "ことに ことに"]);
      expect(await drag("私には[それを]やる")).toEqual(["それ それ", "を を", "それを それを"]);
      expect(await drag("[きょうは]雨だ。")).toEqual([
        "きょう きょう",
        "は は",
        "きょうは きょうは",
      ]);
      expect(await drag("店の[もとで]。")).toEqual(["もと もと", "で で", "もとで もとで"]);
    });

    it.each([
      ["[ことに]六百円の金だ。"],
      ["いい声だ。[ことに]大学卒業生だ。"],
      ["私は音楽、[ことに]クラシックが好きだ。"],
      ["月夜は[ことに]低い。"],
      ["眉のあとが[ことに]蒼く見える。"],
      ["中でも[ことに]美しい。"],
      ["この花を[ことに]好む。"],
      ["そこで[ことに]気をつける。"],
    ])("%s is 殊に, where a clause begins or a particle stands before it", async (sentence) => {
      // はこ 箱 still takes the は and こ of 月夜はことに.
      expect(await taps(sentence)).toContain("ことに ことに");
      expect(await taps(sentence, autoLookupWithOffset)).toContain("ことに ことに");
      expect((await drag(sentence))[0]).toBe("ことに ことに");
    });

    it.each([
      ["[ぼくがいる]よ。", ["ぼく ぼく", "が が", "いる いる"]],
      ["[ぼくがいっしょに]行く。", ["ぼく ぼく", "が が", "いっしょに いっしょに"]],
      ["[きょうは雨]だ。", ["きょう きょう", "は は", "雨 あめ"]],
      ["不安[そうに見える]。", ["そう そう", "に に", "見える みえる"]],
    ])("a longer drag, %s", async (sentence, expected) => {
      expect(await drag(sentence)).toEqual(expected);
    });

    it.each(["村上[さん]が", "村上[さん]は", "井上[さん]と", "三上[さん]の", "父上[さん]も"])(
      "%s is no 上さん",
      async (sentence) => {
        expect(await taps(`${sentence}来た。`)).toEqual(["さん さん"]);
        expect(await taps(`${sentence}来た。`, autoLookupWithOffset)).toEqual(["さん さん"]);
        const onName = sentence.replace(/上\[さん\]/, "[上]さん");
        expect((await taps(`${onName}来た。`, autoLookupWithOffset))[0]).toMatch(/^.上 /);
      },
    );

    it.each(["お[上さん]が来た。", "隣の[上さん]が来た。", "[上さん]は元気だ。"])(
      "%s has the landlady",
      async (sentence) => {
        const found = await taps(sentence);
        expect(found).toHaveLength(1);
        expect(found[0]).toMatch(/上さん お?かみさん$/);
      },
    );

    it.each([
      ["田中[さんがいる]。", ["さん さん", "が が", "いる いる"]],
      ["山本[さんがいきなり]来た。", ["さん さん", "が が", "いきなり いきなり"]],
      ["鈴木[さんがくれた]。", ["さん さん", "が が", "くれた くれる"]],
      ["僕なら、[そうはしない]。", ["そう そう", "は は", "しない する"]],
      ["うちの[さんがいに]いる。", ["さんがい さんがい", "に に"]],
      ["日本の[さんがくを]歩く。", ["さんがく さんがく", "を を"]],
      ["パンや[さんがいる]。", ["さん さん", "が が", "いる いる"]],
      ["おに[さんがくる]。", ["さん さん", "が が", "くる くる"]],
      ["へやは　[さんがいよ]。", ["さんがい さんがい", "よ よ"]],
      ["田中[さんがつくった]。", ["さん さん", "が が", "つくった つくる"]],
      ["おに[さんがつかまえた]。", ["さん さん", "が が", "つかまえた つかまえる"]],
      ["田中[さんがつぶれた]。", ["さん さん", "が が", "つぶれた つぶれる"]],
      ["ことし[さんがつに]行く。", ["さんがつ さんがつ", "に に"]],
      ["らいねんの[さんがつから]休む。", ["さんがつ さんがつ", "から から"]],
      ["ことし[さんがつくらい]。", ["さんがつ さんがつ", "くらい くらい"]],
      ["ことし[さんがつけっこん]する。", ["さんがつ さんがつ", "けっこんする けっこん"]],
    ])("さんがい and the like in %s", async (sentence, expected) => {
      expect(await drag(sentence)).toEqual(expected);
      expect(await taps(sentence, autoLookupWithOffset)).toEqual(expected);
    });

    it("そう of 幸せそう is no part of 世相", async () => {
      expect(await taps("いつも幸せ[そうに]している。", autoLookupWithOffset)).toEqual([
        "そう そう",
        "に に",
      ]);
    });

    it.each([
      ["家に人が[いるから]帰る。", ["いる いる", "から から"]],
      ["彼女がどこに[いるか]知らない。", ["いる いる", "か か"]],
      ["どこに[いるかを]見た。", ["いる いる", "か か", "を を"]],
      ["だれが[いるかを]見に行く。", ["いる いる", "か か", "を を"]],
      ["誰かここに[いるかな]。", ["いる いる", "かな かな"]],
      ["弟は[いるか]。", ["いる いる", "か か"]],
      ["海に[いるか]がいる。", ["いるか いるか"]],
      ["水族館で[いるかを]見た。", ["いるか いるか", "を を"]],
      ["その[いるかの]名前。", ["いるか いるか", "の の"]],
      ["きのう[いるかを]見た。", ["いるか いるか", "を を"]],
      ["「[いるか]お魚でしょうか」", ["いるか いるか"]],
      ["ぼくも[いるかが]すき。", ["いるか いるか", "が が"]],
      ["「[いるか]」", ["いるか いるか"]],
      ["いつか海で[いるかを]見たい。", ["いるか いるか", "を を"]],
      ["[いるか]さん、こんにちは。", ["いるか いるか"]],
      ["[いるかと]あそぶ。", ["いるか いるか", "と と"]],
      ["そこに[いるか]のごとく。", ["いる いる", "か か"]],
      ["水を飲んで[いるかを]見る。", ["飲んでいる のむ", "か か", "を を"]],
    ])("いるか is the dolphin or the verb in %s", async (sentence, expected) => {
      expect(await drag(sentence)).toEqual(expected);
      expect(await taps(sentence, autoLookupWithOffset)).toEqual(expected);
    });

    it("a drag over いるか of 知っているか has no dolphin", async () => {
      expect(await drag("彼は知って[いるか]。")).toEqual(["知っている しる", "か か"]);
    });

    it.each([
      ["水族館でいるかを見た。", ["いるか"]],
      ["家に人がいるから帰る。", ["いる", "から"]],
      ["彼女がどこにいるか知らない。", ["いる"]],
      ["私を信じているから話す。", ["から"]],
    ])("the marks of saved いる, から and 海豚 in %s", async (text, expected) => {
      const sql = "SELECT entry_id AS id FROM kanji WHERE text IN ('海豚', '居る')";
      const kara = "SELECT entry_id AS id FROM kana WHERE text = 'から'";
      const saved = new Set(
        [sql, kara].flatMap((query) =>
          (dict!.prepare(query).all() as { id: number }[]).map(({ id }) => id),
        ),
      );
      const { placements } = await matchBookmarksInHtml(wrap(dict!), `<p>${text}</p>`, {
        version: "t",
        hasEntryId: (entry) => saved.has(entry),
      });
      const marked = placements.flatMap(({ run, spans }) =>
        spans.map(([at, n]) => run.slice(at, at + n)),
      );
      expect(marked).toEqual(expected);
    });

    it.each(["そんなふう[は]ない。", "わたしのほう[は]すきだ。"])(
      "%s keeps は",
      async (sentence) => {
        expect(await taps(sentence, autoLookupWithOffset)).toEqual(["は は"]);
      },
    );

    it("the marks have さん, が and いる", async () => {
      const id = (kana: string) =>
        (
          dict!.prepare("SELECT entry_id AS id FROM kana WHERE text = ?").all(kana) as {
            id: number;
          }[]
        ).map((row) => row.id);
      const saved = new Set([...id("さん"), ...id("いる"), ...id("さんがい")]);
      const { placements } = await matchBookmarksInHtml(wrap(dict!), "<p>田中さんがいる。</p>", {
        version: "t",
        hasEntryId: (entry) => saved.has(entry),
      });
      const marked = placements.flatMap(({ run, spans }) =>
        spans.map(([at, n]) => run.slice(at, at + n)),
      );
      expect(marked).toEqual(["さん", "いる"]);
    });

    it("ほう is 方, and not 報", async () => {
      const [ho] = await smartLookupWithOffset("辞書のほうが正しい。", 3, wrap(dict!), wrap(ext!));
      expect(ho.entries[0].kanji[0].text).toBe("方");
    });

    it.each(["「[ほう]、そうか。」", "「[ほう]」", "……[ほう]！"])(
      "%s is the cry",
      async (sentence) => {
        const [before] = sentence.split("[");
        const text = sentence.replace(/[[\]]/g, "");
        const [ho] = await smartLookupWithOffset(text, before.length, wrap(dict!), wrap(ext!));
        expect([ho.matchedText, ho.entries[0].kanji.length]).toEqual(["ほう", 0]);
        const words: LookupResult[] = [];
        const [prefix, part, suffix] = sentence.split(/[[\]]/);
        await selectionLookup(part, wrap(dict!), (word) => words.push(word), { prefix, suffix });
        expect(words[0].entries[0].id).toBe(ho.entries[0].id);
      },
    );

    it.each(["食欲の[ほう]。", "ゆきの [ほう] が すき", "わたしの [ほう]。", "方（[ほう]）"])(
      "%s is 方",
      async (sentence) => {
        const at = sentence.indexOf("[");
        const text = sentence.replace(/[[\]]/g, "");
        const [ho] = await smartLookupWithOffset(text, at, wrap(dict!), wrap(ext!));
        expect(ho.entries[0].kanji[0]?.text).toBe("方");
      },
    );

    it.each([
      ["[ところが]、実際は違う。", "ところが ところが"],
      ["留学するんだが、[ところが]実際はそうはいかない。", "ところが ところが"],
      ["「[ところで]お前は誰だ。」", "ところで ところで"],
      ["――[すると]、雨が降りだした。", "すると すると"],
      ["[それに]、お金もない。", "それに それに"],
      ["[それに]昨夜は寒かった。", "それに それに"],
      ["[それに]もし雨が降れば。", "それに それに"],
      ["[それに]かわいい。", "それに それに"],
      ["安いし、[それに]おいしい。", "それに それに"],
      ["[そこで]もう一度考えた。", "そこで そこで"],
      ["[そこで]もっと安い店を探した。", "そこで そこで"],
      ["しかし[時に]失敗する。", "時に ときに"],
      ["嫌だよ。……[それに]お前は若い。", "それに それに"],
      ["[そこで]彼は考えた。", "そこで そこで"],
      ["犯罪は[時に]起こる。", "時に ときに"],
      ["[時に]、腹帯は紅であった。", "時に ときに"],
    ])("%s has the one word", async (sentence, expected) => {
      expect(await taps(sentence)).toEqual([expected]);
      expect((await drag(sentence))[0]).toBe(expected);
    });

    it.each([
      ["彼は似た[ところが]ある。", ["ところ ところ", "が が"]],
      ["帰宅した[ところで]ある。", ["ところ ところ"]],
      ["会議を[すると]疲れる。", ["する する", "と と"]],
      ["[それに]決めましょう。", ["それ それ", "に に"]],
      ["すぐ[それに]さわる。", ["それ それ", "に に"]],
      ["馬を見つけ、[それに]乗って逃げた。", ["それ それ", "に に"]],
      ["[それに]つづいて彼も来た。", ["それ それ", "に に"]],
      ["[それに]関する費用だ。", ["それ それ", "に に"]],
      ["家を壊し、[それに]火をつけた。", ["それ それ", "に に"]],
      ["家を建て、[そこで]暮らした。", ["そこ そこ", "で で"]],
      ["彼は[そこで]待った。", ["そこ そこ", "で で"]],
      ["[そこで]の仕事だ。", ["そこ そこ"]],
      ["その[時に]会った。", ["に に"]],
      ["十[時に]会う。", ["に に"]],
      ["本を読む[ときに]使う。", ["とき とき", "に に"]],
    ])("%s has the words", async (sentence, expected) => {
      const found = await taps(sentence);
      expect(found).toEqual(expect.arrayContaining(expected));
      const part = sentence.split(/[[\]]/)[1];
      expect(found.filter((word) => word.startsWith(`${part} `))).toEqual([]);
    });

    it.each(["[また]それに乗った。", "[もう]そこで待った。", "[また]ときに笑う。"])(
      "%s begins with the short word, as それに and the like go on from it",
      async (sentence) => {
        const word = sentence.slice(1, 3);
        expect(await taps(sentence)).toEqual([`${word} ${word}`]);
      },
    );

    it("a name is not cut out of それに", async () => {
      const found = await autoLookupWithOffset(
        "こどものはなこが来た。",
        5,
        wrap(dict!),
        wrap(ext!),
      );
      expect(found[0].matchedText).toBe("はなこ");
      expect(await taps("女は[それに]いちいち酌をした。", autoLookupWithOffset)).toEqual([
        "それ それ",
        "に に",
      ]);
    });

    it("the word in kanji and the phrase stay", async () => {
      expect(await taps("[殊に]美しい。")).toEqual(["殊に ことに"]);
      expect(await taps("行く[ことにする]。")).toEqual(["ことにする ことにする"]);
    });
  });
});

describe("phrases that only seem to stand there (JTN-290)", () => {
  const isSeveral = (marked: string) => {
    const [before, word, after] = marked.split(/[[\]]/);
    return isSeveralWordsHere(word, before, after);
  };
  it.each([
    "昼は[何を]食べよう。",
    "[何と]言いますか。",
    "この字は[何と]読むの。",
    "ずっと[について]くれた。",
    "雨が降る[ときには]寝る。",
    "海に行く[時には]帽子をかぶる。",
    "いざって[時には]頼りになる。",
    "ここぞって[時には]頼りになる。",
    "今日は休むって[時には]連絡してね。",
    "知らなかったって[ことに]気づいた。",
    "当たり前だって[ことに]気づいた。",
    "出かけようって[時に]雨が降ってきた。",
    "これ[なんです]か。",
    "席[について]くれ。",
    "疲れた[からだ]と思う。",
    "７[時には]帰る。",
    "[本の]値段は高い。",
    "寝ている[ところを]見た。",
    "時間がない[からだ]。",
    "電話は母[からだ]った。",
    "[その実]験は失敗だ。",
    "お金[をもって]いる。",
    "シャツ[について]いる。",
    "静かな[所が]いい。",
    "どれでも[いいから]選べ。",
    "結婚した[ということは]本当だ。",
  ])("%s is several words", (marked) => expect(isSeveral(marked)).toBe(true));

  it.each([
    "「[何を]！」",
    "「[何を]、生意気な」",
    "[何と]美しい。",
    "[時には]失敗する。",
    "彼は[時には]笑う。",
    "彼女[時には]怒る。",
    "[本の]少し待って。",
    "[何と]いっても彼が一番だ。",
    "私の父も[なんです]。",
    "遠い[ところを]ありがとう。",
    "お忙しい[ところを]すみません。",
    "弱い[からだ]を鍛える。",
    "[その実]、彼は弱い。",
    "書面[をもって]知らせる。",
    "それ[について]話す。",
    "[所が]、雨が降った。",
    "だから[時には]休もう。",
    "まじめな人だけど[時には]冗談も言う。",
    "誰だって[時には]泣きたくなる。",
    "厳しく[時には]優しく教える。",
    "明るく[時には]厳しい先生だ。",
    "泣いて笑って[時には]喧嘩もした。",
    "笑ったり[時には]泣いたりした。",
    "とにかく[いいから]座って。",
    "雨の[ところを]ご苦労さまです。",
    "寒い[ところを]待たせてごめんね。",
    "[何と]答えが全部同じだった。",
    "わらって[時には]おこる。",
    "[何と]書類が多いことか。",
    "この件[について]くれぐれも口外しないで。",
    "安全性[について]いたずらに不安をあおる。",
    "この件[について]きちんと話す。",
    "母はとてもおしゃれ[なんです]。",
    "欲しいのはこれ[なんです]。",
    "寒い[ところを]わざわざありがとう。",
    "忙しい[ところを]悪いね。",
    "暑い[ところを]お越しくださり感謝します。",
    "[何と]いい天気だろう。",
    "[何と]申し込みが千件も来た。",
    "[何と]言葉を失うほどだ。",
    "計画[について]来期の予算を決める。",
    "費用[について]いくらか補助が出る。",
    "本日[をもって]来店ポイントを終了します。",
    "[その実]中身は空っぽだ。",
    "弱い[からだ]と心を鍛える。",
    "疲れている[からだ]を休める。",
  ])("%s is one", (marked) => expect(isSeveral(marked)).toBe(false));

  describe.skipIf(!hasBothDbs)("in the dictionary", () => {
    it.each([
      ["これは[何]ですか。", "何 なに"],
      ["箱の中身は[何]でしょうか。", "何 なに"],
      ["若い人[に]もっとください。", "に に"],
      ["泣く[ま]いとした。", "まい まい"],
      ["誰にも見られ[ま]いとして隠れた。", "まい まい"],
      ["信じ[ま]いとして黙った。", "まい まい"],
      ["これは[と]ても大きい。", "とても とても"],
      ["一週間[しか]もたない。", "しか しか"],
      ["買い物をし[に]行く。", "に に"],
      ["この本は理解[し]にくい。", "しにくい しにくい"],
      ["留守[だ]し、寝る。", "だ だ"],
      ["[木]の下で寝る。", "木 き"],
      ["車[の]なかで寝る。", "の の"],
      ["[何]と言いますか。", "何 なに"],
      ["シャツ[に]ついている。", "に に"],
      ["疲れている[か]らだ。", "から から"],
      ["道に迷っている[か]に見えた。", "か か"],
      ["敵もそう思っている[か]も知れん。", "か か"],
      ["ここにいる[か]らいい。", "から から"],
    ])("%s is %s", async (sentence, expected) => {
      for (const lookup of [smartLookupWithOffset, autoLookupWithOffset])
        expect(await taps(sentence, lookup)).toEqual([expected]);
    });

    it.each([
      ["[何で]そんなことを言うの。", "何で なんで"],
      ["[時には]失敗する。", "時には ときには"],
      ["それ[について]話す。", "について について"],
      ["何かの役[にも]立つ。", "にも にも"],
      ["[なんで]しょうゆをかけるの。", "なんで なんで"],
      ["[それで]しょうがなく帰った。", "それで それで"],
      ["[まいとし]たくさんの人が来る。", "まいとし まいとし"],
      ["おばあさんに[まいとし]てがみを送る。", "まいとし まいとし"],
      ["疲れている[かもしれない]。", "かもしれない かもしれない"],
      ["池にいる[かえる]を見た。", "かえる かえる"],
      ["港にいる[かもめ]を撮った。", "かもめ カモメ"],
      ["屋根にいる[からす]がうるさい。", "からす カラス"],
      ["岩の下にいる[かに]をつかまえた。", "かに かに"],
      ["売っている[からい]カレーを食べた。", "からい からい"],
      ["煮干[だし]、みそ、豆腐を用意する。", "だし だし"],
      ["和風[だし]、しょうゆを混ぜる。", "だし だし"],
    ])("%s stays %s", async (sentence, expected) => {
      expect(await taps(sentence)).toEqual([expected]);
    });

    it("has き over 木 in 木の下, and not このした", async () => {
      expect(await furigana("木の下で寝る。")).toEqual(["き", "した", "ね"]);
    });
  });
});

describe.skipIf(!hasBothDbs)("もの behind a count is も and の (JTN-296)", () => {
  it.each([
    "５０人[も]の乗客が死んだ。",
    "何十[も]の家が焼けた。",
    "４０％[も]の生徒が進学する。",
    "２億１６００万丁[も]の鉄砲がある。",
    "１．５Ｋｍ[も]の長さになる。",
    "何百万ドル[も]の損失だ。",
    "１ヶ月以上[も]の間、病気だった。",
    "２００本[も]の木がある。",
    "三つ[も]の疑問がある。",
    "何百年[も]のあいだ続いた。",
    "数千[も]のアメリカ人が来た。",
    "十二か国[も]の代表が集まった。",
    "三時間半[も]の長い会議だった。",
  ])("%s", async (sentence) => {
    for (const lookup of [smartLookupWithOffset, autoLookupWithOffset])
      expect(await taps(sentence, lookup)).toEqual(["も も"]);
  });

  it.each([
    ["彼の車は２年[もの]だ。", "もの もの"],
    ["これは何年[もの]？", "もの もの"],
    ["この歌劇は５幕[もの]です。", "もの もの"],
    ["百円[もの]を買う。", "もの もの"],
    ["二十年[もの]のウイスキーを開けた。", "もの もの"],
    ["あの二人[ものの]五分で仲直りした。", "ものの ものの"],
    ["子ども二人[ものの]数分で平らげた。", "ものの ものの"],
    ["荷物を二人[ものの]半時間で片づけた。", "ものの ものの"],
    ["読んだ[ものの]わからない。", "ものの ものの"],
    ["誰一人[もの]は言わない。", "もの もの"],
    ["正体は[何もの]一人知らない。", "何もの なにもの"],
    ["大切な[もの]一つを選ぶ。", "もの もの"],
  ])("%s stays %s", async (sentence, expected) => {
    expect(await taps(sentence)).toEqual([expected]);
  });
});

describe("今日は is きょう and は, and only as a clause of its own the greeting", () => {
  it.each([
    ["。", false],
    ["」と", false],
    ["……", false],
    ["", false],
    ["、", true],
    ["雨だ", true],
    [" 雨だ", true],
    ["　雨だ", true],
    [" ", false],
    ["　\n雨だ", false],
    ["\nと彼は言った", false],
    ["\r\nと彼は言った", false],
    ["）と", false],
    ["】", false],
  ])("before %j", (after, isNone) => {
    expect(isSeveralWordsHere("今日は", "", after)).toBe(isNone);
    expect(isSeveralWordsHere("今晩は", "", after)).toBe(isNone);
    expect(isSeveralWordsHere("明日は", "", after)).toBe(false);
  });

  describe.skipIf(!hasBothDbs)("in the dictionary", () => {
    it.each([
      ["今日は雨だ。", ["きょう", "あめ"]],
      ["今日は、雨だ。", ["きょう", "あめ"]],
      ["「今日は。」", ["こんにち"]],
      ["「今日は」", ["こんにち"]],
      ["今日は", ["こんにち"]],
      ["今日はする。", ["きょう"]],
      ["今日は行かない。", ["きょう", "い"]],
    ])("the furigana of %s", async (text, expected) => {
      expect(await furigana(text)).toEqual(expected);
    });

    it.each([
      ["<p>今日は</p><p>と言う</p>", "こんにち"],
      ["<p>今日は<br>と言う</p>", "こんにち"],
      ["<h4>今日は</h4>と言う", "こんにち"],
      ["<ul><li>今日は</li><li>と言う</li></ul>", "こんにち"],
      ["<p>（今日は）と言う</p>", "こんにち"],
      ["<p>今日は </p><p>と言う</p>", "こんにち"],
      ["<p>今日は　</p>", "こんにち"],
      ["<p>今日は 雨だ</p>", "きょう"],
      ['<p>今日は "特別"な日だ</p>', "きょう"],
      ["<p>今日は<b>雨</b>だ</p>", "きょう"],
      ["<p><b>これ</b>は行全体</p>", "ぎょう"],
      ["<h4>これ</h4><p>は行全体</p>", "はぎょう"],
      ["<dl><dt>これ</dt><dd>は行全体</dd></dl>", "はぎょう"],
      ["<p>今日は<ruby>雨<rt>あめ</rt></ruby>だ</p>", "きょう"],
    ])("the furigana in %s", async (html, expected) => {
      expect((await furigana("", html))[0]).toBe(expected);
    });

    it.each([
      ["[今日は]雨だ。", ["今日 きょう", "は は"]],
      ["[今日はしない]。", ["今日 きょう", "は は", "しない する"]],
      ["「[今日は]。」", ["今日は こんにちは"]],
      ["「[今晩は]」", ["今晩は こんばんは"]],
      ["[今晩は]早く寝る。", ["今晩 こんばん", "は は"]],
      ["[今日は]\nと彼は言った。", ["今日は こんにちは"]],
      ["（[今日は]）", ["今日は こんにちは"]],
    ])("a tap in %s", async (sentence, expected) => {
      expect(await taps(sentence)).toEqual(expected);
      expect(await taps(sentence, autoLookupWithOffset)).toEqual(expected);
    });

    it.each([
      ["[今日は]雨だ。", ["今日 きょう", "は は", "今日は こんにちは"]],
      ["[今日は雨]だ。", ["今日 きょう", "は は", "雨 あめ"]],
      ["[今日はする]。", ["今日 きょう", "は は", "する する"]],
      ["[今日]は雨だ。", ["今日 きょう"]],
      ["「[今日は]。」", ["今日は こんにちは"]],
      ["[今日は]\nと彼は言った。", ["今日は こんにちは"]],
      ["（[今日は]）", ["今日は こんにちは"]],
      ["[今日は\n]と彼は言った。", ["今日は こんにちは"]],
      ["音楽[\nことに]クラシック", ["ことに ことに"]],
      ["姿[ 勢]がいい", ["姿勢 しせい"]],
    ])("a drag over %s", async (sentence, expected) => {
      expect(await drag(sentence)).toEqual(expected);
    });
  });
});

describe("また聞き is a noun only before what stands behind one", () => {
  it("knows the noun by what stands behind it, and else it is the verb", () => {
    const isVerb = (behind: string) => isSeveralWordsHere("また聞き", "", behind);
    const noun = "を の は が で だ する すれば した しない なので なんです 禁止 厳禁 。 」";
    expect([...noun.split(" "), ""].filter(isVerb)).toEqual([]);
    const verb = "たい ます 返す に行く だした なさい ながら 、";
    expect(verb.split(" ").filter((behind) => !isVerb(behind))).toEqual([]);
  });

  it("leaves 又聞き, which is written so for the noun", () => {
    expect(isSeveralWordsHere("又聞き", "", "返した")).toBe(false);
  });

  describe.skipIf(!hasBothDbs)("in the dictionary", () => {
    it.each([
      ["[また]聞き返した。", "また また", "聞き返した ききかえす", ["ききかえ"]],
      ["[また]聞きたい。", "また また", "聞きたい きく", ["き"]],
      ["[また]貸してください。", "また また", "貸して かす", ["か"]],
      ["[また]借りる。", "また また", "借りる かりる", ["か"]],
      ["[また]聞きに行く。", "また また", "聞き きく", ["き", "い"]],
      ["[また]上がる。", "また また", "上がる あがる", ["あ"]],
      ["[また]木の上に。", "また また", "木 き", ["き", "うえ"]],
      ["[また]聞きだした。", "また また", "聞きだした ききだす", ["き"]],
      ["[また聞き]の話。", "また聞き またぎき", "また聞き またぎき", ["またぎ", "はなし"]],
      ["[また貸し]は禁止。", "また貸し またがし", "また貸し またがし", ["またが", "きんし"]],
      ["[また聞き]した。", "また聞きした またぎき", "また聞きした またぎき", ["またぎ"]],
      ["[又聞き]の話。", "又聞き またぎき", "又聞き またぎき", ["またぎ", "はなし"]],
      ["[又聞き]した。", "又聞きした またぎき", "又聞きした またぎき", ["またぎ"]],
    ])("%s", async (sentence, onMata, onKanji, readings) => {
      const text = sentence.replace(/[[\]]/g, "");
      const at = text.search(/[一-鿿]/);
      expect(await taps(sentence, autoLookupWithOffset)).toEqual([onMata]);
      expect(await taps(sentence)).toEqual([onMata]);
      const onIt = `${text.slice(0, at)}[${text[at]}]${text.slice(at + 1)}`;
      expect(await taps(onIt, autoLookupWithOffset)).toEqual([onKanji]);
      expect(await furigana(text)).toEqual(readings);
    });

    it.each([
      ["また聞きたい。", "聞く", ["聞きたい"]],
      ["また聞きたい。", "また聞き", []],
      ["また貸してくれ。", "貸す", ["貸して"]],
      // The mark does not see the comma, behind which the furigana and the tap have 聞く.
      ["また聞き、話した。", "聞く", []],
      ["また聞きの話。", "また聞き", ["また聞き"]],
      ["また聞きの話。", "聞く", []],
    ])("in %s marks a saved %s: %j", async (text, saved, marked) => {
      const ids = dict!.prepare("SELECT entry_id FROM kanji WHERE text = ?").pluck().all(saved);
      const { placements } = await matchBookmarksInHtml(wrap(dict!), `<p>${text}</p>`, {
        version: "1",
        hasEntryId: (id) => ids.includes(id),
      });
      const spans = placements.flatMap(({ run, spans }) =>
        spans.map(([start, length]) => run.slice(start, start + length)),
      );
      expect(spans).toEqual(marked);
    });
  });
});

describe.skipIf(!hasBothDbs)(
  "は行 is a row of the kana table only before a particle or a mark",
  () => {
    it.each([
      ["私は行かない。", ["わたし", "い"]],
      ["買い物には行けない。", ["かいもの", "い"]],
      ["どっか行きたい。", ["い"]],
      ["とった行動は正しい。", ["こうどう", "ただ"]],
      ["は行の音", ["はぎょう", "おと"]],
      ["か行、さ行", ["かぎょう", "さぎょう"]],
      ["五段のら行", ["ごだん", "らぎょう"]],
      ["か行変格活用", ["かぎょう", "へんかくかつよう"]],
      ["ら行五段活用", ["らぎょう", "ごだんかつよう"]],
      ["あ行からわ行まで", ["あぎょう", "わぎょう"]],
      ["これはか行だ。", ["かぎょう"]],
      ["か行以外の音", ["かぎょう", "いがい", "おと"]],
      ["か行全体", ["かぎょう", "ぜんたい"]],
      ["は行全体", ["はぎょう", "ぜんたい"]],
      ["設定は行全体に", ["せってい", "ぎょう", "ぜんたい"]],
      ["まとめた行以外", ["ぎょう", "いがい"]],
      ["私は行音痴だ", ["わたし", "ぎょう", "おんち"]],
      ["「置換」は行全体に", ["ちかん", "ぎょう", "ぜんたい"]],
      ["か行、は行全体", ["かぎょう", "はぎょう", "ぜんたい"]],
      ["使った行燈", ["つか", "あんどん"]],
      ["こうした行って参る。", ["い", "まい"]],
    ])("%s", async (text, expected) => {
      expect(await furigana(text)).toEqual(expected);
    });
  },
);

describe.skipIf(!hasBothDbs)(
  "no word reaches from the side into ところ, おかげ, という or いいから",
  () => {
    it.each([
      ["あぶない[とこ]ろを助けてもらった。", "ところ ところ"],
      ["準備をしていない[とこ]ろを襲われた。", "ところ ところ"],
      ["おもしろい[とこ]ろが好きだ。", "ところ ところ"],
      ["静か[な]ところに住む。", "な だ"],
      ["みんなの[おかげ]です。", "おかげ おかげ"],
      ["みんなのおかげ[です]。", "です です"],
      ["あなたの[おかげ]だ。", "おかげ おかげ"],
      ["再会できた[という]ことは、嬉しい。", "という という"],
      ["これは[なん]ですか。", "なん なん"],
      ["これは[なん]でしょう。", "なん なん"],
      ["どうすれば[いい]の。", "いい いい"],
      ["連絡してくれればいい[から]。", "から から"],
      ["時間がある[とき]には読む。", "とき とき"],
      ["村のなか[まで]見た。", "まで まで"],
      ["続ければいいだけだ[し]。", "し し"],
      ["わいだんするくらい[だ]し。", "だ だ"],
      ["ジャケット[に]ついている。", "に に"],
      ["クラスのもの[に]ついていけない。", "に に"],
      ["もう追いつかない[か]もしれぬ。", "か か"],
      ["もう来ない[かもしれない]。", "かもしれない かもしれない"],
      ["もう[それ]で十分だ。", "それ それ"],
      ["[それで]すっかり忘れていた。", "それで それで"],
      ["[おととい]うちに来た。", "おととい おととい"],
      ["[ふとい]うどんが好きだ。", "ふとい ふとい"],
      ["とうふ[という]食べ物だ。", "という という"],
      ["[てくだ]さえ通じない。", "てくだ てくだ"],
      ["ここに[きて]ください。", "きて くる"],
      ["ここに[きて]くださりありがとう。", "きて くる"],
      ["そふ[という]人だ。", "という という"],
      ["母が[ある]ときこう言った。", "あるとき あるとき"],
      ["おか[げん]はいかがですか。", "かげん かげん"],
      ["痛みも[う]そのように消えた。", "うそのよう うそのよう"],
      ["とにかく[それ]は嫌だ。", "それ それ"],
      ["今頃はもう[ここ]にいるはずだ。", "ここ ここ"],
      ["これは誰の[おかげ]なのですか。", "おかげ おかげ"],
      ["家を出た[とき]には、雨だった。", "とき とき"],
      ["クリスマスまでもう[すぐ]です。", "もうすぐ もうすぐ"],
      ["えっ、[なん]ですって。", "なん なん"],
      ["[あるとき]、旅人が来た。", "あるとき あるとき"],
      ["[いとこ]が来た。", "いとこ いとこ"],
      ["その[いとこ]を見た。", "いとこ いとこ"],
      ["[ひところ]より寒い。", "ひところ ひところ"],
      ["早く[しね]！", "しね しぬ"],
    ])("%s is %s", async (sentence, expected) => {
      for (const lookup of [smartLookupWithOffset, autoLookupWithOffset])
        expect(await taps(sentence, lookup)).toEqual([expected]);
    });

    /** The small dictionary, which a new user starts with, has おかげで and not おかげ. */
    it("おかげです is おかげで also without the word おかげ", async () => {
      const whole = wrap(dict!);
      const without = (params: unknown[] = []) =>
        params.map((one) => (one === "おかげ" ? "" : one));
      const small: typeof whole = {
        getAllAsync: (sql, params) => whole.getAllAsync(sql, without(params)),
        getFirstAsync: (sql, params) => whole.getFirstAsync(sql, without(params)),
      };
      for (const lookup of [smartLookupWithOffset, autoLookupWithOffset])
        for (const sentence of ["みんなの[おかげで]す。", "あなたの[おかげで]した。"])
          expect((await taps(sentence, lookup, small))[0]).toMatch(/^おかげで/);
    });

    it.each([
      ["もう仕事[だしね]。", ["だ だ", "し し", "ね ね"]],
      ["友達[だしね]！", ["だ だ", "し し", "ね ね"]],
      ["今日は忙しい[しね]。", ["し し", "ね ね"]],
    ])("%s has no しね", async (sentence, expected) => {
      expect(await taps(sentence)).toEqual(expected);
    });
  },
);
