// @vitest-environment jsdom

/** The cards of a word that is usually written in kana, on the real study screen. */
import { fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  LIST,
  giveTwins,
  has,
  leaveStudy,
  openBench,
  openStudy,
  press,
  reading,
  settle,
  spellWords,
  twinLooks,
  useStudyClock,
  wait,
  writeInKana,
} from "./study-screen";

beforeEach(() => useStudyClock("2026-03-10T10:00:00Z"));
afterEach(async () => {
  await leaveStudy();
  vi.useRealTimers();
});

const KANA = reading(1);

/** What the two sides of the card in view say. Each begins behind its two buttons. */
function sides() {
  const [, front, back] = document.body.textContent!.split("FlagInfo");
  return { front, back: back.split("Fail")[0] };
}

/** The word asked for by its meaning. */
const shownWord = () => Number(/meaning(\d+)＿/.exec(document.body.textContent!)![1]);

async function openCard(front: string[], back: string[], list: Record<string, unknown> = {}) {
  const bench = await openBench({
    mode: "srs",
    words: 1,
    list: { front_faces: JSON.stringify(front), back_faces: JSON.stringify(back), ...list },
  });
  await openStudy();
  return bench;
}

describe("a card of a word in kana", () => {
  beforeEach(() => writeInKana(1));

  it("asked by its kanji shows the kana, and answers with the meaning and the kanji beside", async () => {
    await openCard(["kanji"], ["kana", "english"]);
    expect(sides()).toEqual({ front: KANA, back: `${KANA}word1meaning1` });
  });

  it("asked by its kana does not answer with the kana for its kanji", async () => {
    await openCard(["kana"], ["kanji", "english"]);
    expect(sides()).toEqual({ front: KANA, back: `${KANA}word1meaning1` });
  });

  it("asked by its kana for the kanji alone answers with the meaning", async () => {
    await openCard(["kana"], ["kanji"]);
    expect(sides()).toEqual({ front: KANA, back: `${KANA}word1meaning1` });
  });

  it("asked by its meaning answers with the kana once", async () => {
    await openCard(["english"], ["kanji", "kana"]);
    expect(sides()).toEqual({ front: "meaning1", back: `meaning1${KANA}word1` });
  });
});

it("two words that read the same are told apart on the answer side", async () => {
  // As いる 居る and いる 要る.
  writeInKana(1);
  spellWords({ 1: "要る" });
  await openCard(["kanji"], ["english"]);
  expect(sides()).toEqual({ front: KANA, back: `${KANA}要るmeaning1` });
});

it("a card of a word with kanji is as it was", async () => {
  await openCard(["kanji"], ["kana", "english"]);
  expect(sides()).toEqual({ front: "word1", back: `word1${KANA}meaning1` });
});

