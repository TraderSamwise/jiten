/** JTN-297: 知らん is 知らない, and さん, なん, もん and the ん before だ are none. */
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
import { isNoNegativeInN, NEGATIVE_N_REASON } from "./negative-n";

describe("the rules for ん", () => {
  const verbs = (surface: string) =>
    deinflect(surface)
      .filter(({ reasons }) => reasons[0] === NEGATIVE_N_REASON)
      .map(({ word }) => word);

  it.each([
    ["知らん", "知る"],
    ["読まん", "読む"],
    ["許さん", "許す"],
    ["逃がさん", "逃がす"],
    ["見えん", "見える"],
    ["出ん", "出る"],
    ["捨てん", "捨てる"],
    ["行かんかった", "行く"],
    ["結ばん", "結ぶ"],
    ["できん", "できる"],
    ["せん", "する"],
  ])("%s is of %s", (surface, verb) => {
    expect(verbs(surface)).toContain(verb);
  });

  it.each([
    "嫁さん",
    "強いん",
    "変わってん",
    "寝てん",
    "来てん",
    "言いなさん",
    "見なさん",
    "たくさん",
    "みかん",
    "くらん",
    "店ん",
  ])("%s is of none", (surface) => {
    expect(verbs(surface)).toEqual([]);
  });
});

describe("where it is something else", () => {
  it.each([
    ["", "手をつかん", "だ", true],
    ["", "恐がらん", "でも", false],
    ["しっかり", "せん", "と", false],
    ["佐", "渡さん", "が", true],
    ["絶対", "許さん", "ぞ", false],
    ["心", "配せん", "で", true],
    ["", "負けん", "気が強い", true],
    ["", "知らん", "ふりをした", true],
    ["比べ", "物にならん", "。", true],
    ["", "買わん", "と欲する", true],
    ["荷物を", "渡さん", "ぞ", false],
    ["", "寝ん", "ね", true],
    ["", "空かん", "を", true],
    ["", "言えん", "ね", false],
    ["", "暴れん", "坊", true],
    ["", "押入れん", "中", true],
    ["お", "いらん", "が", true],
    ["そんなの", "いらん", "。", false],
    ["か", "くれん", "ぼ", true],
    ["教えて", "くれん", "か", false],
    ["何も", "せん", "。", false],
    ["東京の", "せん", "せい", true],
    ["この", "せん", "で", true],
    ["十", "せん", "の", true],
    ["勉強", "せん", "と", false],
    ["な", "おらん", "。", true],
    ["誰も", "おらん", "だろう", false],
    ["", "おらん", "とこ", true],
    ["もう", "できん", "。", false],
    ["", "言わん", "でいい", false],
  ])("%s[%s]%s: %s", (before, surface, after, isIt) => {
    expect(isNoNegativeInN(surface, before, surface + after)).toBe(isIt);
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
  /** The answers over a sentence, each once: "知らん 知る". */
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
    ["そんなことは知らん。", "知らん 知る"],
    ["気に入らんな。", "気に入らん 気に入る"],
    ["何も言わんでいい。", "言わん 言う"],
    ["見えん！", "見えん 見える"],
    ["行かんかった。", "行かんかった 行く"],
    ["そんなのいらん。", "いらん 要る"],
    ["誰も教えてくれん。", "くれん 呉れる"],
    ["気にせんでくれ。", "せん 為る"],
    ["もうできん。", "できん 出来る"],
    ["早くせんか。", "せん 為る"],
    ["絶対許さん。", "許さん 許す"],
    ["絶対許せん。", "許せん 許す"],
    ["ちゃんとせんか。", "せん 為る"],
    ["うまくいかん。", "いかん 行かん"],
    ["それはいかん。", "いかん 行かん"],
    ["早くしなきゃいかん。", "いかん 行かん"],
    ["敵を払わんとした。", "払わん 払う"],
    ["君を迎へん。", "迎へん 迎える"],
  ])("in %s is %s", async (text, answer) => {
    expect(await taps(text)).toContain(answer);
  });

  it.each([
    ["今から行くんだ。", "んだ のだ"],
    ["手をつかんだ。", "つかんだ 掴む"],
    ["結果のいかんによらず。", "いかんによらず 如何によらず"],
    ["せんべいを食べる。", "せんべい 煎餅"],
    ["結果いかんで決まる。", "いかんで 如何で"],
    ["死んだ。", "死んだ 死ぬ"],
    ["ここにせんぞの墓がある。", "せんぞ 先祖"],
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
    ["俺は知らん。", "[知:し]らん"],
    ["佐渡さんも許さん。", "[佐渡:さど]さんも[許:ゆる]さん"],
    ["彼は来てんの？", "[来:き]てん"],
    ["彼は来られん。", "[来:こ]られん"],
    ["彼は来れん。", "[来:こ]れん"],
    ["彼を来させん。", "[来:こ]させん"],
    ["彼は来んかった。", "[来:こ]んかった"],
    ["彼は来られんかった。", "[来:こ]られんかった"],
    ["誰も来れんかった。", "[来:こ]れんかった"],
    ["彼を来させんかった。", "[来:こ]させんかった"],
    ["彼は来ません。", "[来:き]ません"],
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
    ["俺は知らんぞ。", "知る", "しる", ["知らん"]],
    ["心配せんでいい。", "心配", "しんぱい", ["心配"]],
    ["反対せんよ。", "反対", "はんたい", ["反対"]],
    ["負けん気が強い。", "負けん気", "まけんき", ["負けん気"]],
    ["手をつかんだ。", "掴む", "つかむ", ["つかんだ"]],
    ["知らんふりをした。", "知らん振り", "しらんふり", ["知らんふり"]],
  ])("in %s marks a saved %s (%s): %j", async (text, word, reading, painted) => {
    expect(await marked(text, word, reading)).toEqual(painted);
  });

  it("answers a drag", async () => {
    const drag = async (prefix: string, text: string, suffix: string) =>
      (await autoSelectionLookup(text, wrap(dict!), wrap(ext!), { prefix, suffix }))[0];
    expect((await drag("俺は", "知らん", "ぞ。")).entries[0].kanji[0].text).toBe("知る");
    expect((await drag("赤い", "せん", "を引く。")).entries[0].kanji[0]?.text).not.toBe("為る");
  });
});
