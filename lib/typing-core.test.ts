import { describe, test, expect } from "vitest";

import { applyFlickPendingOverride, evaluateTypingInput } from "./typing-core";
import type { CharStatus } from "./typing-utils";

const base = {
  target: "たべる",
  acceptedReadings: ["たべる", "食べる"],
  isKanaInput: false,
};

describe("evaluateTypingInput", () => {
  test("marks a fully typed reading correct", () => {
    const result = evaluateTypingInput({ ...base, raw: "taberu" });
    expect(result.converted).toBe("たべる");
    expect(result.isCorrect).toBe(true);
    expect(result.overrun).toBe(false);
  });

  test("accepts the raw kanji form typed directly", () => {
    const result = evaluateTypingInput({ ...base, raw: "食べる" });
    expect(result.isCorrect).toBe(true);
  });

  test("matches the pre-conversion raw text when conversion would miss it", () => {
    const result = evaluateTypingInput({
      target: "たべる",
      acceptedReadings: ["taberu"],
      isKanaInput: false,
      raw: "taberu",
    });
    expect(result.converted).toBe("たべる");
    expect(result.isCorrect).toBe(true);
  });

  test("partial input is neither correct nor overrun", () => {
    const result = evaluateTypingInput({ ...base, raw: "tabe" });
    expect(result.converted).toBe("たべ");
    expect(result.isCorrect).toBe(false);
    expect(result.overrun).toBe(false);
    expect(result.statuses).toEqual<CharStatus[]>(["correct", "correct", "untyped"]);
  });

  test("wrong answer of target length is overrun", () => {
    const result = evaluateTypingInput({ ...base, raw: "tabemi" });
    expect(result.converted).toBe("たべみ");
    expect(result.isCorrect).toBe(false);
    expect(result.overrun).toBe(true);
  });

  test("a correct answer at full length on a kana keyboard is correct, not overrun", () => {
    const result = evaluateTypingInput({
      target: "かばん",
      acceptedReadings: ["かばん"],
      isKanaInput: true,
      raw: "かばん",
    });
    expect(result.isCorrect).toBe(true);
    expect(result.overrun).toBe(false);
  });

  test("only kana count toward overrun, so a long ASCII-laden string can still be short", () => {
    const result = evaluateTypingInput({ ...base, raw: "tabxe" });
    const kanaCount = [...result.converted].filter(
      (ch) => ch.charCodeAt(0) >= 0x3040 && ch.charCodeAt(0) <= 0x30ff,
    ).length;
    expect(result.converted.length).toBeGreaterThan(kanaCount);
    expect(kanaCount).toBeLessThan(3);
    expect(result.overrun).toBe(false);
  });

  test("trailing unconverted romaji does not count toward overrun", () => {
    const result = evaluateTypingInput({ ...base, raw: "taber" });
    expect(result.converted).toBe("たべr");
    expect(result.overrun).toBe(false);
    expect(result.statuses[2]).toBe<CharStatus>("pending");
  });

  test("a settled wrong kana overruns, but its flick intermediate does not", () => {
    const result = evaluateTypingInput({
      target: "かばん",
      acceptedReadings: ["かばん"],
      isKanaInput: true,
      raw: "かはん",
    });
    expect(result.flickPending).toBe(false);
    expect(result.overrun).toBe(true);

    const midFlick = evaluateTypingInput({
      target: "かばん",
      acceptedReadings: ["かばん"],
      isKanaInput: true,
      raw: "かは",
    });
    expect(midFlick.flickPending).toBe(true);
    expect(midFlick.overrun).toBe(false);
    expect(midFlick.statuses[1]).toBe<CharStatus>("pending");
  });

  test("flick transitions are ignored on a romaji keyboard", () => {
    const result = evaluateTypingInput({
      target: "かばん",
      acceptedReadings: ["かばん"],
      isKanaInput: false,
      raw: "かは",
    });
    expect(result.flickPending).toBe(false);
    expect(result.statuses[1]).toBe<CharStatus>("wrong");
  });

  test("empty target never reports overrun", () => {
    const result = evaluateTypingInput({
      target: "",
      acceptedReadings: [],
      isKanaInput: false,
      raw: "あいう",
    });
    expect(result.overrun).toBe(false);
    expect(result.isCorrect).toBe(false);
  });

  test("empty input is inert", () => {
    const result = evaluateTypingInput({ ...base, raw: "" });
    expect(result.converted).toBe("");
    expect(result.isCorrect).toBe(false);
    expect(result.overrun).toBe(false);
    expect(result.flickPending).toBe(false);
  });
});