describe("a card that is typed", () => {
  const typed = { typing_mode: 1 };
  const type = async (text: string) => {
    fireEvent.change(screen.getByRole("textbox"), { target: { value: text } });
    await settle();
  };
  const LETTERS = "＿".repeat([...KANA].length);

  it.each([
    ["a word in kana, set to its kanji", true, ["kanji"]],
    ["a word in kana, set to its kana", true, ["kana"]],
    ["a word with kanji, set to its kana", false, ["kana"]],
    ["a word in kana, set to its meaning", true, ["english"]],
    ["a word with kanji, set to its meaning", false, ["english"]],
  ])(
    "asks with the meaning, and has the reading only in the answer: %s",
    async (_, inKana, front) => {
      if (inKana) writeInKana(1);
      await openCard(front, ["english"], typed);
      expect(sides().front).toBe(`meaning1${LETTERS}`);
      expect(sides().back).toContain(KANA);
    },
  );

  it("asks with the kanji of a word that has them", async () => {
    await openCard(["kanji"], ["kana"], typed);
    expect(sides().front).toContain("word1");
    expect(sides().front).not.toContain("meaning1");
  });

  it("asks with the kana still where nothing is typed", async () => {
    writeInKana(1);
    await openCard(["kana"], ["english"]);
    expect(sides().front).toBe(KANA);
  });

  it("shows the letters that are found, and all of them after a wrong one", async () => {
    await openCard(["english"], ["kana"], typed);
    const [first, ...rest] = [...KANA];
    await type(first);
    expect(sides().front).toBe(`meaning1${first}${"＿".repeat(rest.length)}`);
    // A consonant alone may go anywhere, and tells nothing.
    await type(`${first}k`);
    expect(sides().front).toBe(`meaning1${first}${"＿".repeat(rest.length)}`);
    await type("ぽ");
    expect(sides().front).toContain(KANA);
  });

  it("shows them for Enter, and gives up at the next one", async () => {
    const { db } = await openCard(["english"], ["kana"], typed);
    const enter = async () => {
      screen.getByRole("textbox").focus();
      fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });
      await settle();
    };
    await enter();
    expect(sides().front).toBe(`meaning1${KANA}`);
    expect(has("Pass ↵") || has("Fail ↵")).toBe(false);
    await enter();
    expect(has("Fail ↵")).toBe(true);
    expect(await db.getAllAsync("SELECT 1 FROM practice_events")).toEqual([]);
  });

  it("has the field on the card in view alone, and the meaning on the next one", async () => {
    writeInKana(1, 2);
    await openBench({ mode: "srs", words: 2, list: { front_faces: '["kanji"]', ...typed } });
    await openStudy();
    expect(screen.getAllByRole("textbox")).toHaveLength(1);
    const fronts = document.body.textContent!.split("FlagInfo").filter((_, i) => i % 2 === 1);
    expect(fronts).toEqual([`meaning1${LETTERS}`, "meaning2"]);
  });

  it.each(["srs", "simple_srs"])("has Pass chosen after a right answer (%s)", async (mode) => {
    writeInKana(1);
    const { db, card } = await openCard(["kanji"], ["english"], { ...typed, flashcard_mode: mode });
    const before = await card(1);
    await type(KANA);
    expect(has("Pass ↵")).toBe(true);
    await press(/^Pass/);
    expect(await db.getAllAsync("SELECT entry_id, correct FROM practice_events")).toEqual([
      { entry_id: 1, correct: 1 },
    ]);
    expect(await card(1)).not.toEqual(before);
    // The setting is as the user left it.
    expect(await db.getFirstAsync("SELECT front_faces FROM lists")).toEqual({
      front_faces: '["kanji"]',
    });
  });
});

