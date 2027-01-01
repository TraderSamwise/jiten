/**
 * Faces are stored as JSON in `lists.front_faces` / `back_faces` and those rows
 * SYNC, so a list configured on a newer build reaches an older one naming a
 * face it has never heard of. Before `parseFaces` existed, that face survived
 * into FACE_ORDER (undefined → a NaN comparator) and into both face-text
 * switches (which fell through and returned undefined) — a silently blank card.
 */
import { describe, expect, it } from "vitest";

import type { CardFace, DictEntry, KanjiCharacter } from "@/db/types";
import {
  linesOfMeaning,
  accentOf,
  CARD_FACES,
  shownFaces,
  sidesOfWord,
  typedSidesOfWord,
  faceRank,
  getFaceText,
  getKanjiFaceText,
  isCardFace,
  parseFaces,
  resolveKeywordFace,
  sortFaces,
  withoutKeyword,
} from "./card-faces";

const kanji = {
  literal: "日",
  readingsOn: ["ニチ", "ジツ"],
  readingsKun: ["ひ", "-び"],
  meanings: ["day", "sun", "Japan", "counter for days"],
} as KanjiCharacter;

const word = {
  kanji: [{ text: "日曜日", tags: [] as string[] }],
  kana: [{ text: "にちようび", tags: [] as string[] }],
  senses: [{ glosses: [{ lang: "eng", text: "Sunday" }] }],
} as DictEntry;

/** 頁, that is written ページ. */
const page = {
  kanji: [{ text: "頁", tags: [] as string[] }],
  kana: [{ text: "ページ", tags: [] as string[] }],
  senses: [{ glosses: [{ lang: "eng", text: "page" }], misc: "uk" }],
} as DictEntry;

describe("reading stored faces", () => {
  it("parses the JSON a list row holds", () => {
    expect(parseFaces('["keyword","mnemonic"]', ["kanji"])).toEqual(["keyword", "mnemonic"]);
  });

  it("takes an array as given", () => {
    expect(parseFaces(["kana"], ["kanji"])).toEqual(["kana"]);
  });

  it("drops a face this build has never heard of", () => {
    // The whole point: a newer build's face must not reach a lookup.
    expect(parseFaces('["kanji","holographic"]', ["kanji"])).toEqual(["kanji"]);
  });

  it("falls back rather than showing a card with no faces at all", () => {
    expect(parseFaces('["holographic"]', ["english"])).toEqual(["english"]);
    expect(parseFaces("[]", ["kanji"])).toEqual(["kanji"]);
    expect(parseFaces(null, ["kanji"])).toEqual(["kanji"]);
    expect(parseFaces("not json", ["kanji"])).toEqual(["kanji"]);
    expect(parseFaces(7, ["kanji"])).toEqual(["kanji"]);
  });

  it("keeps the order a list stored, not the canonical one", () => {
    expect(parseFaces('["english","kanji"]', ["kanji"])).toEqual(["english", "kanji"]);
  });

  it("leaves a duplicate alone rather than deciding for the caller", () => {
    expect(parseFaces('["kanji","kanji"]', ["english"])).toEqual(["kanji", "kanji"]);
  });

  it("never hands back the fallback array itself", () => {
    const fallback: ("kanji" | "english")[] = ["kanji"];
    const parsed = parseFaces("[]", fallback);
    parsed.push("english");
    expect(fallback).toEqual(["kanji"]);
  });

  it("knows which strings are faces", () => {
    expect(isCardFace("keyword")).toBe(true);
    expect(isCardFace("holographic")).toBe(false);
    expect(isCardFace(undefined)).toBe(false);
  });
});

describe("ordering faces", () => {
  it("stacks the prompt above the readings and the gloss", () => {
    expect(sortFaces(["mnemonic", "english", "keyword", "kana", "kanji"])).toEqual([
      "kanji",
      "keyword",
      "kana",
      "english",
      "mnemonic",
    ]);
  });

  it("ranks every face it knows", () => {
    for (const face of CARD_FACES) expect(faceRank(face)).toBeLessThan(CARD_FACES.length);
  });

  it("sorts an unknown face last instead of scrambling the rest", () => {
    const faces = ["english", "holographic", "kanji"] as Parameters<typeof sortFaces>[0];
    expect(sortFaces(faces)).toEqual(["kanji", "english", "holographic"]);
  });
});

