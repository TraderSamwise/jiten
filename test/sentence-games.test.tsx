// @vitest-environment jsdom

/** The games whose sentences the server writes, played to the end. */
import { act, fireEvent, screen } from "@testing-library/react";
import { AppState } from "react-native";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  has,
  keyboardRoom,
  lackWords,
  leaveStudy,
  onMarkDirty,
  openBench,
  openScreen,
  press,
  settle,
  spellWords,
  tap,
  useStudyClock,
  wait,
  wordsPrepared,
} from "./study-screen";

/** One round, which both games can ask. */
const batch = vi.hoisted(() => {
  const rounds = [
    {
      entry: { id: 1 },
      sentence: { targetReading: "な" },
      readings: ["な", "に", "にほん"],
      options: [{ surface: "right" }, { surface: "wrong" }],
      answerIndex: 0,
    },
  ];
  const state = {
    rounds,
    hasMore: false,
    error: null as string | null,
    ensureAhead: () => {},
    start: vi.fn(async (_asked: unknown[], _choices?: unknown[]) => rounds.length),
    reset: () => {},
  };
  return Object.assign(() => state, { state, rounds });
});
vi.mock("@/hooks/useContextSentences", () => ({
  useContextSentences: batch,
  toPlayableEntries: (entries: unknown[]) => entries,
}));
vi.mock("@/hooks/useFillBlankQuestions", () => ({ useFillBlankQuestions: batch }));
vi.mock("@/lib/env", () => ({ env: { API_BASE_URL: "http://localhost" } }));
const openWord = vi.hoisted(() => ({ press: () => {} }));
vi.mock("@/components/context-game/SentenceView", () => ({
  SentenceView: ({ reading, onPressTarget }: { reading: string; onPressTarget?: () => void }) => {
    if (onPressTarget) openWord.press = onPressTarget;
    return `shows ${reading}`;
  },
}));
vi.mock("@/components/fill-blank/BlankSentence", () => ({ BlankSentence: () => null }));

import { AI_USED_UP } from "@/lib/ai-errors";
import { getDayShift } from "@/lib/day-boundary";
import { getDefaultStore } from "jotai";
import { contextPlayAudioAtom, fillBlankPlayAudioAtom } from "@/stores/settings";
import ContextGameScreen from "@/app/(tabs)/lists/context-game";
import FillBlankScreen from "@/app/(tabs)/lists/fill-blank";

beforeEach(() => useStudyClock("2026-03-10T10:00:00Z"));
afterEach(async () => {
  await leaveStudy();
  Object.assign(batch.state, { rounds: batch.rounds, error: null, hasMore: false });
  batch.state.start.mockClear();
  vi.useRealTimers();
});

it.each([
  ["context", ContextGameScreen, () => typeAnswer()],
  ["fill-in-the-blank", FillBlankScreen, () => press("right")],
] as const)("the %s game tells the sync once its result is stored", async (_, Screen, answer) => {
  const { db } = await openBench({ mode: "srs", words: 4 });
  const stored: Promise<unknown>[] = [];
  onMarkDirty(() => stored.push(db.getAllAsync("SELECT total_items FROM practice_sessions")));
  await openScreen(Screen);
  await press("Start");
  await answer();
  await wait(2_000);
  expect(has("Done!")).toBe(true);
  expect((await Promise.all(stored)).at(-1)).toEqual([{ total_items: 1 }]);
});

it.each([
  ["context", ContextGameScreen, () => typeAnswer()],
  ["fill-in-the-blank", FillBlankScreen, () => press("wrong")],
] as const)("the %s game stores what was answered when it is left", async (_, Screen, answer) => {
  Object.assign(batch.state, { rounds: [...batch.rounds, ...batch.rounds] });
  const { db } = await openBench({ mode: "srs", words: 4 });
  await openScreen(Screen);
  await press("Start");
  await answer();
  expect(await db.getAllAsync("SELECT * FROM practice_sessions")).toEqual([]);
  await leaveStudy();
  expect(await db.getAllAsync("SELECT total_items FROM practice_sessions")).toEqual([
    { total_items: 1 },
  ]);
});

