/**
 * Words saved from the reader on 2026-11-08 that then showed no highlight.
 *
 * Each case does what the device does: tap the word, bookmark the entry the tap
 * returned, then ask the matcher where it would paint. Nine words were reported
 * and eight were painted nowhere, for two unrelated reasons that these tests
 * separate — a kana-spelling rule written for 事/こと, and a whole-run
 * segmentation that one stretch of text can destabilise from a distance.
 *
 * Both rules are deliberate and both stay; what changes is how far they reach.
 * The guards here are the cases they exist for — 事 must still not light up
 * every こと — see docs/reader-lookup-decisions.md.
 */
import Database from "better-sqlite3";
import { afterAll, describe, expect, it } from "vitest";

import { DICT_DB_PATH, EXT_DB_PATH, hasBothDbs } from "../../../test/dictionary-db";
import {
  analyseHtmlForBookmarks,
  matchBookmarksInHtml,
  paintedBookmarkSpans,
  segmentRun,
} from "./bookmarks";
import { smartLookupWithOffset } from "./lookup";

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

/** Tap `word` in `text`, save what came back, and report what gets painted. */
async function paintedAfterSaving(text: string, word: string): Promise<string[]> {
  const [top] = await smartLookupWithOffset(text, text.indexOf(word), wrap(dict!), wrap(ext!));
  const saved = new Set((top?.entries ?? []).map((e) => e.id));
  const match = await matchBookmarksInHtml(wrap(dict!), `<p>${text}</p>`, {
    version: "test",
    hasEntryId: (id) => saved.has(id),
  });
  return match.placements.flatMap((p) =>
    p.spans.map(([start, len]) => p.run.slice(start, start + len)),
  );
}

describe.skipIf(!hasBothDbs)("a word the page writes in kana is never painted", () => {
  /**
   * `matchAnalysedBookmarks` used to drop every kana match of an entry the
   * dictionary also writes in kanji. The rule exists so that a bookmarked 事
   * does not light up every こと — but it fired on any word the page happens to
   * spell in kana, and this novel spells most of its adverbs that way. Seven of
   * the nine reported words landed here.
   *
   * `uk` ("usually written in kana") does not separate them: 事 carries it too,
   * and 襖 and 取り繕う do not carry it and were still dropped. What separates
   * them is the small closed class of formal nouns that have grammaticalised,
   * which is what the rule was written for in the first place.
   */
  const SAVED_IN_KANA: Record<string, { text: string; word: string }> = {
    くくる: { text: "そういう言葉でくくることに何の意味があるのか。", word: "くくる" },
    かえって: {
      text: "その無関心さがかえって不思議な居心地のよさをかもしだしていた。",
      word: "かえって",
    },
    ふすま: { text: "障子やふすまでさえも、閉めていると", word: "ふすま" },
    すなわち: { text: "すなわち——俺とは簡単に寝ないこと。", word: "すなわち" },
    せいぜい: { text: "言えることはせいぜいひとつしかない。", word: "せいぜい" },
    よほど: { text: "今夜の俺はよほど頼りなく見えたらしい。", word: "よほど" },
    とりつくろう: { text: "その場を適当にとりつくろうこともできない", word: "とりつくろう" },
  };
  for (const [name, c] of Object.entries(SAVED_IN_KANA)) {
    it(`${name} is painted where it was saved`, async () => {
      expect(await paintedAfterSaving(c.text, c.word)).toContain(c.word);
    });
  }

  /**
   * The guard. These are the words the rule exists for: formal nouns that are
   * grammar far more often than they are the noun, so a page full of them is
   * not evidence the saved word is meant. Saving 事 must not light up こと.
   */
  const GRAMMATICALISED: Record<string, { text: string; kana: string; kanji: string }> = {
    こと: { text: "そういうことがあるということだ。", kana: "こと", kanji: "事" },
    もの: { text: "そういうものだと思っていた。", kana: "もの", kanji: "物" },
    とき: { text: "そのときはわからなかった。", kana: "とき", kanji: "時" },
    ところ: { text: "いまのところ問題はない。", kana: "ところ", kanji: "所" },
    わけ: { text: "そういうわけではない。", kana: "わけ", kanji: "訳" },
    ため: { text: "そのためにきたのだ。", kana: "ため", kanji: "為" },
  };
  for (const [name, c] of Object.entries(GRAMMATICALISED)) {
    it(`saving ${c.kanji} does not light up ${name}`, async () => {
      const ids = (
        dict!.prepare(`SELECT entry_id FROM kanji WHERE text = ?`).all(c.kanji) as {
          entry_id: number;
        }[]
      ).map((r) => r.entry_id);
      const match = await matchBookmarksInHtml(wrap(dict!), `<p>${c.text}</p>`, {
        version: "test",
        hasEntryId: (id) => ids.includes(id),
      });
      const painted = match.placements.flatMap((p) =>
        p.spans.map(([start, len]) => p.run.slice(start, start + len)),
      );
      expect(painted).not.toContain(c.kana);
    });
  }

  it("the same words written in kanji are painted", async () => {
    expect(
      await paintedAfterSaving("そういう言葉で括ることに何の意味があるのか。", "括る"),
    ).toEqual(["括る"]);
    expect(await paintedAfterSaving("障子や襖でさえも、閉めていると", "襖")).toEqual(["襖"]);
  });

  it("the segmenter is not what stops them — it confirms ふすま", async () => {
    const analysis = await analyseHtmlForBookmarks(
      wrap(dict!),
      "<p>障子やふすまでさえも、閉めていると</p>",
    );
    const confirmed = [...analysis.occurrences.values()]
      .flat()
      .map(({ standing }) => standing.surface);
    expect(confirmed).toContain("ふすま");
  });
});