describe("typing another word that has the same meaning", () => {
  const LINE = "Also right. Another word with this meaning is asked.";
  const TWIN = "だれか";
  const LETTERS = "＿".repeat([...KANA].length);
  const PAUSE = 500;
  const input = () => screen.getByRole<HTMLInputElement>("textbox");
  const type = async (text: string, pause = PAUSE) => {
    fireEvent.change(input(), { target: { value: text } });
    await wait(pause);
  };
  const enter = async () => {
    input().focus();
    fireEvent.keyDown(input(), { key: "Enter" });
    await settle();
  };
  const ask = (mode = "srs", front = ["english"]) =>
    openCard(front, ["kana"], { typing_mode: 1, flashcard_mode: mode });

  it.each(["srs", "simple_srs"])("is told, stores nothing and asks on (%s)", async (mode) => {
    giveTwins({ 1: [TWIN] });
    const { db, card } = await ask(mode);
    const before = await card(1);
    for (let i = 0; i < 2; i++) {
      // Its letters are no wrong ones, though it is longer than the answer.
      await type("だれ", 0);
      expect(has(LINE)).toBe(false);
      expect(sides().front).toBe(`meaning1${LETTERS}`);
      await type(TWIN);
      expect(has(LINE)).toBe(true);
      expect(input().value).toBe("");
      expect(has("Fail ↵") || has("Pass ↵")).toBe(false);
    }
    expect(await db.getAllAsync("SELECT 1 FROM practice_events")).toEqual([]);
    expect(await db.getAllAsync("SELECT 1 FROM confusion_events")).toEqual([]);
    expect(await card(1)).toEqual(before);
    await type(KANA);
    expect(has("Pass ↵")).toBe(true);
  });

  it("is told at once with Enter, which is no hint then", async () => {
    giveTwins({ 1: [TWIN] });
    await ask();
    await type(TWIN, 0);
    await enter();
    expect(has(LINE)).toBe(true);
    expect(sides().front).not.toContain(KANA);
  });

  it("takes an Enter that comes after the line for the twin, and only the next for a hint", async () => {
    giveTwins({ 1: [TWIN] });
    await ask();
    await type(TWIN);
    await enter();
    expect(has(LINE)).toBe(false);
    expect(sides().front).toBe(`meaning1${LETTERS}`);
    await enter();
    expect(sides().front).toBe(`meaning1${KANA}`);
    expect(has("Fail ↵")).toBe(false);
  });

  it("is told in kanji too", async () => {
    giveTwins({ 1: ["だれ", "誰"] });
    await ask();
    await type("誰");
    expect(has(LINE)).toBe(true);
    expect(sides().front).toBe(`meaning1${LETTERS}${LINE}`);
  });

  it("leaves what goes on to a third word a wrong answer", async () => {
    giveTwins({ 1: ["だれ"] });
    await ask();
    await type("だれ", 0);
    await type("だれが", 0);
    expect(has(LINE)).toBe(false);
    expect(has("Fail ↵")).toBe(true);
  });

  it("is Pass where the word begins like its twin, as チョコ and チョコレート", async () => {
    giveTwins({ 1: [`${KANA}たち`] });
    await ask();
    await type(KANA, 0);
    expect(has("Pass ↵")).toBe(true);
  });

  it("does not hold up a word that begins with its twin, unless Enter asks", async () => {
    const [first] = [...KANA];
    giveTwins({ 1: [first] });
    await ask();
    await type(first);
    expect(has(LINE)).toBe(false);
    expect(input().value).toBe(first);
    await enter();
    expect(has(LINE)).toBe(true);
  });

  it("is wrong where the kanji asks, which the twin has not", async () => {
    giveTwins({ 1: [TWIN] });
    await ask("srs", ["kanji", "english"]);
    await type(TWIN);
    expect(has(LINE)).toBe(false);
    expect(has("Fail ↵")).toBe(true);
  });

  it("is looked up once a session, and not where nothing is typed", async () => {
    await openBench({
      mode: "srs",
      words: 3,
      list: { typing_mode: 1, front_faces: '["english"]' },
    });
    await openStudy();
    for (let i = 0; i < 3; i++) {
      await type(reading(shownWord()));
      await press(/^Pass/);
    }
    expect(twinLooks()).toEqual([[1, 2, 3]]);
    await leaveStudy();
    await openBench({ mode: "srs", words: 1 });
    await openStudy();
    expect(twinLooks()).toEqual([]);
  });
});

describe("a word that is studied already", () => {
  async function study(mode: "srs" | "simple_srs", inKana: boolean) {
    if (inKana) writeInKana(1);
    const bench = await openBench({ mode, words: 1 });
    await bench.db.runAsync(
      `UPDATE srs_cards SET due = '2026-03-09T10:00:00.000Z', stability = 21.5, difficulty = 5.2,
         scheduled_days = 21, reps = 6, lapses = 1, state = 2, last_review = '2026-02-16T10:00:00.000Z'
       WHERE list_id = ?`,
      [LIST],
    );
    const before = await bench.card(1);
    await openStudy();
    const opened = await bench.card(1);
    const { front } = sides();
    await press(/^(Good|Pass)/);
    const answered = await bench.card(1);
    await leaveStudy();
    return { before, opened, answered, front };
  }

  it.each(["srs", "simple_srs"] as const)("keeps its card and its schedule (%s)", async (mode) => {
    const kanji = await study(mode, false);
    useStudyClock("2026-03-10T10:00:00Z");
    const kana = await study(mode, true);
    expect(kanji.front).toMatch(/^word1/);
    expect(kana.front).toMatch(new RegExp(`^${KANA}`));
    expect(kana.front).not.toContain("word1");
    expect(kana.opened).toEqual(kana.before);
    expect(kana.answered.reps).toBeGreaterThan(kana.before.reps);
    expect(kana.answered).toEqual(kanji.answered);
  });
});
