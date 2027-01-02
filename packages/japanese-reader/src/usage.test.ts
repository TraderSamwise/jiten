import Database from "better-sqlite3";
import { afterAll, describe, expect, it } from "vitest";

import { DICT_DB_PATH, EXT_DB_PATH, hasBothDbs } from "../../../test/dictionary-db";
import { resolveFuriganaBatch } from "./furigana";
import { autoLookupWithOffset, selectionLookup, smartLookupWithOffset } from "./lookup";
import type { LookupResult } from "./types";
import {
  commonerFirst,
  compareUsage,
  kanaFit,
  nounReadingUsage,
  sortByScoreAndUse,
  usageOf,
  usageOfForm,
  withoutImpossibleForms,
} from "./usage";

interface Shape {
  jlpt?: number;
  /** Spellings, the common ones with a star: "行く*". */
  kanji?: string[];
  tags?: string[];
  uk?: number;
  senses?: number;
}
const entry = ({ jlpt, kanji = [], tags = ["v5r"], uk, senses = 1 }: Shape) => ({
  common: true,
  jlptLevel: jlpt ?? null,
  kanji: kanji.map((text) => ({ text: text.replace("*", ""), common: text.endsWith("*") })),
  senses: Array.from({ length: senses }, (_, i) => ({
    partOfSpeech: tags,
    misc: i === uk ? "uk" : null,
  })),
});
const commoner = (a: Shape, b: Shape, word: string) =>
  compareUsage(usageOf(entry(a), word)!, usageOf(entry(b), word)!) > 0;

describe("the words that can have the form on the page", () => {
  const word = (
    name: string,
    takesEnding: boolean,
    { inflects = false, steps = 1, guessed = false } = {},
  ) => ({ name, takesEnding, inflects, steps, guessed });
  const left = (...words: ReturnType<typeof word>[]) =>
    withoutImpossibleForms(words, (one) => one).map(({ name }) => name);

  it("leaves out one that inflects otherwise, however near it is", () => {
    const masaru = word("勝る", false, { inflects: true });
    expect(left(masaru, word("勝つ", true, { steps: 2 }))).toEqual(["勝つ"]);
  });

  it("leaves out a noun only for a word that is as near", () => {
    const talk = word("話", false, { steps: 2 });
    expect(left(talk, word("話す", true, { steps: 2 }))).toEqual(["話す"]);
    const friendly = word("仲良く", false, { steps: 2 });
    const both = left(friendly, word("仲良い", true, { steps: 3 }));
    expect(both).toEqual(["仲良く", "仲良い"]);
  });

  it("keeps what it has where no word takes the ending, or only a guess", () => {
    const baseball = word("野球", false, { steps: 2 });
    expect(left(baseball, word("勝る", false, { inflects: true }))).toHaveLength(2);
    expect(left(baseball, word("野球す", true, { guessed: true }))).toHaveLength(2);
  });
});