it.each([
  ["context", ContextGameScreen, () => typeAnswer(), /^1 sentence in 5s$/],
  ["fill-in-the-blank", FillBlankScreen, () => press("right"), /^1 question in 5s$/],
] as const)("the clock of the %s game stands still while the app is away", async (...game) => {
  const [, Screen, answer, result] = game;
  const appIs = (state: string) =>
    act(async () =>
      (AppState as unknown as { _simulateChange(s: string): void })._simulateChange(state),
    );
  const { db } = await openBench({ mode: "srs", words: 4 });
  await openScreen(Screen);
  await press("Start");
  await wait(1000);
  await appIs("inactive");
  await appIs("background");
  await wait(20 * 60_000);
  await appIs("active");
  await wait(2000);
  await answer();
  await wait(2000);
  expect(has(result)).toBe(true);
  const [{ response_ms }] = await db.getAllAsync<{ response_ms: number }>(
    "SELECT response_ms FROM practice_events",
  );
  expect(response_ms).toBeGreaterThanOrEqual(3000);
  expect(response_ms).toBeLessThan(3500);
});

it.each([
  ["context", ContextGameScreen, "None of these words are in the dictionary on this device."],
  [
    "fill-in-the-blank",
    FillBlankScreen,
    "Only 1 of these words is in the dictionary on this device.",
  ],
] as const)("the %s game says which words the dictionary lacks", async (game, Screen, reason) => {
  lackWords(...(game === "context" ? [1, 2, 3, 4] : [2, 3, 4]));
  await openBench({ mode: "srs", words: 4 });
  await openScreen(Screen);
  await press("Start");
  expect(has(reason)).toBe(true);
});

it("the context game takes every reading of the word", async () => {
  const { db } = await openBench({ mode: "srs", words: 4 });
  await openScreen(ContextGameScreen);
  expect(has(/In romaji, コーヒー is ko-hi-/)).toBe(true);
  await press("Start");
  expect(document.body.textContent).toContain("shows な");
  await typeAnswer("に");
  expect(document.body.textContent).toContain("shows に");
  await wait(2_000);
  expect(await db.getAllAsync("SELECT correct FROM practice_events")).toEqual([{ correct: 1 }]);
});

it("the context game's card has its looks from a view that NativeWind knows", async () => {
  await openBench({ mode: "srs", words: 4 });
  await openScreen(ContextGameScreen);
  await press("Start");
  // The stub of the list inside drops its classes, as the website does.
  expect(screen.getByText(/shows な/).closest(".bg-card.rounded-2xl.border")).not.toBeNull();
});

it("the context game takes another reading after a pause as well", async () => {
  const { db } = await openBench({ mode: "srs", words: 4 });
  await openScreen(ContextGameScreen);
  await press("Start");
  await typeAnswer("nihon");
  expect(await db.getAllAsync("SELECT correct FROM practice_events")).toEqual([]);
  await wait(500);
  expect(await db.getAllAsync("SELECT correct, day_shift FROM practice_events")).toEqual([
    { correct: 1, day_shift: getDayShift(new Date(), 3) },
  ]);
  expect(document.body.textContent).toContain("shows にほん");
});

it("the context game takes no answer behind the page of the word", async () => {
  const { db } = await openBench({ mode: "srs", words: 4 });
  await openScreen(ContextGameScreen);
  await press("Start");
  await typeAnswer("nihon");
  await act(async () => openWord.press());
  await wait(3_000);
  expect(await db.getAllAsync("SELECT correct FROM practice_events")).toEqual([]);
});

it.each([
  [null, "No sentences could be built from these words."],
  ["Daily limit reached.", "Daily limit reached."],
])("the context game says why no sentence is left to play (%s)", async (error, message) => {
  Object.assign(batch.state, { rounds: [], error });
  const { db } = await openBench({ mode: "srs", words: 4 });
  await openScreen(ContextGameScreen);
  await press("Start");
  expect(document.body.textContent).toContain(message);
  expect(await db.getAllAsync("SELECT * FROM practice_sessions")).toEqual([]);
});

