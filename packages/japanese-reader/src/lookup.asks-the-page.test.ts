/** What a tap leaves to the functions of the page: なん for 何 (JTN-259), names and rare words that a word cuts (JTN-260, 261). */
import Database from "better-sqlite3";
import { afterAll, describe, expect, it, vi } from "vitest";

import { DICT_DB_PATH, EXT_DB_PATH, hasBothDbs } from "../../../test/dictionary-db";
import type { ReaderSqlDb } from "./backend";
import {
  applyFuriganaToHtml,
  defaultReaderFuriganaSettings,
  extractSurfacesFromHtml,
  isNameCutOnPage,
  resolveFuriganaBatch,
} from "./furigana";
import {
  autoLookupWithOffset,
  nameLookupWithOffset,
  selectionLookup,
  smartLookupWithOffset,
} from "./lookup";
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

const show = ({ matchedText, entries, nameMatches, lookupKind }: LookupResult) =>
  lookupKind === "name"
    ? `${matchedText} name ${nameMatches?.[0]?.kana}`
    : `${matchedText} ${entries[0]?.kana[0]?.text}`;

/** What a tap on each character in brackets answers first, once each. */
async function taps(sentence: string, lookup = autoLookupWithOffset) {
  const [before, part] = sentence.split(/[[\]]/);
  const text = sentence.replace(/[[\]]/g, "");
  const found = new Set<string>();
  for (let i = 0; i < part.length; i++) {
    const [top] = await lookup(text, before.length + i, wrap(dict!), wrap(ext!));
    found.add(show(top));
  }
  return [...found];
}

/** Each ruby of the page, what it stands over and the reading. */
async function rubies(text: string, includeNames = false) {
  const all = { all: true, chars: new Set<string>() };
  const levels = { n5: true, n4: true, n3: true, n2: true, n1: true, nonJouyou: true };
  const surfaces = extractSurfacesFromHtml(text, all);
  const found = await resolveFuriganaBatch(surfaces, wrap(dict!), wrap(ext!), {
    includeNames,
    includeCounters: false,
  });
  const page = applyFuriganaToHtml(text, new Map(Object.entries(found)), all, {
    ...defaultReaderFuriganaSettings,
    showNames: includeNames,
    ruleLevels: { ...defaultReaderFuriganaSettings.ruleLevels, matchAnyKanji: levels },
  });
  return [...page.matchAll(/<ruby[^>]*>([^<]*)<rt>([^<]*)<\/rt>/g)].map(
    ([, base, reading]) => `${base} ${reading}`,
  );
}

