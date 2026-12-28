// @vitest-environment jsdom

/** The games whose sentences the server writes, played to the end. */
import { fireEvent, screen } from "@testing-library/react";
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
  return () => state;
});
vi.mock("@/hooks/useContextSentences", () => ({
  useContextSentences: batch,
  toPlayableEntries: (entries: unknown[]) => entries,
}));
vi.mock("@/hooks/useFillBlankQuestions", () => ({ useFillBlankQuestions: batch }));
vi.mock("@/lib/env", () => ({ env: { API_BASE_URL: "http://localhost" } }));
vi.mock("@/components/context-game/SentenceView", () => ({ SentenceView: () => null }));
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

async function typeAnswer() {
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "な" } });
  await settle();
}