describe.skipIf(!hasBothDbs)("a bookmark un-placed by text elsewhere in the run", () => {
  /**
   * The eighth word, 植物, is written in kanji and so clears the rule above. It
   * was dropped by the other gate — "the characters have to be a word HERE".
   *
   * `segmentRun` is a whole-run DP maximising the sum of squared segment
   * lengths, and `best[i]` depends on the entire suffix after `i`. 物の名 and
   * 前に are both real entries, and 9 + 4 beat 物 + の + 名前 at 1 + 1 + 4, so
   * adding 「に詳しかった」 to the end of the sentence moved a boundary at the
   * start of it and destroyed 植物 — a split straight through the middle of a
   * two-kanji run, which is the signal the segmenter now refuses.
   */
  const isWord = (surface: string) =>
    !!dict!
      .prepare(
        `SELECT 1 FROM kanji WHERE text = ? UNION ALL SELECT 1 FROM kana WHERE text = ? LIMIT 1`,
      )
      .get(surface, surface);

  const split = (text: string): string[] => {
    const parts: string[] = [];
    let at = 0;
    for (const length of segmentRun([...text], isWord)) {
      parts.push(text.slice(at, at + length));
      at += length;
    }
    return parts;
  };

  it("splits 植物 off correctly on its own", () => {
    expect(split("植物の名前だ。")).toEqual(["植物", "の", "名前", "だ", "。"]);
  });

  it("keeps it when the sentence continues", () => {
    expect(split("植物の名前に詳しかった。")).toContain("植物");
  });

  it("paints the saved word in both sentences", async () => {
    expect(await paintedAfterSaving("植物の名前だ。", "植物")).toContain("植物");
    expect(await paintedAfterSaving("夏姫さんは植物の名前に詳しかった。", "植物")).toContain(
      "植物",
    );
  });
});

describe.skipIf(!hasBothDbs)("controls: words that do paint on those same pages", () => {
  it("paints 無関心, 障子 and 至るまで", async () => {
    expect(
      await paintedAfterSaving(
        "その無関心さがかえって不思議な居心地のよさをかもしだしていた。",
        "無関心",
      ),
    ).toEqual(["無関心"]);
    expect(await paintedAfterSaving("障子やふすまでさえも、閉めていると", "障子")).toEqual([
      "障子",
    ]);
    expect(
      await paintedAfterSaving("組んだ脚はつま先に至るまですっきりと伸び、", "至るまで"),
    ).toEqual(["至るまで"]);
  });
});

describe.skipIf(!hasBothDbs)("a word with a kanji outside the first plane or a variant", () => {
  it.each([
    ["子供を𠮟るな。", "𠮟る", ["𠮟る"]],
    ["先生に𠮟られた。", "𠮟られた", ["𠮟られた"]],
    ["昼は𠮷野家で食べた。", "𠮷野家", ["𠮷野家"]],
    ["美しい上﨟が居る。", "上﨟", ["上﨟"]],
  ])("is painted in %s", async (text, word, painted) => {
    expect(await paintedAfterSaving(text, word)).toEqual(painted);
  });
});

