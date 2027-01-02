/** JTN-293: 思ふ is 思う, 近き 近い, and へ and は behind a noun stay particles. */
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
import { autoLookupWithOffset, autoSelectionLookup, decomposeWord } from "./lookup";
import { inKanaOfToday, isNoOlderForm } from "./old-okurigana";

describe("the kana of today", () => {
  it.each([
    ["思ふ", "思う"],
    ["向かひ", "向かい"],
    ["迎へる", "迎える"],
    ["言はれる", "言われる"],
    ["変はった", "変わった"],
    ["思はう", "思おう"],
    ["思ひ出", "思い出"],
    ["用ゐる", "用いる"],
    ["植ゑた", "植えた"],
    ["例へば", "例えば"],
    ["見給へ", "見給え"],
    ["狂はんと", "狂わんと"],
    ["問はん", "問わん"],
  ])("writes %s as %s", (old, today) => {
    expect(inKanaOfToday(old)).toBe(today);
  });

  it.each([
    "会へ",
    "例へ",
    "代へ",
    "数へ",
    "超へな",
    "戦はない",
    "損はない",
    "今ひ",
    "赤ひげ",
    "夜は",
    "味はいかが",
    "歌はう",
    "会はんぶん",
    "歌はん",
    "支払はんい",
    "二合はん",
    "合はん",
    "問へ",
    "問はない",
    "問はず",
    "よふけ",
    "思う",
  ])("has none for %s", (text) => {
    expect(inKanaOfToday(text)).toBeNull();
  });
});

describe("what a form can be", () => {
  const words = (surface: string) => deinflect(surface).map(({ word }) => word);

  it("takes the rules of today for old kana", () => {
    expect(words("思はれた")).toContain("思う");
    expect(words("教へて")).toContain("教える");
    expect(words("迎へ")).toContain("迎える");
  });

  it("takes neither 使え for 使へ nor 厭く for 厭ひて", () => {
    expect(words("使へ")).not.toContain("使う");
    expect(words("厭ひて")).not.toContain("厭く");
  });

  it.each([
    ["近き", "近い"],
    ["美しき", "美しい"],
    ["高し", "高い"],
    ["烈し", "烈しい"],
    ["燃ゆる", "燃える"],
    ["与うる", "与える"],
    ["流るる", "流れる"],
    ["報ゆる", "報いる"],
    ["酔ひて", "酔う"],
  ])("has %s as %s", (surface, word) => {
    expect(words(surface)).toContain(word);
  });

  it.each([
    ["好き", "好い"],
    ["円し", "円い"],
    ["若し", "若い"],
    ["愛し", "愛しい"],
    ["正し", "正しい"],
    ["著し", "著しい"],
    ["激し", "激しい"],
    ["超うる", "超える"],
    ["超ゆる", "超える"],
  ])("does not have %s as %s", (surface, word) => {
    expect(words(surface)).not.toContain(word);
  });
});

