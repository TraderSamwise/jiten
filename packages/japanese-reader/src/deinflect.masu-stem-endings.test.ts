import { describe, expect, it } from "vitest";
import { deinflect } from "./deinflect";

const bases = (surface: string) => deinflect(surface).map((candidate) => candidate.word);
const reached = (surface: string, word: string) =>
  deinflect(surface).find((candidate) => candidate.word === word);

/** One verb per class: dictionary form, masu-stem. */
const VERBS: [string, string][] = [
  ["買う", "買い"],
  ["行く", "行き"],
  ["泳ぐ", "泳ぎ"],
  ["話す", "話し"],
  ["待つ", "待ち"],
  ["死ぬ", "死に"],
  ["遊ぶ", "遊び"],
  ["飲む", "飲み"],
  ["帰る", "帰り"],
  ["食べる", "食べ"],
  ["見る", "見"],
  ["する", "し"],
  ["くる", "き"],
  ["来る", "来"],
];

describe.each(VERBS)("endings on the masu-stem of %s", (verb, stem) => {
  it.each([
    "たい",
    "たくない",
    "たくなかった",
    "たくもない",
    "たかった",
    "たくて",
    "たければ",
    "たかったら",
    "ませんでした",
    "ましょう",
    "ながら",
  ])("%s", (ending) => {
    expect(bases(stem + ending)).toContain(verb);
  });
});

describe("～たく on its own", () => {
  it("is the verb where the stem plus た is not a past tense", () => {
    expect(bases("行きたく")).toContain("行く");
    expect(bases("帰りたく")).toContain("帰る");
    expect(bases("飲みたく")).toContain("飲む");
  });

  // 尋ねたくらい is 尋ねた + くらい and 出したくせに is 出した + くせに, so the span up
  // to く must not answer ahead of the past tense.
  it("is refused where it could be a past tense and く", () => {
    expect(bases("尋ねたく")).not.toContain("尋ねる");
    expect(bases("出したく")).not.toContain("出す");
    expect(bases("感心したく")).not.toContain("感心");
    expect(bases("来たく")).not.toContain("来る");
  });

  it("is refused after a kana り, which is より + たくさん", () => {
    expect(bases("よりたく")).not.toContain("よる");
    expect(bases("あまりたく")).not.toContain("あまる");
    expect(bases("やりたくて")).toContain("やる");
  });
});

describe("みたい", () => {
  it("is 'like' after kana, and after the 生 of 学生", () => {
    expect(bases("もみたい")).not.toContain("もむ");
    expect(bases("ねこみたい")).not.toContain("ねこむ");
    expect(bases("生みたい")).not.toContain("生む");
  });

  it("is a verb after another kanji, or after し", () => {
    expect(bases("住みたい")).toContain("住む");
    expect(bases("楽しみたい")).toContain("楽しむ");
  });
});

describe("a particle or adverb is not a verb stem", () => {
  it.each([
    ["がしたい", "がす"],
    ["もしたくない", "もす"],
    ["からしたくない", "からす"],
    ["もうしたくない", "もうす"],
    ["そうしたかった", "そう"],
    ["あまりしませんでした", "あまる"],
    ["かりしませんでした", "かる"],
    ["はりしませんでした", "はる"],
    ["はりしたくない", "はる"],
    ["なりしましょう", "なる"],
    ["きりしながら", "きる"],
    ["つまりしませんでした", "つまる"],
    ["はりしなきゃ", "はる"],
    ["かしなきゃ", "かする"],
    ["尽きたい", "尽く"],
    ["まいたい", "まう"],
    ["もしませんでした", "もす"],
    ["だしませんでした", "だす"],
    ["はいませんでした", "はう"],
    ["かいませんでした", "かう"],
    ["かがいたしましょう", "かがく"],
    ["といたい", "とう"],
    ["にはいたくない", "にはう"],
    ["くらいたく", "くらう"],
    ["でなきゃ", "でる"],
    ["かりしながら", "かる"],
  ])("%s is not %s", (surface, verb) => {
    expect(bases(surface)).not.toContain(verb);
  });

  it("still lets the verbs that end the same way through", () => {
    expect(bases("動かしたい")).toContain("動かす");
    expect(bases("暮らしたい")).toContain("暮らす");
    expect(bases("使いたくて")).toContain("使う");
    expect(bases("飼いませんでした")).toContain("飼う");
    expect(bases("致しましょう")).toContain("致す");
    expect(bases("送りしましょう")).toContain("送る");
    expect(bases("張りしましょう")).toContain("張る");
    expect(bases("はりませんでした")).toContain("はる");
    expect(bases("はりたい")).toContain("はる");
    expect(bases("はっきりしませんでした")).toContain("はっきり");
    expect(bases("尽きたい")).toContain("尽きる");
  });
});