it.each([
  ["context", ContextGameScreen, () => typeAnswer(), "sentences couldn't be generated"],
  ["fill-in-the-blank", FillBlankScreen, () => press("right"), "questions couldn't be written"],
] as const)("the %s game says why its round ended early", async (_, Screen, answer, lost) => {
  batch.state.error = AI_USED_UP;
  await openBench({ mode: "srs", words: 4 });
  await openScreen(Screen);
  await press("Start");
  await answer();
  await wait(2_000);
  expect(has("Done!")).toBe(true);
  expect(document.body.textContent).toContain(`Some ${lost}: ${AI_USED_UP}`);
});

it.each([
  ["context", ContextGameScreen],
  ["fill-in-the-blank", FillBlankScreen],
] as const)("the %s game asks for one round when Start is tapped twice", async (_, Screen) => {
  await openBench({ mode: "srs", words: 4 });
  await openScreen(Screen);
  await act(async () => {
    tap("Start");
    tap("Start");
  });
  await settle();
  expect(batch.state.start).toHaveBeenCalledTimes(1);
});

it("fill-in-the-blank asks no question that has too few choices", async () => {
  batch.state.hasMore = true;
  await openBench({ mode: "srs", words: 4 });
  spellWords({ 1: "お母さん", 2: "母" });
  await openScreen(FillBlankScreen);
  await press("Start");
  const ids = (words: unknown[] = []) => (words as { id: number }[]).map((word) => word.id).sort();
  const [asked, choices] = batch.state.start.mock.calls[0];
  expect([ids(asked), ids(choices)]).toEqual([
    [3, 4],
    [1, 2, 3, 4],
  ]);
  expect(document.body.textContent).toContain("1/2");
});

it("fill-in-the-blank says what the list needs, and sends no request", async () => {
  await openBench({ mode: "srs", words: 4 });
  spellWords({ 1: "母", 2: "お母さん", 3: "父", 4: "お父さん" });
  await openScreen(FillBlankScreen);
  await press("Start");
  expect(document.body.textContent).toContain("This needs 4 words that differ");
  expect(batch.state.start).not.toHaveBeenCalled();
});

async function typeAnswer(kana = "な") {
  fireEvent.change(screen.getByRole("textbox"), { target: { value: kana } });
  await settle();
}

it.each([
  ["context", ContextGameScreen, contextPlayAudioAtom],
  ["fill-in-the-blank", FillBlankScreen, fillBlankPlayAudioAtom],
] as const)(
  "the %s game has the recordings of this round and the next before they play",
  async (_, Screen, isPlaying) => {
    const [round] = batch.rounds;
    const rounds = [1, 2, 3].map((id) => ({ ...round, entry: { id } }));
    Object.assign(batch.state, { rounds });
    for (const isOn of [false, true]) {
      getDefaultStore().set(isPlaying, isOn);
      await openBench({ mode: "srs", words: 4 });
      await openScreen(Screen);
      await press("Start");
      expect(new Set(wordsPrepared())).toEqual(new Set(isOn ? [1, 2] : []));
      await leaveStudy();
    }
    getDefaultStore().set(isPlaying, false);
  },
);

/**
 * React Native measures from the top of the screen, which has the inset and the header in it: with
 * an offset for them they would count twice, and leave as much above the keyboard. "height" goes by
 * the first layout, and on Android never settles once the window was turned.
 */
it("the context game ends right above the keyboard", async () => {
  await openBench({ mode: "srs", words: 4 });
  await openScreen(ContextGameScreen);
  await press("Start");
  expect(keyboardRoom()).toMatchObject({ behavior: "padding" });
  expect(keyboardRoom().keyboardVerticalOffset ?? 0).toBe(0);
});
