import { describe, expect, test } from "vitest";

import {
  getFillBlankHeadword,
  MIN_FILL_BLANK_WORDS,
  selectDistractorCandidates,
  toAskableEntries,
  toPlayableFillBlankEntries,
} from "./fill-blank-candidates";
import type { DictEntry } from "@/db/types";

interface EntryOptions {
  kanji?: string | null;
  kana?: string;
  pos?: string[];
  jlpt?: number | null;
  kanjiTags?: string[];
  misc?: string;
}

function entry(
  id: number,
  { kanji = null, kana = "かな", pos = ["n"], jlpt = null, kanjiTags = [], misc }: EntryOptions,
): DictEntry {
  return {
    id,
    common: true,
    jlptLevel: jlpt,
    kanji: kanji ? [{ text: kanji, common: true, tags: kanjiTags }] : [],
    kana: [{ text: kana, romaji: null, common: true, tags: [] }],
    senses: [{ partOfSpeech: pos, glosses: [{ lang: "eng", text: "gloss" }], misc }],
    pitchAccents: [],
  } as unknown as DictEntry;
}

/** Fixed generator so ranking is decided by score alone. */
const noJitter = () => 0;

describe("getFillBlankHeadword", () => {
  test("prefers the kanji form", () => {
    expect(getFillBlankHeadword(entry(1, { kanji: "食べる", kana: "たべる" }))).toBe("食べる");
  });

  test("falls back to kana — a kana-only word is playable here", () => {
    expect(getFillBlankHeadword(entry(2, { kana: "たくさん" }))).toBe("たくさん");
  });

  test("is in kana for a word that usually is", () => {
    expect(getFillBlankHeadword(entry(4, { kanji: "為る", kana: "する", misc: "uk" }))).toBe(
      "する",
    );
  });

  test("ignores search-only kanji forms", () => {
    const hidden = entry(3, { kanji: "本", kana: "ほん", kanjiTags: ["sK"] });
    expect(getFillBlankHeadword(hidden)).toBe("ほん");
  });

  test("keeps kana-only entries playable, unlike the reading game", () => {
    const entries = [entry(1, { kanji: "食べる" }), entry(2, { kana: "たくさん" })];
    expect(toPlayableFillBlankEntries(entries)).toHaveLength(2);
  });

  test("collapses entries sharing a headword — they can only fill one choice", () => {
    const entries = [
      entry(1, { kanji: "食べる", kana: "たべる" }),
      entry(2, { kanji: "食べる", kana: "たべる" }),
      entry(3, { kanji: "見る", kana: "みる" }),
    ];
    expect(toPlayableFillBlankEntries(entries).map((e) => e.id)).toEqual([1, 3]);
  });
});

describe("words that sound alike", () => {
  const bridge = entry(1, { kanji: "橋", kana: "はし" });
  const chopsticks = entry(2, { kanji: "箸", kana: "はし" });
  const others = ["いぬ", "ねこ", "とり"].map((kana, i) => entry(i + 3, { kana }));

  test("are never offered beside each other", () => {
    const picked = selectDistractorCandidates(bridge, [chopsticks, ...others]);
    expect(picked).toHaveLength(3);
    expect(picked).not.toContain(chopsticks);
  });

  test("are not asked about when too few others are left, though they are still choices", () => {
    const four = [bridge, chopsticks, others[0], others[1]];
    expect(toAskableEntries(four)).toEqual([others[0], others[1]]);
    expect(toAskableEntries([...four, others[2]])).toHaveLength(5);
  });

  test("nor is the plain or the polite form of the answer, as 母 and お母さん", () => {
    const polite = entry(1, { kanji: "お母さん", kana: "おかあさん" });
    const plain = entry(2, { kanji: "母", kana: "はは" });
    expect(selectDistractorCandidates(polite, [plain, ...others])).not.toContain(plain);
    expect(selectDistractorCandidates(plain, [polite, ...others])).not.toContain(polite);
    expect(toAskableEntries([polite, plain, others[0], others[1]])).toEqual([others[0], others[1]]);
  });

  test("a longer word with the answer in it is offered, as 手紙 for 手", () => {
    const letter = entry(2, { kanji: "手紙", kana: "てがみ" });
    const hand = entry(1, { kanji: "手", kana: "て" });
    expect(selectDistractorCandidates(hand, [letter, ...others])).toContain(letter);
  });
});