describe("which of two words a page more likely means", () => {
  it("tells how much a word belongs in kana", () => {
    expect(kanaFit(entry({}))).toBe(2);
    expect(kanaFit(entry({ kanji: ["居る"], uk: 0 }))).toBe(2);
    expect(kanaFit(entry({ kanji: ["要る*"], uk: 0 }))).toBe(1);
    expect(kanaFit(entry({ kanji: ["来る*"], uk: 1, senses: 3 }))).toBe(1);
    expect(kanaFit(entry({ kanji: ["会う*"] }))).toBe(0);
  });

  it("asks the spelling first, then the level, then the number of senses", () => {
    const tsuku = { jlpt: 4, kanji: ["着く*"] };
    const haku = { jlpt: 5, kanji: ["履く*", "着く"], senses: 9 };
    expect(commoner(tsuku, haku, "着く")).toBe(true);
    expect(
      commoner(
        { jlpt: 5, kanji: ["有る*"], uk: 0 },
        { jlpt: 5, senses: 9, kanji: ["会う*"] },
        "ある",
      ),
    ).toBe(true);
    expect(
      commoner(
        { jlpt: 5, kanji: ["分かる*"] },
        { jlpt: 2, kanji: ["分かる*"], senses: 9 },
        "分かる",
      ),
    ).toBe(true);
    expect(
      commoner({ jlpt: 5, kanji: ["入る*"], senses: 8 }, { jlpt: 5, kanji: ["入る*"] }, "入る"),
    ).toBe(true);
  });

  it("counts levels by twos, and asks for the headword before them", () => {
    const soreru = { jlpt: 2, kanji: ["逸れる*"], uk: 0, senses: 2 };
    const hagureru = { ...soreru, jlpt: 3 };
    expect(commoner(hagureru, soreru, "逸れる")).toBe(false);
    expect(commoner(soreru, hagureru, "逸れる")).toBe(false);
    const kaeru = { jlpt: 2, kanji: ["返る*", "反る*"], senses: 3 };
    expect(commoner({ jlpt: 2, kanji: ["反る*"], senses: 2 }, kaeru, "反る")).toBe(true);
  });

  it("counts the whole level, and no headword, between two dictionary forms", () => {
    const against = (a: Shape, aWord: string, b: Shape, bWord: string) =>
      compareUsage(usageOfForm(entry(a), aWord)!, usageOfForm(entry(b), bWord)!) > 0;
    const oou = { jlpt: 3, kanji: ["覆う*"] };
    expect(against(oou, "覆う", { jlpt: 2, kanji: ["覆る*"], senses: 2 }, "覆る")).toBe(true);
    const oriru = { jlpt: 5, kanji: ["降りる*", "下りる*"], senses: 6 };
    expect(against(oriru, "下りる", { jlpt: 2, kanji: ["下る*"], senses: 8 }, "下る")).toBe(true);
  });

  it("puts a verb before nouns in kana only where all of them are harder", () => {
    const yoi = { id: "良い", ...entry({ jlpt: 5, tags: ["adj-i"], kanji: ["良い*"] }) };
    const yoiNoun = { id: "宵", ...entry({ jlpt: 1, tags: ["n"], kanji: ["宵*"] }) };
    const haru = { id: "張る", ...entry({ jlpt: 5, kanji: ["張る*"], senses: 9 }) };
    const spring = { id: "春", ...entry({ jlpt: 5, tags: ["n"], kanji: ["春*"] }) };
    const order = (entries: (typeof yoi)[], word: string) =>
      sortByScoreAndUse(entries, word, () => 0).map(({ id }) => id);
    expect(order([yoiNoun, yoi], "よい")).toEqual(["良い", "宵"]);
    expect(order([spring, haru], "はる")).toEqual(["春", "張る"]);
    expect(order([yoiNoun, spring, yoi], "よい")).toEqual(["春", "宵", "良い"]);
  });

  it("goes by the frequency of verbs in kana, and by their level in kanji", () => {
    const [hard, easy] = [
      { ...entry({ jlpt: 5, kanji: ["切る*"] }), frequency: 300 },
      { ...entry({ jlpt: 4, kanji: ["着る*"] }), frequency: 400 },
    ];
    const isCommoner = (word: string) =>
      compareUsage(usageOf(easy, word)!, usageOf(hard, word)!) > 0;
    expect(isCommoner("きる")).toBe(true);
    expect(isCommoner("切る")).toBe(false);
    expect(usageOfForm(easy, "きる")![2]).toBe(4);
    expect(usageOfForm(easy, "着る")![2]).toBe(4);
    expect(usageOfForm(hard, "きる")![2]).toBe(3);
    expect(usageOfForm(hard, "切る")![2]).toBe(5);
  });

  it("keeps a noun in kanji where it is, and takes 居る for a usual spelling", () => {
    expect(usageOf(entry({ jlpt: 5, tags: ["n"], kanji: ["向う"] }), "向う")).toBeNull();
    const iru = { jlpt: 5, kanji: ["居る"], uk: 0 };
    expect(commoner(iru, { jlpt: 3, kanji: ["居る*"], uk: 0 }, "居る")).toBe(true);
  });

  it("orders the readings of a noun in kanji, one kind of evidence before the next", () => {
    const likelier = (word: string, a: Shape, b: Shape) =>
      compareUsage(
        nounReadingUsage(entry({ tags: ["n"], ...a }), word)!,
        nounReadingUsage(entry({ tags: ["n"], ...b }), word)!,
      ) > 0;
    const toori = { jlpt: 3, kanji: ["通り*"] };
    expect(likelier("通り", toori, { jlpt: 4, kanji: ["通り*"], tags: ["n-suf"] })).toBe(true);
    const nanji = { jlpt: 3, kanji: ["何時*"] };
    expect(likelier("何時", nanji, { jlpt: 5, kanji: ["何時"], uk: 0 })).toBe(true);
    const chuujitsu = { jlpt: 1, kanji: ["忠実*"] };
    expect(likelier("忠実", chuujitsu, { ...chuujitsu, jlpt: 2, uk: 0 })).toBe(true);
    const jinji = { jlpt: 2, kanji: ["人事*"] };
    expect(likelier("人事", jinji, { jlpt: 3, kanji: ["人事*", "他人事*"] })).toBe(true);
    const heta = { jlpt: 5, kanji: ["下手*"] };
    expect(likelier("下手", heta, { jlpt: 2, kanji: ["下手*"] })).toBe(true);
  });

  it("goes by the first sense for a word that needs another", () => {
    const orosoka = entry({ jlpt: 1, kanji: ["疎か*"], tags: ["adj-na"], uk: 0 });
    const [literal] = orosoka.senses;
    const orokaOf = (first: string[]) => ({
      ...orosoka,
      jlptLevel: 3,
      senses: [{ ...literal, partOfSpeech: first }, literal],
    });
    const compare = (first: string[]) =>
      compareUsage(nounReadingUsage(orosoka, "疎か")!, nounReadingUsage(orokaOf(first), "疎か")!);
    expect(compare(["exp"])).toBeGreaterThan(0);
    expect(compare(["n", "suf"])).toBeLessThan(0);
    expect(compare([])).toBeLessThan(0);
  });

  it("does not hold kana or another spelling against a lone kanji", () => {
    const soba = { kanji: ["側*"], tags: ["n"] };
    expect(nounReadingUsage(entry({ ...soba, uk: 0 }), "側")).toEqual(
      nounReadingUsage(entry(soba), "側"),
    );
    expect(nounReadingUsage(entry({ ...soba, kanji: ["目*", "眼*"] }), "眼")).toEqual(
      nounReadingUsage(entry({ ...soba, kanji: ["眼*"] }), "眼"),
    );
  });

  describe("the order of a card for a noun in kanji", () => {
    const noun = (id: number, jlpt: number, kanji: string, tags = ["n"]) => ({
      ...entry({ jlpt, kanji: [`${kanji}*`], tags }),
      id,
    });
    const order = (entries: ReturnType<typeof noun>[], word: string, hasSuru = false) =>
      sortByScoreAndUse(entries, word, () => 0, hasSuru).map(({ id }) => id);

    it("begins with the reading over the word, and what was first is second", () => {
      const heta = [noun(1, 2, "下手"), noun(2, 1, "下手"), noun(3, 5, "下手")];
      expect(order(heta, "下手")).toEqual([3, 1, 2]);
      const toori = [noun(1, 4, "通り", ["n-suf"]), noun(2, 3, "通り")];
      expect(order(toori, "通り")).toEqual([2, 1]);
    });

    it("stays before する, for a lone kanji and where a sentence rather means the first", () => {
      const pair = (word: string) => [noun(1, 1, word), noun(2, 3, word)];
      expect(order(pair("心中"), "心中")).toEqual([2, 1]);
      expect(order(pair("心中"), "心中", true)).toEqual([1, 2]);
      expect(order(pair("側"), "側")).toEqual([1, 2]);
      for (const word of ["故郷", "寒気", "何分", "何方", "相対", "市場", "一一"])
        expect(order(pair(word), word)).toEqual([1, 2]);
    });

    it("does not pass one that scores higher", () => {
      const entries = [noun(1, 1, "大家"), noun(2, 3, "大家")];
      expect(sortByScoreAndUse(entries, "大家", ({ id }) => -id).map(({ id }) => id)).toEqual([
        1, 2,
      ]);
    });
  });

  it("gives no reading of a noun for a verb, a rare word or kana", () => {
    expect(nounReadingUsage(entry({ kanji: ["向かう*"] }), "向かう")).toBeNull();
    expect(nounReadingUsage(entry({ kanji: ["花*"], tags: ["n"] }), "はな")).toBeNull();
    const rare = { ...entry({ kanji: ["下手*"], tags: ["n"] }), common: false };
    expect(nounReadingUsage(rare, "下手")).toBeNull();
  });

  it("leaves a candidate without a word on its place", () => {
    const candidates = ["済まなかっる", "済む", "済まない"].map((word) => ({
      word,
      reasons: [word === "済む" ? "negative past" : "past"],
    }));
    const usage = ({ word }: { word: string }) => (word === "済まなかっる" ? null : [1]);
    expect(commonerFirst(candidates, usage)).toEqual(candidates);
  });

  it("lets only candidates of one ending trade places", () => {
    const candidates = [
      { word: "された", reasons: [] },
      { word: "される", reasons: ["past"] },
      { word: "さる", reasons: ["past"] },
      { word: "する", reasons: ["past", "passive"] },
    ];
    const rank: Record<string, number> = { された: 0, される: 1, さる: 2, する: 9 };
    expect(commonerFirst(candidates, ({ word }) => [rank[word]]).map(({ word }) => word)).toEqual([
      "された",
      "さる",
      "される",
      "する",
    ]);
  });
});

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
const head = (result: LookupResult | undefined) =>
  result?.entries[0]?.kanji[0]?.text ?? result?.entries[0]?.kana[0]?.text;