/** Save `word` from a page of today, and report what an old book has painted for it. */
describe.skipIf(!hasBothDbs)("a saved word that the page has in old forms", () => {
  const paintedFor = async (text: string, word: string) => {
    const { entry_id } = dict!
      .prepare(
        `SELECT k.entry_id FROM kanji k JOIN entries e ON e.id = k.entry_id
         WHERE k.text = ? ORDER BY e.common DESC, k.id`,
      )
      .get(word) as { entry_id: number };
    const { placements } = await matchBookmarksInHtml(wrap(dict!), `<p>${text}</p>`, {
      version: "test",
      hasEntryId: (id) => id === entry_id,
    });
    return placements.flatMap((p) => p.spans.map(([at, length]) => p.run.slice(at, at + length)));
  };

  it.each([
    ["多くの讀者が居る。", "読者", ["讀者"]],
    ["仕事を引繼いだ。", "引き継ぐ", ["引繼いだ"]],
    ["學校へ行く。", "学校", ["學校"]],
    ["樣々な聲。", "様々", ["樣々"]],
    // 子 is no word of its own in 樣子.
    ["戰後の樣子を見た。", "子", []],
  ])("in %s, %s", async (text, word, painted) => {
    expect(await paintedFor(text, word)).toEqual(painted);
  });
});

describe.skipIf(!hasBothDbs)("a word is not cut by a longer piece beside it (JTN-295)", () => {
  /** Saves the word in brackets as a tap there finds it, and reports the marks that touch it. */
  async function marksOn(marked: string): Promise<string[]> {
    const at = marked.indexOf("[");
    const text = marked.replace(/[[\]]/g, "");
    const end = marked.indexOf("]") - 1;
    const [top] = await smartLookupWithOffset(text, at, wrap(dict!), wrap(ext!));
    const { placements } = await matchBookmarksInHtml(wrap(dict!), `<p>${text}</p>`, {
      version: "test",
      hasEntryId: (id) => top.entries[0].id === id,
    });
    return paintedBookmarkSpans(text, placements)
      .filter((span) => span.start < end && at < span.end)
      .map(({ surface }) => surface);
  }

  it.each([
    // A phrase may not begin inside a compound.
    "明日は[天気]がいいです。",
    "午前中彼に[電話]をして話した。",
    "もう少し[時間]がないのだ。",
    "[囚人]たちは脱獄を試みた。",
    // Kana may not begin inside a form.
    "７時半までに[寝なければ]ならない。",
    "早く見て[来た]まえ。",
    "悪魔が[話した]んだ。",
    "この世に[怖い]ものなんてない。",
    "もう家に[帰らなければ]ならない。",
    "毎日[寝なければ]ならない。",
    // Nothing may end inside a compound.
    "警察はその[事故]を調査した。",
    "この次のお[手紙]で知らせる。",
    "ご[用件]は何ですか。",
    "浜につくのに、２[時間]かかった。",
  ])("%s", async (marked) => {
    expect(await marksOn(marked)).toEqual([/\[(.*)\]/.exec(marked)![1]]);
  });

  it.each([
    "[その時]彼は来た。",
    "[３年]後に戦争が始まった。",
    "[毎朝]励みになる。",
    "毎朝[散歩]をする。",
    "[台所]で料理をした。",
    "彼は[しばらくの間]歩きつづけた。",
    "山道をその間[歩いた]。",
    "早く[食べ]てもいいですか。",
  ])("%s stays", async (marked) => {
    expect(await marksOn(marked)).toEqual([/\[(.*)\]/.exec(marked)![1]]);
  });
});