describe("a word with several readings", () => {
  const sand = { target: "すな", acceptedReadings: ["すな", "いさご", "砂"], isKanaInput: true };

  test("is not wrong while the input is the beginning of any of them", () => {
    for (const raw of ["い", "いさ", "いさこ"]) {
      const result = evaluateTypingInput({ ...sand, raw });
      expect(result).toMatchObject({ isCorrect: false, overrun: false, reading: "いさご" });
      expect(result.statuses).not.toContain("wrong");
    }
    expect(evaluateTypingInput({ ...sand, raw: "いさご" }).isCorrect).toBe(true);
    expect(evaluateTypingInput({ ...sand, isKanaInput: false, raw: "isago" }).isCorrect).toBe(true);
  });

  test("is wrong once it is as long as the reading it left, and the beginning of none", () => {
    expect(evaluateTypingInput({ ...sand, raw: "すい" }).overrun).toBe(true);
    expect(evaluateTypingInput({ ...sand, raw: "いか" }).overrun).toBe(false);
    expect(evaluateTypingInput({ ...sand, raw: "いかん" }).overrun).toBe(true);
  });

  test("waits when a longer one begins with the one typed", () => {
    const adapter = { target: "アダプター", acceptedReadings: ["アダプター", "アダプタ"] };
    const at = (raw: string, isKanaInput = false) =>
      evaluateTypingInput({ ...adapter, raw, isKanaInput });
    expect(at("adaputa")).toMatchObject({ isCorrect: false, waiting: true, overrun: false });
    expect(at("adaputa-")).toMatchObject({ isCorrect: true, answer: { rest: "" } });
    expect(at("アダプタ", true)).toMatchObject({ isCorrect: false, waiting: true });
    expect(at("アダプター", true).isCorrect).toBe(true);
    // Something else follows: once it is a kana, the next word has begun.
    expect(at("adaputak")).toMatchObject({ isCorrect: false, waiting: false, overrun: false });
    expect(at("adaputaka")).toMatchObject({
      isCorrect: true,
      answer: { raw: "adaputa", rest: "ka" },
    });
  });

  test("does not take the answer of a player on the way to a longer one", () => {
    const what = { target: "なんぞや", acceptedReadings: ["なんぞや", "なん"], isKanaInput: true };
    expect(evaluateTypingInput({ ...what, raw: "なん" }).waiting).toBe(true);
    expect(evaluateTypingInput({ ...what, raw: "なんぞ" })).toMatchObject({
      isCorrect: false,
      waiting: false,
      overrun: false,
    });
  });
});

describe("a short reading that begins a longer one", () => {
  const grade = (raw: string, readings: string[], isKanaInput = false) => {
    const result = evaluateTypingInput({
      raw,
      target: readings[0],
      acceptedReadings: readings,
      isKanaInput,
    });
    return result.isCorrect ? "correct" : result.waiting ? "waiting" : "goes on";
  };

  test("is not taken while a flick passes through an unmarked kana", () => {
    const steps = ["う", "うさ", "うさき", "うさぎ"];
    expect(steps.map((raw) => grade(raw, ["うさぎ", "う"], true))).toEqual([
      "waiting",
      "goes on",
      "goes on",
      "correct",
    ]);
    expect(grade("うさきに", ["うさぎ", "う"], true)).toBe("correct");
  });

  test("is not taken by a pause within a syllable", () => {
    const steps = ["u", "us", "usa", "usag", "usagi"];
    expect(steps.map((raw) => grade(raw, ["うさぎ", "う"]))).toEqual([
      "waiting",
      "goes on",
      "goes on",
      "goes on",
      "correct",
    ]);
  });

  test("is not taken when a Japanese keyboard shows the letter in full width", () => {
    expect(grade("なんｚ", ["なんぞ", "なん"], true)).toBe("goes on");
    expect(grade("なんｚ", ["なんぞ", "なん"])).toBe("goes on");
    expect(grade("ほｎ", ["ほん"])).toBe("waiting");
  });

  test("follows an accepted form that is written with full-width letters", () => {
    const follow = (form: string, reading: string) =>
      [...form].map((_, i) =>
        evaluateTypingInput({
          raw: form.slice(0, i + 1),
          target: reading,
          acceptedReadings: [reading, form],
          isKanaInput: true,
        }),
      );
    for (const [form, reading] of [
      ["ＶＩＳＡカード", "ビザカード"],
      ["Ｖｉｓａ", "ビザ"],
      ["ＮＯＡＡ", "ノア"],
      ["ＬＡＮ", "ラン"],
      ["Ｔシャツ", "ティーシャツ"],
    ]) {
      const steps = follow(form, reading);
      expect(steps.map((step) => step.isCorrect)).toEqual(
        [...form].map((_, i) => i === form.length - 1),
      );
      expect(steps.flatMap((step) => step.statuses)).not.toContain("wrong");
      expect(steps.some((step) => step.overrun)).toBe(false);
    }
  });
});