describe.skipIf(!hasBothDbs)("a tap on 何", () => {
  it.each([
    ["[何]冊か買った。", "何 なん"],
    ["[何]枚ありますか。", "何 なん"],
    ["[何]本飲んだの？", "何 なん"],
    ["[何]万人もいた。", "何 なん"],
    ["[何]億年も前のこと。", "何 なん"],
    ["[何]萬人もいた。", "何 なん"],
    // 本気 and 台所 only begin like a count.
    ["[何]本気になってるの？", "何 なに"],
    ["[何]台所でしてるの？", "何 なに"],
    ["[何]億劫がってるの？", "何 なに"],
    ["[何]万全の準備してるの？", "何 なに"],
    ["[何]倍増えましたか。", "何 なん"],
    ["[何]円高ですか。", "何 なん"],
    ["[何時]に来ますか。", "何時 なんじ"],
    ["[何時]ですか。", "何時 なんじ"],
  ])("reads %s as the page does", async (sentence, expected) => {
    for (const lookup of [autoLookupWithOffset, smartLookupWithOffset])
      expect(await taps(sentence, lookup)).toEqual([expected]);
    expect((await rubies(sentence.replace(/[[\]]/g, "")))[0]).toBe(expected);
  });

  it.each([
    ["[何]料理が好き？", "何 なに"],
    ["[何]食べてるの？", "何 なに"],
    ["ここは[何]駅ですか。", "何 なに"],
    ["[何色]が好き？", "何色 なにいろ"],
    ["[何曜日]ですか。", "何曜日 なんようび"],
    ["[何時から]ともなく", "何時から いつから"],
  ])("%s stays", async (sentence, expected) => {
    expect(await taps(sentence)).toEqual([expected]);
  });

  it("is of the number in 十何年来, though 年来 is a word", async () => {
    expect(await taps("十[何]年来の友人だ。")).toEqual(["何 なん"]);
  });

  it("keeps いつ as the second answer to 何時", async () => {
    const [top] = await smartLookupWithOffset("何時に来ますか。", 0, wrap(dict!), wrap(ext!));
    expect(top.entries.slice(0, 2).map(({ kana }) => kana[0].text)).toEqual(["なんじ", "いつ"]);
  });

  it.each([
    ["会議は[何時から]ですか。", ["何時から なんじから"], "何時 なんじ"],
    ["銀行は[何時まで]開いていますか。", ["何時 なんじ", "まで まで"], "何時 なんじ"],
    ["[何時までも]待っている。", ["何時までも いつまでも"], "何時 いつ"],
    ["[何時まで]待っても来ない。", ["何時まで いつまで"], "何時 いつ"],
    ["[何時でも]いいよ。", ["何時でも いつでも"], "何時 いつ"],
    ["[何時か]行きたい。", ["何時か いつか"], "何時 いつ"],
  ])("tells the hour from いつ: %s", async (sentence, expected, reading) => {
    for (const lookup of [autoLookupWithOffset, smartLookupWithOffset])
      expect(await taps(sentence, lookup)).toEqual(expected);
    expect(await rubies(sentence.replace(/[[\]]/g, ""))).toContain(reading);
  });

  it("keeps いつから as the second answer to 何時から", async () => {
    const [top] = await smartLookupWithOffset("何時からですか。", 0, wrap(dict!), wrap(ext!));
    expect(top.entries.map(({ kana }) => kana[0].text)).toEqual(["なんじから", "いつから"]);
  });

  it("is the same in a drag", async () => {
    const found: string[] = [];
    await selectionLookup("何冊", wrap(dict!), (result) => found.push(show(result)), {
      prefix: "本を",
      suffix: "読んだの",
      extendedDb: wrap(ext!),
    });
    expect(found).toEqual(["何 なん", "冊 さつ"]);
  });
});

describe.skipIf(!hasBothDbs)("a name that is there only by chance", () => {
  it.each([
    ["列車は[今]出たところだ。", ["今 いま"]],
    ["彼は[明日]来ると思います。", ["明日 あした"]],
    ["会議は[明日]開かれる。", ["明日 あした"]],
    ["[明日]飛行機で行く。", ["明日 あした"]],
    ["私は[札幌]市民です。", ["札幌 さっぽろ"]],
    ["駐仏[日本]大使に会った。", ["日本 にほん"]],
  ])("%s", async (sentence, expected) => {
    expect(await taps(sentence)).toEqual(expected);
  });

  it.each([
    // 田先 is a name in the table, and hid 山田 from a tap on its 田.
    ["[山田]先生は来ない。", ["山田 name やまだ"]],
    ["[伊藤]教授の研究", ["伊藤 name いとう"]],
    ["[今井]さんが来た。", ["今井 name いまい"]],
    ["[今村]が笑った。", ["今村 name いまむら"]],
    ["[今出]さんは留守だ。", ["今出 name いまで"]],
  ])("%s has a name", async (sentence, expected) => {
    expect(await taps(sentence)).toEqual(expected);
  });

  it("stays where the word that would cut it is itself cut, 山道 by 道場", async () => {
    const isCut = (text: string) => isNameCutOnPage("", "牛山", text, wrap(dict!), wrap(ext!));
    expect(await isCut("牛山道場で会う。")).toBe(false);
    expect(await isCut("牛山道を行く。")).toBe(true);
  });

  it("stays before 川岸, as before 川沿い", async () => {
    expect(await taps("[隅田川]岸を歩いた。")).toEqual(["隅田川 name すみだがわ"]);
  });

  it("is still found where only names are asked for", async () => {
    const [name] = await nameLookupWithOffset("列車は今出たところだ。", 3, wrap(ext!));
    expect(show(name)).toBe("今出 name いまで");
  });
});