describe("selectDistractorCandidates", () => {
  const target = entry(1, { kanji: "食べる", kana: "たべる", pos: ["v1"], jlpt: 5 });

  test("ranks a same-part-of-speech, same-level word above an unrelated one", () => {
    const related = entry(2, { kanji: "見る", kana: "みる", pos: ["v1"], jlpt: 5 });
    const unrelated = entry(3, { kanji: "経済", kana: "けいざい", pos: ["n"], jlpt: 2 });

    const picked = selectDistractorCandidates(target, [unrelated, related], {
      random: noJitter,
    });
    expect(picked.map((e) => e.id)).toEqual([2, 3]);
  });

  test("ranks a word sharing a kanji above one that does not", () => {
    const shares = entry(2, { kanji: "食事", kana: "しょくじ", pos: ["n"] });
    const plain = entry(3, { kanji: "会社", kana: "かいしゃ", pos: ["n"] });

    const picked = selectDistractorCandidates(target, [plain, shares], { random: noJitter });
    expect(picked[0].id).toBe(2);
  });

  test("never offers the target as its own distractor", () => {
    const picked = selectDistractorCandidates(target, [target, entry(2, { kanji: "見る" })], {
      random: noJitter,
    });
    expect(picked.map((e) => e.id)).toEqual([2]);
  });

  test("drops a homograph of the target, which could not be a distractor anyway", () => {
    const homograph = entry(9, { kanji: "食べる", kana: "たべる" });
    const other = entry(2, { kanji: "見る" });
    const picked = selectDistractorCandidates(target, [homograph, other], { random: noJitter });
    expect(picked.map((e) => e.id)).toEqual([2]);
  });

  test("does not treat two words with no part of speech as related", () => {
    const noPos = entry(1, { kanji: "食べる", pos: [] });
    // Nothing in common but a missing part of speech
    const alsoNoPos = entry(2, { kanji: "会社", kana: "かいしゃ", pos: [] });
    // Shares the 食 kanji, so genuinely the better distractor
    const sharesKanji = entry(3, { kanji: "食事", kana: "しょくじ", pos: ["n"] });

    const picked = selectDistractorCandidates(noPos, [alsoNoPos, sharesKanji], {
      random: noJitter,
    });
    // Scoring two absent parts of speech as a match would put 会社 first
    expect(picked.map((e) => e.id)).toEqual([3, 2]);
  });

  test("caps the pool at the limit", () => {
    const pool = Array.from({ length: 30 }, (_, i) => entry(i + 2, { kanji: `語${i}` }));
    expect(selectDistractorCandidates(target, pool, { limit: 10 })).toHaveLength(10);
  });

  test("returns nothing when there is no one to choose from", () => {
    expect(selectDistractorCandidates(target, [])).toEqual([]);
  });

  test("varies the order between rounds when scores tie", () => {
    const pool = Array.from({ length: 8 }, (_, i) => entry(i + 2, { kanji: `語${i}`, pos: ["n"] }));
    const first = selectDistractorCandidates(target, pool, { limit: 4 }).map((e) => e.id);
    const orders = new Set([first.join()]);
    for (let i = 0; i < 20; i++) {
      orders.add(
        selectDistractorCandidates(target, pool, { limit: 4 })
          .map((e) => e.id)
          .join(),
      );
    }
    expect(orders.size).toBeGreaterThan(1);
  });
});

describe("round size floor", () => {
  test("at the minimum, every word still has three others to stand beside", () => {
    const entries = Array.from({ length: MIN_FILL_BLANK_WORDS }, (_, i) =>
      entry(i + 1, { kanji: `語${i}`, kana: "あいうえ"[i] }),
    );
    for (const target of entries) {
      expect(selectDistractorCandidates(target, entries).length).toBeGreaterThanOrEqual(3);
    }
  });

  test("one word short, and no word can be asked about", () => {
    const entries = Array.from({ length: MIN_FILL_BLANK_WORDS - 1 }, (_, i) =>
      entry(i + 1, { kanji: `語${i}`, kana: "あいうえ"[i] }),
    );
    for (const target of entries) {
      expect(selectDistractorCandidates(target, entries).length).toBeLessThan(3);
    }
  });
});
