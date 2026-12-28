// @vitest-environment jsdom

/** The connect game's screen: what it says when it cannot start, and its pause. */
import React from "react";
import { act, screen } from "@testing-library/react";
import { AppState } from "react-native";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getDefaultStore } from "jotai";
import { has, leaveStudy, openBench, openScreen, press, wait, useStudyClock } from "./study-screen";
import { connectBubbleKindsAtom, connectGameModeAtom } from "@/stores/settings";
import type { GameState } from "@/lib/connect-game/types";

const field = vi.hoisted(() => ({ state: null as GameState | null }));
vi.mock("@/components/connect-game/PlayField", () => ({
  PlayField: ({ state }: { state: GameState }) => {
    field.state = state;
    return <span>field</span>;
  },
}));

import * as search from "@/db/search";
import ConnectGameScreen from "@/app/(tabs)/lists/connect-game";

beforeEach(() => {
  useStudyClock("2026-03-10T10:00:00Z");
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => setTimeout(run, 16));
  vi.stubGlobal("cancelAnimationFrame", clearTimeout);
  getDefaultStore().set(connectGameModeAtom, "timed");
});
afterEach(async () => {
  await leaveStudy();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

async function appIs(state: string) {
  await wait(50);
  await act(async () => {
    (AppState as unknown as { _simulateChange: (s: string) => void })._simulateChange(state);
  });
}

it("says why a list without kanji cannot be played by kanji and kana", async () => {
  await openBench({ mode: "srs", words: 4 });
  const getEntries = search.getEntries;
  vi.spyOn(search, "getEntries").mockImplementation(async (...args) =>
    (await getEntries(...args)).map((entry) => (entry.id < 3 ? entry : { ...entry, kanji: [] })),
  );
  getDefaultStore().set(connectBubbleKindsAtom, { kanji: true, reading: true, meaning: false });
  await openScreen(ConnectGameScreen);
  await press("Start");
  expect(has(/Only 2 of these words can be matched by kanji and kana\./)).toBe(true);
  expect(has("field")).toBe(false);

  await press("Definition");
  await press("Start");
  expect(has("field")).toBe(true);
  expect(has(/Only 2/)).toBe(false);
});

it("keeps the player's pause when the app comes back, and lifts its own", async () => {
  await openBench({ mode: "srs", words: 4 });
  await openScreen(ConnectGameScreen);
  await press("Start");
  await appIs("background");
  expect(has("Paused")).toBe(true);
  await appIs("active");
  expect(has("Paused")).toBe(false);

  await press("Pause");
  await appIs("background");
  await appIs("active");
  expect(has("Paused")).toBe(true);
  await press("Resume");
  expect(has("Paused")).toBe(false);
  expect(field.state!.pausedFor.size).toBe(0);
  expect(screen.queryByText("Pause")).not.toBeNull();
});
