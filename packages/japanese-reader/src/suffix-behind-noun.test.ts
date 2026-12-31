/** JTN-263: which word a kanji alone is right behind another word, 中 in 会議中に and 店 in 昨日店に. */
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
import { frontOfKanji, isSuffixBehind } from "./suffix-behind-noun";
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

describe("what stands in front of a kanji", () => {
  const words: Record<string, "word" | "adverb"> = {
    会議: "word",
    昨日: "adverb",
    その日: "word",
    木: "word",
    勤務時間: "word",
  };
  const front = (before: string) => frontOfKanji(before, (word) => words[word] ?? null);

  it.each([
    ["長い会議", "noun"],
    ["新しいスマホ", "noun"],
    ["勤務時間", "noun"],
    ["昨日", "adverb"],
    ["鈴木", "kanji"],
    ["その日", null],
    ["三時間", null],
    ["３ヶ月", null],
    ["８歳", null],
    ["五", null],
    ["二時ノ", null],
    ["静かに", null],
    ["", null],
  ])("%s", (before, expected) => {
    expect(front(before)).toBe(expected);
  });

  it("is a noun in front of a suffix, and a name only before 君", () => {
    expect(isSuffixBehind("noun", "店")).toBe(true);
    expect(isSuffixBehind("adverb", "店")).toBe(false);
    expect(isSuffixBehind("kanji", "君")).toBe(true);
    expect(isSuffixBehind("kanji", "店")).toBe(false);
  });
});

describe.skipIf(!hasBothDbs)("a kanji alone behind another word", () => {
  const dict = hasBothDbs ? open(DICT_DB_PATH) : null!;
  const ext = hasBothDbs ? open(EXT_DB_PATH) : null!;
  const kanji = { all: true, chars: new Set<string>() };
  const all = { n5: true, n4: true, n3: true, n2: true, n1: true, nonJouyou: true };

  /** The reading of the kanji behind the | in a tap, in automatic and in word mode. */
  const tapped = async (marked: string) => {
    const at = marked.indexOf("|");
    const answers = [autoLookupWithOffset, smartLookupWithOffset].map(async (lookup) => {
      const [found] = await lookup(marked.replace("|", ""), at, dict, ext);
      return `${found?.matchedText} ${found?.entries[0]?.kana[0]?.text}`;
    });
    return Promise.all(answers);
  };
  const page = async (marked: string, showNames = false) => {
    const settings = {
      ...defaultReaderFuriganaSettings,
      showNames,
      ruleLevels: { ...defaultReaderFuriganaSettings.ruleLevels, matchAnyKanji: all },
    };
    const html = `<p>${marked.replace("|", "")}</p>`;
    const surfaces = extractSurfacesFromHtml(html, kanji);
    const shown = { includeNames: showNames, includeCounters: false };
    const found = await resolveFuriganaBatch(surfaces, dict, ext, shown);
    return applyFuriganaToHtml(html, new Map(Object.entries(found)), kanji, settings);
  };
  const expectBoth = async (marked: string, reading: string) => {
    const literal = marked[marked.indexOf("|") + 1];
    expect(await tapped(marked)).toEqual([`${literal} ${reading}`, `${literal} ${reading}`]);
    const ruby = `<ruby>${literal}<rt>${reading}</rt></ruby>`;
    for (const names of [false, true]) expect(await page(marked, names)).toContain(ruby);
  };

  it.each([
    ["会議|中に寝た。", "ちゅう"],
    ["ダイエット|中なの？", "ちゅう"],
    ["トム|君が来た。", "くん"],
    ["佐藤|君、宿題やった？", "くん"],
    ["予算|内でおさめる。", "ない"],
    ["勤務時間|内に終える。", "ない"],
    ["経営者|側の意見だ。", "がわ"],
    ["試合|後、彼は泣いた。", "ご"],
    ["日米|間の戦争だ。", "かん"],
    ["ステージ|上で泣いた。", "じょう"],
    ["ウクライナ|人ですか。", "じん"],
    ["フランス語|力は伸びない。", "りょく"],
  ])("is a common suffix behind a noun: %s", expectBoth);

  it.each([
    ["ブラジル|戦は明日だ。", "せん"],
    ["観光|者が増えた。", "しゃ"],
    ["新しいスマホ|代に消えた。", "だい"],
    ["トヨタ|車を運転する。", "しゃ"],
    ["フォード|社の車だ。", "しゃ"],
    ["歌舞伎|界では有名だ。", "かい"],
    ["サイト|名が長い。", "めい"],
    ["フットサル|場は近い。", "じょう"],
  ])("is a rare one where the usual word is read kun: %s", expectBoth);

  it.each([
    ["スマホ|代高いね。", "だい"],
    ["ホテル|側説明した。", "がわ"],
    ["トヨタ|車購入した。", "しゃ"],
    ["ブラジル|戦先発が決まる。", "せん"],
    ["鈴木|様到着しました。", "さま"],
    ["チョコ|味食べたい。", "あじ"],
  ])("is the same before another kanji: %s", expectBoth);

  it.each([
    ["昨日|君言ったよね。", "きみ"],
    ["今度|店行こうよ。", "みせ"],
    ["結局|金払うのは俺だ。", "かね"],
    ["去年|兄結婚した。", "あに"],
    ["昨日|店に行った。", "みせ"],
    ["最近|車を買った。", "くるま"],
    ["昨夜|君は遅かった。", "きみ"],
    ["その日|家にいた。", "いえ"],
    ["午前中|家にいた。", "いえ"],
  ])("is the usual word behind an adverb or a time: %s", expectBoth);

  it.each([
    ["抹茶|味にする。", "あじ"],
    ["返信|気は進まない。", "き"],
    ["スマホ|字は小さい。", "じ"],
    ["空港|等で売る。", "など"],
    ["小川|様は元気だ。", "さま"],
    ["二年|前に死んだ。", "まえ"],
    ["戦争|前は静かだった。", "まえ"],
    ["負け犬|女は嫌だ。", "おんな"],
  ])("stays the usual word where the suffix is not meant: %s", async (marked, reading) => {
    const literal = marked[marked.indexOf("|") + 1];
    expect(await page(marked)).toContain(`<ruby>${literal}<rt>${reading}</rt></ruby>`);
    for (const answer of await tapped(marked))
      if (answer.startsWith(`${literal} `)) expect(answer).toBe(`${literal} ${reading}`);
  });

  it("is ご over 後 before に, but あと in 後で", async () => {
    expect(await page("日本に帰国|後に会った。")).toContain("<ruby>後<rt>ご</rt></ruby>に");
    expect(await page("荷物|後で取りに行く。")).toContain("<ruby>後<rt>あと</rt></ruby>で");
  });

  it("leaves a word of the dictionary whole", async () => {
    expect((await tapped("日本|人は多い。"))[0]).toBe("日本人 にほんじん");
    expect(await page("一日|中寝た。")).toContain("<ruby>一日中<rt>いちにちじゅう</rt></ruby>");
  });

  it("is the same in a drag", async () => {
    const found: LookupResult[] = [];
    await selectionLookup("会議中に", dict, (result) => found.push(result), {
      prefix: "長い",
      suffix: "寝た。",
      extendedDb: ext,
    });
    const shown = found.map(({ matchedText, entries }) => [matchedText, entries[0]?.kana[0]?.text]);
    expect(shown).toContainEqual(["中", "ちゅう"]);
  });
});