describe.skipIf(!hasBothDbs)("a rare word that ends inside a common one", () => {
  it.each([
    ["[今彼女]と会う。", ["今 いま", "彼女 かのじょ"]],
    ["[今風呂]に入ってる。", ["今 いま", "風呂 ふろ"]],
    ["[日本文化]に触れた。", ["日本 にほん", "文化 ぶんか"]],
    ["[字書]くの上手だね。", ["字 じ", "書く かく"]],
    ["[新税法案]を論じた。", ["新税 しんぜい", "法案 ほうあん"]],
    ["[雨降]るらしいよ。", ["雨 あめ", "降る ふる"]],
    ["まだ[雨降]っていない。", ["雨 あめ", "降っていない ふる"]],
    ["[背高]いね。", ["背 せ", "高い たかい"]],
    // 日本国 is a name too, and does not come back as one.
    ["[日本国内]で売る。", ["日本 にほん", "国内 こくない"]],
  ])("is none: %s", async (sentence, expected) => {
    for (const lookup of [autoLookupWithOffset, smartLookupWithOffset])
      expect(await taps(sentence, lookup)).toEqual(expected);
    const words = await rubies(sentence.replace(/[[\]]/g, ""));
    expect(words[0].split(" ")[0]).toBe(expected[0].split(" ")[0]);
  });

  it.each([
    ["[級友]たちと遊ぶ。", "級友 きゅうゆう"],
    ["寮の[門限]って何時？", "門限 もんげん"],
    ["[阿母]さんが来た。", "阿母 あぼ"],
    // 書く, 長い, 痛みたい, 勢い and 住む only seem to begin there.
    ["[申請書]ください。", "申請書 しんせいしょ"],
    ["[番長]いる？", "番長 ばんちょう"],
    ["[寮長]くんが来た。", "寮長 りょうちょう"],
    ["[胃痛]みたいだ。", "胃痛 いつう"],
    ["人が[多勢]いる。", "多勢 たぜい"],
    ["ここに[永住]むりだよ。", "永住 えいじゅう"],
    // 宮城 alone is きゅうじょう, and 大分 だいぶ.
    ["[宮城県]内の店", "宮城県 みやぎけん"],
    ["[大分県]民の声", "大分県 おおいたけん"],
    ["[無駄話]すんな。", "無駄話 むだばなし"],
    // 最高 would be read before 高齢者.
    ["村の[最高齢]者です。", "最高齢 さいこうれい"],
    // 瀕 alone is no word.
    ["[瀕死]者が出た。", "瀕死 ひんし"],
    // 今晩 is common, and stays though 晩ご飯 is as well.
    ["[今晩]ご飯を作る。", "今晩 こんばん"],
  ])("stays: %s", async (sentence, expected) => {
    expect((await taps(sentence))[0]).toBe(expected);
    expect(await rubies(sentence.replace(/[[\]]/g, ""))).toContain(expected);
  });

  it("is the same with names shown, though 元総 is one", async () => {
    const words = ["元 もと", "総理大臣 そうりだいじん"];
    expect(await taps("[元総理大臣]の鈴木氏")).toEqual(words);
    for (const names of [false, true])
      expect((await rubies("元総理大臣の鈴木氏", names)).slice(0, 2)).toEqual(words);
  });

  it("is the same in a drag", async () => {
    const found: string[] = [];
    await selectionLookup("今彼女", wrap(dict!), (result) => found.push(show(result)), {
      prefix: "",
      suffix: "と会う",
      extendedDb: wrap(ext!),
    });
    expect(found).toEqual(["今 いま", "彼女 かのじょ"]);
  });
});