describe("the keyword face", () => {
  it("prefers the learner's own keyword", () => {
    expect(resolveKeywordFace("sunrise", "day")).toBe("sunrise");
  });

  it("falls back to Heisig's", () => {
    expect(resolveKeywordFace(null, "day")).toBe("day");
    expect(resolveKeywordFace("   ", "day")).toBe("day");
  });

  it("is empty when neither exists", () => {
    expect(resolveKeywordFace(null, null)).toBe("");
  });

  it("is no text of the kanji itself, unlike the dictionary's meanings", () => {
    // The bug this face exists for: a graduated 日 was asked as
    // "day, sun, Japan, counter for days".
    expect(getKanjiFaceText(kanji, "keyword")).toBe("");
    expect(getKanjiFaceText(kanji, "english")).toBe("day, sun, Japan, counter for days");
  });

  it("gives its place to the meaning without the course, once", () => {
    expect(withoutKeyword(["keyword"])).toEqual(["english"]);
    expect(withoutKeyword(["kanji", "keyword", "english"])).toEqual(["kanji", "english"]);
    expect(withoutKeyword(["kana"])).toEqual(["kana"]);
  });

  it("has nothing to say about a word card", () => {
    expect(getFaceText(word, "keyword")).toBe("");
  });
});

describe("the other faces, unchanged", () => {
  it("renders a kanji card", () => {
    expect(getKanjiFaceText(kanji, "kanji")).toBe("日");
    expect(getKanjiFaceText(kanji, "kana")).toBe("ニチ、ジツ、ひ、-び");
    expect(getKanjiFaceText(kanji, "mnemonic")).toBe("");
  });

  it("renders a word card", () => {
    expect(getFaceText(word, "kanji")).toBe("日曜日");
    expect(getFaceText(word, "kana")).toBe("にちようび");
    expect(getFaceText(word, "english")).toBe("Sunday");
  });

  it("has the kana of a word in kana for its kanji too", () => {
    expect(getFaceText(page, "kanji")).toBe("ページ");
    expect(getFaceText(page, "kana")).toBe("ページ");
  });

  it("numbers the senses of a word with more than one", () => {
    const many = {
      kanji: [{ text: "明日" }],
      kana: [{ text: "あした" }],
      senses: [
        { glosses: [{ lang: "eng", text: "tomorrow" }] },
        { glosses: [{ lang: "eng", text: "near future" }] },
      ],
    } as DictEntry;
    expect(getFaceText(many, "english")).toBe("① tomorrow ② near future");
  });

  it.each([
    [
      "has no crude sense behind a plain one",
      [["dog"], ["rat", "derog, uk"], ["fake"]],
      "① dog ② fake",
    ],
    ["has no number with one sense left", [["pig"], ["fatso", "derog"]], "pig"],
    ["marks slang", [["risky"], ["cool", "col, sl"]], "① risky ② cool (slang)"],
    [
      "keeps a crude sense that comes first",
      [["to croak", "derog"], ["to tire"]],
      "① to croak (derogatory) ② to tire",
    ],
    [
      "keeps the only sense",
      [["those guys", "derog, net-sl"]],
      "those guys (derogatory, internet slang)",
    ],
    ["marks nothing else", [["cat", "uk, abbr"]], "cat"],
  ])("%s", (_, senses, text) => {
    const entry = {
      senses: senses.map(([gloss, misc = null]) => ({
        glosses: [{ lang: "eng", text: gloss }],
        misc,
      })),
    } as DictEntry;
    expect(getFaceText(entry, "english")).toBe(text);
  });
});