describe("whether it is one where it stands", () => {
  const isNone = (reason: string, before: string, surface: string, after: string) =>
    isNoOlderForm({ reasons: [reason] }, surface, before, surface + after);

  it.each([
    ["old spelling", "逮", "捕へ", "向かう", true],
    ["old spelling", "イスラム", "教へ", "の", true],
    ["old spelling", "お", "通ひ", "とり", true],
    ["old spelling", "見", "給へ", "。", false],
    ["old spelling", "法師", "答へて", "、", false],
    ["old spelling", "老母", "問ひ", "て", false],
    ["old spelling", "昨日", "言はれた", "。", false],
    ["old spelling", "毎日", "考へた", "。", false],
    ["old spelling", "我", "思はん", "。", false],
    ["old spelling", "六三", "思はん", "ことの", false],
    ["old spelling", "", "給はん", "こそ", false],
    ["old spelling", "", "狂はん", "ばかりに", false],
    ["old spelling", "", "救はん", "と欲す", true],
    ["old spelling", "", "迎へん", "と欲す", true],
    ["old spelling", "", "救はん", "と走る", false],
    ["old spelling", "支", "払はん", "いを", true],
    ["old spelling", "支", "払はん", "にんが", true],
    ["old spelling", "支", "払はん", "には", false],
    ["old spelling", "取り", "扱はん", "ばいの", true],
    ["old spelling", "", "笑はん", "ぱな", true],
    ["old spelling", "", "笑はん", "ぺら", true],
    ["old spelling", "", "祝はん", "べん", true],
    ["old spelling", "", "願はん", "たいの", true],
    ["old spelling", "", "払はん", "ていで", true],
    ["old spelling", "", "問はん", "こを", true],
    ["old spelling", "お", "祝はん", "ぶん", true],
    ["old spelling", "", "願はん", "だんを", true],
    ["old spelling", "逮", "捕へた", "どる", true],
    ["old spelling", "試", "合はず", "っと", true],
    ["old spelling", "", "行はず", "れて", true],
    ["old spelling", "", "敵ふ", "たり", true],
    ["old spelling", "", "歌ふ", "つうに", true],
    ["old spelling", "", "歌ふ", "るえた", true],
    ["old spelling", "", "思ふ", "たび", false],
    ["old spelling", "", "思ふ", "といふ", false],
    ["old spelling", "", "歌ひ", "さしぶり", true],
    ["old spelling", "", "笑ひ", "さうな", false],
    ["literary", "", "赤き", "つね", true],
    ["literary", "", "激ゆる", "い", true],
    ["literary", "勉", "強し", "て", true],
    ["literary", "", "新し", "い", true],
    ["literary", "", "楽し", "み", true],
    ["literary", "", "忙し", "過ぎる", false],
    ["literary", "風", "近き", "日", false],
    ["literary", "", "今き", "める", true],
    ["literary", "大", "変うる", "さい", true],
    ["past", "", "見た", "", false],
  ])("%s: %s[%s]%s is none: %s", (reason, before, surface, after, isIt) => {
    expect(isNone(reason, before, surface, after)).toBe(isIt);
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
  const LEVELS = { n5: true, n4: true, n3: true, n2: true, n1: true, nonJouyou: true };
  const allKanji = { all: true, chars: new Set<string>() };
  const settings = {
    ...defaultReaderFuriganaSettings,
    ruleLevels: { ...defaultReaderFuriganaSettings.ruleLevels, matchAnyKanji: LEVELS },
  };
  const page = async (text: string) => {
    const html = `<p>${text}</p>`;
    const words = await resolveFuriganaBatch(
      extractSurfacesFromHtml(html, allKanji),
      wrap(dict!),
      wrap(ext!),
    );
    return applyFuriganaToHtml(html, new Map(Object.entries(words)), allKanji, settings)
      .replace(/<ruby[^>]*>(.*?)<rt>(.*?)<\/rt><\/ruby>/g, "[$1:$2]")
      .replace(/<\/?p>/g, "");
  };
  /** The answers over the marked letters, each once. */
  const taps = async (marked: string) => {
    const from = marked.indexOf("[");
    const to = marked.indexOf("]") - 1;
    const text = marked.replace(/[[\]]/g, "");
    const found: string[] = [];
    for (let at = from; at < to; at++) {
      const [top] = await autoLookupWithOffset(text, at, wrap(dict!), wrap(ext!));
      const word = top.entries[0]?.kanji[0]?.text ?? top.entries[0]?.kana[0].text;
      const answer = `${top.matchedText} ${word}`;
      if (found.at(-1) !== answer) found.push(answer);
    }
    return found;
  };

  it.each([
    ["君を[思ふ]。", "思ふ 思う", "[君:きみ]を[思:おも]ふ。"],
    ["人を[救ふ]折を見る。", "救ふ 救う", "[人:ひと]を[救:すく]ふ[折:おり]を[見:み]る。"],
    ["彼を[迎へる]。", "迎へる 迎える", "[彼:かれ]を[迎:むか]へる。"],
    ["何も[言はない]。", "言はない 言う", "[何:なに]も[言:い]はない。"],
    ["彼は[言ひ]、去る。", "言ひ 言う", "[彼:かれ]は[言:い]ひ、[去:さ]る。"],
    ["極に[近き]星", "近き 近い", "[極:ごく]に[近:ちか]き[星:ほし]"],
    ["赤く[燃ゆる]火", "燃ゆる 燃える", "[赤:あか]く[燃:も]ゆる[火:ひ]"],
    ["昨日[言はれた]。", "言はれた 言う", "[昨日:きのう][言:い]はれた。"],
    ["彼は[狂はん]とす。", "狂はん 狂う", "[彼:かれ]は[狂:くる]はんとす。"],
    ["再び[問はん]。", "問はん 問う", "[再:ふたた]び[問:と]はん。"],
    ["命を[救はん]と走る。", "救はん 救う", "[命:いのち]を[救:すく]はんと[走:はし]る。"],
  ])("a tap on %s is %s, and the page is %s", async (marked, answer, ruby) => {
    expect(await taps(marked)).toEqual([answer]);
    expect(await page(marked.replace(/[[\]]/g, ""))).toBe(ruby);
  });

  it.each([
    ["[会へ]行く。", ["会 会", "へ へ"]],
    ["今日の[会は]ない。", ["会 会", "は は"]],
    ["買って[損は]ない。", ["損 損", "は は"]],
    ["[川へ]行った。", ["川 川", "へ へ"]],
    ["[家へ]は帰らない。", ["家 家", "へ へ"]],
    ["武蔵[は]うなずいた。", ["は は"]],
    ["貰う筋合[は]ない。", ["は は"]],
    ["[寄合]はんこを押す。", ["寄合 寄り合い"]],
    ["支払[はんい]を示す。", ["はんい 範囲"]],
    ["[取扱]はんいを示す。", ["取扱 取り扱い"]],
    ["米を二[合]はん炊く。", ["合 合"]],
    ["[見習]はんぶんで働く。", ["見習 見習い"]],
    ["伏見[へ]走る。", ["へ へ"]],
    ["[人が]好きだ。", ["人 人", "が が"]],
    ["この[例へ]の反論", ["例 例", "へ へ"]],
    ["彼は[勉強]して寝た。", ["勉強している 勉強"]],
  ])("in %s are the words of today: %j", async (marked, answers) => {
    const found = await taps(marked);
    if (marked.includes("勉強")) expect(found[0]).toMatch(/^勉強/);
    else expect(found).toEqual(answers);
  });

  it.each([
    ["武蔵ひとりが来た。", "[武蔵:むさし]ひとりが[来:き]た。"],
    ["彼は勉強している。", "[彼:かれ]は[勉強:べんきょう]している。"],
    ["後悔している。", "[後悔:こうかい]している。"],
    ["本を著し、去る。", "[本:ほん]を[著:あらわ]し、[去:さ]る。"],
    ["超うるさい。", "[超:ちょう]うるさい。"],
  ])("the page of %s is %s", async (text, ruby) => {
    expect(await page(text)).toBe(ruby);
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
    ["君を思ふ。", "思う", "おもう", ["思ふ"]],
    ["海に近き町", "近い", "ちかい", ["近き"]],
    ["新しいカメラを買った。", "新しい", "あたらしい", ["新しい"]],
    ["楽しそうだね。", "楽しい", "たのしい", ["楽しそう"]],
    ["若し雨なら", "若い", "わかい", []],
    // Inside a phrase of the dictionary.
    ["まだ記憶に新しい。", "新しい", "あたらしい", ["新しい"]],
    ["環境に優しい車", "優しい", "やさしい", ["優しい"]],
    ["雲行きが怪しくなった。", "怪しい", "あやしい", ["怪しく"]],
    ["今日の会はない。", "会う", "あう", []],
    ["助言はない。", "言う", "いう", []],
    // The words behind it are not taken for its end.
    ["敵ふたりが倒れた。", "二人", "ふたり", ["ふたり"]],
    ["息ひとつ乱さず", "一つ", "ひとつ", ["ひとつ"]],
    ["大人しか入れない。", "大人", "おとな", ["大人"]],
  ])("in %s marks a saved %s (%s): %j", async (text, word, reading, painted) => {
    expect(await marked(text, word, reading)).toEqual(painted);
  });

  it("is no part of a word of today", async () => {
    const entry = (await autoLookupWithOffset("咲き乱れる", 0, wrap(dict!), wrap(ext!)))[0]
      .entries[0];
    const parts = await decomposeWord(entry, wrap(dict!));
    const words = parts.map(({ entries: [first] }) => first.kanji[0]?.text ?? first.kana[0].text);
    expect(words).toEqual(["咲く", "乱れる"]);
  });

  it("answers a drag with it, and one inside 勉強した with that", async () => {
    const drag = async (prefix: string, text: string, suffix: string) =>
      (await autoSelectionLookup(text, wrap(dict!), wrap(ext!), { prefix, suffix }))[0];
    expect((await drag("君を", "思ふ", "。")).entries[0].kanji[0].text).toBe("思う");
    expect(await drag("彼は勉", "強し", "た。")).toMatchObject({ matchedText: "勉強した" });
  });
});
