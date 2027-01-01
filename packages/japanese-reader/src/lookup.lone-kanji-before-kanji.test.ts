/** JTN-247: which word a kanji alone is where another kanji follows it, 今 in 今出発する. */
import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { DICT_DB_PATH, EXT_DB_PATH, hasBothDbs } from "../../../test/dictionary-db";
import type { ReaderSqlDb } from "./backend";
import {
  applyFuriganaToHtml,
  defaultReaderFuriganaSettings,
  extractSurfacesFromHtml,
  resolveFuriganaBatch,
} from "./furigana";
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

describe.skipIf(!hasBothDbs)("a kanji alone before another kanji", () => {
  const dict = hasBothDbs ? open(DICT_DB_PATH) : null!;
  const ext = hasBothDbs ? open(EXT_DB_PATH) : null!;
  const show = (result?: LookupResult) =>
    result && `${result.matchedText} ${result.entries[0]?.kana[0]?.text}`;
  /** What a tap on the character behind the | answers. */
  const tap = async (marked: string, lookup = smartLookupWithOffset, names = ext) => {
    const at = marked.indexOf("|");
    return show((await lookup(marked.replace("|", ""), at, dict, names))[0]);
  };

  it.each([
    ["|今出発していいですか。", "今 いま"],
    ["病気の|時見舞いに来た。", "時 とき"],
    ["少しの|間立ち止まった。", "間 あいだ"],
    ["それは|君次第だ。", "君 きみ"],
    ["明日の|朝八時に来て。", "朝 あさ"],
    ["|私個人としては", "私 わたし"],
    ["|金払うのは俺だ。", "金 かね"],
    ["|其時、汽笛が鳴った。", "其 それ"],
  ])("is the usual word: %s", async (text, expected) => {
    for (const lookup of [smartLookupWithOffset, autoLookupWithOffset])
      expect(await tap(text, lookup)).toBe(expected);
  });

  it.each([
    ["会議|中話さないで。", "中 ちゅう"],
    ["財政|上困難になった。", "上 じょう"],
    ["一時間|後現れた。", "後 ご"],
    ["期間|内乗り放題です。", "内 ない"],
    ["二年|前死んだ。", "前 まえ"],
    ["絵を何|枚買いましたか。", "枚 まい"],
    ["３０万|円稼ぐ。", "３０万円 えん"],
    ["二三|度勧めた。", "度 ど"],
    ["コーヒーを２|杯飲んだ。", "２杯 はい"],
    ["駅から三|軒目に住む。", "三軒 けん"],
    ["最後から２|行目を読む。", "行 ぎょう"],
    ["憲法第二十一|条違反だ。", "条 じょう"],
    ["原発二|基再稼働へ。", "基 き"],
    ["第三|弾公開決定。", "弾 だん"],
    ["100|元札を出した。", "元 げん"],
    ["花が20|種植えてある。", "20種 しゅ"],
    ["ぶどうを二|房買った。", "房 ふさ"],
    ["140|字以内で書け。", "字 じ"],
    ["うちは二|猫飼っている。", "猫 ねこ"],
  ])("is a suffix or a counter behind a noun or a number: %s", async (text, expected) => {
    expect(await tap(text)).toBe(expected);
  });

  it.each([
    ["ブラジル|戦先発。", "戦 せん"],
    ["バス|等公共交通機関。", "等 など"],
    ["フットサル|場予約。", "場 じょう"],
    ["グーグル|社製品を使う。", "社 しゃ"],
    ["ウイルス|薬開発。", "薬 やく"],
    ["開成|高出身だ。", "高 こう"],
    ["スマホ|字小さい。", "字 じ"],
    ["６時|頃起きた。", "頃 ころ"],
  ])("is what is read on behind a noun, or a usual suffix: %s", async (text, expected) => {
    expect(await tap(text)).toBe(expected);
  });

  it.each([
    ["十数|棟が全壊した。", "棟 とう"],
    ["何|枚を見る。", "枚 まい"],
    ["十数|年が過ぎた。", "年 ねん"],
    ["二三|人が来た。", "人 にん"],
    ["二|棟全焼した。", "二棟 とう"],
  ])("is the counter that the page has, behind any number: %s", async (text, expected) => {
    for (const lookup of [smartLookupWithOffset, autoLookupWithOffset])
      expect(await tap(text, lookup)).toBe(expected);
  });

  it.each([
    ["鳥が|数羽飛んだ。", "数 すう"],
    ["|両地域は似ている。", "両 りょう"],
    ["まれな|大科学者である。", "大 だい"],
  ])("is a prefix where nothing stands before it: %s", async (text, expected) => {
    expect(await tap(text)).toBe(expected);
  });

  it.each([
    ["|関羽は笑った。", "関 かん"],
    ["|孫策は笑った。", "孫 そん"],
    ["次郎|左衛門は笑った。", "左 さ"],
    ["|木下君が来た。", "木 き"],
    ["|野口は笑った。", "野 の"],
  ])("is read as in the name that begins with it: %s", async (text, expected) => {
    expect(await tap(text)).toBe(expected);
  });

  it.each([
    ["|星一つ見えない。", "星 ほし"],
    ["|今野球をしている。", "今 いま"],
    ["明日の|朝大阪へ行く。", "朝 あさ"],
    ["|床一面に水が流れた。", "床 ゆか"],
    ["牧場の|土深く埋めた。", "土 つち"],
    ["絵を少しの|間持っていてくれ。", "間 あいだ"],
  ])("but in no name that cuts the next word: %s", async (text, expected) => {
    expect(await tap(text)).toBe(expected);
  });

  it.each([
    ["彼女は|今学期がんばった。", "今 こん"],
    ["日本は|今大会で優勝した。", "今 こん"],
    ["法案は|今会期中に成立する。", "今 こん"],
    ["|今臨時国会で審議する。", "今 こん"],
    ["国会は|今会期中である。", "今 いま"],
    ["|今学期末だから忙しい。", "今 いま"],
    ["|今大会中止を決めた。", "今 こん"],
    ["|今大会中だけで三得点を挙げた。", "今 こん"],
    ["|今学期末で退職する。", "今 こん"],
    ["|今四半期決算の締めだ。", "今 いま"],
    ["|今大会社に勤めている。", "今 いま"],
    ["|今場所を探している。", "今 いま"],
    ["|今大変忙しい。", "今 いま"],
  ])("今 is this before a term or a tournament, else now: %s", async (text, expected) => {
    for (const lookup of [smartLookupWithOffset, autoLookupWithOffset])
      expect(await tap(text, lookup)).toBe(expected);
  });

  it.each([
    ["今学期は忙しい。", "こん"],
    ["今大会で優勝した。", "こん"],
    ["今会期中に成立する。", "こん"],
    ["国会は今会期中である。", "いま"],
    ["今場所を探している。", "いま"],
    ["今出発する。", "いま"],
    ["マンション何棟建つ。", "とう", "棟"],
  ])("has the same reading over it on the page: %s", async (text, expected, kanjiRead = "今") => {
    const all = { n5: true, n4: true, n3: true, n2: true, n1: true, nonJouyou: true };
    const kanji = { all: true, chars: new Set<string>() };
    const settings = {
      ...defaultReaderFuriganaSettings,
      sourceDefault: true,
      ruleLevels: { ...defaultReaderFuriganaSettings.ruleLevels, matchAnyKanji: all },
    };
    const html = `<p>${text}</p>`;
    const surfaces = extractSurfacesFromHtml(html, kanji);
    const shown = { includeNames: settings.showNames, includeCounters: settings.showCounters };
    const found = await resolveFuriganaBatch(surfaces, dict, ext, shown);
    const page = applyFuriganaToHtml(html, new Map(Object.entries(found)), kanji, settings);
    expect(page).toContain(`<ruby>${kanjiRead}<rt>${expected}</rt></ruby>`);
  });

  it("does without the names", async () => {
    expect(await tap("|関羽は笑った。", smartLookupWithOffset, null!)).toBe("関 せき");
    expect(await tap("|今出発する。", smartLookupWithOffset, null!)).toBe("今 いま");
  });

  it("does with names that have no counts yet, or that fail", async () => {
    const withoutCounts: ReaderSqlDb = {
      ...ext,
      getAllAsync: async <T>(sql: string, params?: unknown[]) => {
        if (/table_info/.test(sql)) return [];
        if (/name_freq/.test(sql)) throw new Error("no such column: name_freq");
        return ext.getAllAsync<T>(sql, params);
      },
    };
    const failing: ReaderSqlDb = {
      ...ext,
      getAllAsync: async <T>(sql: string, params?: unknown[]) => {
        if (/FROM names/.test(sql)) throw new Error("closed");
        return ext.getAllAsync<T>(sql, params);
      },
    };
    expect(await tap("|関羽は笑った。", smartLookupWithOffset, withoutCounts)).toBe("関 かん");
    expect(await tap("|関羽は笑った。", smartLookupWithOffset, failing)).toBe("関 せき");
    for (const names of [withoutCounts, failing])
      expect(await tap("|今出発する。", autoLookupWithOffset, names)).toBe("今 いま");
  });

  it("leaves a word of several kanji whole", async () => {
    for (const word of ["今回", "今年", "今世紀", "大企業", "数人", "両手"])
      expect((await tap(`|${word}は`))?.split(" ")[0]).toBe(word);
  });

  it("is the same in a drag", async () => {
    const drag = async (text: string, prefix = "") => {
      const found: LookupResult[] = [];
      await selectionLookup(text, dict, (result) => found.push(result), {
        prefix,
        suffix: "",
        extendedDb: ext,
      });
      return found.map(show);
    };
    expect(await drag("今出発する")).toEqual(["今 いま", "出発する しゅっぱつ"]);
    expect(await drag("条違反だ", "憲法第九")).toContain("条 じょう");
    expect((await drag("関羽は笑った"))[0]).toBe("関 かん");
  });
});
