// @vitest-environment jsdom

/** The cards of a word that is usually written in kana, on the real study screen. */
import { fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  LIST,
  leaveStudy,
  openBench,
  openStudy,
  press,
  reading,
  settle,
  spellWords,
  useStudyClock,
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

  it("is typed as it is read, under the kana or the meaning", async () => {
    for (const [face, shown] of [
      ["kanji", KANA],
      ["english", "meaning1"],
    ]) {
      const { db } = await openCard([face], ["kana"], { typing_mode: 1 });
      expect(sides().front).toContain(shown);
      expect(sides().front).not.toContain("word1");
      fireEvent.change(screen.getByRole("textbox"), { target: { value: KANA } });
      await settle();
      await press(/^Pass/);
      expect(await db.getAllAsync("SELECT entry_id, correct FROM practice_events")).toEqual([
        { entry_id: 1, correct: 1 },
      ]);
      await leaveStudy();
      writeInKana(1);
    }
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
