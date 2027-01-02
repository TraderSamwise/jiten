/** With names on 陽斗 is はると and no ひと, 正子 まさこ and no しょうし, and 日本山岳会 has no mountain in it. */
import Database from "better-sqlite3";
import { afterAll, describe, expect, it } from "vitest";

import { DICT_DB_PATH, EXT_DB_PATH, hasBothDbs } from "../../../test/dictionary-db";
import type { ReaderSqlDb } from "./backend";
import { applyFuriganaToHtml, extractSurfacesFromHtml, resolveFuriganaBatch } from "./furigana";
import { furiganaReadingCandidates } from "./furigana-pins";
import { defaultReaderFuriganaSettings } from "./furigana-types";
import { autoLookupWithOffset, autoSelectionLookup } from "./lookup";
import { asSeenToday, isPersonHere } from "./names-by-hand";

const wrap = (db: Database.Database): ReaderSqlDb => ({
  getAllAsync: async <T>(sql: string, params: unknown[] = []) =>
    db.prepare(sql).all(...params) as T[],
  getFirstAsync: async <T>(sql: string, params: unknown[] = []) =>
    (db.prepare(sql).get(...params) as T) ?? null,
});

describe("the rules", () => {
  it("counts only the usual reading of a name as seen", () => {
    const row = { kanjiForm: "陽斗", nameType: "unclass", freq: null };
    expect(asSeenToday({ ...row, kana: "はると" })).toEqual({
      nameType: "given",
      freq: 20,
      reallySeen: null,
    });
    expect(asSeenToday({ ...row, kana: "ひと" })).toEqual({ nameType: "unclass", freq: null });
    expect(asSeenToday({ ...row, kanjiForm: null, kana: "はると" }).freq).toBeNull();
  });

  const COMMON = true;
  it.each([
    ["大作", "", "君が来た", COMMON, true],
    ["高峰", "", "さん", COMMON, true],
    ["瞳子", "", "さん", false, true],
    ["真理", "", "ちゃんと遊ぶ", COMMON, true],
    ["光子", "", "さん", false, true],
    ["正子", "娘の", "が来た", false, true],
    ["本田", "", "の家", false, true],
    ["大輔", "弟の", "は", false, true],
    ["大作", "", "の映画", COMMON, false],
    ["博士", "", "さま", COMMON, false],
    ["次男", "", "さん", COMMON, false],
    ["神", "", "さま", COMMON, false],
    ["新人", "", "選手", COMMON, false],
    // 君 is きみ, and 先生 no title.
    ["一生", "", "君を守る", COMMON, false],
    ["正直", "", "君には", COMMON, false],
    ["一生", "母が", "先生を続けた", COMMON, false],
    ["照明", "", "さんが", COMMON, false],
    ["英雄", "村の", "様だ", COMMON, false],
    ["里子", "", "ちゃん", COMMON, false],
    ["美姫", "", "さま", false, false],
    ["神木", "ご", "様に", false, false],
    ["二神", "", "様が", false, false],
    ["二神", "", "さんを", false, true],
    ["小熊", "", "ちゃんが", false, false],
    ["小熊", "", "さんは森に", false, false],
    ["小熊", "", "先生", false, true],
    ["本山", "御", "様へ", COMMON, false],
    ["本山", "", "さんは", COMMON, true],
    ["高原", "", "さんぽ", COMMON, false],
    ["水上", "", "くんせい", COMMON, false],
    ["藤本", "", "植物", false, false],
    ["平生", "", "君は", false, false],
    ["十時", "午前", "先生は", false, false],
    ["一葉", "", "さんの日記", false, false],
    ["宮内", "", "殿", false, false],
    // The word goes on.
    ["寛文", "", "様式", false, false],
    ["善行", "", "様々だ", false, false],
    ["高山", "", "さまよう人", COMMON, false],
    ["相場", "", "氏名", COMMON, false],
    ["山中", "", "くんだりまで", false, false],
    // The word, whatever follows.
    ["麻衣", "", "を着る", false, false],
    ["光子", "単一", "の質量", false, false],
    ["本田", "苗を", "に植える", false, false],
    ["本田", "", "の雑草", false, false],
    ["神田", "伊勢の", "で稲を刈る", false, false],
    ["神田", "", "で会う", false, true],
    ["神田", "", "の稲荷神社", false, true],
    ["本田", "", "の水野さん", false, true],
    ["大輔", "兵部", "は", false, false],
    ["大輔", "兵部", "殿が", false, false],
    ["大輔", "陸軍", "の", false, false],
    ["牧野", "村営", "の", COMMON, false],
  ])("%s behind '%s' and before %s", (word, before, behind, isCommon, is) => {
    expect(isPersonHere(word, before, behind, isCommon)).toBe(is);
  });
});