describe("the sides of a card", () => {
  it("of a word with kanji are the faces of the list", () => {
    expect(sidesOfWord(word, ["kanji"], ["kana", "english"])).toEqual({
      front: ["kanji"],
      above: ["kanji"],
      below: ["kana", "english"],
    });
  });

  it.each([
    { front: ["kanji"], back: ["kana", "english"], above: ["kana"], below: ["english"] },
    { front: ["kanji"], back: ["kana"], above: ["kana"], below: ["english"] },
    { front: ["kana"], back: ["kanji"], above: ["kana"], below: ["english"] },
    { front: ["english"], back: ["kanji", "kana"], above: ["english"], below: ["kana"] },
    { front: ["kanji", "english"], back: ["kana"], above: ["kana", "english"], below: ["kana"] },
  ] as const)("of a word in kana say it once each: $front, $back", (sides) => {
    const { front, back, above, below } = sides;
    expect(sidesOfWord(page, [...front], [...back])).toEqual({ front, above, below });
  });

  it("have a word in kana once on a front of kanji and kana", () => {
    expect(sidesOfWord(page, ["kanji", "kana"], ["english"]).front).toEqual(["kana"]);
  });
});

describe("the sides of a card that is typed", () => {
  const kanaOnly = { ...page, kanji: [] } as DictEntry;

  it.each([
    [["kanji"], ["kana", "english"], ["kanji"], ["kana", "english"]],
    [["english"], ["kanji", "kana"], ["english"], ["kanji", "kana"]],
    [["english"], ["english"], ["english"], ["kana"]],
    // The kana would be what is typed.
    [["kana"], ["kanji", "english"], ["english"], ["kanji", "kana"]],
    [["kanji", "kana"], ["english"], ["kanji"], ["kana", "english"]],
    [["kana", "english"], ["kanji"], ["english"], ["kanji", "kana"]],
  ] as const)("of a word with kanji, %s and %s", (front, back, asked, below) => {
    expect(typedSidesOfWord(word, [...front], [...back])).toEqual({
      ...{ front: asked, above: asked, below },
    });
  });

  it.each([
    [["kanji"]],
    [["kana"]],
    [["kanji", "kana"]],
    [["english"]],
    [["kanji", "english"]],
  ] as const)("of a word in kana ask with the meaning, for %s", (front) => {
    const asked = { front: ["english"], above: ["english"], below: ["kana"] };
    for (const entry of [page, kanaOnly])
      for (const back of [["kana", "english"], ["english"], ["kanji"]] as const)
        expect(typedSidesOfWord(entry, [...front], [...back])).toEqual(asked);
  });

  it("keep the front of a word without a meaning", () => {
    const bare = { ...page, senses: [{ glosses: [], misc: "uk" }] } as unknown as DictEntry;
    expect(typedSidesOfWord(bare, ["kanji"], ["english"])).toEqual(
      sidesOfWord(bare, ["kanji"], ["english"]),
    );
  });
});

describe("the accent on a card", () => {
  const withAccents = (...readings: string[]) =>
    ({
      ...page,
      pitchAccents: readings.map((reading, i) => ({ reading, pitchNumber: i })),
    }) as DictEntry;

  it("is that of the reading it shows, in the letters of the card", () => {
    expect(accentOf(withAccents("ページャー", "ページ"))).toEqual({
      reading: "ページ",
      pitchNumber: 1,
    });
    expect(accentOf(withAccents("ぺーじ"))).toEqual({ reading: "ページ", pitchNumber: 0 });
  });

  it.each([
    ["エッセイ", "エッセー", "エッセイ"],
    ["シー・エム", "シーエム", "シーエム"],
    ["ぼーっと", "ぼうっと", "ぼーっと"],
  ])("is that of the same sound written otherwise: %s, %s", (shown, known, drawn) => {
    const word = { ...withAccents(known), kana: [{ text: shown, tags: [] as string[] }] };
    expect(accentOf(word as DictEntry)?.reading).toBe(drawn);
  });

  it("is none where the dictionary has only that of another reading", () => {
    expect(accentOf(withAccents("ページャー"))).toBeNull();
    expect(accentOf(withAccents())).toBeNull();
  });
});

