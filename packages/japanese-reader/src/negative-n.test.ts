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
  ])("in %s stays %s", async (text, answer) => {
    expect(await taps(text)).toContain(answer);
  });

  it("is read on the page", async () => {
    const LEVELS = { n5: true, n4: true, n3: true, n2: true, n1: true, nonJouyou: true };
    const allKanji = { all: true, chars: new Set<string>() };
    const html = "<p>俺は知らん。佐渡さんも許さん。</p>";
    const words = await resolveFuriganaBatch(
      extractSurfacesFromHtml(html, allKanji),
      wrap(dict!),
      wrap(ext!),
    );
    const page = applyFuriganaToHtml(html, new Map(Object.entries(words)), allKanji, {
      ...defaultReaderFuriganaSettings,
      ruleLevels: { ...defaultReaderFuriganaSettings.ruleLevels, matchAnyKanji: LEVELS },
    }).replace(/<ruby[^>]*>(.*?)<rt>(.*?)<\/rt><\/ruby>/g, "[$1:$2]");
    expect(page).toContain("[知:し]らん");
    expect(page).toContain("[佐渡:さど]さんも[許:ゆる]さん");
  });

  it("is marked for a saved verb, and answers a drag", async () => {
    const { entry_id } = dict!
      .prepare(
        `SELECT k.entry_id FROM kanji k JOIN kana r ON r.entry_id = k.entry_id
         WHERE k.text = '知る' AND r.text = 'しる'`,
      )
      .get() as { entry_id: number };
    const { placements } = await matchBookmarksInHtml(wrap(dict!), "<p>俺は知らんぞ。</p>", {
      version: "test",
      hasEntryId: (id) => id === entry_id,
    });
    expect(
      placements.flatMap((p) => p.spans.map(([at, length]) => p.run.slice(at, at + length))),
    ).toEqual(["知らん"]);
    const [top] = await autoSelectionLookup("知らん", wrap(dict!), wrap(ext!), {
      prefix: "俺は",
      suffix: "ぞ。",
    });
    expect(top.entries[0].kanji[0].text).toBe("知る");
  });
});