describe.skipIf(!hasBothDbs)("what is left beside a word that is whole again", () => {
  it.each([
    ["時間がないのだ", ["時間", "が", "ない", "のだ"]],
    ["大事はない", ["大事", "は", "ない"]],
    ["彼女のことで", ["彼女", "の", "こと", "で"]],
    ["安い本はないですか", ["安い", "本", "は", "ない", "ですか"]],
    ["熱はないですね", ["熱", "は", "ない", "です", "ね"]],
    // 朝食, 先行 and 夜行 are words, and not here.
    ["朝食べたパン", ["朝", "食べた", "パン"]],
    ["先行ってください", ["先", "行って", "ください"]],
    ["夜行った", ["夜", "行った"]],
    ["旅人らしい", ["旅人", "らしい"]],
    // 話して is no form of 話す there.
    ["電話してみる", ["電話して", "電話", "みる"]],
    ["家に帰らなければならない", ["家", "に", "帰らなければ", "ならない"]],
    // The words that these letters are elsewhere.
    ["のこで切る", ["のこ", "で", "切る"]],
    ["はなが咲く", ["はな", "が", "咲く"]],
  ])("%s", async (text, words) => {
    const { occurrences } = await analyseHtmlForBookmarks(wrap(dict!), `<p>${text}</p>`);
    const pieces = [...occurrences.values()].flat();
    expect(pieces.map(({ start, length }) => text.slice(start, start + length))).toEqual(words);
  });
});

describe.skipIf(!hasBothDbs)(
  "a word in kana that is cut out of others is no piece (JTN-303)",
  () => {
    const split = async (text: string) => {
      const { occurrences } = await analyseHtmlForBookmarks(wrap(dict!), `<p>${text}</p>`);
      const pieces = [...occurrences.values()].flat();
      return pieces.map(({ start, length }) => text.slice(start, start + length));
    };

    it.each([
      // Not 蟇 がま, 二位 にい, 茹だる うだった, 浜 はま and 旅人 たひと.
      ["全てがまた動く", ["全て", "が", "また", "動く"]],
      ["家にいたほうがいい", ["家", "に", "いた", "ほうがいい"]],
      ["泣き出しそうだった", ["泣き出し", "そう", "だった"]],
      ["彼はまたひとり言った", ["彼", "は", "また", "ひとり", "言った"]],
      // The longer word that the table has is of the same two words.
      ["着なくてはならない", ["着なくて", "は", "ならない"]],
      ["生きることはできない", ["生きる", "こと", "は", "できない"]],
      ["この問題がおわかりですか", ["この", "問題", "が", "お", "わかり", "ですか"]],
      ["庭にねこがいる", ["庭", "に", "ねこ", "が", "いる"]],
    ])("%s", async (text, words) => {
      expect(await split(text)).toEqual(words);
    });

    it("has no 角 in 時間がたつのは早い, as a tap has none", async () => {
      expect(await split("時間がたつのは早い")).not.toContain("つの");
      const [tapped] = await smartLookupWithOffset(
        "時間がたつのは早い",
        5,
        wrap(dict!),
        wrap(ext!),
      );
      expect(tapped.matchedText).toBe("の");
    });
  },
);

describe.skipIf(!hasBothDbs)("a suffix that the page reads as one is marked (JTN-292)", () => {
  const ruby = (text: string) => text.replace(/(\S+?)《(.+?)》/g, "<ruby>$1<rt>$2</rt></ruby>");
  /** What is marked for every entry that is written `word`, on a page with these readings. */
  const marksOf = async (page: string, word: string) => {
    const saved = new Set(
      dict!
        .prepare("SELECT entry_id FROM kanji WHERE text = ?")
        .all(word)
        .map((row) => (row as { entry_id: number }).entry_id),
    );
    const { placements } = await matchBookmarksInHtml(wrap(dict!), `<p>${ruby(page)}</p>`, {
      version: "test",
      hasEntryId: (id) => saved.has(id),
    });
    return placements.flatMap((p) => p.spans.map(([at, length]) => p.run.slice(at, at + length)));
  };

  it.each([
    ["小林《こばやし》 君《くん》たちは元気だ。", "君", ["君"]],
    ["会議《かいぎ》 時《じ》には話す。", "時", ["時"]],
    ["戦争《せんそう》 中《ちゅう》には物価が上がる。", "中", ["中"]],
    // きみたち and ときには are the words of the dictionary.
    ["君《きみ》たちは元気だ。", "君たち", ["君たち"]],
    ["時《とき》には失敗する。", "時には", ["時には"]],
    ["遂《つひ》に来た。", "遂に", ["遂に"]],
    ["君たちは元気だ。", "君たち", ["君たち"]],
  ])("%s has a mark for %s", async (page, word, expected) => {
    expect(await marksOf(page.replaceAll("》 ", "》"), word)).toEqual(expected);
  });
});