describe("a last ん typed as a single n", () => {
  const at = (raw: string) =>
    evaluateTypingInput({
      raw,
      target: "ほん",
      acceptedReadings: ["ほん", "本"],
      isKanaInput: false,
    });

  test("is taken after a pause, or at once when a consonant follows", () => {
    expect(at("hon")).toMatchObject({ converted: "ほん", waiting: true, isCorrect: false });
    expect(at("honn")).toMatchObject({ isCorrect: true, answer: { raw: "honn", rest: "" } });
    expect(at("honk")).toMatchObject({ isCorrect: true, answer: { raw: "hon", rest: "k" } });
    expect(at("hon ")).toMatchObject({ isCorrect: true, answer: { rest: "" } });
  });

  test("becomes な with a vowel, as in an input method", () => {
    expect(at("hona")).toMatchObject({ converted: "ほな", isCorrect: false, overrun: true });
  });

  test("does not end a word that has more after it", () => {
    const result = evaluateTypingInput({
      raw: "ten",
      target: "てんき",
      acceptedReadings: ["てんき"],
      isKanaInput: false,
    });
    expect(result).toMatchObject({ waiting: false, isCorrect: false, overrun: false });
  });
});

describe("applyFlickPendingOverride", () => {
  test("rewrites only the trailing wrong char", () => {
    const statuses: CharStatus[] = ["correct", "wrong", "untyped"];
    expect(applyFlickPendingOverride(statuses, "かは", true)).toEqual<CharStatus[]>([
      "correct",
      "pending",
      "untyped",
    ]);
  });

  test("returns the input untouched when not flick-pending", () => {
    const statuses: CharStatus[] = ["correct", "wrong"];
    expect(applyFlickPendingOverride(statuses, "かは", false)).toBe(statuses);
  });

  test("leaves a correct trailing char alone", () => {
    const statuses: CharStatus[] = ["correct", "correct"];
    expect(applyFlickPendingOverride(statuses, "かば", true)).toBe(statuses);
  });

  test("handles empty statuses", () => {
    expect(applyFlickPendingOverride([], "", true)).toEqual([]);
  });
});

describe("a twin that ends in a last n", () => {
  const twinOf = (raw: string, own: string, twin: string) =>
    evaluateTypingInput({
      ...{ raw, target: own, acceptedReadings: [own], twinReadings: [twin] },
      isKanaInput: false,
    }).twin;

  test("is whole, unless the n may belong to the word itself", () => {
    expect(twinOf("on", "おと", "おん")).toBe("whole");
    expect(twinOf("nan", "なに", "なん")).toBe("either");
    expect(twinOf("nann", "なに", "なん")).toBe("whole");
    expect(twinOf("nan", "なんぷん", "なん")).toBe("either");
    expect(twinOf("choko", "チョコレート", "チョコ")).toBe("either");
  });

  test("does not hold up the word", () => {
    const at = { target: "なに", acceptedReadings: ["なに"], twinReadings: ["なん"] };
    expect(evaluateTypingInput({ ...at, raw: "nani", isKanaInput: false }).isCorrect).toBe(true);
  });
});

test("a twin that a flick keyboard passes through is not taken for one", () => {
  const at = { target: "やっこ", acceptedReadings: ["やっこ"], twinReadings: ["やつ"] };
  expect(evaluateTypingInput({ ...at, raw: "やつ", isKanaInput: true }).twin).toBe("either");
  expect(evaluateTypingInput({ ...at, raw: "yatsu", isKanaInput: false }).twin).toBe("whole");
});