describe("what a card can actually show", () => {
  const can = (faces: string[]) => (face: string) => faces.includes(face);

  it("drops the faces that have nothing to render", () => {
    expect(shownFaces(["kanji", "keyword"], can(["kanji"]))).toEqual(["kanji"]);
  });

  it("falls back to the character rather than showing a blank card", () => {
    // 9,849 of 12,849 kanji have no Heisig keyword. A front of ["keyword"] on
    // one of those used to render nothing at all — unanswerable, and
    // indistinguishable from a bug.
    expect(shownFaces(["keyword"], can([]))).toEqual(["kanji"]);
    expect(shownFaces(["mnemonic"], can([]))).toEqual(["kanji"]);
  });

  it("keeps a renderable face rather than reaching for the fallback", () => {
    expect(shownFaces(["keyword", "english"], can(["english"]))).toEqual(["english"]);
  });

  it("takes the first fallback that can render, for the answer side", () => {
    // The back of a card is the answer: the keyword beats the character, which
    // would otherwise appear under itself and read as a bug.
    expect(
      shownFaces(["mnemonic"], can(["keyword", "kanji"]), ["keyword", "english", "kanji"]),
    ).toEqual(["keyword"]);
    expect(
      shownFaces(["mnemonic"], can(["english", "kanji"]), ["keyword", "english", "kanji"]),
    ).toEqual(["english"]);
  });

  it("falls back to the character when no preference can render", () => {
    expect(shownFaces(["mnemonic"], can([]), ["keyword", "english"])).toEqual(["kanji"]);
    expect(shownFaces([], can([]))).toEqual(["kanji"]);
  });

  it("keeps every renderable face, in order", () => {
    expect(shownFaces(["kanji", "kana", "english"], can(["kanji", "kana", "english"]))).toEqual([
      "kanji",
      "kana",
      "english",
    ]);
  });
});

describe("linesOfMeaning", () => {
  const onPhone = { height: 400, isLower: false, fontScale: 1, rem: 14, isTablet: false };
  const onTablet = { ...onPhone, isTablet: true };
  const plain = { question: ["kanji"] as CardFace[], answer: ["english"] as CardFace[] };
  const many = { ...plain, answer: ["kana", "keyword", "english"] as CardFace[] };

  it("is four in the answer on a phone, whatever the size of the text and the other faces", () => {
    for (const fontScale of [1, 1.5, 3])
      expect(linesOfMeaning({ ...onPhone, ...many, fontScale }).inAnswer).toBe(4);
  });

  it("is as many as fit on a tablet, and fewer of larger text", () => {
    expect(linesOfMeaning({ ...onTablet, ...plain }).inAnswer).toBe(12);
    expect(linesOfMeaning({ ...onTablet, ...plain, fontScale: 1.35 }).inAnswer).toBe(9);
    expect(linesOfMeaning({ ...onTablet, ...many }).inAnswer).toBe(8);
  });

  it("is as many as fit in a card that is lower, but never more than before on a phone", () => {
    const at = (height: number, isTablet = false) =>
      linesOfMeaning({ ...onPhone, ...plain, height, isLower: true, isTablet }).inAnswer;
    expect([390, 190, 100].map((height) => at(height))).toEqual([4, 3, 1]);
    expect(at(223, true)).toBe(5);
  });

  it("is in the question every line that was to be seen above the whole answer", () => {
    for (const rem of [14, 16])
      for (const fontScale of [1, 1.35, 1.5])
        for (const answer of [["kana"], ["kanji", "kana"]] as CardFace[][]) {
          const card = { ...onPhone, rem, fontScale, question: ["english"] as CardFace[], answer };
          const lines = linesOfMeaning(card).inQuestion!;
          // The borders, the line between with its margins, and the gap between two faces.
          const rest = 2 + 1 + 2.5 * rem + (answer.length - 1) * 4;
          const others = answer.length === 1 ? 29 : 36 + 29;
          const taken = (count: number) => rest + (others + count * 23) * fontScale;
          expect(taken(lines)).toBeLessThanOrEqual(400);
          expect(taken(lines + 1)).toBeGreaterThan(400);
        }
  });

  it("does not count on a room that a story may need", () => {
    const story = { ...onTablet, ...plain, answer: ["english", "mnemonic"] as CardFace[] };
    expect(linesOfMeaning(story)).toEqual({ inAnswer: 4, inQuestion: undefined });
  });
});
