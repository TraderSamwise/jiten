// @vitest-environment jsdom

/** The games whose sentences the server writes, played to the end. */
import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  has,
  leaveStudy,
  onMarkDirty,
  openBench,
  openScreen,
  press,
  settle,
  useStudyClock,
  wait,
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
    ensureAhead: () => {},
    start: async () => rounds.length,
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

import ContextGameScreen from "@/app/(tabs)/lists/context-game";
import FillBlankScreen from "@/app/(tabs)/lists/fill-blank";

beforeEach(() => useStudyClock("2026-03-10T10:00:00Z"));
afterEach(async () => {
  await leaveStudy();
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

it("the context game takes every reading of the word", async () => {
  const { db } = await openBench({ mode: "srs", words: 4 });
  await openScreen(ContextGameScreen);
  await press("Start");
  expect(document.body.textContent).toContain("shows な");
  await typeAnswer("に");
  expect(document.body.textContent).toContain("shows に");
  await wait(2_000);
  expect(await db.getAllAsync("SELECT correct FROM practice_events")).toEqual([{ correct: 1 }]);
});

it("the context game takes another reading after a pause as well", async () => {
  const { db } = await openBench({ mode: "srs", words: 4 });
  await openScreen(ContextGameScreen);
  await press("Start");
  await typeAnswer("nihon");
  expect(await db.getAllAsync("SELECT correct FROM practice_events")).toEqual([]);
  await wait(500);
  expect(await db.getAllAsync("SELECT correct FROM practice_events")).toEqual([{ correct: 1 }]);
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

it("the context game says so when no sentence is left to play", async () => {
  batch.state.rounds = [];
  const { db } = await openBench({ mode: "srs", words: 4 });
  await openScreen(ContextGameScreen);
  await press("Start");
  batch.state.rounds = batch.rounds;
  expect(document.body.textContent).toContain("No sentences could be built from these words.");
  expect(await db.getAllAsync("SELECT * FROM practice_sessions")).toEqual([]);
});

async function typeAnswer(kana = "な") {
  fireEvent.change(screen.getByRole("textbox"), { target: { value: kana } });
  await settle();
}