it("puts 行く and 置く ahead of 生きる and 起きる in kana", () => {
  for (const ending of ["たい", "ながら", "ましょう"]) {
    expect(bases("いき" + ending).indexOf("いく")).toBeGreaterThan(0);
    expect(bases("いき" + ending).indexOf("いく")).toBeLessThan(
      bases("いき" + ending).indexOf("いきる"),
    );
  }
});

// 降る is spelled with the same kanji and is as common, so order decides.
it("puts ichidan 降りる ahead of godan 降る", () => {
  for (const surface of ["降りたい", "降りたければ", "降りながら"]) {
    expect(bases(surface).indexOf("降りる")).toBeGreaterThan(0);
    expect(bases(surface).indexOf("降りる")).toBeLessThan(bases(surface).indexOf("降る"));
  }
  expect(bases("降りたく")).not.toContain("降る");
});

describe("くださる and its kind keep い before ～ます", () => {
  it.each([
    ["いらっしゃいました", "いらっしゃる"],
    ["おっしゃいます", "おっしゃる"],
    ["仰いました", "仰る"],
    ["くださいません", "くださる"],
    ["なさいました", "なさる"],
    ["ございました", "ござる"],
    ["いらっしゃいませんでした", "いらっしゃる"],
    ["ございましょう", "ござる"],
  ])("%s", (surface, verb) => {
    expect(bases(surface)).toContain(verb);
  });

  it("does not turn an ordinary う-verb into a る one", () => {
    expect(bases("しまいました")).not.toContain("しまる");
    expect(bases("買いました")).not.toContain("買る");
  });
});

describe("endings that finish through another rule", () => {
  it("undoes ～なきゃ", () => {
    expect(bases("飲まなきゃ")).toContain("飲む");
    expect(bases("食べなきゃ")).toContain("食べる");
    expect(bases("しなきゃ")).toContain("する");
    expect(bases("話さなきゃ")).toContain("話す");
  });

  it("undoes ～かったら and ～かったり", () => {
    expect(bases("高かったら")).toContain("高い");
    expect(bases("高かったり")).toContain("高い");
    expect(bases("飲まなかったら")).toContain("飲む");
  });

  it("reaches a set phrase in ～ません, and does not call that a guess", () => {
    expect(reached("すみませんでした", "すみません")?.guessed).toBe(false);
  });

  // を is what is left of をする, so the way there has to stay a guess for the
  // lookup to refuse it.
  it("keeps the noun under しませんでした a guess", () => {
    expect(reached("をしませんでした", "を")?.guessed).toBe(true);
  });
});

describe("short causative passive", () => {
  it.each([
    ["歌わされた", "歌う"],
    ["行かされる", "行く"],
    ["待たされて", "待つ"],
    ["読まされた", "読む"],
    ["帰らされる", "帰る"],
  ])("%s", (surface, verb) => {
    expect(reached(surface, verb)?.guessed).toBe(true);
  });

  it("leaves a ～す verb of its own unguessed", () => {
    expect(reached("知らされる", "知らす")?.guessed).toBe(false);
  });
});

describe("left out on purpose, with the numbers in reader-lookup-decisions.md", () => {
  it("～そう on a verb, ～なくちゃ and ～ん", () => {
    expect(bases("勤まりそう")).not.toContain("勤まる");
    expect(bases("飲まなくちゃ")).not.toContain("飲む");
    expect(bases("読まん")).not.toContain("読む");
  });
});