describe.skipIf(!hasBothDbs)("the commoner verb of an inflected form", () => {
  it.each([
    ["学校へ行った。", "行った", "行く"],
    ["よく分かった。", "分かった", "分かる"],
    ["本があった。", "あった", "有る"],
    ["海にいった。", "いった", "行く"],
    ["雪の降った日", "降った", "降る"],
    ["部屋に入って", "入って", "入る"],
    ["ここにいる。", "いる", "居る"],
    ["誰もいなかった。", "いなかった", "居る"],
    ["この家にいない。", "いない", "居る"],
    ["食べてしまった。", "しまった", "仕舞う"],
    ["手紙をやった。", "やった", "遣る"],
    ["しまった！", "しまった", "仕舞った"],
    ["二日以内に", "以内", "以内"],
    ["たいした事", "たいした", "大した"],
    ["若いときは", "とき", "時"],
    ["人が来そうだ。", "来そう", "来る"],
    ["誰も来ぬ。", "来ぬ", "来る"],
    ["出来そうだ。", "出来そう", "出来る"],
    ["まだ来んのか", "来ん", "来る"],
    ["それについてこんな話が", "こんな", "こんな"],
    ["前もってこんな話を", "こんな", "こんな"],
    ["兄が居た。", "居た", "居る"],
    ["その向うは", "向う", "向こう"],
    ["みずがのみたい。", "みず", "水"],
    ["はるがきた。", "はる", "春"],
    ["犬がないている。", "ないている", "泣く"],
    ["用事が済まなかった。", "済まなかった", "済む"],
    ["靴をはかなかった。", "はかなかった", "履く"],
    ["話が逸れた。", "逸れた", "逸れる"],
    ["席が空いた。", "空いた", "空く"],
    ["板が反った。", "反った", "反る"],
    ["布で覆った。", "覆った", "覆う"],
    ["御簾が下りました。", "下りました", "降りる"],
    ["静かに開いて", "開いて", "開く"],
    ["何も変わらなかった。", "変わらなかった", "変わる"],
    ["むこうへ行く。", "むこう", "向こう"],
  ])("a tap in %s on %s answers %s", async (text, span, expected) => {
    for (const lookup of [smartLookupWithOffset, autoLookupWithOffset]) {
      const [top] = await lookup(text, text.indexOf(span), wrap(dict!), wrap(ext!));
      expect([top.matchedText, head(top)]).toEqual([span, expected]);
    }
  });

  it("入って is はいって, in the tap as in the furigana", async () => {
    const [top] = await smartLookupWithOffset("部屋に入って", 3, wrap(dict!), wrap(ext!));
    expect(top.entries[0].kana[0].text).toBe("はいる");
  });

  it("a drag and a lookup without a tap answer the same", async () => {
    for (const [text, expected] of [
      ["行った", "行く"],
      ["分かった", "分かる"],
      ["入って", "入る"],
    ]) {
      const found: LookupResult[] = [];
      await selectionLookup(text, wrap(dict!), (result) => found.push(result), {
        extendedDb: wrap(ext!),
      });
      expect(head(found[0])).toBe(expected);
      expect(head((await smartLookupWithOffset(text, 0, wrap(dict!), wrap(ext!)))[0])).toBe(
        expected,
      );
    }
  });

  it("the first word of a paragraph answers as it does inside one", async () => {
    for (const [text, expected] of [
      ["いない。", "居る"],
      ["きたのは", "来る"],
      ["しまった。", "仕舞った"],
      ["以内に", "以内"],
    ]) {
      expect(head((await smartLookupWithOffset(text, 0, wrap(dict!), wrap(ext!)))[0])).toBe(
        expected,
      );
    }
  });

  it("a drag over いない or いて answers 居る and then the noun", async () => {
    for (const [text, noun] of [
      ["いない", "以内"],
      ["いて", "射手"],
    ]) {
      const found: LookupResult[] = [];
      await selectionLookup(text, wrap(dict!), (result) => found.push(result), {
        extendedDb: wrap(ext!),
      });
      expect(found.map(head)).toEqual(["居る", noun]);
    }
  });

  it.each([
    ["行った", "い"],
    ["行って", "い"],
    ["行われた", "おこな"],
    ["入って", "はい"],
    ["降った", "ふ"],
    ["着いた", "つ"],
    ["断った", "ことわ"],
    ["来そう", "き"],
    ["来まい", "こ"],
    ["来ん", "こ"],
    ["戻って来ん", "もどってこ"],
    ["出来ん", "でき"],
    ["出来そう", "でき"],
    ["居た", "い"],
    ["居る", "い"],
    ["逸れて", "そ"],
    ["空いた", "す"],
    ["反った", "そ"],
    ["覆った", "おお"],
    ["覆っている", "おお"],
    ["下りました", "お"],
    ["下りたい", "お"],
    ["開いて", "ひら"],
    ["解った", "わか"],
    ["解いた", "と"],
    ["向う", "むこ"],
    ["如く", "ごと"],
    ["出来", "でき"],
    ["下手", "へた"],
    ["市場", "しじょう"],
    ["何時", "なんじ"],
    ["空", "そら"],
    ["床", "ゆか"],
    ["秋", "あき"],
    ["忠実", "ちゅうじつ"],
    ["人事", "じんじ"],
    ["疎か", "おろそ"],
    ["大家", "たいか"],
    ["正面", "しょうめん"],
    ["通り", "とお"],
    ["主な", "おも"],
    ["側", "そば"],
    ["縁", "ふち"],
    ["気に入る", "きにい"],
    ["心中", "しんちゅう"],
    ["心中する", "しんじゅう"],
    ["出来する", "しゅったい"],
  ])("the furigana of %s is %s", async (surface, reading) => {
    const furigana = await resolveFuriganaBatch([surface], wrap(dict!), wrap(ext!));
    expect(furigana[surface]?.reading).toBe(reading);
  });
});