const dict = hasBothDbs ? new Database(DICT_DB_PATH, { readonly: true }) : null;
const ext = hasBothDbs ? new Database(EXT_DB_PATH, { readonly: true }) : null;
afterAll(() => {
  dict?.close();
  ext?.close();
});

describe.skipIf(!hasBothDbs)("with the dictionaries", () => {
  const every = { all: true, chars: new Set<string>() };
  const levels = { n5: true, n4: true, n3: true, n2: true, n1: true, nonJouyou: true };

  /** As the reader asks, with counters off. */
  async function page(text: string, showNames = true, matchAnyKanji = levels): Promise<string> {
    const html = `<p>${text}</p>`;
    const words = await resolveFuriganaBatch(
      extractSurfacesFromHtml(html, every),
      wrap(dict!),
      wrap(ext!),
      { includeNames: showNames, includeCounters: false },
    );
    const settings = {
      ...defaultReaderFuriganaSettings,
      showNames,
      ruleLevels: { ...defaultReaderFuriganaSettings.ruleLevels, matchAnyKanji },
    };
    return applyFuriganaToHtml(html, new Map(Object.entries(words)), every, settings)
      .replace(/<ruby[^>]*>(.*?)<rt>(.*?)<\/rt><\/ruby>/g, "[$1 $2]")
      .replace(/<[^>]*>/g, "");
  }

  it.each([
    ["陽斗が来た。", "[陽斗 はると]"],
    ["陽葵ちゃんと遊ぶ。", "[陽葵 ひまり]"],
    ["蓮太郎は笑った。", "[蓮太郎 れんたろう]"],
    ["正子はふだん着だ。", "[正子 まさこ]"],
    ["本田さんは明日来る。", "[本田 ほんだ]"],
    ["大作君は夢からさめた。", "[大作 だいさく]"],
    ["これは大作だ。", "[大作 たいさく]"],
    ["博士さまだ。", "[博士 はかせ]"],
    ["一行様は何名ですか。", "[一行 いっこう]"],
    ["日本山岳会に入った。", "[日本 にほん][山岳会 さんがくかい]"],
    ["本太平記を読む。", "[本 ほん][太平記 たいへいき]"],
    ["二町歩の田畑だ。", "[二 に][町歩 ちょうぶ]"],
    ["米一升をもらう。", "[米 こめ][一升 いっしょう]"],
    ["縦一列に並ぶ。", "[縦 たて][一列 いちれつ]"],
  ])("%s has %s", async (text, ruby) => {
    expect(await page(text)).toContain(ruby);
  });

  it.each([
    ["喜屋武家に通う。", "[喜屋武 きゃん]"],
    ["深良家の人だ。", "[深良 "],
    ["小伝馬船が来た。", "[小伝馬 こでんま]"],
    ["九時大町着の汽車だ。", "[大町 おおまち]"],
    ["豊島区役所まで行く。", "[豊島区 としまく]"],
    ["嬉野球場で見た。", "[嬉野 うれしの][球場 きゅうじょう]"],
    ["谷田部隊長が来た。", "[谷田部 やたべ]"],
    ["京本支店に行く。", "[京本 "],
    ["大石油会社だ。", "[石油会社 せきゆがいしゃ]"],
    ["山下りをする。", "[下 くだ]り"],
    ["八巻さんは明日来る。", "[八巻 やまき]"],
    ["百代さんは笑った。", "[百代 ももよ]"],
    ["一宮さんは笑った。", "[一宮 いちみや]"],
    ["大北大輔が来た。", "[大北 おおきた]"],
    ["今永和子さんに聞いた。", "[今永 いまなが][和子 かずこ]"],
    ["一岡三郎が投げた。", "[一岡 いちおか][三郎 さぶろう]"],
    ["一関大町に住む。", "[一関 いちのせき]"],
    ["今中正さんが来た。", "[今中 いまなか]"],
    ["今本邦雄が来た。", "[今本 いまもと][邦雄 くにお]"],
    ["愛舞台は広い。", "[舞台 ぶたい]"],
    ["陽大臣が来た。", "[大臣 だいじん]"],
    ["単一光子の質量だ。", "[光子 こうし]"],
    ["三輪トラックに乗る。", "[三輪 さんりん]"],
    ["七平家の人だ。", "[七平 しちへい]"],
    ["憲三万一の事だ。", "[憲三 けんぞう]"],
  ])("%s keeps %s", async (text, ruby) => {
    expect(await page(text)).toContain(ruby);
  });

  it("keeps a surname before a given name in 岳", async () => {
    expect(await page("梶山岳志さんが来た。")).toMatch(/\[梶山 かじやま\]|\[梶山岳志 /);
  });

  it("shows persons where only names are shown", async () => {
    const none = defaultReaderFuriganaSettings.ruleLevels.matchAnyKanji as typeof levels;
    expect(await page("娘の正子と大作君。", true, none)).toBe(
      "娘の[正子 まさこ]と[大作 だいさく]君。",
    );
    expect(await page("苗を本田に植える。", true, none)).toBe("苗を本田に植える。");
  });

  it("goes by the full name in a drag as well", async () => {
    const drag = async (prefix: string, name: string) => {
      const [first] = await autoSelectionLookup(name, wrap(dict!), wrap(ext!), {
        prefix,
        suffix: "さんが来た。",
      });
      const isName = first.lookupKind === "name";
      return isName ? first.nameMatches?.[0]?.kana : first.entries[0]?.kana[0]?.text;
    };
    expect(await drag("俳優の岸部", "一徳")).toBe("いっとく");
    expect(await drag("大江", "千里")).toBe("せんり");
    expect(await drag("寺尾", "愛子")).toBe("あいこ");
  });

  it("has the word as the other answer, whichever kanji is tapped", async () => {
    const answers = (at: number) =>
      autoLookupWithOffset("本田家の人。", at, wrap(dict!), wrap(ext!));
    for (const at of [0, 1]) {
      const found = await answers(at);
      expect(found).toHaveLength(1);
      expect(found[0].alternateResults?.map(({ lookupKind }) => lookupKind)).toEqual([
        "name",
        "word",
      ]);
    }
  });

  it("looks in front of a drag as well", async () => {
    const first = async (prefix: string) =>
      (await autoSelectionLookup("大輔", wrap(dict!), wrap(ext!), { prefix, suffix: "は" }))[0]
        .lookupKind;
    expect(await first("兵部")).toBe("word");
    expect(await first("弟の")).toBe("name");
  });

  it("leaves a page without names as it is", async () => {
    expect(await page("正子さんと大作君は日本山岳会にいる。", false)).toBe(
      "[正子 しょうし]さんと[大作 たいさく][君 くん]は[日本 にほん][山岳会 さんがくかい]にいる。",
    );
  });

  it.each([
    ["|陽斗が来た。", "陽斗", "はると"],
    ["|正子はふだん着だ。", "正子", "まさこ"],
    ["大|作君は夢からさめた。", "大作", "だいさく"],
    ["|大作を見た。", "大作", "たいさく"],
    ["日|本山岳会に入った。", "日本", "にほん"],
    // 田家 and 理さ are names as well.
    ["本|田家の人。", "本田", "ほんだ"],
    ["真|理さんの家。", "真理", "まり"],
    ["清|一と行く。", "清一", "せいいち"],
    ["八|巻さんは明日来る。", "八巻", "やまき"],
    ["一|宮さんは笑った。", "一宮", "いちみや"],
    ["大北|大輔が来た。", "大輔", "だいすけ"],
    ["俳優の岸部一|徳さん。", "一徳", "いっとく"],
    ["一|生君を守る。", "一生", "いっしょう"],
  ])("a tap in %s: %s %s", async (marked, matched, kana) => {
    const [first] = await autoLookupWithOffset(
      marked.replace("|", ""),
      marked.indexOf("|"),
      wrap(dict!),
      wrap(ext!),
    );
    const isName = first.lookupKind === "name";
    const read = isName ? first.nameMatches?.[0]?.kana : first.entries[0]?.kana[0]?.text;
    expect([first.matchedText, read]).toEqual([matched, kana]);
  });

  it("says how often people were really seen with a reading that is set by hand", async () => {
    const notes = async (name: string) =>
      (await furiganaReadingCandidates(name, wrap(dict!), wrap(ext!)))
        .filter(({ source }) => source === "name")
        .map(({ reading, note }) => `${reading} ${note}`);
    expect(await notes("陽斗")).toContain("はると undefined");
    expect(await notes("陽葵")).toEqual(
      expect.arrayContaining(["ひまり 1 of 2 sightings", "はるき 1 of 2 sightings"]),
    );
    expect(await notes("陽大")).toEqual(
      expect.arrayContaining(["ひなた undefined", "あきひろ 3 of 3 sightings"]),
    );
  });
});