describe.skipIf(!hasBothDbs)("a name that is a number and a counter", () => {
  const kanji = { all: true, chars: new Set<string>() };
  const levels = { n5: true, n4: true, n3: true, n2: true, n1: true, nonJouyou: true };
  const none = { n5: false, n4: false, n3: false, n2: false, n1: false, nonJouyou: false };
  async function rubies(text: string, matchWordLevel = levels, matchAnyKanji = levels) {
    const found = await resolveFuriganaBatch(
      extractSurfacesFromHtml(text, kanji),
      wrap(dict!),
      wrap(ext!),
      { includeNames: true, includeCounters: false },
    );
    const { ruleLevels } = defaultReaderFuriganaSettings;
    const html = applyFuriganaToHtml(text, new Map(Object.entries(found)), kanji, {
      sourceDefault: true,
      showNames: true,
      showCounters: false,
      ruleLevels: { ...ruleLevels, matchAnyKanji, matchWordLevel },
    });
    return [...html.matchAll(/<ruby[^>]*>(.*?)<rt>(.*?)<\/rt>/g)].map((m) => `${m[1]} ${m[2]}`);
  }

  it.each([
    ["何本もある。", ["何本 なんぼん"]],
    ["数本ある。", ["数 すう", "本 ほん"]],
    ["三軒ある。", ["三軒 さんげん"]],
    ["七歩だ。", ["七歩 ななほ"]],
    ["六男だ。", ["六男 ろくなん"]],
    ["二、三間ある。", ["二 に", "三間 さんけん"]],
    ["三丁目だ。", ["三 さん", "丁目 ちょうめ"]],
    ["二三年前だ。", ["二三 にさん", "年 ねん", "前 まえ"]],
  ])("%s has the count", async (text, expected) => {
    expect(await rubies(text)).toEqual(expected);
  });

  it.each([
    ["三枝さんだ。", "三枝 さえぐさ"],
    ["八木さんだ。", "八木 やぎ"],
    ["四宮さんだ。", "四宮 しのみや"],
    ["千代さんだ。", "千代 ちよ"],
    ["十勝へ。", "十勝 とかち"],
    ["二戸へ。", "二戸 にのへ"],
  ])("%s has the name", async (text, expected) => {
    expect((await rubies(text))[0]).toBe(expected);
  });

  it.each([
    ["数枝さんだ。", "数枝 かずえ"],
    ["数子は笑った。", "数子 かずこ"],
    ["七世ちゃんだ。", "七世 ななせ"],
    ["三宿で飲む。", "三宿 みしゅく"],
    ["浩一、八代さんだ。", "八代 やしろ"],
    ["健二、三枝さんだ。", "三枝 さえぐさ"],
    ["健三、四元監督だ。", "四元 よつもと"],
    ["数男は笑った。", "数男 かずお"],
    ["七七子は笑った。", "七七子 ななこ"],
    ["二三枝は笑った。", "二三枝 ふみえ"],
  ])("%s has the name of a person or place", async (text, expected) => {
    expect(await rubies(text)).toContain(expected);
  });

  it.each([
    ["七世様だ。", "七世 ななせ"],
    ["七世さまだ。", "七世 ななせ"],
    ["三社様だ。", "三社 さんしゃ"],
    ["二組様だ。", "二組 ふたくみ"],
    ["三名様だ。", "三名 さんめい"],
    ["一名様だ。", "一名 いちめい"],
    ["七社様だ。", "七社 ななしゃ"],
    ["四軒様だ。", "四軒 よんけん"],
    ["何本様々に咲く。", "何本 なんぼん"],
    ["何本さまざまに咲く。", "何本 なんぼん"],
    ["三通様式を変えた。", "三通 さんつう"],
  ])("%s has a person or the guests", async (text, expected) => {
    expect((await rubies(text))[0]).toBe(expected);
  });

  it("does not go on from the number of the line before, on the page and for a tap", async () => {
    expect(await rubies("<p>二、三間ある。</p>")).toContain("三間 さんけん");
    expect(await rubies("<p>二、<br>三間ある。</p>")).toContain("三間 みま");
    expect(await taps("二、\n[三間]ある。")).toEqual(["三間 name みま"]);
  });

  it("is the name where the table of counters cannot be read", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const broken: ReaderSqlDb = {
      ...wrap(ext!),
      getAllAsync: async <T>(sql: string, params?: unknown[]) => {
        if (sql.includes("counter_readings")) throw new Error("database disk image is malformed");
        return wrap(ext!).getAllAsync<T>(sql, params);
      },
    };
    const found = await resolveFuriganaBatch(["何本", "三枝"], wrap(dict!), broken, {
      includeNames: true,
      includeCounters: false,
    });
    expect(found["何本"].reading).toBe("なにもと");
    expect(found["三枝"].reading).toBe("さえぐさ");
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  });

  it("does not hide 丁目 where only words of a level are shown", async () => {
    expect(await rubies("三丁目だ。", levels, none)).toEqual(["三 さん", "丁目 ちょうめ"]);
    expect(await rubies("何本もある。", levels, none)).toEqual(["何本 なんぼん"]);
  });

  it("is the count for a tap behind a number too", async () => {
    expect((await taps("二、[三間]ある。")).join()).not.toContain("name");
    expect(await taps("[三枝]さんだ。")).toEqual(["三枝 name さえぐさ"]);
    expect(await taps("浩一、[八代]さんだ。")).toEqual(["八代 name やしろ"]);
  });
});
